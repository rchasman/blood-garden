# Garden tools

| Tool ID | Key | Tool | Click action |
| ---: | ---: | --- | --- |
| 0 | 1 | Inspect | Select the plant under the pointer. |
| 1 | 2 | Fireball | Launch a fireball at the selected point. |
| 2 | 3 | Spring | Start a stream at the selected point. |
| 3 | 4 | Breed | Harvest living plants within the brush and train a new model. |

## Coordinates and responses

Use world coordinates in cells. Spring and Breed require finite `x` and `y` values in `0 <= x < 1024` and `0 <= y < 512`. Missing or invalid controls return HTTP 400. Both endpoints return `application/octet-stream` with `X-Decode-Ms`, `X-Tok-Per-Sec`, `X-Total-Tokens` (cumulative), and `X-Alive-Plants`. The browser can read these headers through `Access-Control-Expose-Headers`.

Each genome has 16 bytes. Bytes 0 to 3 are elevation, moisture, soil, and light. Byte 4 is the genus token. Bytes 5 to 14 are traits. Byte 15 is the generation. A zero generation indicates an unplanted cell. Keep its habitat bytes when applying an update.

## Spring

`POST /api/spring?x=800&y=250`

The stream follows the downhill gradient toward the salt marsh. It widens and can split around bars in flat valleys. Flow stops at the coast, an existing channel, or the 1,200-step limit. Each request can update up to 28,000 unique cells.

- Channel: moisture 7, light 6. Water quenches fire into steam. About 78% of the channel core stays open. The remaining core and channel edges support aquatic plants.
- Inner bank: moisture 6 for the next 3 cells.
- Floodplain: moisture at least 5 out to 6.5 cells from the channel edge.

The stream preserves elevation and soil. The banks retain their original light. Overrides and open water persist through full decodes until `POST /api/grow/start` resets the garden.

The `BGPT` patch uses little-endian integers. Its length is `16 + count * 20` bytes.

| Offset | Type | Value |
| ---: | --- | --- |
| 0 | 4 ASCII bytes | `BGPT` |
| 4 | `u32` | Unique cell count |
| 8 | `u32` | Tokens decoded for this patch (`count * 15`) |
| 12 | `u32` | Flags (`1` for Spring) |
| 16 | `count` records | Each record contains a `u32` slot (`y * 1024 + x`) and a 16-byte genome. |

A spring placed in an existing channel returns a 16-byte patch with zero records.

## Breed

`POST /api/breed?x=800&y=250&radius=12`

Supply a finite radius. The initial radius is clamped to 4 through 80 cells. If the brush contains fewer than eight living plants, the search radius doubles until it finds enough plants or covers the garden.

`X-Breed-Focus` gives the most common genus in the harvest, for example `Dactylorhiza`. With an empty harvest, this header is empty and training uses the balanced reference corpus. Otherwise 70% of training rows come from the harvest, including recombinations within a genus, and 30% come from the reference corpus.

After 22,000 training steps, the response contains the full garden: 524,288 row-major genomes (8,388,608 bytes). `X-Train-Ms` reports training time.
