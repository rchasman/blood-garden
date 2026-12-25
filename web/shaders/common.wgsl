// Shared binary layout. The host prepends this file to each compute module.
struct Frame {
    cameraPx: vec2f, pitch: f32, season: f32,
    time: f32, dt: f32, mortalityRate: f32, windPx: f32,
    rung: u32, immediateRecruit: u32, plateSlot: i32, plateGalleryMode: u32,
    overlay: u32, custom: u32, lightMode: u32, plateCount: u32,
    pointer: vec2f, padding: vec2u,
    plates: array<vec4u, 10>,
    preview: vec4u,
}
struct PlantState { age: f32, lifespan: f32, seed: u32, flags: u32 }
struct View { origin: vec2i, tile: u32, growth: f32 }
struct Jobs {
    visibleCount: atomic<u32>, missCount: atomic<u32>, recruitedTotal: atomic<u32>,
    left: atomic<u32>, top: atomic<u32>, right: atomic<u32>, bottom: atomic<u32>,
    visible: array<u32, 524288>, misses: array<u32, 524288>,
}
@group(0) @binding(0) var<uniform> frame: Frame;
@group(0) @binding(1) var<storage, read_write> activeGenomes: array<vec4u>;
@group(0) @binding(2) var<storage, read> pendingGenomes: array<vec4u>;
@group(0) @binding(3) var<storage, read_write> plantState: array<PlantState>;
@group(0) @binding(4) var<storage, read_write> views: array<View>;
@group(0) @binding(5) var<storage, read_write> jobs: Jobs;
@group(0) @binding(6) var<storage, read_write> tags: array<vec2u>;
@group(0) @binding(7) var<storage, read_write> dispatches: array<u32>;
@group(0) @binding(8) var atlasOut: texture_storage_2d<r32uint, write>;
@group(0) @binding(9) var atlas: texture_2d<u32>;
@group(0) @binding(10) var<storage, read_write> visibility: array<atomic<u32>>;
@group(0) @binding(11) var<storage, read> habitat: array<u32>;
@group(0) @binding(12) var<storage, read> noise: array<u32>;
struct Inks { rgb: array<vec4f, 32>, ramps: array<vec4u, 8> }
@group(0) @binding(13) var<uniform> inks: Inks;
@group(0) @binding(14) var resolved: texture_storage_2d<rgba8unorm, write>;

const screen = vec2i(1280, 720);
fn hash(n: u32) -> u32 {
    var x = (n ^ (n >> 16u)) * 0x7feb352du;
    x = (x ^ (x >> 15u)) * 0x846ca68bu;
    return x ^ (x >> 16u);
}
fn token(g: vec4u, pos: u32) -> u32 {
    return (g[pos >> 2u] >> ((pos & 3u) * 8u)) & 255u;
}
fn focused(slot: u32) -> bool {
    return frame.plateGalleryMode != 0u || i32(slot) == frame.plateSlot;
}
fn genome(slot: u32) -> vec4u {
    if (frame.plateGalleryMode != 0u) { return frame.plates[slot]; }
    if (frame.custom != 0u && focused(slot)) { return frame.preview; }
    return activeGenomes[slot];
}
fn openness(g: vec4u, slot: u32) -> f32 {
    if (focused(slot)) { return 1.; }
    let delay = f32(token(g, 0u)) * 0.45;
    let distanceToPeak = abs(frame.season - f32(token(g, 13u)) - delay);
    return 1. - smoothstep(0.45, 3.6, distanceToPeak);
}
fn side() -> u32 { return 2u << frame.rung; }
fn tileBase(tile: u32) -> vec2u {
    let stride = 4096u / side();
    return vec2u(tile % stride, tile / stride) * side();
}
// Each dispatch row covers 256 workgroups of 8x8. Keep both axes below 65535.
fn pixelJob(id: vec3u) -> vec3u {
    let linear = id.y * 2048u + id.x;
    let s = side();
    return vec3u(linear % s, (linear / s) % s, linear / (s*s));
}
fn sway(slot: u32, row: i32) -> i32 {
    if (focused(slot) || frame.rung == 0u) { return 0; }
    let heightFrac = 1. - f32(row + 1) / f32(side());
    return i32(round(sin(frame.time + f32(slot & 1023u) * 0.43) * heightFrac * frame.windPx));
}
fn material(v: View, local: vec2i) -> u32 {
    let s = i32(side());
    if (any(local < vec2i(0)) || any(local >= vec2i(s))) { return 0u; }
    return textureLoad(atlas, tileBase(v.tile) + vec2u(local), 0).x;
}
