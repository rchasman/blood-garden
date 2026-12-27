# Living World — Frozen ABI Contract (All 6 Opus 5.6 Systems)

## 1. Per-Cell Buffers in `blood_engine.wasm` (`SLOTS = 524,288`)
All buffers are caller-allocated via `blood_alloc` (zero `std.Unsafe`, zero WASM imports):
- `garden`: `[u8]` (`524,288 * 16` B = 8 MiB) — 16-byte genome records `[elev, moist, soil, light, genus, t0..t9, gen]`.
- `overrides`: `[u8]` (`524,288 * 4` B = 2 MiB) — `255` = natural, else `[elev, moist, soil, light]`.
- `fire_buf`: `[u8]` (`524,288 * 5` B = 2.5 MiB) — `[heat, ash, steam, fuel, stage]`.
- **`ground_field`: `[u8]` (`524,288 * 4` B = 2 MiB)** — GPU-uploadable (`u32` packed per slot!):
  - Byte 0: `canopy_light` (`0..7`, derived from neighbouring tall plant stature `g[14]`)
  - Byte 1: `nutrients` (`0..255`, default `128`; death/ash/trapped insects add, growth/floods subtract)
  - Byte 2: `flow_vx` (`u8`, `128 + clamp(round(vx * 64), -127, 127)` — `128` = still)
  - Byte 3: `flow_vy` (`u8`, `128 + clamp(round(vy * 64), -127, 127)` — `128` = still)
- **`pollen_buf`: `[u32]` (`524,288 * 2` = 4 MiB, 2 `u32`s per slot)** — stored intra-genus pollen parent delivered by a bee:
  - Word 0 (`lo`): `father_genus: u8 | (t0 << 8) | (t1 << 12) | (t2 << 16) | (t3 << 20) | (t4 << 24) | (t5 << 28)` (`0` = unpollinated)
  - Word 1 (`hi`): `t6 | (t7 << 4) | (t8 << 8) | (t9 << 12) | (dist_cells << 16)`
- **`parentage_buf`: `[u32]` (`524,288` × 4 B = 2 MiB)** — recorded lineage for `Inspect`:
  - Bits `0..7`: `mother_genus` (`16..127` token, `0` = model/initial)
  - Bits `8..15`: `father_genus` (`16..127` token, `0` = self/wind/none)
  - Bits `16..23`: `dispersal_cells` (`0..255`, distance in cells/metres traveled)
  - Bits `24..31`: `origin_kind` (`0 = initial/model, 1 = wind_seed, 2 = bee_cross, 3 = river_raft, 4 = immigrant`)
- **`fauna_buf`: `[f32]` (`4096 * 8` floats = 128 KiB)** — 4,096 persistent insects (8 floats per agent):
  - `[x, y, prev_x, prev_y, kind, state, pollen_slot_f, phase]`
  - `kind`: `0 = bee (golden), 1 = fly (dark marsh), 2 = moth (pale lantern)`
  - `state`: `0 = dead/respawning, 1 = flying, 2 = foraging, 3 = carrying_pollen, 4 = trapped_by_carnivore`
- **`seeds_buf`: `[f32]` (`4096 * 8` floats = 128 KiB)** — up to 4,096 airborne/floating seeds (8 floats per seed):
  - `[x, y, start_x, start_y, target_x, target_y, progress01, kind_color]`
  - `kind_color`: `0 = inactive, 1 = plumed_white (cotton-grass/birch), 2 = winged_ochre (pine/maple), 3 = river_petal (floating), 4 = heavy_seed`

## 2. New Exports in `engine-wasm/src/engine.blood`
- `eng_init_world(garden: [u8], mut ground_field: [u8], mut pollen_buf: [u32], mut parentage_buf: [u32], mut fauna_buf: [f32], mut seeds_buf: [f32], seed: u32)`:
  - Initializes `nutrients = 128`, computes initial `canopy_light` from `garden` stature, seeds 4,096 fauna agents across the transect, zeroes `pollen_buf`, `parentage_buf`, `seeds_buf`.
- `eng_eco_step(tick: u32, wind_x: f32, wind_y: f32, lantern_active: u32, lantern_x: f32, lantern_y: f32, generation: u32, weights: [f32], masks: [u16], overrides: [u8], mut ground_field: [u8], mut fire_buf: [u8], mut pollen_buf: [u32], mut parentage_buf: [u32], mut fauna_buf: [f32], mut seeds_buf: [f32], mut garden: [u8], mut patch_out: [u8], mut stats_out: [u32]) -> u32`:
  - Runs ONE fixed `0.1 s` (10 Hz) biological ecosystem tick:
    1. Steps all 4,096 fauna agents (bees forage by pollination syndrome + flower constancy & deposit `pollen_buf`; flies forage & get trapped by *Drosera* (67), *Nepenthes* (99), *Sarracenia* (100), *Dionaea* (101) adding nutrients; moths circle `(lantern_x, lantern_y)` when `lantern_active != 0` without mutating heredity).
    2. Background natural mortality (~20 mature plants per 0.1s tick = 200/s) marks random old plants for wilting, adds nutrients to `ground_field`, and opens niches.
    3. Advances flying/floating seeds in `seeds_buf`; when a seed lands (`progress01 >= 1.0`), decodes the child using Blood's `Decoder` narrowed to inherited mother/father alleles (or ~5% model immigrant), writes `parentage_buf[slot]`, updates `garden`, and appends `(slot, genome16)` to `patch_out` (`BGPT` format!).
    4. For open cells (cooling ash `stage == 2`, fresh riverbanks, or natural mortality gaps), backward-samples ~8 upwind or upstream river cells to pick a living mother and launches a visible seed in `seeds_buf`!
    5. Periodically refreshes dirty `canopy_light` & `nutrients` in `ground_field`.
  - Writes `[patch_count, active_seeds, active_bees, trapped_flies, tokens_decoded]` into `stats_out[0..5]`.
  - Returns exact `BGPT` byte length in `patch_out`!
- `eng_sound_metrics(garden: [u8], ground_field: [u8], fire_buf: [u8], fauna_buf: [f32], cam_x: f32, cam_y: f32, view_w: f32, view_h: f32, wind: f32, mut out8: [f32])`:
  - Computes 8 normalized `[0..1]` viewport aggregates: `[meanStature, windEnergy, fireHeat, waterSpeed, beeDensity, flyDensity, bloomDensity, meanElev]`.
- Fixed-tick `eng_fire_step` fix: uses deterministic fixed `dt = 0.05` (no `round(dt * 40)` frame-rate dependence!), plus `eng_spring` writes `(flow_vx, flow_vy)` directly into `ground_field`!

## 3. New Exports in `wasm/src/client.blood` (`blood_client.wasm`)
- `bg_format_specimen_lineage(genome16: [u8], parentage: u32, ground_packed: u32, epoch: u32, mut html_out: [u8]) -> u32`:
  - Formats the specimen plate card INCLUDING a crisp **Lineage & Soil** section: Mother genus, Pollen parent (if bee-crossed), Origin & distance traveled (`Wind-borne · 14 m`, `Bee-pollinated · 6 m`, `River-borne · 28 m`, `Pioneer`), plus Canopy Light (`0..7`) and Soil Fertility (`0..100%`).
- Deterministic Replay Log (`wasm/src/replay.blood`):
  - `bg_replay_encode(seed: u32, events_bytes: [u8], event_count: u32, mut b64_out: [u8]) -> u32`
  - `bg_replay_decode(b64_in: [u8], mut seed_out: [u32], mut events_out: [u8]) -> u32` (returns `event_count`, or `0xFFFFFFFF` on invalid input!)
  - Compact 6-byte event format: `[u16 tick_delta, u8 kind (1=fireball, 2=spring, 3=breed, 4=climate, 5=mode), u8 param, u16 packed_xy (x_10bit | (y_6bit_or_separate))]` -> actually **8 bytes/event** (`u16 tick_delta, u8 kind, u8 param, u16 x, u16 y`) fits 50 events in **400 bytes -> ~540 base64url chars** with full 1024×512 coordinate precision!

## 4. Procedural Soundscape API (`web/sound.js` + `web/sound_worklet.js`)
- `createSoundscape()` -> `{ unlock(), update(metrics8), setMuted(bool), isMuted(), destroy() }`
- Zero external audio files, zero loops; starts silently until first user gesture (`unlock()`), `M` toggles mute, pauses automatically when `document.hidden || !focused`!
