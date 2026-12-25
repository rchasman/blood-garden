# Living Naturgemälde — Shared Technical Contract

This specification freezes the binary, taxonomic, HTTP, and renderer contracts so parallel modules integrate cleanly.

## 1. World & Scale
- World grid: `1024 x 512 = 524,288` (`2^19`) plant slots.
- Slot index: `slot = y * 1024 + x`, where `x in [0, 1024)` (transect axis: `x = 0` sea-level salt marsh -> `x = 1023` 2400m alpine scree) and `y in [0, 512)` (cross-transect variation: moisture channels, limestone vs granite soil bands, woodland canopy light patches).
- Virtual pixel canvas: `1280 x 720` (`921,600` pixels), integer-upscaled nearest-neighbour to the viewport.

## 2. 129-Token Botanical Vocabulary & 15-Symbol Genome
`VOCAB_SIZE = 129`, `BOS = EOS = 128`. The model has **7,456 parameters** (29,824 bytes of fp32 weights).
Corpus rows contain 15 binary symbols and one LF, not UTF-8 text. Ranges below are inclusive:
- Traits and habitat: `0..9` map to `0..9` digits, `10..15` to `a..f`.
- Genera: `16..41` map to `A..Z`, `42..61` to `g..z`, `62..127` to bytes `128..193`.
- The catalog has 112 genera in 47 family groups. Five groups span multiple families; `genera[].botanicalFamily` identifies the 51 botanical families. The 260 accessions represent 250 species, counting ecotypes only once.
- Training uses 56,000 two-row updates over 64,000 documents. The corpus varies pigment and pattern by accession, and bloom and stature by up to one bin. `bench` checks 20,000 unmasked samples at the same temperature (0.40) as the masked garden.

### Exact 15-Symbol Genome Layout (`pos 0..14`, encoded as `[BOS, s0..s14, BOS]`, `BLOCK_SIZE = 16`)
| Pos | Field | Range | Count | Notes |
| ---: | --- | --- | ---: | --- |
| 0 | Elevation band | `0..7` | 8 | **Forced prefix** (0=0-300m salt marsh/coast .. 7=2100-2400m alpine scree). Zero training loss. |
| 1 | Moisture (Ellenberg F) | `0..7` | 8 | **Forced prefix** (0=xeric scree .. 7=submerged/salt marsh). Zero training loss. |
| 2 | Soil reaction (Ellenberg R) | `0..7` | 8 | **Forced prefix** (0=strongly acid granite .. 7=calcareous/saline). Zero training loss. |
| 3 | Light (Ellenberg L) | `0..7` | 8 | **Forced prefix** (0=deep woodland shade .. 7=full exposed sun). Zero training loss. |
| 4 | Genus | `16..127` | 112 | `genus_idx = s4 - 16` in `0..111`. Look up `familyId` in the catalog. |
| 5 | Inflorescence | `0..15` | 16 | `0=solitary, 1=capitulum, 2=simple_umbel, 3=compound_umbel, 4=raceme, 5=spike, 6=panicle, 7=cyme, 8=corymb, 9=head_globose, 10=verticillaster, 11=succulent_spike, 12=cone_catkin, 13=frond_sori, 14=moss_sporophyte, 15=rosette_pad` |
| 6 | Symmetry + merosity | `0..15` | 16 | `0=actino_3, 1=actino_4, 2=actino_5, 3=actino_6, 4=actino_inf, 5=zygo_3, 6=zygo_4, 7=zygo_5, 8=zygo_bilab, 9=reduced_wind, 10=conifer_spiral, 11=bilateral_frond, 12=moss_tuft, 13=aquatic_radial, 14=succulent_spiral, 15=carnivorous_radial` |
| 7 | Corolla form + fusion | `0..15` | 16 | `0=choripetalous_cup, 1=rotate_star, 2=cruciform, 3=papilionaceous, 4=bilabiate, 5=labellate_orchid, 6=campanulate, 7=tubular_funnel, 8=ligulate_ray_disc, 9=spurred, 10=hooded_galea, 11=iris_falls, 12=glume_lemma, 13=apetalous_bract, 14=cone_frond_capsule, 15=corona_floating_cup` |
| 8 | Stamen / carpel + ovary | `0..15` | 16 | `0=A5_G2_inf, 1=A1_G3_inf_gynostemium, 2=Ainf_Ginf_sup, 3=Ainf_G5_sup, 4=A6_G3_sup, 5=A9p1_G1_sup, 6=A4_G2_sup_tetradyn, 7=A4_G2_sup_didyn, 8=Ainf_G1_sup, 9=A3_G3_inf, 10=wind_or_spore_dispersal (A3_G1_sup in grasses), 11=A10_G2_sup, 12=A5_G2_sup, 13=A5_G3_inf, 14=A2_G2_sup, 15=A5_G1_sup` |
| 9 | Phyllotaxis | `0..5` | 6 | `0=spiral_137_5, 1=distichous_180, 2=decussate_90, 3=whorled, 4=basal_rosette, 5=articulated_stem` |
| 10 | Leaf form + margin | `0..15` | 16 | `0=linear_entire, 1=lanceolate_entire, 2=ovate_serrate, 3=pinnate_entire, 4=pinnate_serrate, 5=bipinnate_lacy, 6=palmate_lobed, 7=trifoliate, 8=cordate_crenate, 9=orbicular_lobed, 10=ensiform_sword, 11=succulent_terete, 12=spiny_pinnatifid, 13=lyrate_pinnatifid, 14=narrow_revolute, 15=scale_reduced` |
| 11 | Pigment chemistry | `0..7` | 8 | `0=chlorophyll_green, 1=flavonol_white, 2=carotenoid_gold, 3=pelargonidin_scarlet, 4=cyanidin_crimson, 5=delphinidin_indigo, 6=anthocyanin_over_carotenoid, 7=betacyanin_magenta` (NOTE: `7=betacyanin` is restricted to Amaranthaceae, genera 45..47, which exclude pigments 3..6.) |
| 12 | Expression + pattern | `0..15` | 16 | `0=solid_pale, 1=solid_mid, 2=solid_deep, 3=dark_center_eye, 4=pale_center_halo, 5=nectar_guides, 6=veined_striate, 7=spotted_maculate, 8=checker_tessellate, 9=bicolor_disc_ray, 10=metallic_speculum, 11=picotee_rim, 12=flushed_tip, 13=mottled_marbled, 14=translucent_pale, 15=glaucous_frosted` |
| 13 | Peak bloom / spore release | `0..15` | 16 | Half-months from Early Feb (`0`) to Late Sep (`15`). |
| 14 | Stature | `0..15` | 16 | Logarithmic display scale (`0 = 3 cm` alpine cushion .. `15 = 220 cm` or taller, including canopy trees). |

### Per-Genus Logit Mask (2,240 bytes)
- `masks: [u16; 1120]` = `112 genera * 10 trait positions (pos 5..14)`.
- For `genus_idx = s4 - 16` (`0..111`) and trait index `k = pos - 5` (`0..9`):
  - Bit `v` (`0..15`) of `masks[genus_idx * 10 + k]` is `1` iff trait value `v` is botanically legal for that genus.
- At position `4` (Genus), only tokens `16..127` are legal.

### 16-Byte Packed Plant Record (Wire & GPU Storage Buffer)
Every plant slot `0..524,287` is stored as exactly **16 bytes** (`vec4<u32>` in WGSL):
- Bytes `0..14`: token IDs `s0..s14` (`u8`, values in `0..127`)
- Byte `15`: `generation` (`u8`, increments on epoch/recruitment; `0` = empty/uninitialized)
- Total buffer size for 524,288 plants = `8,388,608` bytes (**8 MiB**).
- No positions are transmitted; world `(x, y)` is derived deterministically from `slot`: `x = slot & 1023`, `y = slot >> 10`.

## 3. Binary Stream Chunk Format & HTTP API (Served by Blood on `127.0.0.1:8080`)
- `GET /` -> `web/index.html` (static files served from `web/` with proper MIME types: `.html`, `.js`, `.css`, `.wgsl`, `.json`).
- `GET /api/flora` -> JSON catalog:
  ```json
  {
    "worldWidth": 1024,
    "worldHeight": 512,
    "plantCount": 524288,
    "families": [
      { "id": 0, "name": "Asteraceae", "formula": "✶ K∞ (pappus) C(5) A(5) G(2), inferior", "notes": "..." }
    ],
    "genera": [
      { "id": 0, "token": 16, "name": "Leucanthemum", "familyId": 0, "botanicalFamily": "Asteraceae", "common": "Oxeye Daisy" }
    ],
    "species": [
      {
        "genusId": 0,
        "epithet": "vulgare",
        "common": "Oxeye Daisy",
        "elev": [0, 5], "moist": [2, 5], "soil": [3, 6], "light": [5, 7],
        "traits": [1, 4, 8, 0, 4, 13, 1, 9, 8, 7]
      }
    ],
    "fieldNames": {
      "inflorescence": ["Solitary", "Capitulum", ...],
      "symmetry": [...],
      "corolla": [...],
      "stamenCarpel": [...],
      "phyllotaxis": [...],
      "leaf": [...],
      "pigment": [...],
      "pattern": [...],
      "bloom": ["Early Feb", "Late Feb", ...],
      "statureCm": [3, 4, 6, 8, 11, 15, 20, 28, 38, 52, 70, 95, 125, 160, 190, 220]
    },
    "testPlates": [
      { "label": "Leucanthemum vulgare", "genusId": 0, "genome": [2, 4, 5, 6, 16, 1, 4, 8, 0, 4, 13, 1, 9, 8, 7, 1] },
      { "label": "Daucus carota", "genusId": 18, "genome": [...] },
      { "label": "Ophrys apifera", "genusId": 4, "genome": [...] },
      { "label": "Vicia cracca", "genusId": 17, "genome": [...] },
      { "label": "Briza media", "genusId": 34, "genome": [...] },
      { "label": "Dryopteris filix-mas", "genusId": 60, "genome": [...] },
      { "label": "Pinus sylvestris", "genusId": 48, "genome": [...] },
      { "label": "Drosera rotundifolia", "genusId": 67, "genome": [...] },
      { "label": "Nymphaea alba", "genusId": 72, "genome": [...] },
      { "label": "Digitalis purpurea", "genusId": 75, "genome": [...] }
    ]
  }
  ```
- `GET /api/status` -> JSON telemetry:
  ```json
  {
    "epoch": 1,
    "trainMs": 420.5,
    "decodeMs": 145.2,
    "tokPerSec": 54120000,
    "loss": 1.14,
    "unmaskedLegalPct": 96.8,
    "maskedLegalPct": 100.0,
    "climateShiftC": 0.0,
    "canopyShade": 0,
    "selectionMode": "balanced",
    "params": 7456
  }
  ```
- `GET /api/garden.bin` -> Raw `8,388,608` bytes (`524,288 * 16` bytes) of current epoch genomes (`Content-Type: application/octet-stream`), with response headers:
  - `X-Epoch`, `X-Train-Ms`, `X-Decode-Ms`, `X-Tok-Per-Sec`, `X-Loss`, `X-Unmasked-Legal-Pct`, `X-Params`
- `POST /api/evolve?climate=0&canopy=0&mode=balanced&retrain=1` -> Triggers Blood retraining (if `retrain=1`) + multi-core parallel decode of all 524,288 plants with spatially correlated Gaussian genus drifts (`rho = 0.72`), updates current epoch, and returns the raw `8,388,608`-byte `application/octet-stream` buffer with the same `X-*` telemetry headers!
- `GET /api/habitat.bin` -> Raw `1024 * 512 * 4 = 2,097,152` bytes of `(elev, moist, soil, light)` `u8` tuples for terrain rendering & plate inspection!

## 4. 32-Ink Herbarium Palette (Exact Indices `0..31`)
Used consistently by `web/palette.js` and `web/shaders/resolve_dither.wgsl`:
- `0..3`: Paper & Ground — `0: #F4EFE2` (parchment), `1: #E4DAC4` (aged vellum), `2: #C4B494` (dry limestone), `3: #8D7B5E` (loam)
- `4..7`: Dark Inks & Water — `4: #5A4B38` (umber soil), `5: #2C251E` (sepia shadow), `6: #161310` (iron-gall black), `7: #6F8B96` (marsh water slate)
- `8..11`: Chlorophyll Greens — `8: #BACB98` (glaucous sage), `9: #7E9A5A` (meadow green), `10: #4A6A38` (woodland leaf), `11: #273D22` (deep pine)
- `12..15`: Flavonol White & Carotenoid Gold — `12: #FBF9F0` (ivory petal), `13: #F1DE86` (primrose), `14: #DFA932` (buttercup ochre), `15: #B5701A` (deep amber)
- `16..19`: Pelargonidin Scarlet — `16: #F0B6A2` (blush), `17: #DA674E` (poppy vermilion), `18: #AF3326` (scarlet ink), `19: #6B1C18` (dark rust)
- `20..23`: Cyanidin Crimson/Rose — `20: #EBC0CC` (pale rose), `21: #CC6E8C` (wild rose), `22: #9B3056` (crimson lake), `23: #571832` (claret)
- `24..27`: Delphinidin Indigo/Violet — `24: #C7CBE4` (mist blue), `25: #7E88C7` (cornflower), `26: #424B96` (gentian indigo), `27: #232557` (aconite navy)
- `28..31`: Betacyanin (Amaranthaceae only!) — `28: #E6A6C8` (salt-pink), `29: #C65595` (betacyanin rose), `30: #8E2460` (beet magenta), `31: #4C1034` (deep beet)

Dithering MUST ONLY interpolate between adjacent ink indices within the same 4-ink ramp!

## 5. Renderer JS Module API (`web/renderer.js`)
Exports `createGardenRenderer(canvas, options)` returning:
- `ready: Promise<{ backend: "webgpu" | "canvas2d", adapterInfo: string }>`
- `setHabitat(uint8Array)` — 2 MiB habitat grid
- `setGenomes(arrayBuffer, epoch, immediate = false)` — 8 MiB genome buffer (`immediate=true` on initial load; `immediate=false` puts into pending recruitment buffer for mortality-gated recruitment!)
- `setState(partialState)` — `{ season, windSpeed, mortalityRate, cameraX, cameraY, zoomOctave, plateSlot, showHabitatOverlay, plateGalleryMode }`
- `getCamera()` -> `{ x, y, zoomOctave }`
- `pickPlant(canvasCssX, canvasCssY)` -> `{ slot, x, y, genome: Uint8Array(16), habitat: Uint8Array(4) } | null`
- `getStats()` -> `{ fps, frameMs, visiblePlants, rung, atlasHits, atlasMisses, recruitedTotal, backend }`
- `renderSpecimenPlate(genome16)` — focuses & fades neighbours for clean `128 x 128` specimen plate view
- `destroy()`
