# Builds map-nav.json (walk grid) from the map GLB. Steps used last time:
# 1) node dump.mjs  -> map.json (positions/indices/colors per material)
# 2) rasterize top-down heightmap hm.npy + label map lab.npy (500x440 over x[-12.5,12.5], z[-11,11])
# 3) coarse 2x2 -> 250x220 cells (0.1 map units). walkable = empty cell (ground .17) OR non-water top <= 0.45
# 4) spawn = cell with clearance >=5 nearest (-3.5, 0). hgt byte = round((h+1)*40). Output flags+hgt as base64.
# World transform in game: world = map * 4.2, group y = -0.19*4.2 (stone floor = world y 0), ground plane y = (0.17-0.19)*4.2
