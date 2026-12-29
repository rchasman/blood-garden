# Living World ABI

## 1. Per-Cell Buffers in `blood_engine.wasm` (`SLOTS = 524,288`)
All buffers are caller-allocated via `blood_alloc` (zero `std.Unsafe`, zero WASM imports):
- `garden`: `[u8]` (`524,288 * 16` B = 8 MiB): 16-byte genome records `[elev, moist, soil, light, genus, t0..t9, gen]`.
- `overrides`: `[u8]` (`524,288 * 4` B = 2 MiB): `255` = natural, else `[elev, moist, soil, light]`.
- `fire_buf`: `[u8]` (`524,288 * 5` B = 2.5 MiB): `[heat, ash, steam, fuel, stage]`.
- **`ground_field`: `[u8]` (`524,288 * 4` B = 2 MiB)**: GPU-uploadable (`u32` packed per slot!):
  - Byte 0: `canopy_light` (`0..7`, Beer-Lambert attenuation from nearby trees and shrubs)
  - Byte 1: `nutrients` (`0..255`, default `128`; death/ash/trapped insects add, growth/floods subtract)
  - Byte 2: `flow_vx` (`u8`, `128 + clamp(round(vx * 64), -127, 127)`: `128` = still)
  - Byte 3: `flow_vy` (`u8`, `128 + clamp(round(vy * 64), -127, 127)`: `128` = still)
- **`pollen_buf`: `[u32]` (`524,288 * 2` = 4 MiB, 2 `u32`s per slot)**: stored intra-genus pollen parent delivered by a bee:
  - Word 0 (`lo`): `father_genus: u8 | (t0 << 8) | (t1 << 12) | (t2 << 16) | (t3 << 20) | (t4 << 24) | (t5 << 28)` (`0` = unpollinated)
  - Word 1 (`hi`): `t6 | (t7 << 4) | (t8 << 8) | (t9 << 12) | (dist_cells << 16)`
- **`parentage_buf`: `[u32]` (`524,288` × 4 B = 2 MiB)**: recorded lineage for `Inspect`:
  - Bits `0..7`: `mother_genus` (`16..127` token, `0` = model/initial)
  - Bits `8..15`: `father_genus` (`16..127` token, `0` = self/wind/none)
  - Bits `16..23`: `dispersal_cells` (`0..255`, distance in cells/metres traveled)
  - Bits `24..31`: `origin_kind` (`0 = initial/model, 1 = wind_seed, 2 = bee_cross, 3 = river_raft, 4 = immigrant`)
- **`fauna_buf`: `[f32]` (`4096 * 8` floats = 128 KiB)**: 4,096 persistent fauna agents (8 floats per agent):
  - `[x, y, prev_x, prev_y, kind, state, pollen_slot_f, phase]`
  - `kind`: `0 = bee` (2,300), `1 = fly` (1,100), `2 = moth` (504), `3 = frog` (192)
  - `state`: `0 = dormant, 1 = active, 2 = foraging, 3 = carrying_pollen`
- **`seeds_buf`: `[f32]` (`4096 * 8` floats = 128 KiB)**: up to 4,096 airborne/floating seeds (8 floats per seed):
  - `[x, y, start_x, start_y, target_x, target_y, progress01, kind_color]`
  - `kind_color`: `0 = inactive, 1 = plumed_white (cotton-grass/birch), 2 = winged_ochre (pine/maple), 3 = river_petal (floating), 4 = heavy_seed`

## 2. Engine exports
- `eng_init_world(garden: [u8], mut ground_field: [u8], mut pollen_buf: [u32], mut parentage_buf: [u32], mut fauna_buf: [f32], mut seeds_buf: [f32], seed: u32)`:
  - Initializes `nutrients = 128`, computes initial `canopy_light` from the canopy, seeds 4,096 fauna agents across the transect, clears pollen and parentage, and queues seeds for stressed plants.
- `eng_eco_step(tick: u32, wind_x: f32, wind_y: f32, lantern_active: u32, lantern_x: f32, lantern_y: f32, generation: u32, weights: [f32], masks: [u16], overrides: [u8], mut ground_field: [u8], mut fire_buf: [u8], mut pollen_buf: [u32], mut parentage_buf: [u32], mut fauna_buf: [f32], mut seeds_buf: [f32], mut garden: [u8], mut patch_out: [u8], mut stats_out: [u32]) -> u32`:
  - Runs ONE fixed `0.1 s` (10 Hz) biological ecosystem tick:
    1. Steps all 4,096 fauna agents (bees forage by pollination syndrome + flower constancy & deposit `pollen_buf`; flies forage & get trapped by *Drosera* (67), *Nepenthes* (99), *Sarracenia* (100), *Dionaea* (101) adding nutrients; moths circle `(lantern_x, lantern_y)` when `lantern_active != 0` without mutating heredity). Frogs hunt flies within three cells and return to flowing water after dormancy.
    2. Turnover depends on life form. Crowded trees can die through self-thinning. Changing light can trigger understory succession.
    3. Advances flying/floating seeds in `seeds_buf`; when a seed lands (`progress01 >= 1.0`), decodes the child using Blood's `Decoder` narrowed to inherited mother/father alleles (or ~5% model immigrant), writes `parentage_buf[slot]`, updates `garden`, and appends `(slot, genome16)` to `patch_out` (`BGPT` format!).
    4. For open cells (cooling ash `stage == 2`, fresh riverbanks, or natural mortality gaps), backward-samples ~8 upwind or upstream river cells to pick a living mother and launches a visible seed in `seeds_buf`!
    5. Periodically refreshes dirty `canopy_light` & `nutrients` in `ground_field`.
  - Writes `[patch_count, active_seeds, active_bees, trapped_flies, tokens_decoded]` into `stats_out[0..5]`.
  - Returns exact `BGPT` byte length in `patch_out`!
- Fixed-tick `eng_fire_step` fix: uses deterministic fixed `dt = 0.05` (no `round(dt * 40)` frame-rate dependence!), plus `eng_spring_flow` writes `(flow_vx, flow_vy)` directly into `ground_field`!

## 3. Client exports (`blood_client.wasm`)
- `bg_format_specimen_lineage(genome16: [u8], parentage: u32, ground_packed: u32, epoch: u32, mut html_out: [u8]) -> u32`:
  - Formats the specimen plate card INCLUDING a crisp **Lineage & Soil** section: Mother genus, Pollen parent (if bee-crossed), Origin & distance traveled (`Wind-borne · 14 m`, `Bee-pollinated · 6 m`, `River-borne · 28 m`, `Pioneer`), plus Canopy Light (`0..7`) and Soil Fertility (`0..100%`).

## 4. Native HTTP responses

The initial epoch is zero. Start growth or evolve before sending other simulation requests.

- `GET` or `POST /api/status`: JSON status and training headers.
- `POST /api/grow/start`, `/api/grow/step`, `/api/evolve` and `/api/burst`: the complete 8 MiB garden.
- `POST /api/spring` and `/api/breed`: binary `BGPT`. Breed includes `X-Breed-Focus` for the dominant harvested genus.
- `POST /api/eco/step?tick=0&wx=1&wy=0&la=0&lx=0&ly=0`: JSON numeric arrays `patch` (`BGPT` bytes), `fauna`, `seeds` and `stats` (the five values above). `ground` contains the ground bytes on the first tick after a full decode, spring or breed, and every tenth tick.
- `POST /api/lineage?slot=0`: JSON with two unsigned 32-bit integers, `parentage` and `ground`. The low byte of `ground` is canopy light.
- `POST /api/fire/ignite` and `/api/fire/step`: binary `BGFR`. Each step advances 0.05 seconds.

`BGPT` starts with four little-endian 32-bit words: magic `0x54504742`, record count, decoded tokens (15 per record) and version `1`. Each record contains a little-endian 32-bit slot and a 16-byte genome.

`BGFR` starts with magic `0x52464742`, cell count, pioneer count and remaining active count in the same word format. Each cell contains a 32-bit slot and four bytes: heat, ash, steam and flags (bit 0 marks death). Pioneer records follow in the `BGPT` record format.
