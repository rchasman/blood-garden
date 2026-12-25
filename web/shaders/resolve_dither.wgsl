const bayer = array<u32, 16>(0,8,2,10, 12,4,14,6, 3,11,1,9, 15,7,13,5);
fn ground(p: vec2i) -> u32 {
    if (frame.plateGalleryMode != 0u) { return 0u; }
    let world = (vec2f(p - screen/2) + frame.cameraPx + 0.5) / frame.pitch;
    if (any(world < vec2f(0.)) || any(world >= vec2f(1024., 512.))) { return 0u; }
    let cell = vec2u(world);
    let i = cell.y * 1024u + cell.x;
    let h = habitat[i];
    let elev = h & 255u;
    let moist = (h >> 8u) & 255u;
    let soil = (h >> 16u) & 255u;
    let sun = f32(h >> 24u);
    let lattice = vec2u(p + vec2i(frame.cameraPx));
    let test = bayer[(lattice.x & 3u) + (lattice.y & 3u) * 4u];
    // Drypoint ticks on the uphill side of elevation boundaries.
    if (cell.x > 0u && (habitat[i-1u] & 255u) != elev && fract(world.x) * frame.pitch < 1. &&
        (lattice.y & 7u) < 3u) { return 3u; }
    if (moist >= 6u && elev <= 1u) { return select(7u, 1u, test < 3u); }
    if (elev == 0u && moist <= 4u) { return select(1u, 2u, test < 4u); }
    if (elev >= 6u) { return select(2u, 3u, test < 3u + elev - 6u); }
    if (soil >= 5u) { return select(2u, 1u, test < 7u); }
    return select(2u, 3u, f32(test) < 3. + f32(moist) + (7. - sun) * 0.7);
}
fn stipple(p: vec2i, seed: u32) -> f32 {
    let q = vec2u(p) + vec2u(seed, seed >> 8u);
    return (f32(noise[(q.x & 63u) + (q.y & 63u) * 64u]) + 0.5) / 256.;
}
fn rampInk(ramp: u32, tone: f32, threshold: f32) -> u32 {
    // Whites occupy the ivory end of the gold plate; orange overprints
    // occupy the light vermilions. Never cross a four-ink boundary.
    var density = tone;
    if (ramp == 1u) { density = 0.19 * tone + 0.49 * smoothstep(0.55, 0.93, tone); }
    if (ramp == 6u) { density *= 0.73; }
    let shade = clamp(density, 0., 1.) * 3.;
    let step = min(3u, u32(shade) + select(0u, 1u, fract(shade) > threshold));
    return inks.ramps[ramp][step];
}
fn plantInk(p: vec2i, slot: u32, paper: u32) -> u32 {
    let v = views[slot];
    var local = p - v.origin;
    local.x -= sway(slot, local.y);
    let seed = hash(slot + 1u);
    let grain = stipple(local, seed);
    if (frame.plateSlot >= 0 && !focused(slot)) {
        let distanceFromPlate = length(vec2f(p - screen/2));
        if (grain < 1. - 0.14 * smoothstep(66., 156., distanceFromPlate)) { return 0u; }
    }
    if (frame.overlay != 0u && !focused(slot) && grain < 0.74) { return paper; }
    let g = genome(slot);
    let bloom = openness(g, slot);
    if (frame.rung == 0u) {
        let petal = local.y == 0 && grain < bloom;
        let ramp = select(0u, token(g, 11u), petal);
        let baseTone = select(0.47, 0.29, petal);
        return rampInk(ramp, baseTone + 0.23 * f32((seed >> 16u) & 255u) / 255., grain);
    }
    let m = material(v, local);
    let organ = (m >> 12u) & 15u;
    let ramp = (m >> 8u) & 7u;
    let angle = f32((m >> 16u) & 255u) * (6.2831853 / 255.);
    let vein = vec2f(cos(angle), sin(angle));
    let perp = vec2f(-vein.y, vein.x);
    // Slant the plate toward warm light falling from its upper left. Tint by
    // changing ink density only; RGB mixing would introduce unprinted colours.
    let sun = dot(perp, vec2f(-0.6, -0.8));
    var tone = f32(m & 255u) / 255. - 0.072 * sun + 0.05 * (f32(local.y) / f32(side()) - 0.5);
    var threshold = grain;
    if (organ <= 2u || (organ == 3u && ramp == 0u)) {
        let line = sin(dot(vec2f(local), perp) * 2.37 + f32(seed & 7u));
        threshold = 0.5 + 0.46 * line;
    } else {
        tone += 0.2 * (1. - bloom);
    }
    return rampInk(ramp, tone, threshold);
}
@compute @workgroup_size(8, 8)
fn resolveDither(@builtin(global_invocation_id) id: vec3u) {
    let p = vec2i(id.xy);
    let key = atomicLoad(&visibility[id.y * 1280u + id.x]);
    var ink = ground(p);
    if (frame.plateSlot >= 0) {
        let margin = smoothstep(66., 156., length(vec2f(p - screen/2)));
        if (stipple(p, 0u) < 1. - 0.07 * margin) { ink = 0u; }
    }
    if (key != 0u) { ink = plantInk(p, key & 0x7ffffu, ink); }
    textureStore(resolved, p, inks.rgb[ink]);
}
