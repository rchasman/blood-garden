const bayer = array<u32, 16>(0,8,2,10, 12,4,14,6, 3,11,1,9, 15,7,13,5);
fn ground(p: vec2i) -> u32 {
    if (frame.plateGalleryMode != 0u || frame.plateSlot >= 0) { return 0u; }
    let world = (vec2f(p - screen/2) + frame.cameraPx + 0.5) / frame.pitch;
    if (any(world < vec2f(0.)) || any(world >= vec2f(1024., 512.))) { return 0u; }
    let cell = vec2u(world);
    let i = cell.y * 1024u + cell.x;
    let h = habitat[i];
    let elev = h & 255u;
    let moist = (h >> 8u) & 255u;
    let soil = (h >> 16u) & 255u;
    let sun = h >> 24u;
    let lattice = vec2u(p + vec2i(frame.cameraPx));
    let test = bayer[(lattice.x & 3u) + (lattice.y & 3u) * 4u];
    // The habitat already encodes meanders, canopy gaps and limestone strata.
    // Dither their exposure at the world-locked pitch, not by screen region.
    if (moist >= 6u && elev <= 1u) { return select(7u, 1u, test < 3u); }
    let exposure = i32(soil + sun) - i32(moist);
    if (elev >= 6u) {
        let scree = exposure + 1 + (i32(elev) - 6) * 5;
        return select(4u, 5u, i32(test) < clamp(scree, 2, 14));
    }
    if (elev == 5u) { return select(2u, 3u, i32(test) < exposure); }
    return select(1u, 2u, i32(test) < exposure + 3);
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
        // Leave the entire 128² engraving clear, then reveal only a sparse
        // impression of neighbouring silhouettes in the shadow greens.
        let margin = smoothstep(91., 215., length(vec2f(p - screen/2)));
        return select(0u, 11u, grain < 0.12 * margin);
    }
    if (frame.overlay != 0u && !focused(slot) && grain < 0.74) { return paper; }
    let g = genome(slot);
    let bloom = openness(g, slot);
    if (frame.rung <= 1u) {
        // One-dot specimens use their root as the flower. Use a separate
        // threshold for flowering so early blooms don't all get the dark ink.
        var head = local.y == 0 || (seed & 3u) == 0u;
        if (frame.rung == 1u) { head = ((material(v, local) >> 12u) & 15u) == 4u; }
        let pigment = token(g, 11u);
        let variation = f32((seed >> 16u) & 255u) / 255.;
        if (head && pigment != 0u && f32(seed >> 24u) < bloom * 256.) {
            let density = select(0.14, 0.38, pigment == 2u) + 0.16 * variation;
            return rampInk(pigment, density, grain);
        }
        // Break up the canopy without mixing RGB or dropping solitary roots.
        if ((frame.rung == 1u || local.y == 0) && grain < 0.34) { return paper; }
        return rampInk(0u, 0.73 + 0.19 * variation, grain);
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
    if (focused(slot)) {
        // Cut iron-gall notches into the deepest blade folds, never through
        // hairline pedicels. Lift the lit stems against the black plate.
        if (organ == 2u && tone > 0.84) { return 6u; }
        if (organ == 1u) { tone *= 0.62; }
        else if (tone < 0.65) { tone *= 0.8; }
    }
    return rampInk(ramp, tone, threshold);
}
@compute @workgroup_size(8, 8)
fn resolveDither(@builtin(global_invocation_id) id: vec3u) {
    let p = vec2i(id.xy);
    let index = id.y * 1280u + id.x;
    let key = atomicLoad(&visibility[index]);
    let paper = ground(p);
    var ink = paper;
    if (key != 0u) {
        ink = plantInk(p, key & 0x7ffffu, paper);
        // The picking readback must not report plants through stipple holes.
        if (ink == paper) { atomicStore(&visibility[index], 0u); }
    }
    textureStore(resolved, p, inks.rgb[ink]);
}
