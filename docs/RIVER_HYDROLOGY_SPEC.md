# Downhill River Hydrology & Riparian Flora — Frozen ABI Contract

Grounded in Claude Opus 5.6's architectural blueprint.

## 1. Unified Terrain Height (`flora.blood`)
Single source of truth called by `transect_habitat` (bit-identical output) and drainage:
- `terrain_fold(a: f32, b: f32) -> f32 = (0.016 * a + 0.031 * b).sin() + 0.4 * (0.083 * a - 0.053 * b).sin()`
- `terrain_metres(x: u64, y: u64) -> f32`: `2400.0 * t + t * (1.0 - t) * (245.0 * fold + 100.0 * relief)` where `t = x.to_f32() / 1023.0` and `relief = flora_noise(x, y, 16, 173)`.

## 2. Priority-Flood Drainage & Progressive River Fronts (`engine-wasm/` + `src/`)
Buffers owned by the worker / native server and filled by Blood:
- `drain: [u8]` (`PLANT_COUNT = 524,288` bytes): D8 parent direction (`0..7`), `8` = outlet (`x == 0`). Built once by `eng_river_init(mut drain)` using FIFO monotone bucket queue (24,576 buckets of `0.1 m`), edge routing wall `40 * (1 - smoothstep(0, 16, min(y, 511 - y)))`.
- `river: [f32]` (`16 + 8 * (16 + 3072 * 8)` = `196,752` floats): header (`next_serial`, `rot_cursor`, `active_count`, reserved) + 8 front slots, each with metadata (`active`, `serial`, `elapsed`, `count`, `wet_cursor`, `tree_cursor`, `herb_cursor`, `apex_idx`, ...) + up to `3,072` points `[x, y, r, arrival, vx, vy, energy, arm]`.
- `river_owner: [u16]` (`PLANT_COUNT = 524,288` u16s): owning river serial per wet cell (`0` = unowned).

WASM exports (`engine-wasm/package.blood`):
- `eng_river_init(mut drain: [u8])`
- `eng_river_clear(mut river: [f32], mut river_owner: [u16])`
- `eng_spring_flow(x: f32, y: f32, generation: u32, weights: [f32], masks: [u16], mut overrides: [u8], mut ground: [u8], mut fire: [u32], mut pollen: [u64], mut parentage: [u32], mut garden: [u8], drain: [u8], mut river: [f32], mut river_owner: [u16], mut patch_out: [u8], mut stats: [u32]) -> u32`
- `eng_river_step(dt: f32, generation: u32, weights: [f32], masks: [u16], mut overrides: [u8], mut ground: [u8], mut fire: [u32], mut pollen: [u64], mut parentage: [u32], mut garden: [u8], mut river: [f32], mut river_owner: [u16], mut patch_out: [u8], mut stats: [u32]) -> u32`
  - `stats` (`[u32; 4]`): `[records, decoded_tokens, active_fronts, wet_cells]`
- Delete dead `eng_spring`.

## 3. HTTP / Bridge Contract (`bridge.blood`, `engine_bridge.js`, `engine_worker.js`, `web/host.js`)
- Routes:
  - `POST /api/spring?x=<f32>&y=<f32>` -> plans river, wets spring head immediately, returns `BGPT` packet + `X-Rivers: <active_fronts>`, `X-Alive-Plants`, `X-Tok-Per-Sec`, `X-Total-Tokens`, `X-Ground-Dirty: 1` (plus optional binary ground transfer or `ground` refresh on next eco/river step — specifically: when `post('/api/spring...')` or `post('/api/river/step...')` runs, `engine_bridge.js` also exposes updated `ground` bytes or `X-Rivers` header!).
  - `POST /api/river/step?dt=0.05` -> advances active river fronts by fixed `dt = 0.05`, returns `BGPT` packet + `X-Rivers: <active_fronts>` (and triggers ground sync so GPU water ripples update immediately even during growth!).
  - Specifically, for immediate river ripples during growth AND after growth: `POST /api/ground` (or piggybacked on `/api/eco/step` AND a lightweight `/api/ground` or `response.ground` buffer on `post('/api/spring')` & `post('/api/river/step')`!):
    - **Cleanest zero-overhead contract:** `engine_bridge.js` returns `{ data, headers, ground }` on `/api/spring` and `/api/river/step` when `wet_cells > 0` (where `ground` is a `Uint8Array` copy of `groundField` if available, optional/undefined on native HTTP unless fetched via `/api/ground`!), OR even simpler and identical across WASM + native HTTP: add `POST /api/ground` returning raw `ground_field` (2 MiB) when `headers.get('X-Ground-Dirty') === '1'` — wait: 2 MiB copy at 20 Hz is 40 MB/s (tiny on Apple Silicon, < 0.2 ms), OR `engine_worker` sends `ground` only every 4th river step + final step (`active_fronts == 0`) + spring head! Let's make `/api/spring` and `/api/river/step` return `X-Rivers: <active_fronts>` and `X-Ground-Sync: 1` (set on spring head, every 4th step, and completion `active_fronts == 0`), and `POST /api/ground` returns the raw `ground_field` `Uint8Array` (2,097,152 bytes) in both WASM bridge and native `src/server.blood`!
- `X-Rivers` header: integer count of currently active river fronts (`0` when all finished).
- `eng_bridge_route` adds:
  - `ROUTE_RIVER_STEP = 12` (`/api/river/step`, parses `dt`)
  - `ROUTE_GROUND = 13` (`/api/ground`)
- `eng_bridge_headers` includes `X-Rivers` on spring and river-step responses (and `X-Ground-Sync: 1` when ground should be synced to GPU).

## 4. Flora & Water Rules
- **Fast water vs calm water:** `overrides` light byte stores `L = 3` for fast/upland water (`!(z < 900 && energy < 0.35)`), `L = 6` for calm lowland water (`z < 900 && energy < 0.35`).
- `open_water(h, x, y)`: returns `true` (clear rushing water, zero lilies!) whenever `h[0] > 2 || h[3] < 4`; in calm lowland water (`h[0] <= 2 && h[3] >= 4`), `cover = if h[1] == 6 { 55 } else { 9 }` (note: gate emergent M6 cover on overridden cells so existing natural coastal lagoon tests remain consistent, OR update tests cleanly).
- **Elevation-zoned `wet_pool(species, h)` guilds:**
  - `elev >= 5`: `[21, 68, 78, 7, 76, 64, 65, 74, 63, 71]` (fallback `[68, 76]`)
  - `elev 2..4`: `[30, 63, 60, 61, 21, 7, 3, 9]` (fallback `[30, 63]`) + riverside *Alnus* (`55`) on M4/M5 banks waiving only `grove_mask` (keeping `d² > 4` crown spacing and `dry_rooting` 8-neighbour check!)
  - `elev <= 1`: `[73, 74, 45, 30, 63, 47]` (fallback `[73, 30, 63]`)
- `dry_rooting(slot)`: requires no water in all **8** D8 neighbours.

## 5. WGSL Water & Elevation Cue (`web/`)
- `resolve_dither.wgsl`: strictly <= 8 storage buffers. Replace `litGround` flow ripple with Opus 5.6's two-phase non-shearing `flowNoise(w, g.flow)` + `rapid = smoothstep(1.05, 1.65, speed)` whitewater foam (`24u`).
- Bottom-edge archival elevation cue (`#elevation-scale` in `web/index.html` + `styles.css` + `host.js`): 1px hairline along the bottom margin with left/right dynamic elevation labels (`0 m · COAST` to `2,400 m · ALPINE` at 1× overview, updating to `≈ N m` when zoomed/panned, `pointer-events: none`, hidden in `.expanded`).
