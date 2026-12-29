# Option A — Pure-Blood Syscall ABI (Zero App Logic in JS)

## 1. New Exports in `wasm/src/client.blood` (`web/blood_client.wasm`, zero imports, zero `std.Unsafe`)

### GPU Command Encoder & Buffer Table (`wasm/src/gpu_plan.blood`)
- **`bg_gpu_plan_frame(state: [u8], frame: [u8], mut cmd_out: [u32]) -> u32`**
  - Emits packed `4 * u32` GPU commands (`cmd_out` capacity >= 64 u32s = 16 commands), returning exact command count:
    - `1`: `CLEAR_JOBS` (`[1, 0, 28, 0]`)
    - `2`: `CLEAR_VIS` (`[2, 0, 0, 0]`)
    - `3`: `DISPATCH_CULL` (`[3, 8192, 1, 1]`)
    - `4`: `DISPATCH_PREPARE` (`[4, 1, 1, 1]`)
    - `5`: `DISPATCH_INDIRECT_BAKE` (`[5, 0, 0, 0]`, offset 0)
    - `6`: `DISPATCH_INDIRECT_SPLAT_OVERVIEW` (`[6, 12, 0, 0]`, offset 12, when `rung == 0`)
    - `7`: `DISPATCH_INDIRECT_SPLAT_TILES` (`[7, 24, 0, 0]`, offset 24, when `rung > 0`)
    - `8`: `DISPATCH_RESOLVE` (`[8, 160, 90, 1]`)
    - `9`: `DISPATCH_FAUNA` (`[9, 64, 1, 1]`)
    - `10`: `DRAW_BLIT` (`[10, 3, 0, 0]`)
- **`bg_fill_default_ground(mut out: [u32])`** — fills `524,288` ground words with `0x80808007` (zero JS fill loop).

### Patch Bitmasking, Wave Table, Chunk Step, Sim Clock, Keys & Telemetry (`wasm/src/ui.blood`)
- **`bg_apply_patch_flags(slots: [u32], count: u32, mode: u32, mut fire_state: [u32], mut dirty_out: [u32]) -> u32`**
  - `mode == 0` (land patch / breed / eco): `fire_state[slot] = (fire_state[slot] & ~0x01000000) | 0x02000000`.
  - `mode == 1` (spring clear): `if fire_state[slot] != 0 { fire_state[slot] = 0; mark dirty }`.
  - Writes `[min_slot, max_slot]` into `dirty_out[0..2]` and returns `1` if any slot changed else `0`.
- **`bg_wave_params(step_id: u32, mut out2: [f32])`** — writes `[span, share]` (`0 -> [0.65, 1]`, `200 -> [2.2, 1]`, `20000 -> [3.4, 1]`, else `[1.5, 0.35]`).
- **`bg_chunk_step(offset: u32, total_bytes: u32, mut out2: [u32]) -> u32`** — writes `[chunk_bytes, next_offset]` (`chunk = min(262144, total - offset)`), returns `1` if `next_offset >= total_bytes` else `0`.
- **`bg_sim_clock(mut ui: [u8], now_ms: f32, reset: u32, mut out2: [u32]) -> u32`**
  - If `reset != 0`: zeroes `simDue`, `halfTick`, `ecoTick`, returns `0`.
  - Else if `now_ms < simDue`: returns `0`.
  - Advances `simDue = (if now_ms - simDue > 100.0 { now_ms } else { simDue }) + 50.0`, flips `halfTick` (`0 -> 1`, `1 -> 0` incrementing `ecoTick`), writes `[ecoTick, halfTick]` into `out2`, returns bitmask: bit 0 (`1`) = dispatch events (when `!halfTick` before flip), bit 1 (`2`) = fire step (always), bit 2 (`4`) = eco step (when `!halfTick` after flip).
- **`bg_key_command(code: u32, on_canvas: u32, plate_open: u32, field_open: u32, about_open: u32) -> u32`**
  - Input `code`: ASCII lowercase byte (`'1'..'4'=49..52`, `'r'=114`, `'h'=104`, `'0'=48`, `27`=Escape, `13`=Enter).
  - Returns action code: `0=none`, `1..4=select tool 0..3`, `5=grow`, `6=toggle expanded`, `7=close plate`, `8=close field`, `9=close about`, `10=clear expanded`, `11=reset view`, `12=center click`.
- **`bg_format_readings(tok_per_sec: f32, total_tokens: f64, alive: u32, step: u32, total_steps: u32, loss: f32, climate_c: f32, mut out: [u8]) -> u32`**
  - Writes 5 NUL-separated UTF-8 strings into `out`:
    `"{speed}\0{tokens}\0{alive}\0{step_line}\0{temp}"` (e.g. `"39.2M tok/s\078.6M tok\0524,288 alive\0step 2,000 / 20,000 · loss 1.42\0+2.0 °C"`). If `tok_per_sec <= 0.0`, field 0 is empty `""`.

## 2. New Exports in `engine-wasm/src/engine.blood` (`web/blood_engine.wasm`, zero imports, zero `std.Unsafe`)

### Bridge State & Route Parser (`engine-wasm/src/bridge.blood`, state buffer `br: [u8]` = 256 bytes)
- **`eng_bridge_init(mut br: [u8], worker_count: u32)`** — initializes bridge telemetry, default `seed = 42`, `STEPS = 20000`, `mode = 0`, `climate = 0.0`, and worker slice layout.
- **`eng_bridge_slice(br: [u8], worker_idx: u32, mut out2: [u32])`** — writes `[start_slot, count]` for decoder worker `worker_idx` partitioning `524,288` slots evenly.
- **`eng_bridge_route(mut br: [u8], url_utf8: [u8], mut ints_out: [u32], mut floats_out: [f32]) -> u32`**
  - Parses path + query string (`?a=b&c=d`) in pure Blood!
  - Returns route ID (`0=invalid, 1=status, 2=grow_start, 3=grow_step, 4=evolve, 5=burst, 6=eco_step, 7=lineage, 8=breed, 9=spring, 10=fire_ignite, 11=fire_step`), updating `br` state (`seed`, `mode`, `climate`, `step`, `generation`) and writing typed parameters into `ints_out[0..8]` and `floats_out[0..8]`:
    - `grow_start (2)`: `ints=[mode, seed, num_docs]`, `floats=[climate]`
    - `grow_step (3)`: `ints=[start_step, num_steps, total_steps, final_flag, generation]`
    - `evolve (4)`: `ints=[mode, retrain, seed, total_steps, generation]`, `floats=[climate]`
    - `burst (5)`: `ints=[generation, drift_seed]`
    - `eco_step (6)`: `ints=[tick, la, generation]`, `floats=[wx, wy, lx, ly]`
    - `lineage (7)`: `ints=[slot]`
    - `breed (8)`: `ints=[seed, generation]`, `floats=[cx, cy, radius]`
    - `spring (9)`: `ints=[generation]`, `floats=[cx, cy]`
    - `fire_ignite (10)`: `floats=[cx, cy, radius]`
    - `fire_step (11)`: `ints=[generation]`, `floats=[dt, windX, windY]`
- **`eng_bridge_record_decode(mut br: [u8], tokens: u32, decode_ms: f32, alive: u32, enforce_masks: u32, unmasked_pct: f32)`** — updates `totalTokens`, `decodeMs`, `tokPerSec`, `alive`, `epoch`, `masked`, `unmasked`.
- **`eng_bridge_record_train(mut br: [u8], loss: f32, train_ms: f32, step: u32)`** — updates `loss`, `trainMs`, `step`.
- **`eng_bridge_record_patch(mut br: [u8], tokens: u32, alive: u32)`** — updates `totalTokens += tokens`, `alive`.
- **`eng_bridge_after_fire(mut br: [u8], packet: [u8], pioneer_tokens: u32)`** — parses `BGFR` header & death flags (`bytes[23 + i*8] & 1`), updating `totalTokens` and `alive`.
- **`eng_bridge_headers(br: [u8], focus_utf8: [u8], mut out_utf8: [u8]) -> u32`** — formats all `X-*` HTTP headers as `"Key: Value\n..."` UTF-8 (including `X-Breed-Focus` if `focus_utf8` is non-empty!).
