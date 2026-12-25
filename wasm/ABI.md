# Blood garden client ABI

Instantiate `blood_client.wasm` without imports. Call `__wasm_call_ctors()` once.
Allocate each buffer with `blood_alloc(byteSize, 16) >>> 0` (zero means failure).
Free with `blood_free(ptr, byteSize)`. Refresh typed views after memory growth.

Each slice below expands to **two i32 arguments: byte address, element count**.
`B`, `U`, `F` are u8, u32 and f32 slices. `!` marks writable memory. Keep all
regions disjoint and supply at least the indicated lengths. A fixed-size buffer
that is too small can trap. Scalars are u32 unless marked `f` (f32) or `i`
(i32). Use `>>> 0` to read unsigned results. Use finite inputs, CSS coordinates
relative to the canvas, and seconds for all times. `S` means `!B[512]`.

| Export | Result / effect |
|---|---|
| `bg_state_size()` | 512 bytes |
| `bg_frame_size()` | 304 bytes |
| `bg_init(S, !F[128], !U[32], !U[4096])` | Reset state. Write sRGB RGBA (512 bytes), ramps (128 bytes), thresholds (16384 bytes). Upload ramps at byte 512 in `Inks`. |
| `bg_set_viewport(S, cssW:f, cssH:f, physicalW, physicalH, dpr:f)` | Supply actual canvas dimensions after device limits. Ignore zero sizes. |
| `bg_tick(S, dt:f, now:f, !B[304], !F[4], !F[25])` | Write Frame, Placement and impacts. Return signal mask below. Use a monotonic clock. |
| `bg_wheel(S, deltaY:f, deltaMode, x:f, y:f)` | Zoom around cursor. Modes 0 pixels, 1 lines, 2 pages. |
| `bg_pointer_down(S, x:f, y:f)` | Begin primary pointer gesture. |
| `bg_pointer_move(S, x:f, y:f)` | Track cursor. Return 1 when panning from 5 CSS pixels, else 0. |
| `bg_pointer_up(S, x:f, y:f, !F[3])` | 0 no action, 1 pick virtual `[u,v]`, 2 Fireball `[worldX,worldY,radius]`, 3 Spring `[worldX,worldY]`, 4 Breed `[worldX,worldY,radius]`. |
| `bg_set_tool(S, tool)` | 0 Inspect (default, cursor lantern on), 1 Fireball, 2 Spring, 3 Breed. Changing tools cancels the gesture. |
| `bg_set_wind(S, speed:f)` | Clamp to -3..3. |
| `bg_set_turnover(S, mode)` | 0 natural, 1 wave, 2 snap. Cancel current wave timer. |
| `bg_set_uploading(S, flag)` | 1 while staging, 0 when complete. |
| `bg_set_burning(S, remainingActive)` | Pass BGFR summary word 2 after each accepted packet. Zero clears fire lighting. |
| `bg_play_wave(S, id, span:f, share:f)` | Begin wave, with duration ≥0 and fraction 0..1. |
| `bg_select_slot(S, slot:i, fly)` | Select 0..524287 or clear with -1. Nonzero fly animates to the cell or back to the saved view. |
| `bg_reset_view(S)` | Clear selection and fly to overview. |
| `bg_parse_fire(B[n], !U[524288], !U[p], !B[16*p], !U[5])` | 1 success, 0 invalid packet or insufficient capacity. See below. |
| `bg_parse_patch(B[n], !U[p], !B[16*p], !U[3])` | BGPT: return packet count. Copy up to `p` slot/genome pairs. |
| `bg_format_tape_line(B[16], !B[capacity])` | Plain UTF-8 byte count, no NUL. Use 96 bytes. Zero on invalid genome or insufficient capacity. |
| `bg_format_specimen(B[16], epoch, !B[capacity])` | UTF-8 byte count for `#plate` inner HTML, no NUL. Use 4096 bytes. Zero on invalid genome or insufficient capacity. |

All tools pan on drag and suppress the click. World coordinates and radii are
in cells. Fireball supports up to eight in flight. A full pool accepts another
throw after the oldest impact. Breed uses `clamp(26 / (2^zoom * 0.35), 8, 42)`.

Setters and initialization return void. The tick mask combines `1` impact
(POST `/api/fire/ignite` once per impact), `2` rung changed,
`4` upload transitioned to complete, `8` wave reached its span. The event buffer starts with a count (0..8)
followed by that many `[worldX, worldY, radius]` triples. Simulation dt is capped at 0.25 s, growth at 1/30 s. Orbs
use elapsed time. Treat state as opaque except for the read-only little-endian
revision counter at byte 248, which changes on selection or publication.

## Uniform offsets in bytes

Frame uses little-endian f32 unless suffixed `u` or `i`.

```
  0 cameraPx.xy       8 pitch        12 season
 16 time             20 dt           24 mortalityRate   28 windPx
 32 rung:u           36 uploading:u  40 plateSlot:i     44 fireballCount:u
 48 lanternOn:u      52 padding[12 bytes]
 64 pointer.xy       72 anchor.xy    80 fireballs[8][16 bytes]
208 padding[48 bytes]
256 growthDt        260 waveAge     264 waveSpan       268 waveShare
272 turnover:u      276 waveId:u    280 bakeCap:u      284 packed:u
288 padding[16 bytes]
```

Packed bits 0..5 and 8..13 are lattice phases, 16..19 cohort, 20 burning.
The first `fireballCount` vectors contain `[worldX, worldY, visualRadius, intensity]`
for flying and fading orbs. Placement is 16 bytes: f32 left, top, scale, contain (0 for cover).

## Packet and text formats

BGFR is `BGFR`, three LE u32 counts (fire, pioneer, active), then 8-byte fire
records (slot, heat/ash/steam/flags bytes) and 20-byte pioneer records (slot,
genome16). Supply `p` at least the pioneer count. Validation precedes mutation.
Pioneers clear the death bit. Summary is `[fireCount,pioneerCount,remainingActive,
minDirtySlot,maxDirtySlot]` with **inclusive** bounds. Skip an empty range
`[524288,0]`; otherwise upload words `min..max+1` at byte offset `4*min`.
Pioneer slots and genomes are parallel outputs in packet order.

BGFR replaces bits 0..24 and preserves reserved bits 25..31.

A Spring response starts with ASCII `BGPT`, then three LE u32 summary words
`[count,tokensDecoded,flags]` and `count` records `(slot:u32, genome16)`.
The parser validates the entire packet before copying the prefix that fits
both output slices. It returns the full count, or zero for an invalid packet.
Only a valid packet writes the summary, including when the count is zero.
Generation zero (byte 15) marks open water. The first four bytes still carry habitat.

Tape lines use 15 raw genome symbols, ` · ` and a plain species identification:
`Genus species`, `Genus cf. species` or `Genus sp.`. Render as text, not HTML.

The embedded key contains 80 genera, 28 family groups and 179 species across
187 phenotype records. Matching ignores habitat and generation. No catalog
request is needed. The host binds the close button after replacing plate HTML.
