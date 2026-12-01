// Pink Couple World — Cloudflare Worker (accounts + shared world + chat)
// One Durable Object ("World") stores accounts and runs the live world over WebSocket.

const enc = new TextEncoder();
const MAX_PLAYERS = 40;
const NAME_RE = /^[A-Za-z0-9_]{3,16}$/;
const TOKEN_DAYS = 30;

const b64 = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf)));
const unb64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
const json = (o, status = 200) =>
  new Response(JSON.stringify(o), { status, headers: { 'content-type': 'application/json' } });

async function hashPw(password, salt) {
  const key = await crypto.subtle.importKey('raw', enc.encode(password), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations: 100000 }, key, 256);
  return b64(bits);
}

async function hmac(secret, data) {
  const key = await crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return b64(await crypto.subtle.sign('HMAC', key, enc.encode(data)));
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname.startsWith('/api/') || url.pathname === '/ws') {
      const stub = env.WORLD.get(env.WORLD.idFromName('main'));
      return stub.fetch(request);
    }
    return env.ASSETS ? env.ASSETS.fetch(request) : new Response('Not found', { status: 404 });
  },
};

export class World {
  constructor(ctx, env) {
    this.ctx = ctx;
    this.env = env;
    this.secret = null;
  }

  async getSecret() {
    if (this.secret) return this.secret;
    let s = await this.ctx.storage.get('secret');
    if (!s) {
      s = b64(crypto.getRandomValues(new Uint8Array(32)));
      await this.ctx.storage.put('secret', s);
    }
    this.secret = s;
    return s;
  }

  async makeToken(user) {
    const exp = Date.now() + TOKEN_DAYS * 86400000;
    const body = `${user}.${exp}`;
    return `${body}.${await hmac(await this.getSecret(), body)}`;
  }

  async checkToken(token) {
    if (!token) return null;
    const parts = token.split('.');
    if (parts.length !== 3) return null;
    const [user, exp, sig] = parts;
    if (Number(exp) < Date.now()) return null;
    if ((await hmac(await this.getSecret(), `${user}.${exp}`)) !== sig) return null;
    return user;
  }

  async fetch(request) {
    const url = new URL(request.url);
    try {
      if (url.pathname === '/ws') return this.handleWs(request, url);
      if (url.pathname === '/api/signup' && request.method === 'POST') return this.signup(request);
      if (url.pathname === '/api/login' && request.method === 'POST') return this.login(request);
      if (url.pathname === '/api/me') return this.me(request);
    } catch (e) {
      return json({ error: 'Server error' }, 500);
    }
    return json({ error: 'Not found' }, 404);
  }

  async signup(request) {
    const { username, password, gender } = await request.json();
    if (!NAME_RE.test(username || '')) return json({ error: 'Username: 3-16 letters, numbers or _' }, 400);
    if (typeof password !== 'string' || password.length < 6 || password.length > 64)
      return json({ error: 'Password must be 6-64 characters' }, 400);
    const id = username.toLowerCase();
    if (await this.ctx.storage.get('u:' + id)) return json({ error: 'Username already taken' }, 409);
    const salt = crypto.getRandomValues(new Uint8Array(16));
    const rec = {
      name: username,
      gender: gender === 'girl' ? 'girl' : 'boy',
      salt: b64(salt),
      hash: await hashPw(password, salt),
      created: Date.now(),
    };
    await this.ctx.storage.put('u:' + id, rec);
    return json({ token: await this.makeToken(id), name: rec.name, gender: rec.gender });
  }

  async login(request) {
    const { username, password } = await request.json();
    const id = String(username || '').toLowerCase();
    const rec = await this.ctx.storage.get('u:' + id);
    // simple brute-force guard: 6 failures -> 10 min lock
    const lock = (await this.ctx.storage.get('f:' + id)) || { n: 0, until: 0 };
    if (lock.until > Date.now()) return json({ error: 'Too many tries. Wait a few minutes.' }, 429);
    if (!rec || (await hashPw(String(password || ''), unb64(rec.salt))) !== rec.hash) {
      lock.n += 1;
      if (lock.n >= 6) { lock.until = Date.now() + 600000; lock.n = 0; }
      await this.ctx.storage.put('f:' + id, lock);
      return json({ error: 'Wrong username or password' }, 401);
    }
    if (lock.n) await this.ctx.storage.delete('f:' + id);
    return json({ token: await this.makeToken(id), name: rec.name, gender: rec.gender });
  }

  async me(request) {
    const token = (request.headers.get('authorization') || '').replace('Bearer ', '');
    const id = await this.checkToken(token);
    const rec = id && (await this.ctx.storage.get('u:' + id));
    if (!rec) return json({ error: 'Not logged in' }, 401);
    return json({ name: rec.name, gender: rec.gender });
  }

  async handleWs(request, url) {
    if (request.headers.get('upgrade') !== 'websocket') return new Response('Expected websocket', { status: 426 });
    const id = await this.checkToken(url.searchParams.get('token'));
    const rec = id && (await this.ctx.storage.get('u:' + id));
    if (!rec) return new Response('Unauthorized', { status: 401 });

    const sockets = this.ctx.getWebSockets();
    // same account joining again: drop the old connection
    for (const s of sockets) {
      const a = s.deserializeAttachment();
      if (a && a.id === id) { try { s.close(4000, 'Logged in elsewhere'); } catch (e) {} }
    }
    if (sockets.filter((s) => s.deserializeAttachment()?.id !== id).length >= MAX_PLAYERS)
      return new Response('World is full', { status: 503 });

    const pair = new WebSocketPair();
    const [client, server] = Object.values(pair);
    this.ctx.acceptWebSocket(server);
    const me = { id, name: rec.name, g: rec.gender, x: 0, z: 4, r: 0, w: 0, lastChat: 0 };
    server.serializeAttachment(me);

    const others = this.ctx.getWebSockets()
      .filter((s) => s !== server)
      .map((s) => s.deserializeAttachment())
      .filter((a) => a && a.id !== id)
      .map(({ id, name, g, x, z, r, w }) => ({ id, name, g, x, z, r, w }));
    const history = (await this.ctx.storage.get('chat')) || [];
    server.send(JSON.stringify({ t: 'welcome', you: id, players: others, chat: history }));
    this.broadcast({ t: 'join', id, name: rec.name, g: rec.gender, x: me.x, z: me.z, r: 0, w: 0 }, server);
    return new Response(null, { status: 101, webSocket: client });
  }

  broadcast(msg, except) {
    const s = JSON.stringify(msg);
    for (const ws of this.ctx.getWebSockets()) {
      if (ws === except) continue;
      try { ws.send(s); } catch (e) {}
    }
  }

  async webSocketMessage(ws, raw) {
    let m;
    try { m = JSON.parse(raw); } catch (e) { return; }
    const me = ws.deserializeAttachment();
    if (!me) return;
    if (m.t === 'p') {
      const x = Number(m.x), z = Number(m.z), r = Number(m.r) || 0;
      if (!isFinite(x) || !isFinite(z) || Math.abs(x) > 60 || Math.abs(z) > 60) return;
      me.x = x; me.z = z; me.r = r; me.w = m.w ? 1 : 0;
      ws.serializeAttachment(me);
      this.broadcast({ t: 'p', id: me.id, x: +x.toFixed(2), z: +z.toFixed(2), r: +r.toFixed(2), w: me.w }, ws);
    } else if (m.t === 'c') {
      const text = String(m.text || '').replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, 140);
      const now = Date.now();
      if (!text || now - (me.lastChat || 0) < 700) return;
      me.lastChat = now;
      ws.serializeAttachment(me);
      const msg = { t: 'c', id: me.id, name: me.name, text, ts: now };
      this.broadcast(msg);
      const hist = (await this.ctx.storage.get('chat')) || [];
      hist.push({ id: me.id, name: me.name, text, ts: now });
      await this.ctx.storage.put('chat', hist.slice(-30));
    }
  }

  webSocketClose(ws) {
    const me = ws.deserializeAttachment();
    try { ws.close(); } catch (e) {}
    if (!me) return;
    const stillHere = this.ctx.getWebSockets().some((s) => s !== ws && s.deserializeAttachment()?.id === me.id);
    if (!stillHere) this.broadcast({ t: 'leave', id: me.id });
  }

  webSocketError(ws) {
    this.webSocketClose(ws);
  }
}
