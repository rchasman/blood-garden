# Blood engine WASM ABI

Instantiate `web/blood_engine.wasm` without imports. Use one instance per worker.
Call `__wasm_call_ctors()` once, then allocate each disjoint buffer with
`blood_alloc(bytes, 16) >>> 0`. Zero indicates failure. Free it with
`blood_free(ptr, bytes)`. Refresh typed views after calls that can grow memory.
Every slice expands to two i32 arguments: byte address and **element count**.
Pass finite f32 values and unsigned i32 scalars. Read u32 results with `>>> 0`.
Use JavaScript `BigInt` for the opaque u64 decoder handle.
A short buffer or an invalid record can trap. The private decoder cache belongs
to one instance. All other mutable state stays in the caller's buffers.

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
| plan, lights | one u8 per slot each | 524288 each for the full garden | replacement requests and light levels, sliced locally for each range |
| out_garden | 16 × count u8 | 16 × count | local chunk, starting at byte zero |
| drain | 524288 u8 | 524288 | D8 direction clockwise from east, 8 at x = 0 |
| river | 196752 f32 | 787008 | header plus eight front slots |
| river_owner | 524288 u16 | 1048576 | serial of the first wetting river, 0 when dry |
| patch_out (river) | 83856 u8 | 83856 | 16 + 4192 × 20 maximum |
| packet_out (fire) | 129296 u8 | 129296 | 16 + 16000 × 8 + 64 × 20 maximum |
| tokens_out | 1 u32 | 4 | 15 per pioneer |
| ground_field | 2097152 u8 | 2097152 | light, nutrients, flow X, flow Y per slot |
| pollen_buf | 1048576 u32 | 4194304 | two packed words per slot |
| parentage_buf | 524288 u32 | 2097152 | one packed word per slot |
| fauna_buf, seeds_buf | 32768 f32 each | 131072 each | 4096 records of eight floats each |
| patch_out (breed) | 327696 u8 | 327696 | 16 + 16384 × 20 maximum |
| stats_out (breed) | 3 u32 | 12 | patch count, decoded tokens, total living plants |
| patch_out (ecosystem) | 2576 u8 | 2576 | 16 + 128 × 20 maximum |
| stats_out (ecosystem) | 6 u32 | 24 | five outputs: patch count, active seeds, active bees, flies trapped this tick, decoded tokens. Word 5 is the input active river count |
| stats (river) | 4 u32 | 16 | patch count, decoded tokens, active fronts, wet cells this tick |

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

eng_decoder_new(weights: [f32]) -> u64
eng_decoder_drop(handle: u64)

eng_decode_chunk(handle: u64, masks: [u16], overrides: [u8], start_slot: u32, count: u32,
                        climate_c: f32, canopy: u32, generation: u32, drift_seed: u32, enforce_masks: u32,
                        bare_if_illegal: u32, mut out_garden: [u8]) -> u32

eng_settle_canopy(mut garden: [u8], overrides: [u8], generation: u32, seed: u32, shrub: u32,
                  mut plan: [u8], mut lights: [u8]) -> u32
eng_settle_range(handle: u64, masks: [u16], overrides: [u8], start_slot: u32, generation: u32, seed: u32,
                 shrub: u32, mut garden: [u8], mut plan: [u8], lights: [u8])

eng_breed_patch(cx: f32, cy: f32, radius: f32, generation: u32, seed: u32, weights: [f32], masks: [u16],
                overrides: [u8], mut ground_field: [u8], fire_buf: [u8], mut pollen_buf: [u32],
                mut parentage_buf: [u32], mut seeds_buf: [f32], mut garden: [u8], mut patch_out: [u8], mut stats_out: [u32]) -> u32

eng_unmasked_legality(weights: [f32], masks: [u16], samples: u32, seed: u32) -> f32

eng_clear_sim(mut overrides: [u8], mut fire_buf: [u8])

eng_river_init(mut drain: [u8])
eng_river_clear(mut river: [f32], mut river_owner: [u16])

eng_spring_flow(x: f32, y: f32, generation: u32, weights: [f32], masks: [u16], mut overrides: [u8],
                mut ground: [u8], mut fire: [u32], mut pollen: [u64], mut parentage: [u32], mut garden: [u8],
                drain: [u8], mut river: [f32], mut river_owner: [u16], mut patch_out: [u8], mut stats: [u32]) -> u32

eng_river_step(dt: f32, generation: u32, weights: [f32], masks: [u16], mut overrides: [u8],
               mut ground: [u8], mut fire: [u32], mut pollen: [u64], mut parentage: [u32], mut garden: [u8],
               mut river: [f32], mut river_owner: [u16], mut patch_out: [u8], mut stats: [u32]) -> u32

eng_init_world(garden: [u8], mut ground_field: [u8], mut pollen_buf: [u32], mut parentage_buf: [u32],
               mut fauna_buf: [f32], mut seeds_buf: [f32], seed: u32)

eng_eco_step(tick: u32, wind_x: f32, wind_y: f32, lantern_active: u32, lantern_x: f32, lantern_y: f32,
             generation: u32, weights: [f32], masks: [u16], overrides: [u8], mut ground_field: [u8], mut fire_buf: [u8],
             mut pollen_buf: [u32], mut parentage_buf: [u32], mut fauna_buf: [f32], mut seeds_buf: [f32],
             mut garden: [u8], mut patch_out: [u8], mut stats_out: [u32]) -> u32

eng_fire_ignite(cx: f32, cy: f32, radius: f32, mut fire_buf: [u8], mut garden: [u8], mut packet_out: [u8]) -> u32

eng_fire_step(dt: f32, wind_x: f32, wind_y: f32, generation: u32, weights: [f32], masks: [u16],
                     overrides: [u8], ground_field: [u8], mut fire_buf: [u8], mut garden: [u8],
                     mut packet_out: [u8], mut tokens_out: [u32]) -> u32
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

Create one decoder with `eng_decoder_new` per worker. Reuse it across requests
with the same weights. Call `eng_decoder_drop` before replacing it. Masks are
fixed at worker initialization. The cache contains raw habitat logits and at most
131072 trait distributions. A full cache falls back to direct evaluation.

Decode with `start_slot + count <= 524288`, generation 1 through 255, and
0/1 flags. Copy the local result to byte `16 * start_slot` in the full garden.
The return value counts visible records. `eng_unmasked_legality` returns a
percentage for the unmodified transect (zero for zero samples).

After joining all chunks, call `eng_settle_canopy` on the full garden with
`shrub=1`. This thins trees in seed order and computes the first light plane.
A zero result skips both passes. Otherwise, run `eng_settle_range` with
`shrub=1` on each local garden, plan and light slice, with full overrides.
Join the gardens, call `eng_settle_canopy` with `shrub=0` for fresh light,
then run `eng_settle_range` with `shrub=0` on the same local gardens and plans.
Join the gardens again before `eng_init_world`. The 40- and 13-cell noise layers define grove interiors, shrub
borders and open meadows. Genus 52 can also grow outside groves on carved M4/M5 banks at elevation bands 2 through 4. Shuffled candidates
must be more than two cells from all accepted trees. The decoder fills rejected
sites and the shaded understory after the woody layer settles.

For Breed, generate 16,000 rows with `eng_breed_corpus` and train separate
weights and moments for 3,200 steps. Keep the valley model and corpus intact.
Call `eng_breed_patch` (27 scalar arguments) with the local weights and live
simulation buffers. Use a radius of 36 by default, clamped to 8 through 64.
The return value is the byte length of a `BGPT` patch. The feathered ellipse
extends farther east than west. Living trees, burning cells and water stay
intact. Apply only the returned records. Keep the updated ground, pollen,
lineage and seeds for the next ecosystem tick. Leave fire and fauna in place.

## Browser bridge

Allocate one 256-byte `br` per garden, separate from worker memory. Pass the same
buffer to all bridge calls in request order. All slices use the pointer and
**element count** convention above. URL, focus and header lengths are bytes.

```blood
eng_bridge_init(mut br: [u8], worker_count: u32)
eng_bridge_slice(br: [u8], worker_idx: u32, mut out2: [u32])
eng_bridge_route(mut br: [u8], url_utf8: [u8], mut ints_out: [u32], mut floats_out: [f32]) -> u32
eng_bridge_record_decode(mut br: [u8], tokens: u32, decode_ms: f32, alive: u32, enforce_masks: u32, unmasked_pct: f32)
eng_bridge_record_train(mut br: [u8], loss: f32, train_ms: f32, step: u32)
eng_bridge_record_patch(mut br: [u8], tokens: u32, alive: u32)
eng_bridge_record_river(mut br: [u8], tokens: u32, alive: u32, active: u32)
eng_bridge_after_fire(mut br: [u8], packet: [u8], pioneer_tokens: u32)
eng_bridge_headers(br: [u8], focus_utf8: [u8], mut out_utf8: [u8]) -> u32
```

Init sets seed 42, balanced selection, masked legality 100%, drift `0xc0a57a1`
and zero telemetry. Worker `i` starts at `floor(i * 524288 / worker_count)` and
ends before the next boundary. `out2` receives start and count. An out-of-range
index returns `[524288, 0]`.

Pass a UTF-8 path with optional query and two arrays of eight elements each.
Use the return value to select the operation. Zero means invalid input. Ignore
both arrays on failure. The browser schedule uses 20,000 steps, independent of
the 32,000-step engine default.

| ID | Path | u32 output | f32 output |
| ---: | --- | --- | --- |
| 1 | `/api/status` | | |
| 2 | `/api/grow/start` | mode, seed, 44000 | climate |
| 3 | `/api/grow/step` | start step, steps remaining in request, 20000, final, generation | |
| 4 | `/api/evolve` | mode, train required, seed, 20000, generation | climate |
| 5 | `/api/burst` | generation, drift seed | |
| 6 | `/api/eco/step` | tick, la, generation | wx, wy, lx, ly |
| 7 | `/api/lineage` | slot | |
| 8 | `/api/breed` | local seed, generation | x, y, radius (default 36) |
| 9 | `/api/spring` | generation | x, y |
| 10 | `/api/fire/ignite` | | x, y, radius (default 6) |
| 11 | `/api/fire/step` | generation | 0.05, windX, windY |
| 12 | `/api/river/step` | generation | 0.05 (positive dt required) |
| 13 | `/api/ground` | | |

After a spring or river step, pass the decoded token count, absolute living
count and active front count to `eng_bridge_record_river`. Both routes return
`BGPT` and `X-Rivers`. `X-Ground-Sync: 1` marks the spring head, every fourth
step and completion. Read `/api/ground` for the 2,097,152 raw ground bytes.

Before the first grow or evolve request, only status, grow start and evolve
are available. Grow resets the epoch and starts generation 1. Evolve requires training on the
first decode, on a mode change or with `retrain=1`. Climate clamps to -1 through
4. Use `record_train` with the completed step after each training batch. Each
successful route clears the previous training time. `record_decode` advances
the epoch once per complete garden and records speed, legality and living count.
Breed advances the epoch during routing. `record_patch` adds tokens and takes
the **absolute** living count. For ecosystem ticks pass the previous count.
`after_fire` adds one plant per 15 pioneer tokens and subtracts one per flagged
cell in a BGFR packet. Ignition permits off-grid centres. Fire step requires a
positive `dt` and always advances one 0.05-second tick.

`headers` returns the number of bytes of LF-terminated `X-Name: value` lines,
without a NUL. Supply 512 bytes and pass an empty focus except for breed replies.
A short destination or invalid focus returns zero. The token counter is u64.

## Simulation

Use grid coordinates and radii in slots. Call `eng_river_init` once per simulation
worker. The priority flood uses 24,576 FIFO buckets at 0.1 metre intervals. The
edge wall affects routing only. Call `eng_river_clear` with `eng_clear_sim` on
startup and each new Grow. Keep drainage across resets. Both river exports take
the same fire and pollen addresses as the ecosystem, with **element counts** of
655360 u32 and 524288 u64 respectively. The underlying five-byte fire records
and two-word pollen records use little-endian byte order throughout.

`river` starts with 16 floats: next serial, rotating first front, active count,
then reserved fields. Each front uses 16 floats of metadata followed by up to
3072 records of eight floats: x, y, radius, arrival seconds, unit vx, unit vy,
energy, arm. Metadata stores active, serial, elapsed seconds, point count, wet,
tree and herb cursors, delta apex, then three closed-arm flags. A negative arm
marks a skipped point after a confluence.

A spring wets its head on the first call. A repeated source or a ninth concurrent
spring returns an empty packet. Step at 20 Hz while `stats[2]` is positive. A
step processes up to 4096 wet cells and 96 model decodes across all fronts.
Each patch contains one final garden record per changed slot. Branches stop on
contact with another serial. A trunk contact before the delta ends the front.

Moisture 7 marks deep water. Moisture 6 marks shallow water at elevations 0 and
1, or a saturated bank higher up. A wet cell keeps at least its natural or prior
moisture. Water light is 3 for rapids and 6 for calm reaches. Fast or high water
stays bare. The same slot hash selects 9% cover in calm lagoons and channels,
and 55% emergent cover in carved shallows. Check all eight neighbours before
rooting trees. Moisture 6 and 7 quench fire into steam.

Fire stages: 0 inactive, 1 burning, 2 cooling, 3 regrown, 4 steam. Each call
rebuilds active slots in grid order and seeds spread from their current state.
Pass `ground_field` after `overrides` to `eng_fire_step` (20 scalar arguments).
Spread into broadleaf crowns and shaded non-conifers (light 0 through 2) uses
20% flammability and no wind boost. A conifer source or five burning neighbours
restore full spread. Direct impacts bypass this damping.
Call `eng_fire_step` at 20 Hz. Each call advances 0.05 s. The `dt` argument
stays in the ABI and has no effect. Accumulate elapsed time in the caller,
independent of display refresh. Wind components clamp to ±8. Cooling starts
at 245 ash and removes two units per step. The ecosystem tick clears the low
bit once to credit 24 nutrients. Soil type stays unchanged across burns.

## Living world

Zero `ground_field` for a new map. Call `eng_init_world` after canopy settlement.
It preserves existing flow, sets still cells to (128, 128), sets
nutrients to 128, computes canopy light (0 through 7), clears pollen, lineage
and seeds, then initializes fauna and queues local succession seeds. Channel flow bytes are 128 plus the rounded unit component
times speed times 64, clamped to ±127 before addition. The scale on banks is
24 for M6 and 12 otherwise. Before each ecosystem call, set `stats_out[5]` to
the active river count. This defers empty-bank launches until the last front
finishes. Rolling visits move bank and channel nutrients by up to four units
towards 176 and 96 respectively. Raft parents come from a walk of 8 to 48
steps against the local flow.

Call `eng_eco_step` at 10 Hz with a monotonically increasing tick. Keep the
same garden, ground, fire, overrides, pollen, lineage, fauna and seed buffers.
Leave each mature plant visible until its replacement arrives. Seeds can also
colonize cool ash and open banks. A landing costs 12 nutrients. Nutrient gains
saturate at 255. Fire pioneers use the same light and habitat rules.

`eng_init_world` has 13 scalar arguments after slice expansion. It queues up to
128 stressed plants. `eng_eco_step` has 31 arguments. It checks 2,048 slots per
tick (one pass every 25.6 seconds), with changed crown areas checked first.
Light is `round(7 * exp(-tau))`. Only taller forms contribute. At squared
radii 1–2, 4 and 5–8, dense crowns add 0.90, 0.60 and 0.15 to `tau`. Birch,
pine and larch add 0.45, 0.30 and 0.08. Shrubs add 0.25 within squared radius
2 for herbs and perennials. Trees receive 7 at the trunk. Vacancies use
understory light at launch and landing, capped by channel light on water.

Each tick samples 54 sites. Herbs turn over on every hit, perennials on 30%
and shrubs on 10%. Tree mortality requires three other crowns within squared
radius 8 and a taller neighbour (stable hash breaks height ties). The rate is
1/200, rising to 1/20 at moisture 0 or 1. Incoming seeds cannot displace other
living trees. A light mismatch above two bands can trigger herb replacement.
Shrubs ignore brightening and respond to shade once per 40 visits on average.

- Pollen: low word bits 0..7 encode the father genus token, then six trait
  nibbles. The high word contains traits 6..9 in four low nibbles and the
  pollen distance in the upper 16 bits. Zero means no pollen.
- Parentage: low to high bytes are mother token, father token, seed distance
  and origin (0 initial, 1 wind, 2 bee cross, 3 river, 4 model immigrant).
  Genus tokens include offset 16. The four traps use 83, 115, 116 and 117.
- Fauna: X, Y, previous X/Y, kind, state, pollen slot (-1 for none), phase.
  Records 0..2299 are bees (0), 2300..3399 flies (1), 3400..3903 moths (2),
  3904..4095 frogs (3). States: 0 dormant, 1 active, 2 forage, 3 carry pollen.
  A catch, trap or burn starts a 40..120 tick countdown in phase. Bees need a
  flower, flies need wet ground. At most one dormant frog returns per tick,
  at a randomly sampled current. Spring writes moisture to garden byte 1.
- Seeds: X, Y, start X/Y, target X/Y, progress, kind (0 inactive, 1 plume,
  2 wing or herb, 3 raft, 4 heavy). Local seed-bank recruits start at the target cell.

Spring, ecosystem and fire return packet lengths in bytes. All words are little-endian u32.

- `BGPT`: four ASCII bytes, record count, decoded token count, 1. Each record
  contains the slot word and 16 garden bytes.
- `BGFR`: four ASCII bytes, cell count, pioneer count, remaining active count.
  Each cell contains the slot word and four bytes: heat, ash, steam, flags
  (bit 0 clears the plant). Pioneer records follow in the `BGPT` record format.
