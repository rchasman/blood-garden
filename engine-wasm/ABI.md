# Blood engine WASM ABI

Instantiate `web/blood_engine.wasm` without imports. Use one instance per worker.
Call `__wasm_call_ctors()` once, then allocate each disjoint buffer with
`blood_alloc(bytes, 16) >>> 0`. Zero indicates failure. Free it with
`blood_free(ptr, bytes)`. Refresh typed views after calls that can grow memory.
Every slice expands to two i32 arguments: byte address and **element count**.
Pass finite f32 values and unsigned i32 scalars. Read u32 results with `>>> 0`.
A short buffer or an invalid record can trap. No mutable engine state survives a call
outside the caller's buffers.

## Buffers

| Name | Elements | Bytes | Contents |
| --- | ---: | ---: | --- |
| out | 7 u32 | 28 | vocabulary, genera, weights, masks, slots, default documents, default steps: 129, 112, 7456, 1120, 524288, 44000, 32000 |
| weights, adam_m, adam_v | 7456 f32 each | 29824 each | model and Adam moments |
| masks | 1120 u16 | 2240 | genus index × 10 + trait index, bit per allowed value |
| corpus, corpus_out | 15 × num_docs u8 | 15 × num_docs | raw habitat (4), genus token (16 through 127), traits (10) |
| focus_out | 16 u8 | 16 | UTF-8 genus, no terminator; return value is byte count |
| overrides | 2097152 u8 | 2097152 | elevation, moisture, soil, light per slot; 255 means absent |
| fire_buf | 2621440 u8 | 2621440 | heat, ash, steam, fuel, stage per slot; initially zero |
| garden | 8388608 u8 | 8388608 | 1024 × 512 row-major records: 15 tokens and generation (0 means bare) |
| out_garden | 16 × count u8 | 16 × count | local chunk, starting at byte zero |
| packet_out (spring) | 560016 u8 | 560016 | 16 + 28000 × 20 maximum |
| packet_out (fire) | 129296 u8 | 129296 | 16 + 16000 × 8 + 64 × 20 maximum |
| tokens_out | 1 u32 | 4 | 15 per pioneer |

## Exports

```blood
eng_constants(mut out: [u32])

eng_init_masks(mut masks: [u16])

eng_init_weights(seed: u32, mut weights: [f32], mut adam_m: [f32], mut adam_v: [f32])

eng_gen_corpus(seed: u32, num_docs: u32, mode: u32, mut corpus_out: [u8]) -> u32

eng_breed_corpus(garden: [u8], cx: f32, cy: f32, radius: f32, seed: u32, num_docs: u32,
                        mut corpus_out: [u8], mut focus_out: [u8]) -> u32

eng_train_steps(corpus: [u8], num_docs: u32, start_step: u32, num_steps: u32, total_steps: u32,
                       mut weights: [f32], mut adam_m: [f32], mut adam_v: [f32]) -> f32

eng_decode_chunk(weights: [f32], masks: [u16], overrides: [u8], start_slot: u32, count: u32,
                        climate_c: f32, canopy: u32, generation: u32, drift_seed: u32, enforce_masks: u32,
                        bare_if_illegal: u32, mut out_garden: [u8]) -> u32

eng_unmasked_legality(weights: [f32], masks: [u16], samples: u32, seed: u32) -> f32

eng_clear_sim(mut overrides: [u8], mut fire_buf: [u8])

eng_spring(cx: f32, cy: f32, climate_c: f32, canopy: u32, generation: u32,
                  weights: [f32], masks: [u16], mut overrides: [u8], mut fire_buf: [u8],
                  mut garden: [u8], mut packet_out: [u8]) -> u32

eng_fire_ignite(cx: f32, cy: f32, radius: f32, mut fire_buf: [u8], mut garden: [u8], mut packet_out: [u8]) -> u32

eng_fire_step(dt: f32, wind_x: f32, wind_y: f32, generation: u32, weights: [f32], masks: [u16],
                     overrides: [u8], mut fire_buf: [u8], mut garden: [u8], mut packet_out: [u8], mut tokens_out: [u32]) -> u32
```

Call `eng_clear_sim` before the first decode. `eng_init_weights` resets both
moments. Corpus modes: 0 balanced, 1 pollinator loss, 2 alpine radiation,
3 wetland surge, 4 meadow fire. `eng_gen_corpus` returns the document count.
Breeding replaces 70% of balanced rows with brushed descendants if any survive.

`eng_train_steps` consumes two rows per Adam update, starting at row
`2 * start_step % num_docs`. The cosine schedule stops at `total_steps`.
Loss excludes the four habitat targets. Its exponential mean starts with the
first pair in each call (smoothing factor 1/128); an empty batch returns zero.
Keep all three float buffers between calls.

Decode with `start_slot + count <= 524288`, generation 1 through 255, and
0/1 flags. Copy the local result to byte `16 * start_slot` in the full garden.
The return value counts visible records. `eng_unmasked_legality` returns a
percentage for the unmodified transect (zero for zero samples).

## Simulation

Use grid coordinates and radii in slots. Moisture 7 in an override identifies a
channel. The flat ABI has no separate depth map. Spring and chunk decode use the
same slot hash for open water across that channel. Spring draws use generation
as the seed in place of native cumulative token telemetry.

Fire stages: 0 inactive, 1 burning, 2 cooling, 3 regrown, 4 steam. Each call
rebuilds active slots in grid order and seeds spread from their current state.
For the native 40 Hz cooling rate, accumulate fractional ticks in the caller and
pass whole multiples of 0.025 seconds. `dt` rounds to the nearest tick after
clamping to 0 through 0.5 seconds. Wind components clamp to ±8.

Spring and fire return packet lengths in bytes. All words are little-endian u32.

- `BGPT`: four ASCII bytes, record count, decoded token count, 1. Each record
  contains the slot word and 16 garden bytes.
- `BGFR`: four ASCII bytes, cell count, pioneer count, remaining active count.
  Each cell contains the slot word and four bytes: heat, ash, steam, flags
  (bit 0 clears the plant). Pioneer records follow in the `BGPT` record format.
