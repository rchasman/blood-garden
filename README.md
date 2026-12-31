# blood-garden

Live demo: **[https://blood-garden.vercel.app](https://blood-garden.vercel.app)**

![blood-garden live WebGPU botanical transect](docs/screenshot.png)

`blood-garden` is a **524,288-plant** living botanical transect (`0 m` coastal salt marsh to `2,400 m` alpine scree) driven by a **7,456-parameter (29.8 KB) transformer** written in pure [Blood](https://blood-lang.org/) (`0.0.28`), compiled to zero-import SIMD128 WebAssembly, and rendered in 32 dithered herbarium inks on WebGPU.

## Inspiration & Lineage
- **[vixhal-baraiya/microgpt-blood](https://github.com/vixhal-baraiya/microgpt-blood)** (and Andrej Karpathy's [microgpt](https://gist.github.com/karpathy/8627fe009c40f57531cb18360106ce95)): inspired the minimal 1-layer pure-Blood transformer trained from scratch directly inside the browser.
- **[anomalyco/blood](https://github.com/anomalyco/blood)** (`blood-lang.org`): compile-time ownership checks, capability-scoped packages (`caps: []`), SIMD128 WebAssembly (`wasm32-unknown-unknown`), and zero-GC native concurrency.
- **Alexander von Humboldt's *Naturgemälde*** (1807): ecological altitude zonation from coastal marsh through temperate broadleaf and conifer woods to alpine scree.

## Architecture
- **Shared Pure-Blood Core (`core/`, `garden_core`, `caps: []`):** Zero-capability, zero-`std.Unsafe` simulation engine shared by both the native server and browser WASM engine — 7,456-parameter transformer with K/V-only prefix training, exact prefix trie + SIMD `popcount` sampling (**`129M tok/s`** in-browser across 6 Web Workers, **`96M tok/s`** native on 18 threads), Janzen-Connell spatial diversity, branchless `u16` SIMD Beer-Lambert canopy light, FIFO priority-flood downhill river hydrology, wildfire bistability, seed rain, and pollinators/frogs.
- **Pure-Blood WASM Engine (`engine-wasm/` -> `web/blood_engine.wasm`):** Zero WASM imports, trains from scratch in browser Web Workers and decodes 524,288 unique plants across 112 genera (~250 species).
- **Pure-Blood WASM Client (`wasm/` -> `web/blood_client.wasm`):** Zero WASM imports; owns camera physics, touch pinch-to-zoom, 32-ink palette, blue-noise tile, transition-cause bitflags, and botanical specimen plates (species key, floral formula, Ellenberg coordinates, lineage).
- **Standalone WebGPU Renderer (`web/shaders/*.wgsl`):** Strictly 8 storage buffers (`resolve_dither.wgsl`), persistent 6-layer `r32uint` atlas, multi-scale canopy trees, Champagnat/sympodial woody shrubs, staggered meadow grass drifts, two-phase whitewater rapids, workgroup 8x8 tile fire-skip, wind waves, and 10 per-guild botanical senescence animations.
- **Four Physical Tools (`1` to `4`):** `Inspect` (cursor lantern + botanical specimen plate), `Fireball` (stackable wildfires), `Spring` (20 Hz progressive downhill rivers with elevation-zoned riparian guilds), and `Breed` (warm-started local downwind radius re-breeding).

## Build & Run Locally

Requires [Blood](https://blood-lang.org/) (`0.0.28`), `lld` (`wasm-ld`), and [Bun](https://bun.sh/) (for web/Metal tests).

```sh
./scripts/build.sh
./blood-garden serve 8087
```

Run tests:

```sh
blood check && blood test --release && blood lint
(cd wasm && blood check && blood test && blood lint)
bun test web/
```

## License

[MIT](LICENSE)
