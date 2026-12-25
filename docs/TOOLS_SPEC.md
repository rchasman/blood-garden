# Mass-Token Interactive Tools — Frozen Binary Contract

## 1. Tool IDs (`bg_set_tool(state, tool)`)
| ID | Name | Key | Interaction |
| ---: | --- | --- | --- |
| `0` | `Inspect` | `1` | Click plant -> pick `(u, v)` (`action = 1`), drag -> pan |
| `1` | `Lantern` | `2` | Pointer carries shadow-casting lamp, drag -> pan |
| `2` | `Fireball` | `3` | Click -> launch stackable fireball (`action = 2`), drag -> pan |
| `3` | `Breed` | `4` | Click (or drag-circle) -> harvest flora under brush & retrain Blood (`action = 3`, `hit_out = [wx, wy, radius]`) |
| `4` | `River` | `5` | Click or drag-paint -> carve wet stream/lagoon (`action = 4`, `hit_out = [wx, wy, radius]`, streams live while dragging!) |
| `5` | `Ridge` | `6` | Click or drag-paint -> raise limestone alpine scree ridge (`action = 5`, `hit_out = [wx, wy, radius]`, streams live while dragging!) |
| `6` | `Empire` | `7` | Click -> seed a competing 25.7 KB Blood Mind (`action = 6`, `hit_out = [wx, wy, radius]`) |

Note on `River` (`4`) and `Ridge` (`5`):
- `bg_pointer_down` + `bg_pointer_move` (when pointer moved >= 3 world cells from last paint stamp) emit paint stamps via `bg_paint_stamp(state, css_x, css_y, mut out_f32)` returning `4` (River) or `5` (Ridge) with `[wx, wy, radius]`, OR `bg_pointer_move` returns `0` (not panning) for tools `4`/`5` while `bg_paint_stamp` returns `4`/`5` whenever a new brush stamp is ready! (Right-click or Space-drag or Inspect/Lantern pans.) Even simpler: `bg_pointer_move` returns:
  - `0`: idle / hover
  - `1`: panning camera (tools 0, 1, 2, 3, 6)
  - `4`: River brush stamp ready (write `[wx, wy, radius]` into `hit_out`!)
  - `5`: Ridge brush stamp ready (write `[wx, wy, radius]` into `hit_out`!)
  And `bg_pointer_up` returns:
  - `0`: none / finished drag-pan or finished brush stroke
  - `1`: pick pixel `[u, v]` (tool 0 Inspect)
  - `2`: fireball launched `[wx, wy, radius]` (tool 2 Fireball)
  - `3`: breed selection `[wx, wy, radius]` (tool 3 Breed)
  - `4`: single-click River stamp `[wx, wy, radius]` (tool 4 River, if not already stamped on move)
  - `5`: single-click Ridge stamp `[wx, wy, radius]` (tool 5 Ridge, if not already stamped on move)
  - `6`: seed Empire `[wx, wy, radius]` (tool 6 Empire)

## 2. Server HTTP Routes (`src/server.blood`)

### A. Breed / Pollinate Brush
- `POST /api/breed?x=<f32>&y=<f32>&radius=<f32>`
- Harvests living genomes inside `(x, y, radius)` from `engine.garden_buf`, trains a fresh 25.7 KB Blood `microgpt` (70% brushed specimens + intra-genus recombinations, 30% balanced reference flora), decodes all 524,288 descendants across all CPU cores, and returns the **8,388,608-byte `application/octet-stream`** full garden buffer + all standard `X-*` headers (`X-Epoch`, `X-Train-Ms`, `X-Decode-Ms`, `X-Tok-Per-Sec`, `X-Loss`, `X-Total-Tokens`, `X-Alive-Plants`, etc.).

### B. Terraform Brush (`River` & `Ridge`)
- `POST /api/terraform?kind=river|ridge&x=<f32>&y=<f32>&radius=<f32>`
- Paints persistent `terrain_override` cells inside `(x, y, radius)` (organic jittered edge):
  - `river`: `elev = 1, moist = 7, soil = 5, light = 6` (also quenches any active fire on those cells into steam!)
  - `ridge`: `elev = 7, moist = 1, soil = 6, light = 7` (alpine limestone firebreak!)
- Runs parallel Blood `Decoder` on the painted cells (zero retraining, ~1–4 ms!), updates `engine.garden_buf` and `engine.habitat_buf` and `total_tokens_decoded`, and returns **`BGPT` binary packet** (`application/octet-stream`) + `X-Tok-Per-Sec`, `X-Decode-Ms`, `X-Total-Tokens`:
  - Bytes `0..4`: ASCII `"BGPT"` (`0x54504742` LE)
  - Bytes `4..8`: `u32 count` (number of updated cells)
  - Bytes `8..12`: `u32 tokensDecoded` (`count * 15`)
  - Bytes `12..16`: `u32 flags` (`1 = river`, `2 = ridge`)
  - Followed by `count * 20` bytes: `(u32 slot, u8[16] genome)`

### C. Competing Blood Minds (`Empires`)
- `POST /api/empires/seed?x=<f32>&y=<f32>&radius=<f32>`
  - Trains a new 25.7 KB Blood Mind (`id = 1..6`, recycling oldest if >6) on flora around `(x, y, radius)` (6,000 fast Adam steps, ~220 ms), claims initial circular territory, and returns **`BGEM` binary packet** + `X-Train-Ms`, `X-Decode-Ms`, `X-Tok-Per-Sec`, `X-Total-Tokens`.
- `POST /api/empires/step`
  - Runs multi-core parallel `Decoder.score_plant` border scoring across up to `24,000` contested frontier cells (burning 10M–100M+ real tokens/sec!). Least-surprised empire conquers each frontier cell and decodes a fresh specimen. Every 6th step, the smallest empire adaptively retrains (`1,500` steps) on border plants that beat it.
  - Returns **`BGEM` binary packet** + `X-Decode-Ms`, `X-Tok-Per-Sec`, `X-Total-Tokens`.
- `POST /api/empires/clear`
  - Resets all empires to `0` (also reset on `/api/grow/start`). Returns 40-byte empty `BGEM` header.

#### Exact `BGEM` Binary Packet Format (Little-Endian)
- Bytes `0..4`: ASCII `"BGEM"` (`0x4D454742` LE)
- Bytes `4..8`: `u32 changeCount` (number of conquered/seeded cells in this packet)
- Bytes `8..12`: `u32 activeEmpires` (`0..6`)
- Bytes `12..16`: `u32 tokensScored` (total tokens scored + decoded during this step!)
- Bytes `16..40`: `6 x u32` `territory[0..5]` (total owned cell count for Empire 1..6)
- Followed by `changeCount * 24` bytes: `(u32 slot, u8 empireId, u8 pad0, u8 pad1, u8 pad2, u8[16] genome)`

## 3. GPU `fireState[slot]` Bit Layout (Zero New Bindings!)
- Bits `0..7`: `heat` (`0..255`)
- Bits `8..15`: `ash` (`0..255`)
- Bits `16..23`: `steam` (`0..255`)
- Bit `24`: burned plant kill flag (`0 | 1`)
- Bits `25..27`: `empireId` (`0..6`, where `0` = wild/unclaimed, `1..6` = Blood Empire 1..6!)
- Bits `28..31`: reserved (`0`)
