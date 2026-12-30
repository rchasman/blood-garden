# Blood garden client ABI

Instantiate `blood_client.wasm` without imports. Call `__wasm_call_ctors()` once.
Allocate each buffer with `blood_alloc(byteSize, 16) >>> 0` (zero means failure).
Free with `blood_free(ptr, byteSize)`. Refresh typed views after memory growth.

Each slice below expands to **two i32 arguments: byte address, element count**.
`B`, `U`, `F` are u8, u32 and f32 slices. `!` marks writable memory. Keep all
regions disjoint and supply at least the indicated lengths. A fixed-size buffer
that is too small can trap. Scalars are u32 unless marked `f` (f32) or `i`
(i32). Use `>>> 0` to read unsigned results. Use finite inputs, CSS coordinates
relative to the canvas, and seconds unless marked `ms`. `S` means `!B[512]`.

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
| `bg_set_turnover(S, mode)` | 0 natural, 1 climate or selection pressure wave, 2 instant snap, 3 training refinement wave (`REFINE`). Modes 0 and 2 cancel the timer. Modes 1 and 3 preserve an active timer. Ignore other values. |
| `bg_set_uploading(S, flag)` | 1 while staging, 0 when complete. |
| `bg_set_burning(S, remainingActive)` | Pass BGFR summary word 2 after each accepted packet. Zero clears fire lighting. |
| `bg_play_wave(S, id, span:f, share:f)` | Start at age 0 with duration ≥0 and fraction 0..1. Use mode 3 if selected, otherwise mode 1. At the span, `bg_tick` sets signal mask `8` once and writes natural turnover (0) to the frame. |
| `bg_select_slot(S, slot:i, fly)` | Select 0..524287 or clear with -1. Nonzero fly animates to the cell or back to the saved view. |
| `bg_reset_view(S)` | Clear selection and fly to overview. |
| `bg_parse_fire(B[n], !U[524288], !U[p], !B[16*p], !U[5])` | 1 success, 0 invalid packet or insufficient capacity. See below. |
| `bg_parse_patch(B[n], !U[p], !B[16*p], !U[3])` | BGPT: return packet count. Copy up to `p` slot/genome pairs. |
| `bg_format_tape_line(B[16], !B[capacity])` | Plain UTF-8 byte count, no NUL. Use 96 bytes. Zero on invalid genome or insufficient capacity. |
| `bg_format_specimen(B[16], epoch, !B[capacity])` | UTF-8 byte count for `#plate` inner HTML, no NUL. Use 4096 bytes. Zero on invalid genome or insufficient capacity. |
| `bg_format_specimen_lineage(B[16], parentage, ground_packed, epoch, !B[capacity])` | Same limits and return as `bg_format_specimen`. Adds lineage, living ground and a `.share-plant` button inside `.record`. |
| `bg_replay_encode(seed, B[8*count], count, !B[capacity])` | Return unpadded base64url byte count, or 0 on invalid input or insufficient capacity. Allow 694 bytes for 64 events. |
| `bg_replay_decode(B[length], !U[1], !B[8*count])` | Write seed and events. Return count (including zero), or `0xffffffff` on error without changing outputs. Allow 512 event bytes for any link. |

All tools pan on drag and suppress the click. World coordinates and radii are
in cells. Fireball supports up to eight in flight. A full pool accepts another
throw after the oldest impact. Breed uses `clamp(26 / (2^zoom * 0.35), 8, 42)`.

Setters and initialization return void. The tick mask combines `1` impact
(POST `/api/fire/ignite` once per impact), `2` rung changed,
`4` upload transitioned to complete, `8` wave reached its span. The event buffer starts with a count (0..8)
followed by that many `[worldX, worldY, radius]` triples. Simulation dt is capped at 0.25 s, growth at 1/30 s. Orbs
use elapsed time. Treat state as opaque except for the read-only little-endian
revision counter at byte 248, which changes on selection or publication.

## GPU and UI commands

| Export | Result / effect |
|---|---|
| `bg_gpu_plan_frame(B[512], B[304], !U[64])` | Return 9 commands, four words each, in the order below. Return 0 if state, frame or space for 36 words is missing. |
| `bg_fill_default_ground(!U[n])` | Set all `n` words to `0x80808007`. Use 524288 words for a full garden. |
| `bg_apply_patch_flags(U[count], count, mode, !U[n], !U[2])` | Mode 0 (`SEASONAL`, ecology or breed) writes `(before & 0xf0ffffff) \| 0x02000000`. Mode 1 (`SCOUR`, Spring or river) writes `0x06000000`, clearing heat, ash and mist. Both clear burned (bit 24) and set landed (bit 25). Cause bits 26..27 are 0 for seasonal and 1 for scour (`CAUSE_SCOUR`, bit 26). Write inclusive bounds of changed slots, or `[n,0]` for no change. Return 1 for changes, 0 for no change or invalid input. Validate all slots before writing. |
| `bg_wave_params(step_id, !F[2])` | Write `[span,share]`: `[0.65,1]`, `[2.2,1]`, `[3.4,1]` at steps 0, 200, 20000 respectively. Otherwise `[1.5,0.35]`. |
| `bg_chunk_step(offset, total_bytes, !U[2])` | Write `[chunk_bytes,next_offset]` for up to 262144 bytes. Return 1 at the end, 0 otherwise. An offset at or past the end gives `[0,total_bytes]`. |
| `bg_sim_clock(!B[4096], now_ms:f, reset, !U[2])` | Return 0 on reset or before the deadline. Otherwise write `[ecoTick,halfTick]` and return the mask below. |
| `bg_key_command(code, on_canvas, plate_open, field_open, about_open)` | Return an action for the lowercase ASCII key code, or 0 for no action. See below. |
| `bg_format_readings(tok_per_sec:f, total_tokens:f64, alive, step, total_steps, loss:f, climate_c:f, !B[capacity])` | Return the UTF-8 byte count, or 0 if space is insufficient. Use 256 bytes. |

GPU commands are `[opcode,x,y,z]`. The ordered list is clear jobs `[1,0,28,0]`,
clear visibility `[2,0,0,0]`, cull `[3,8192,1,1]`, prepare `[4,1,1,1]`, indirect
bake `[5,0,0,0]`, indirect splat, resolve `[8,160,90,1]`, fauna `[9,64,1,1]`,
blit `[10,3,0,0]`. Splat uses overview `[6,12,0,0]` for frame rung zero and
tiles `[7,24,0,0]` otherwise. Indirect offsets are bytes.

Initialize UI memory with `bg_ui_init` once. Touch and tape use bytes 0..139.
The rate, loss, action and flight rings occupy bytes 144..4079. The clock uses
4080 (f32 deadline in milliseconds), 4084 (half tick) and 4088 (ecology tick).
Reset clears these three words. Advance by 50 ms per call. If more than 100 ms
late, schedule the next call 50 ms from now. Alternate masks 3 and 6 starting
with 3: bit 0 dispatches events, bit 1 steps fire and bit 2 steps ecology.
Increment the ecology tick when the half tick returns to zero.

Keys `1` through `4` return 1 through 4 for tools 0 through 3. `r` returns 5
(grow), `h` 6 (toggle expanded). Escape (27) closes the first open panel in
order: plate (7), field (8), about (9), otherwise clear expanded (10). `0`
resets the view (11). Enter (13) clicks the center (12) only on the canvas.

Readings have four NUL separators and no trailing NUL. Example:
`39.2M tok/s\078.6M tok\0524,288 alive\0step 2,000 / 20,000 · loss 1.42\0+2.0 °C`.
A nonpositive rate gives an empty first field. Pass raw token counts.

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

The embedded key covers genus tokens 16..127. Matching ignores habitat and
generation. No catalog request is needed. Bind the close and share buttons
after replacing plate HTML. The original plate has only the close button.

Read `parentage` from low byte to high: mother token, father token, distance
in metres, origin (0 initial decode, 1 wind, 2 bee cross, 3 river, 4 immigrant).
The low two bytes of `ground_packed` give canopy light (0..7) and nutrients
(0..255, displayed as the nearest whole percentage). Flow bytes are ignored.

## Garden replay v2

Use RFC 4648 base64url (`-` and `_`, no padding or whitespace). All multibyte
fields are little-endian. Encode version 2 for food-web gardens. Decode
versions 1 and 2 with the same layout. The header is `version:u8, flags:u8 = 0,
count:u16, seed:u32`. Exactly `count` records follow (0..64):
`tick_delta:u16, kind:u8, param:u8, x:u16, y:u16`. The caller supplies packed
records in replay order. Kinds are 1 Fireball, 2 Spring, 3 Breed, 4 Climate
(`round((temp + 1) * 10)`, 0..50), 5 Mode (0..4). Fifty events use 544 characters.

Pass exactly the encoded length to decode. Invalid alphabet, nonzero unused
bits, unsupported headers, length mismatches, invalid kinds or parameters,
and short buffers fail. Neither version has a checksum. Changes that still encode
valid records or a different seed cannot be detected.
