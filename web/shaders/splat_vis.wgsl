fn stamp(slot: u32, pixel: vec2i, layer: u32) {
    if (any(pixel < vec2i(0)) || any(pixel >= screen)) { return; }
    // Invert minima so all four bounds start at zero on a cleared buffer.
    if focused(slot) {
        atomicMax(&jobs.left, u32(screen.x - pixel.x));
        atomicMax(&jobs.top, u32(screen.y - pixel.y));
        atomicMax(&jobs.right, u32(pixel.x));
        atomicMax(&jobs.bottom, u32(pixel.y));
    }
    // Reserve depth zero so that even slot 0 has a nonzero visibility key.
    let depth13 = select(1u + (slot >> 10u) * 15u + (layer >> 4u), 8191u, focused(slot));
    atomicMax(&visibility[pixel.y * screen.x + pixel.x], (depth13 << 19u) | slot);
}

// Each pass consumes only cullRecruit's living prefix. Stale views and
// atlas tiles from a previous checkpoint must never be stamped directly.
@compute @workgroup_size(64)
fn splatOverview(@builtin(global_invocation_id) id: vec3u) {
    if (id.x >= atomicLoad(&jobs.visibleCount)) { return; }
    let slot = jobs.visible[id.x];
    let v = views[slot];
    let h = hash(slot + 1u);
    stamp(slot, v.origin + vec2i(1, 1), 80u);
    if ((h & 3u) != 0u) {
        stamp(slot, v.origin + vec2i(i32((h >> 8u) & 1u), 0), 180u);
    }
}

fn splatPlant(slot: u32, d: vec2i) {
    let v = views[slot];
    let hit = samplePlant(slot,v,d);
    if (hit.ink != 0u) {
        let dx = sway(slot, v, hit.p.y);
        stamp(slot, v.origin + d + vec2i(dx, 0), inkLayer(hit.ink));
    }
}

@compute @workgroup_size(8, 8)
fn splatTiles(@builtin(global_invocation_id) id: vec3u) {
    let task = pixelJob(id,u32(smallBox()));
    if (task.z >= atomicLoad(&jobs.visibleCount)) { return; }
    splatPlant(jobs.visible[task.z],vec2i(task.xy));
}

@compute @workgroup_size(8, 8)
fn splatCanopy(@builtin(global_invocation_id) id: vec3u) {
    let task = pixelJob(id,u32(treeBox()));
    if (task.z >= atomicLoad(&jobs.canopyCount)) { return; }
    splatPlant(jobs.canopy[task.z],vec2i(task.xy));
}

@group(0) @binding(17) var<storage, read> patchSlotsGpu: array<u32>;
@group(0) @binding(18) var<storage, read> patchGenomesGpu: array<vec4u>;
@group(0) @binding(19) var<uniform> scatterMeta: vec4u;
@group(0) @binding(20) var<storage, read_write> checkpointA: array<vec4u>;
@group(0) @binding(21) var<storage, read_write> checkpointB: array<vec4u>;

@compute @workgroup_size(64)
fn scatterPatch(@builtin(global_invocation_id) id: vec3u) {
    if id.x >= scatterMeta.x { return; }
    let slot = patchSlotsGpu[id.x];
    let genome = patchGenomesGpu[id.x];
    let published = scatterMeta.z;
    let uploading = scatterMeta.w != 0u;
    if published == 0u || uploading { checkpointA[slot] = genome; }
    if published == 1u || uploading { checkpointB[slot] = genome; }
    if scatterMeta.y != 0u { activeGenomes[slot] = vec4u(0u); }
}
