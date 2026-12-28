# blood-garden

Live demo: **[https://blood-garden.vercel.app](https://blood-garden.vercel.app)**

`blood-garden` is a 524,288-plant living botanical transect (0 m coastal salt marsh to 2,400 m alpine scree) driven by a 7,456-parameter (29.8 KB) transformer inspired by [microgpt-blood](https://github.com/vixhal-baraiya/microgpt-blood), written in pure [Blood](https://blood-lang.org/), compiled to zero-import SIMD128 WebAssembly, and rendered in 32 dithered herbarium inks on WebGPU.

## Features
- **Pure Blood WASM Engine (`engine-wasm/` -> `web/blood_engine.wasm`):** Trains from scratch in the browser across parallel Web Workers and decodes 524,288 unique plants across 112 genera (~250 species) with Beer-Lambert canopy shade, life-form longevity, local seed rain, 4,096 pollinators/frogs, realistic fire-vegetation bistability, and capillary river carving.
- **Pure Blood WASM Client (`wasm/` -> `web/blood_client.wasm`):** Camera physics, touch pinch-to-zoom, 32-ink palette, blue-noise tile, and botanical specimen plates with species key, floral formula, Ellenberg coordinates, and lineage.
- **Standalone WebGPU Renderer (`web/shaders/*.wgsl`):** Persistent 6-layer `r32uint` atlas, multi-scale towering trees, woody bushes, arching meadow grass tussocks, wind waves, cursor-brush springs, and 10 per-guild botanical death animations.
- **Four Physical Tools (`1` to `4`):** `Inspect` (cursor lantern + specimen plate), `Fireball` (stackable wildfires), `Spring` (emergent downhill rivers), and `Breed` (local downwind radius re-breeding).

## Build & Run Locally

Requires [Blood](https://blood-lang.org/), `lld` (`wasm-ld`), and [Bun](https://bun.sh/) (for web tests).

```sh
./scripts/build.sh
./blood-garden serve 8087
```

Run tests:

```sh
(cd engine-wasm && blood test --release)
(cd wasm && blood test)
bun test web/
```

## Deployment
Pushes to `main` auto-deploy `web/` to **[https://blood-garden.vercel.app](https://blood-garden.vercel.app)** via Vercel.
