fn stamp(slot: u32, pixel: vec2i, layer: u32) {
    if (any(pixel < vec2i(0)) || any(pixel >= screen)) { return; }
    // Invert minima so all four bounds start at zero on a cleared buffer.
    if (frame.plateGalleryMode == 0u && i32(slot) == frame.plateSlot) {
        atomicMax(&jobs.left, u32(screen.x - pixel.x));
        atomicMax(&jobs.top, u32(screen.y - pixel.y));
        atomicMax(&jobs.right, u32(pixel.x));
        atomicMax(&jobs.bottom, u32(pixel.y));
    }
    // Reserve depth zero so that even slot 0 has a nonzero visibility key.
    let depth13 = select(1u + (slot >> 10u) * 15u + (layer >> 4u), 8191u, focused(slot));
    atomicMax(&visibility[pixel.y * screen.x + pixel.x], (depth13 << 19u) | slot);
}

// Both passes consume only cullRecruit's living prefix. Stale views and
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

@compute @workgroup_size(8, 8)
fn splatTiles(@builtin(global_invocation_id) id: vec3u) {
    let task = pixelJob(id,u32(drawBox()));
    if (task.z >= atomicLoad(&jobs.visibleCount)) { return; }
    let slot = jobs.visible[task.z];
    let v = views[slot];
    let d = vec2i(task.xy);
    let hit = samplePlate(v,d);
    if (hit.ink != 0u) {
        let dx = sway(slot, sourceRow(v,d.y), plateSide(v));
        stamp(slot, v.origin + d + vec2i(dx, 0), inkLayer(hit.ink));
    }
}
