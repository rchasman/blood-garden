# Multi-Trophic Food Web — Frozen ABI Contract

## 1. Fauna & Bird Layouts (`SLOTS = 524,288`)
- `fauna_buf`: `[f32]` (`4096 * 8` floats = 128 KiB, unchanged size!)
  - Split of `AGENTS = 4096`:
    - `0..2300` (2,300): Bees (`kind = 0`)
    - `2300..3400` (1,100): Flies (`kind = 1`)
    - `3400..3904` (504): Moths (`kind = 2`)
    - `3904..4096` (192): **Frogs (`kind = 3`)**
  - Agent fields: `[x, y, prev_x, prev_y, kind, state, extra, phase]`
    - `state = 0` is dormant/dead (`phase` counts down `40..120` ticks before re-emergence at a flower for bees or wet cell for flies; frogs go dormant if burned and emerge at reservoir-sampled wet/flowing banks!).
- **`birds_buf`: `[f32]` (`228 * 12` floats = 10,944 bytes)**
  - Split of `BIRDS = 228`:
    - `0..160` (160): **Songbirds** (`guild = 0`, 5 boid flocks of 32)
    - `160..224` (64): **Swallows** (`guild = 1`, 4 groups of 16 patrolling rivers & meadows)
    - `224..228` (4): **Kites** (`guild = 2`, top raptors soaring & circling wildfire edges)
  - 12 floats per bird (3 × `vec4f` in WGSL):
    - `v0`: `[x, y, prev_x, prev_y]`
    - `v1`: `[guild, state, altitude, energy]` (`state`: `0=dead, 1=cruise, 2=feed/hunt, 3=carry, 4=flee, 5=roost`; `altitude` in `0.5..3.5`)
    - `v2`: `[cargo_slot (-1=none), cargo_token, timer, goal_slot]`
- **`seeds_buf`: `[f32]` (`4096 * 8` floats = 128 KiB)**
  - Adds **`kind = 5` (bird-carried seed)**: `[mother_slot, mother_token, drop_x, drop_y, target_x, target_y, progress01, 5.0]`!
  - In `parentage_buf`: `origin = 5` -> `"Carried by bird"` (preserves `father_genus` if the mother flower was bee-pollinated!).

## 2. Updated `blood_engine.wasm` Exports (exact signatures!)
- `eng_init_world(garden: [u8], mut ground_field: [u8], mut pollen_buf: [u32], mut parentage_buf: [u32], mut fauna_buf: [f32], mut seeds_buf: [f32], mut birds_buf: [f32], seed: u32)`
- `eng_eco_step(tick: u32, wind_x: f32, wind_y: f32, lantern_active: u32, lantern_x: f32, lantern_y: f32, generation: u32, weights: [f32], masks: [u16], overrides: [u8], mut ground_field: [u8], mut fire_buf: [u8], mut pollen_buf: [u32], mut parentage_buf: [u32], mut fauna_buf: [f32], mut seeds_buf: [f32], mut birds_buf: [f32], mut garden: [u8], mut patch_out: [u8], mut stats_out: [u32]) -> u32`
  - `stats_out` (`[u32]`, length >= 6): `[patch_count, active_seeds, active_bees, trapped_flies, tokens_decoded, active_birds]`
- `eng_sound_metrics(garden: [u8], ground_field: [u8], fire_buf: [u8], fauna_buf: [f32], birds_buf: [f32], cam_x: f32, cam_y: f32, view_w: f32, view_h: f32, wind: f32, mut out11: [f32])`
  - Writes **11** `[0..1]` floats:
    - `[0..7]`: `[meanStature, windEnergy, fireHeat, waterSpeed, beeDensity, flyDensity, bloomDensity, meanElev]`
    - `[8]`: `songbirdDensity` (`visibleSongbirds * 750 / area`)
    - `[9]`: `frogDensity` (`visibleFrogs * 1500 / area`)
    - `[10]`: `alarmFraction` (`fleeingSongbirds / max(1, visibleSongbirds)`)

## 3. Exact 32-Ink Palette Indices for Fauna & Birds
- Shadow ink: `6` (`#040404`)
- Songbird: body `12` (`#FFFDF0`), breast `13` (`#FFE47A`), tip `5` (`#6A6B5D`)
- Swallow: body `24` (`#B9C6FF`), throat `12` (`#FFFDF0`), tip `25` (`#7987E4`)
- Kite: body `14` (`#E9AB2E`), wingtip `15` (`#B5701A`), leading edge `12` (`#FFFDF0`)
- Frog: body `9` (`#81AD58`), highlight `8` (`#C1E696`), eye `13` (`#FFE47A`)
- Bird seed (`kind = 5`): `15` (`#B5701A` russet berry/seed)
