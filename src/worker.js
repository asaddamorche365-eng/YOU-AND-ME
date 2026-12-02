// Pink Couple World — Cloudflare Worker (accounts + shared world + chat)
// One Durable Object ("World") stores accounts and runs the live world over WebSocket.

const enc = new TextEncoder();
const MAX_PLAYERS = 40;
const NAME_RE = /^[A-Za-z0-9_]{3,16}$/;
const TOKEN_DAYS = 365;
const PUBLIC_ENABLED = false; // set true later to bring the public world back
const ROOM_RE = /^(public|lobby|city|home:[a-z0-9_]{3,16}|w:[a-z0-9]{8}|bk:home:[a-z0-9_]{3,16}|bk:w:[a-z0-9]{8})$/;
// Backrooms (bk:*) = the couple's private world room + Backrooms level; the black room is a zone inside it (world units).
const BLACK = { x0: 126, x1: 164, z0: -19, z1: 19 };
const GAME_MS = 180000, GAME_GRACE_MS = 8000, TAG_COOLDOWN_MS = 2500, TAG_DIST = 1.4;
const inBlack = (x, z) => x >= BLACK.x0 && x <= BLACK.x1 && z >= BLACK.z0 && z <= BLACK.z1;
const MAX_WORLDS = 10; // extra named worlds per account
const CHAT_VISIBLE_MS = 30 * 60 * 1000; // chat older than this is hidden from players (still kept on the server)
const HEX_RE = /^#[0-9a-fA-F]{6}$/;
const LOOK_ENUMS = {
  hairStyle: ['auto', 'short', 'long', 'bun'],
  hat: ['none', 'cap', 'crown', 'catears', 'halo', 'beanie', 'bow'],
  face: ['none', 'glasses', 'shades'],
  neck: ['none', 'scarf', 'bowtie'],
  back: ['none', 'backpack', 'angel', 'fairy'],
  model: ['default', 'knight', 'electrique', 'guardian', 'girl'],
};
const LOOK_COLORS = ['skin', 'hair', 'shirt', 'pants', 'shoe', 'accent'];
function cleanLook(v) {
  const out = {};
  if (!v || typeof v !== 'object') return out;
  for (const k of LOOK_COLORS) if (typeof v[k] === 'string' && HEX_RE.test(v[k])) out[k] = v[k].toLowerCase();
  for (const [k, list] of Object.entries(LOOK_ENUMS)) if (list.includes(v[k])) out[k] = v[k];
  return out;
}
const DM_MAX_LEN = 500;
const DM_SHOW = 60;
const pairKey = (a, b) => [a, b].sort().join(':');
const pad = (n) => String(n).padStart(13, '0');
function newWorldId() { const a = crypto.getRandomValues(new Uint8Array(8)); return [...a].map((x) => 'abcdefghjkmnpqrstuvwxyz23456789'[x % 31]).join(''); }
function cleanWorldName(v) { return String(v || '').replace(/[\u0000-\u001f<>]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 24); }
const HOME_MAX = 2; // couple world
const CODE_CHARS = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
function newCode() { const a = crypto.getRandomValues(new Uint8Array(6)); return [...a].map((x) => CODE_CHARS[x % CODE_CHARS.length]).join(''); }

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
      if (url.pathname === '/api/code') return this.myCode(request, false);
      if (url.pathname === '/api/code/reset' && request.method === 'POST') return this.myCode(request, true);
      if (url.pathname === '/api/join' && request.method === 'POST') return this.joinByCode(request);
      if (url.pathname === '/api/avatar' && request.method === 'GET') return this.getAvatar(request);
      if (url.pathname === '/api/avatar' && request.method === 'POST') return this.setAvatar(request);
      if (url.pathname === '/api/dm' && request.method === 'GET') return this.dmHistory(request, url);
      if (url.pathname === '/api/dm/send' && request.method === 'POST') return this.dmSend(request);
      if (url.pathname === '/api/dm/read' && request.method === 'POST') return this.dmRead(request);
      if (url.pathname === '/api/worlds' && request.method === 'GET') return this.listWorlds(request);
      if (url.pathname === '/api/worlds/create' && request.method === 'POST') return this.createWorld(request);
      if (url.pathname === '/api/worlds/rename' && request.method === 'POST') return this.renameWorld(request);
      if (url.pathname === '/api/friends' && request.method === 'GET') return this.listFriends(request);
      if (url.pathname === '/api/friends/add' && request.method === 'POST') return this.addFriend(request);
      if (url.pathname === '/api/friends/respond' && request.method === 'POST') return this.respondFriend(request);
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
    return json({ name: rec.name, gender: rec.gender, token: await this.makeToken(id) }); // refreshed: stays logged in while you keep playing
  }

  async authId(request) {
    const token = (request.headers.get('authorization') || '').replace('Bearer ', '');
    const id = await this.checkToken(token);
    const rec = id && (await this.ctx.storage.get('u:' + id));
    return rec ? id : null;
  }

  async myCode(request, reset) {
    const id = await this.authId(request);
    if (!id) return json({ error: 'Not logged in' }, 401);
    let code = await this.ctx.storage.get('mycode:' + id);
    if (reset && code) { await this.ctx.storage.delete('code:' + code); code = null; }
    if (!code) {
      for (let i = 0; i < 10; i++) {
        const c = newCode();
        if (!(await this.ctx.storage.get('code:' + c))) { code = c; break; }
      }
      if (!code) return json({ error: 'Try again' }, 500);
      await this.ctx.storage.put('code:' + code, id);
      await this.ctx.storage.put('mycode:' + id, code);
    }
    return json({ code });
  }

  async joinByCode(request) {
    const id = await this.authId(request);
    if (!id) return json({ error: 'Not logged in' }, 401);
    const body = await request.json().catch(() => ({}));
    const code = String(body.code || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
    const lock = (await this.ctx.storage.get('jf:' + id)) || { n: 0, until: 0 };
    if (lock.until > Date.now()) return json({ error: 'Too many tries. Wait a few minutes.' }, 429);
    const owner = code && (await this.ctx.storage.get('code:' + code));
    const wid = code && !owner && (await this.ctx.storage.get('wcode:' + code));
    if (!owner && !wid) {
      lock.n += 1;
      if (lock.n >= 8) { lock.until = Date.now() + 600000; lock.n = 0; }
      await this.ctx.storage.put('jf:' + id, lock);
      return json({ error: 'Invalid invite code' }, 404);
    }
    if (lock.n) await this.ctx.storage.delete('jf:' + id);
    if (wid) {
      const w = await this.ctx.storage.get('w:' + wid);
      if (!w) return json({ error: 'Invalid invite code' }, 404);
      const wroom = 'w:' + wid;
      await this.ctx.storage.put('a:' + wroom + ':' + id, Date.now() + 86400000);
      return json({ room: wroom, name: w.name });
    }
    const room = 'home:' + owner;
    await this.ctx.storage.put('a:' + room + ':' + id, Date.now() + 86400000);
    return json({ room });
  }

  async freeCode() {
    for (let i = 0; i < 10; i++) {
      const c = newCode();
      if (!(await this.ctx.storage.get('code:' + c)) && !(await this.ctx.storage.get('wcode:' + c))) return c;
    }
    return null;
  }

  async listWorlds(request) {
    const id = await this.authId(request);
    if (!id) return json({ error: 'Not logged in' }, 401);
    const ids = (await this.ctx.storage.get('worlds:' + id)) || [];
    const worlds = [];
    for (const wid of ids) {
      const w = await this.ctx.storage.get('w:' + wid);
      if (w) worlds.push({ room: 'w:' + wid, name: w.name, code: w.code, created: w.created });
    }
    return json({ worlds, max: MAX_WORLDS });
  }

  async createWorld(request) {
    const id = await this.authId(request);
    if (!id) return json({ error: 'Not logged in' }, 401);
    const body = await request.json().catch(() => ({}));
    const name = cleanWorldName(body.name);
    if (name.length < 2) return json({ error: 'Give your world a name (2-24 characters)' }, 400);
    const ids = (await this.ctx.storage.get('worlds:' + id)) || [];
    if (ids.length >= MAX_WORLDS) return json({ error: 'You can have up to ' + MAX_WORLDS + ' worlds' }, 409);
    const wid = newWorldId();
    const code = await this.freeCode();
    if (!code) return json({ error: 'Try again' }, 500);
    const rec = { id: wid, name, owner: id, code, created: Date.now() };
    await this.ctx.storage.put('w:' + wid, rec);
    await this.ctx.storage.put('wcode:' + code, wid);
    ids.push(wid);
    await this.ctx.storage.put('worlds:' + id, ids);
    return json({ room: 'w:' + wid, name, code, created: rec.created });
  }

  async renameWorld(request) {
    const id = await this.authId(request);
    if (!id) return json({ error: 'Not logged in' }, 401);
    const body = await request.json().catch(() => ({}));
    const wid = String(body.room || '').replace(/^w:/, '');
    const w = /^[a-z0-9]{8}$/.test(wid) && (await this.ctx.storage.get('w:' + wid));
    if (!w || w.owner !== id) return json({ error: 'World not found' }, 404);
    const name = cleanWorldName(body.name);
    if (name.length < 2) return json({ error: 'Give your world a name (2-24 characters)' }, 400);
    w.name = name;
    await this.ctx.storage.put('w:' + wid, w);
    return json({ ok: true, name });
  }

  // ---- Avatar look (outfit, hair, accessories) ----
  async getAvatar(request) {
    const id = await this.authId(request);
    if (!id) return json({ error: 'Not logged in' }, 401);
    return json({ look: (await this.ctx.storage.get('avatar:' + id)) || {} });
  }

  async setAvatar(request) {
    const id = await this.authId(request);
    if (!id) return json({ error: 'Not logged in' }, 401);
    const body = await request.json().catch(() => ({}));
    const look = cleanLook(body.look);
    await this.ctx.storage.put('avatar:' + id, look);
    return json({ look });
  }

  // ---- Friend chat (direct messages, like Messenger) ----
  async dmFriend(id, other) {
    other = String(other || '').toLowerCase();
    if (!NAME_RE.test(other) || other === id) return null;
    const mine = (await this.ctx.storage.get('friends:' + id)) || [];
    return mine.includes(other) ? other : null;
  }

  async dmHistory(request, url) {
    const id = await this.authId(request);
    if (!id) return json({ error: 'Not logged in' }, 401);
    const other = await this.dmFriend(id, url.searchParams.get('with'));
    if (!other) return json({ error: 'You can only chat with friends' }, 403);
    const pk = pairKey(id, other);
    const map = await this.ctx.storage.list({ start: 'dm:' + pk + ':', end: 'dm:' + pk + ':~', limit: DM_SHOW, reverse: true });
    const u = await this.ctx.storage.get('u:' + other);
    return json({ with: other, name: u ? u.name : other, messages: [...map.values()].reverse() });
  }

  async dmSend(request) {
    const id = await this.authId(request);
    if (!id) return json({ error: 'Not logged in' }, 401);
    const body = await request.json().catch(() => ({}));
    const other = await this.dmFriend(id, body.to);
    if (!other) return json({ error: 'You can only chat with friends' }, 403);
    const text = String(body.text || '').replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, DM_MAX_LEN);
    if (!text) return json({ error: 'Empty message' }, 400);
    const now = Date.now();
    this.dmLast = this.dmLast || new Map();
    if (now - (this.dmLast.get(id) || 0) < 400) return json({ error: 'Slow down a little' }, 429);
    this.dmLast.set(id, now);
    const me = await this.ctx.storage.get('u:' + id);
    const msg = { from: id, name: me ? me.name : id, text, ts: now };
    await this.ctx.storage.put('dm:' + pairKey(id, other) + ':' + pad(now) + ':' + id, msg);
    await this.ctx.storage.put('dmread:' + id + ':' + other, now);
    this.sendTo(other, { t: 'dm', from: id, name: msg.name, text, ts: now });
    return json({ ok: true, message: msg });
  }

  async dmRead(request) {
    const id = await this.authId(request);
    if (!id) return json({ error: 'Not logged in' }, 401);
    const body = await request.json().catch(() => ({}));
    const other = await this.dmFriend(id, body.with);
    if (!other) return json({ error: 'You can only chat with friends' }, 403);
    await this.ctx.storage.put('dmread:' + id + ':' + other, Date.now());
    return json({ ok: true });
  }

  async dmUnread(id, other) {
    const seen = (await this.ctx.storage.get('dmread:' + id + ':' + other)) || 0;
    const pk = pairKey(id, other);
    const map = await this.ctx.storage.list({ start: 'dm:' + pk + ':' + pad(seen + 1), end: 'dm:' + pk + ':~', limit: 100 });
    let n = 0;
    for (const m of map.values()) if (m.from !== id) n++;
    return n;
  }

  async listFriends(request) {
    const id = await this.authId(request);
    if (!id) return json({ error: 'Not logged in' }, 401);
    const friends = (await this.ctx.storage.get('friends:' + id)) || [];
    const incoming = (await this.ctx.storage.get('friendreq:' + id)) || [];
    const online = new Set(this.ctx.getWebSockets().filter((s) => s.readyState === 1 && s.deserializeAttachment()?.rm === 'lobby').map((s) => s.deserializeAttachment().id));
    const friendRows = [];
    for (const fid of friends) {
      const u = await this.ctx.storage.get('u:' + fid);
      if (u) friendRows.push({ id: fid, name: u.name, online: online.has(fid), unread: await this.dmUnread(id, fid) });
    }
    return json({ friends: friendRows, incoming: incoming.map((x) => ({ id: x.id, name: x.name, ts: x.ts })) });
  }

  async addFriend(request) {
    const id = await this.authId(request);
    if (!id) return json({ error: 'Not logged in' }, 401);
    const body = await request.json().catch(() => ({}));
    const target = String(body.username || '').trim().toLowerCase();
    if (!NAME_RE.test(target)) return json({ error: 'Enter a valid username' }, 400);
    if (target === id) return json({ error: 'You cannot add yourself' }, 400);
    const user = await this.ctx.storage.get('u:' + target);
    if (!user) return json({ error: 'User not found. Check the exact username.' }, 404);
    const mine = (await this.ctx.storage.get('friends:' + id)) || [];
    if (mine.includes(target)) return json({ error: 'Already friends' }, 409);
    const pending = (await this.ctx.storage.get('friendreq:' + target)) || [];
    if (pending.some((x) => x.id === id)) return json({ error: 'Friend request already sent' }, 409);
    const me = await this.ctx.storage.get('u:' + id);
    pending.push({ id, name: me.name, ts: Date.now() });
    await this.ctx.storage.put('friendreq:' + target, pending.slice(-100));
    this.sendTo(target, { t: 'friendRequest', id, name: me.name });
    return json({ ok: true, message: 'Friend request sent' });
  }

  async respondFriend(request) {
    const id = await this.authId(request);
    if (!id) return json({ error: 'Not logged in' }, 401);
    const body = await request.json().catch(() => ({}));
    const from = String(body.from || '').toLowerCase();
    if (!NAME_RE.test(from) || from === id) return json({ error: 'Invalid request' }, 400);
    const pending = (await this.ctx.storage.get('friendreq:' + id)) || [];
    const req = pending.find((x) => x.id === from);
    if (!req) return json({ error: 'Request no longer exists' }, 404);
    await this.ctx.storage.put('friendreq:' + id, pending.filter((x) => x.id !== from));
    if (body.accept === true) {
      const a = (await this.ctx.storage.get('friends:' + id)) || [];
      const b = (await this.ctx.storage.get('friends:' + from)) || [];
      if (!a.includes(from)) a.push(from);
      if (!b.includes(id)) b.push(id);
      await this.ctx.storage.put('friends:' + id, a.slice(-100));
      await this.ctx.storage.put('friends:' + from, b.slice(-100));
      const me = await this.ctx.storage.get('u:' + id);
      this.sendTo(from, { t: 'friendAccepted', id, name: me?.name || id });
    } else this.sendTo(from, { t: 'friendDeclined', id });
    return json({ ok: true });
  }

  async roomTitle(room) {
    if (room === 'public') return 'Public World';
    if (room === 'lobby') return 'Home screen';
    if (room === 'city') return 'City World';
    if (room.startsWith('bk:')) return 'Backrooms · ' + (await this.roomTitle(room.slice(3)));
    if (room.startsWith('w:')) {
      const w = await this.ctx.storage.get(room);
      return w ? w.name : 'Private World';
    }
    const id = room.slice(5);
    const r = await this.ctx.storage.get('u:' + id);
    return (r ? r.name : id) + "'s World";
  }

  socketsOf(id) {
    return this.ctx.getWebSockets().filter((s) => s.deserializeAttachment()?.id === id);
  }

  sendTo(id, msg) {
    const list = this.socketsOf(id);
    const str = JSON.stringify(msg);
    for (const s of list) { try { s.send(str); } catch (e) {} }
    return list.length > 0;
  }

  async allow(room, id) {
    await this.ctx.storage.put('a:' + room + ':' + id, Date.now() + 3600000);
  }

  async handleWs(request, url) {
    if (request.headers.get('upgrade') !== 'websocket') return new Response('Expected websocket', { status: 426 });
    const id = await this.checkToken(url.searchParams.get('token'));
    const rec = id && (await this.ctx.storage.get('u:' + id));
    if (!rec) return new Response('Unauthorized', { status: 401 });

    const room = url.searchParams.get('room') || 'public';
    if (!ROOM_RE.test(room)) return new Response('Bad room', { status: 400 });
    const reject = (text) => {
      const p = new WebSocketPair();
      const [c, s] = Object.values(p);
      this.ctx.acceptWebSocket(s);
      try { s.send(JSON.stringify({ t: 'err', text })); s.close(4001, 'rejected'); } catch (e) {}
      return new Response(null, { status: 101, webSocket: c });
    };
    const base = room.startsWith('bk:') ? room.slice(3) : room; // permissions follow the underlying couple world
    if (room === 'public' && !PUBLIC_ENABLED) return reject('Public world is closed');
    if (base.startsWith('w:')) {
      const w = await this.ctx.storage.get(base);
      if (!w) return reject('This world no longer exists');
      if (w.owner !== id) {
        const ok = await this.ctx.storage.get('a:' + base + ':' + id);
        if (!ok || ok < Date.now()) return reject('Not invited — enter the invite code again');
      }
    }
    if (base.startsWith('home:') && base.slice(5) !== id) {
      const ok = await this.ctx.storage.get('a:' + base + ':' + id);
      if (!ok || ok < Date.now()) return reject('Not invited — enter the invite code again');
    }

    // same account joining again: drop the old connection
    for (const s of this.socketsOf(id)) { try { s.close(4000, 'Logged in elsewhere'); } catch (e) {} }
    const inRoom = this.ctx.getWebSockets().filter((s) => { const a = s.deserializeAttachment(); return a && a.rm === room && a.id !== id && s.readyState === 1; });
    const uniqueOthers = new Set(inRoom.map((s) => s.deserializeAttachment().id)).size;
    if (room !== 'lobby' && uniqueOthers >= (base.startsWith('home:') || base.startsWith('w:') ? HOME_MAX : MAX_PLAYERS)) return reject('This private world is full (2 players max)');

    const pair = new WebSocketPair();
    const [client, server] = Object.values(pair);
    this.ctx.acceptWebSocket(server);
    const look = (await this.ctx.storage.get('avatar:' + id)) || {};
    const me = { id, name: rec.name, g: rec.gender, look, rm: room, x: 0, z: 4, r: 0, w: 0, lastChat: 0, lastKnock: 0 };
    server.serializeAttachment(me);

    const others = inRoom
      .map((s) => s.deserializeAttachment())
      .filter((a) => a && room !== 'lobby')
      .map(({ id, name, g, look, x, z, r, w }) => ({ id, name, g, look, x, z, r, w }));
    const history = room === 'lobby' ? [] : await this.recentChat(room);
    const cars = room === 'city' ? Object.entries(this.cars || {}).map(([i, c]) => ({ i: +i, x: c.x, z: c.z, r: c.r, d: c.d, id: c.id, p: c.p || 0 })) : undefined;
    server.send(JSON.stringify({ t: 'welcome', you: id, room, title: await this.roomTitle(room), players: others, chat: history, cars, game: room.startsWith('bk:') ? this.gameView(room) : undefined }));
    if (room !== 'lobby') this.broadcast({ t: 'join', id, name: rec.name, g: rec.gender, look, x: me.x, z: me.z, r: 0, w: 0 }, server, room);
    return new Response(null, { status: 101, webSocket: client });
  }

  // Chat is stored forever (one key per message) but only the last 30 minutes is shown to players.
  async recentChat(room) {
    const since = Date.now() - CHAT_VISIBLE_MS;
    const map = await this.ctx.storage.list({ start: 'm:' + room + ':' + pad(since), end: 'm:' + room + ':~', limit: 40, reverse: true });
    return [...map.values()].reverse();
  }

  broadcast(msg, except, room) {
    const s = JSON.stringify(msg);
    for (const ws of this.ctx.getWebSockets()) {
      if (ws === except) continue;
      if (room && ws.deserializeAttachment()?.rm !== room) continue;
      try { ws.send(s); } catch (e) {}
    }
  }

  // ---- Backrooms black-room tag game (hide & seek): the one who gets touched becomes the monster ----
  roomPlayers(room) {
    const seen = new Map();
    for (const s of this.ctx.getWebSockets()) {
      const a = s.deserializeAttachment();
      if (a && a.rm === room && s.readyState === 1) seen.set(a.id, a);
    }
    return [...seen.values()];
  }

  gameView(room) {
    const g = this.games && this.games[room];
    if (!g || !g.on) return { on: 0 };
    return { on: 1, mon: g.mon, endAt: g.endAt, startAt: g.startAt, tagAt: g.tagAt, now: Date.now() };
  }

  gameMsg(room, me, ws, m) {
    this.games = this.games || {};
    const now = Date.now();
    const err = (text) => { try { ws.send(JSON.stringify({ t: 'err', text })); } catch (e) {} };
    if (m.k === 'start') {
      const g = this.games[room];
      if (g && g.on) return;
      const ps = this.roomPlayers(room);
      if (ps.length !== 2) return err('Two players needed for the game');
      if (!ps.every((p) => inBlack(p.x, p.z))) return err('Both of you must be inside the black room');
      const mon = ps[Math.random() < 0.5 ? 0 : 1].id;
      this.games[room] = { on: 1, mon, since: now + GAME_GRACE_MS, startAt: now, tagAt: now + GAME_GRACE_MS, endAt: now + GAME_MS, t: {} };
      this.broadcast({ t: 'g', k: 'start', mon, startAt: now, tagAt: now + GAME_GRACE_MS, endAt: now + GAME_MS, now }, null, room);
    } else if (m.k === 'stop') {
      this.gameEnd(room, 'stopped');
    } else if (m.k === 'tick') {
      const g = this.games[room];
      if (g && g.on && now >= g.endAt - 400) this.gameEnd(room, 'time');
    }
  }

  gameCheck(room, me, ws) {
    const g = this.games && this.games[room];
    if (!g || !g.on) return;
    const now = Date.now();
    if (now >= g.endAt) return this.gameEnd(room, 'time');
    if (now < g.tagAt || !inBlack(me.x, me.z)) return;
    const other = this.roomPlayers(room).find((p) => p.id !== me.id);
    if (!other || !inBlack(other.x, other.z)) return;
    if (Math.hypot(me.x - other.x, me.z - other.z) > TAG_DIST) return;
    // touch! the monster hands the curse over to the one it touched
    const from = g.mon;
    g.t[from] = (g.t[from] || 0) + Math.max(0, now - g.since);
    g.mon = from === me.id ? other.id : me.id;
    g.since = now;
    g.tagAt = now + TAG_COOLDOWN_MS;
    this.broadcast({ t: 'g', k: 'tag', mon: g.mon, from, tagAt: g.tagAt, now }, null, room);
  }

  gameEnd(room, why) {
    const g = this.games && this.games[room];
    if (!g || !g.on) return;
    const now = Date.now();
    g.on = 0;
    g.t[g.mon] = (g.t[g.mon] || 0) + Math.max(0, Math.min(now, g.endAt) - g.since);
    const ids = this.roomPlayers(room).map((p) => p.id);
    const times = {};
    for (const [id, v] of Object.entries(g.t)) times[id] = Math.round(v / 1000);
    let loser = null;
    const e = Object.entries(g.t).sort((a, b) => b[1] - a[1]);
    if (e.length && (e.length === 1 || e[0][1] - e[1][1] > 1500)) loser = e[0][0];
    this.broadcast({ t: 'g', k: 'end', why, times, loser, ids }, null, room);
  }

  async webSocketMessage(ws, raw) {
    let m;
    try { m = JSON.parse(raw); } catch (e) { return; }
    const me = ws.deserializeAttachment();
    if (!me) return;
    const room = me.rm;
    const err = (text) => { try { ws.send(JSON.stringify({ t: 'err', text })); } catch (e) {} };

    if (m.t === 'p') {
      if (room === 'lobby') return;
      const x = Number(m.x), z = Number(m.z), r = Number(m.r) || 0;
      const lim = room.startsWith('bk:') ? 200 : 60;
      if (!isFinite(x) || !isFinite(z) || Math.abs(x) > lim || Math.abs(z) > lim) return;
      me.x = x; me.z = z; me.r = r; me.w = m.w ? 1 : 0;
      ws.serializeAttachment(me);
      this.broadcast({ t: 'p', id: me.id, x: +x.toFixed(2), z: +z.toFixed(2), r: +r.toFixed(2), w: me.w }, ws, room);
      if (room.startsWith('bk:')) this.gameCheck(room, me, ws);
    } else if (m.t === 'g') {
      if (!room.startsWith('bk:')) return;
      this.gameMsg(room, me, ws, m);
    } else if (m.t === 'horn') {
      if (room !== 'city') return;
      const hi = m.i | 0, nowMs = Date.now();
      this.hornAt = this.hornAt || {};
      if (hi < 0 || hi > 7 || nowMs - (this.hornAt[me.id] || 0) < 400) return;
      this.hornAt[me.id] = nowMs;
      this.broadcast({ t: 'horn', i: hi, id: me.id }, ws, room);
    } else if (m.t === 'seat') {
      if (room !== 'city') return;
      const si = m.i | 0, car = this.cars && this.cars[si];
      if (si < 0 || si > 7) return;
      if (m.on) {
        if (!car || !car.d || car.id === me.id || (car.p && car.p !== me.id)) { ws.send(JSON.stringify({ t: 'seat', i: si, p: car ? car.p || 0 : 0 })); return; }
        car.p = me.id; me.seat = si; ws.serializeAttachment(me);
        this.broadcast({ t: 'seat', i: si, p: me.id }, ws, room);
      } else if (car && car.p === me.id) {
        car.p = 0; me.seat = -1; ws.serializeAttachment(me);
        this.broadcast({ t: 'seat', i: si, p: 0 }, ws, room);
      }
    } else if (m.t === 'car') {
      // Shared drivable cars in the City room: whoever drives a car streams its position; parked cars stay where they were left.
      if (room !== 'city') return;
      const i = m.i | 0;
      const x = Number(m.x), z = Number(m.z), r = Number(m.r) || 0, d = m.d ? 1 : 0;
      if (i < 0 || i > 7 || !isFinite(x) || !isFinite(z) || Math.abs(x) > 60 || Math.abs(z) > 60) return;
      this.cars = this.cars || {};
      const cur = this.cars[i];
      if (cur && cur.d && cur.id !== me.id) { if (d) err('That car is already taken'); return; }
      this.carHome = this.carHome || {};
      if (!this.carHome[i]) this.carHome[i] = { x, z, r };
      const hadPass = cur && cur.p ? cur.p : 0;
      this.cars[i] = { x, z, r, d, id: d ? me.id : 0, p: d ? hadPass : 0 };
      if (!d && hadPass) this.broadcast({ t: 'seat', i, p: 0 }, ws, room);
      me.car = d ? i : -1;
      ws.serializeAttachment(me);
      this.broadcast({ t: 'car', i, x: +x.toFixed(2), z: +z.toFixed(2), r: +r.toFixed(2), d, id: d ? me.id : 0 }, ws, room);
    } else if (m.t === 'c') {
      if (room === 'lobby') return; // chat is private: only inside a couple world
      const text = String(m.text || '').replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, 140);
      const now = Date.now();
      if (!text || now - (me.lastChat || 0) < 700) return;
      me.lastChat = now;
      ws.serializeAttachment(me);
      this.broadcast({ t: 'c', id: me.id, name: me.name, text, ts: now }, null, room);
      await this.ctx.storage.put('m:' + room + ':' + pad(now) + ':' + me.id, { id: me.id, name: me.name, text, ts: now });
    } else if (m.t === 'e') {
      if (!['ask', 'yes', 'no'].includes(m.k) || !['hug', 'kiss'].includes(m.a)) return;
      const to = String(m.to || '');
      if (m.a === 'kiss') {
        const target = this.socketsOf(to).map((s) => s.deserializeAttachment()).find((x) => x && x.rm === room);
        if (target && target.g === 'boy' && me.g === 'boy') return err('Kiss is not available between two boys');
      }
      for (const s of this.socketsOf(to)) {
        if (s.deserializeAttachment()?.rm !== room) continue;
        try { s.send(JSON.stringify({ t: 'e', k: m.k, a: m.a, from: me.id, name: me.name })); } catch (e) {}
      }
    } else if (m.t === 'who') {
      const friends = (await this.ctx.storage.get('friends:' + me.id)) || [];
      const online = this.ctx.getWebSockets().filter((s) => s.readyState === 1 && s.deserializeAttachment()?.rm === 'lobby' && s.deserializeAttachment()?.id !== me.id);
      const list = online.map((s) => s.deserializeAttachment()).filter((a) => friends.includes(a.id)).map((a) => ({ id: a.id, name: a.name, rn: 'online' }));
      ws.send(JSON.stringify({ t: 'who', list }));
    } else if (m.t === 'invite') {
      const to = String(m.to || '').toLowerCase();
      const friends = (await this.ctx.storage.get('friends:' + me.id)) || [];
      if (!friends.includes(to)) return err('Add this player as a friend first');
      const targets = this.socketsOf(to).filter((s) => s.deserializeAttachment()?.rm === 'lobby');
      if (!targets.length) return err('Your friend is not in the home lobby');
      let roomName = 'home:' + me.id;
      const wanted = String(m.room || '');
      if (/^w:[a-z0-9]{8}$/.test(wanted)) {
        const w = await this.ctx.storage.get(wanted);
        if (w && w.owner === me.id) roomName = wanted;
      }
      await this.ctx.storage.put('a:' + roomName + ':' + to, Date.now() + 3600000);
      for (const target of targets) { try { target.send(JSON.stringify({ t: 'inv', from: me.id, name: me.name, room: roomName })); } catch (e) {} }
    }
  }

  webSocketClose(ws) {
    const me = ws.deserializeAttachment();
    try { ws.close(); } catch (e) {}
    if (!me || me.rm === 'lobby') return;
    const stillHere = this.ctx.getWebSockets().some((s) => s !== ws && s.deserializeAttachment()?.id === me.id && s.deserializeAttachment()?.rm === me.rm);
    if (!stillHere) {
      const pc = this.cars && me.seat >= 0 ? this.cars[me.seat] : null;
      if (pc && pc.p === me.id) { pc.p = 0; this.broadcast({ t: 'seat', i: me.seat, p: 0 }, ws, me.rm); }
      const c = this.cars && me.car >= 0 ? this.cars[me.car] : null;
      if (c && c.d && c.id === me.id) {
        c.d = 0; c.id = 0;
        if (c.p) { c.p = 0; this.broadcast({ t: 'seat', i: me.car, p: 0 }, ws, me.rm); }
        const home = this.carHome && this.carHome[me.car];
        let reset = 0;
        if (home && Math.hypot(home.x - c.x, home.z - c.z) > 30) { c.x = home.x; c.z = home.z; c.r = home.r; reset = 1; }
        this.broadcast({ t: 'car', i: me.car, x: +c.x.toFixed(2), z: +c.z.toFixed(2), r: +c.r.toFixed(2), d: 0, id: 0, reset }, ws, me.rm);
      }
      this.broadcast({ t: 'leave', id: me.id }, ws, me.rm);
      if (me.rm.startsWith('bk:')) this.gameEnd(me.rm, 'left');
    }
  }

  webSocketError(ws) {
    this.webSocketClose(ws);
  }
}
