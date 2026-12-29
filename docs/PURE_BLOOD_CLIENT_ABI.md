# Pure Blood Client ABI — Moving All Remaining Host Logic to `wasm/`

All new exports in `wasm/src/client.blood` (zero `std.Unsafe`, zero WASM imports, `state` remains `512` bytes, `frame` remains `304` bytes; add a separate `ui_state` buffer `bg_ui_state_size() -> u32`, e.g. `4096` bytes, allocated once via `blood_alloc`!):

1. **`bg_ui_state_size() -> u32`** — returns exact byte size of `ui_state` (`4096`).
2. **`bg_ui_init(mut ui: [u8])`** — zeroes touch table, telemetry ring buffers, action queue, and fireball flight queue.
3. **Multi-touch Pinch-to-Zoom (`wasm/src/ui.blood` calling `camera.blood`):**
   - `bg_touch_down(mut state: [u8], mut ui: [u8], id: i32, x: f32, y: f32) -> u32` — returns bitmask: bit 0 = `close_plate` (`1` if pinch began).
   - `bg_touch_move(mut state: [u8], mut ui: [u8], id: i32, x: f32, y: f32) -> u32` — returns bitmask: bit 0 = `dragging` (panning), bit 1 = `close_plate` (pinch zoomed).
   - `bg_touch_up(mut state: [u8], mut ui: [u8], id: i32, x: f32, y: f32, mut hit_out: [f32]) -> u32` — returns `0..4` (same tool action code as `bg_pointer_up`! Returns `0` during/after a pinch so lifting fingers never misfires a tool!).
   - `bg_touch_cancel(mut state: [u8], mut ui: [u8], id: i32)` — cleanly removes touch & cancels drag if empty.
4. **5×5 GPU Visibility Pick (`wasm/src/ui.blood`):**
   - `bg_pick_nearest(patch: [u32], w: u32, h: u32, x0: u32, y0: u32, u: u32, v: u32) -> u32` — returns nearest non-zero visibility key (`0` if empty).
5. **Telemetry, Oscilloscope SVG, Loss Sparkline SVG & Token Tape (`wasm/src/ui.blood`):**
   - `bg_record_rate(mut ui: [u8], rate: f32, mut points_out: [u8]) -> u32` — pushes `rate` into 24-sample ring buffer and writes SVG polyline `points` UTF-8 string into `points_out`, returning byte length.
   - `bg_record_loss(mut ui: [u8], loss: f32, reset: u32, mut points_out: [u8]) -> u32` — resets if `reset != 0`, pushes `loss`, writes `100x24` SVG sparkline `points` UTF-8 string into `points_out`, returning byte length.
   - `bg_sample_tape(genomes: [u8], mut ui: [u8], mut line_out: [u8]) -> u32` — scans up to 24 evenly spaced living genomes from `genomes` (using `ui`'s deterministic rolling cursor), picks a living specimen, and formats `"{15-char genome} · {Species}"` UTF-8 into `line_out`, returning byte length (`0` if none alive).
6. **Training Schedule & Simulation Queues (`wasm/src/ui.blood`):**
   - `bg_grow_step(index: u32) -> u32` — returns step count `[0, 200, 500, 1000, 2000, 4000, 7000, 11000, 15000, 20000]` for `0..10`, or `0xFFFFFFFF` if `index >= 10`.
   - `bg_queue_action(mut ui: [u8], kind: u32, param: u32, x: f32, y: f32)` — clamps `(x, y)` to `[0..1023, 0..511]` and appends to action ring queue.
   - `bg_pop_action(mut ui: [u8], mut out4: [u32]) -> u32` — pops oldest action `[kind, param, x, y]` into `out4`, returns `1` if popped else `0`.
   - `bg_queue_flight(mut ui: [u8], impact_tick: u32, radius: u32, x: u32, y: u32)` — appends fireball flight impact.
   - `bg_pop_flight(mut ui: [u8], current_tick: u32, mut out3: [u32]) -> u32` — pops oldest flight with `impact_tick <= current_tick` into `[x, y, radius]`, returns `1` if popped else `0`.
   - `bg_clear_queues(mut ui: [u8])` — clears action & flight queues (called on `Grow`).
