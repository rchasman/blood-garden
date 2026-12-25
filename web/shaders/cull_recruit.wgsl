// Generation zero is reserved. Compare serial numbers on the 1..255 ring.
fn newer(next: u32, old: u32) -> bool {
    let delta = (next + 255u - old) % 255u;
    return next != 0u && (old == 0u || (delta > 0u && delta <= 127u));
}
@compute @workgroup_size(128)
fn cullRecruit(@builtin(global_invocation_id) id: vec3u) {
    let slot = id.x;
    var state = plantState[slot];
    let next = pendingGenomes[slot];
    let old = activeGenomes[slot].w >> 24u;
    let next_gen = next.w >> 24u;
    if (state.flags == 0u) {
        let seed = hash(slot + 1u);
        state = PlantState(0., 12. + f32(seed & 255u) * (48. / 255.), seed, 1u);
    }
    if (old != 0u) { state.age += frame.dt * frame.mortalityRate; }
    let immediate = frame.immediateRecruit != 0u;
    if (next_gen == 0u) {
        if (immediate || old != 0u) { activeGenomes[slot] = next; }
        state.age = 0.;
    } else if (immediate || ((old == 0u || state.age > state.lifespan) && newer(next_gen, old))) {
        activeGenomes[slot] = next;
        if (immediate && old != 0u) {
            state.age = max(2.2, state.age);
        } else {
            state.age = 0.35 * f32(state.seed >> 16u) / 65535.;
        }
        if (!immediate) { atomicAdd(&jobs.recruitedTotal, 1u); }
    }
    plantState[slot] = state;
    if (frame.plateGalleryMode != 0u && slot >= frame.plateCount) { return; }
    let g = genome(slot);
    if (g.w >> 24u == 0u) { return; }
    let cell = vec2u(slot & 1023u, slot >> 10u);
    let jitter = (vec2f(vec2u(state.seed, state.seed >> 8u) & vec2u(255u)) / 255. - 0.5) * 0.58;
    var center = screen/2 + vec2i(round((vec2f(cell) + 0.5 + jitter) * frame.pitch) - frame.cameraPx);
    if (frame.plateGalleryMode != 0u) {
        if (frame.plateCount <= 5u) {
            center = screen/2 + vec2i((i32(slot) - i32(frame.plateCount)/2) * 208, 0);
        } else {
            let col = i32(slot % 5u);
            let row = i32(slot / 5u);
            center = screen/2 + vec2i((col - 2) * 212, (row * 2 - 1) * 145);
        }
    }
    let s = side();
    let origin = center - vec2i(i32(s / 2u));
    let pad = vec2i(i32(ceil(abs(frame.windPx))), 0);
    if (any(origin >= screen + pad) || any(origin + vec2i(i32(s)) <= -pad)) { return; }
    // Direct-mapped torus: even at the widest field of each octave, the
    // visible rectangle is narrower and shorter than a complete cache wrap.
    let stride = 4096u / s;
    let tile = (cell.y % stride) * stride + (cell.x % stride);
    let onto = select(clamp(state.age / 2.2, 0.0, 1.0), 1.0, focused(slot) || frame.plateGalleryMode != 0u);
    views[slot] = View(origin, tile, onto);
    jobs.visible[atomicAdd(&jobs.visibleCount, 1u)] = slot;
    if (frame.rung == 0u) { return; }
    let bucket = u32(round(openness(g, slot) * 7.));
    let ontoBucket = u32(round(onto * 7.0));
    let key = vec2u(slot | (bucket << 19u) | (frame.rung << 22u), (g.w >> 24u) | (ontoBucket << 8u));
    if (any(tags[tile] != key)) {
        tags[tile] = key;
        jobs.misses[atomicAdd(&jobs.missCount, 1u)] = slot;
    }
}

@compute @workgroup_size(1)
fn prepareDispatch() {
    let area = side() * side();
    dispatches[0] = 256u;
    dispatches[1] = (atomicLoad(&jobs.missCount) * area + 16383u) / 16384u;
    dispatches[2] = 1u;
    dispatches[3] = 256u;
    dispatches[4] = (atomicLoad(&jobs.visibleCount) * area + 16383u) / 16384u;
    dispatches[5] = 1u;
}
