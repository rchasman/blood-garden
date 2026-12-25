# Living Naturgemälde

Living Naturgemälde is a standalone European botanical transect with 524,288 plants. It extends from a salt marsh at sea level to alpine scree at 2,400 m. An extended `microgpt-blood` SIMD transformer generates the plants in pure Blood. A new, standalone WebGPU renderer uses WGSL shaders to draw a dithered-pixel herbarium.

## Quickstart

Install Blood 0.0.19 or later and Clang 16 or later. Use Chrome, Safari, or Edge with WebGPU enabled. The web tests also require Bun.

Build and run the full application from the repository root:

```sh
blood build --lto full -o naturgemalde && ./naturgemalde
```

Open [http://127.0.0.1:8080](http://127.0.0.1:8080). Drag to pan. Scroll to zoom. Select a plant to inspect it.

Run the benchmark and the Gate 1 check for legal trait combinations:

```sh
./naturgemalde bench
```

Run the Blood and web tests:

```sh
blood test && bun test web/
```

## Architecture

1. **Train and decode.** Blood trains the transformer on botanical records. The decoder uses multiple CPU cores in parallel to generate plants for the 1,024 × 512 grid.
2. **Stream.** The native Blood `pkg/http` server streams one 16-byte record per plant. Each record contains 15 genome tokens and a generation number. A full update is 8 MiB.
3. **Render.** WebGPU uses six passes for detail views and four for the overview. The renderer uses a 32-ink herbarium palette and a 64 × 64 blue noise tile for stippling. Copperplate engraving lines follow the veins of leaves and stems. A 4 × 4 Bayer pattern shades the terrain washes. The patterns stay fixed to the plants and terrain to prevent dither crawl.

Zoom seamlessly through seven levels (`k=0..6`), from the full transect to a 128 × 128 pixel specimen plate. With **Natural Mortality**, each plant dies before its replacement appears. **Instant Snap** replaces the full population at once.

See the [technical specification](docs/SPEC.md) for the genome layout and HTTP endpoints.

## Botany and ecology

The catalog contains 120 real European species in 48 genera and 16 families. Each site has an elevation band and three Ellenberg niche indicators: moisture (F), soil reaction (R), and light (L).

A 960-byte table stores legality masks for all 48 genera. Each mask limits the values of one trait. The masks enforce the betalain and anthocyanin exclusion rule. Only Amaranthaceae can have betalains, and this family cannot have anthocyanins.

Change the season to see which plants bloom. Open **Ecology** to apply **+2 °C Warming** or adjust **Canopy succession**. Choose a selection pressure and press **R** to retrain the model. The target for live retraining is less than one second.

## License and attribution

The transformer adapts [microgpt-blood](https://github.com/vixhal-baraiya/microgpt-blood) by Vishal (TheVixhal). See the [MIT license and copyright notice](src/microgpt.blood#L3-L24) for the upstream code.
