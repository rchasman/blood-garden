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
// Material and light profiles from experiments/vgpu-lighting. q is in screen heights.
fn bladeNormal(veinAngle: f32, depthLocal: f32) -> vec3f {
    return normalize(vec3f(-sin(veinAngle), cos(veinAngle), 0.18 + depthLocal));
}
fn transmit(organId: u32, nl: f32, depthLocal: f32) -> f32 {
    return select(0., max(-nl,0.) * (1. - 0.65*depthLocal), organId == 4u);
}
fn shaft(q: vec2f, slope: f32, t: f32) -> f32 {
    let x = q.x - slope*q.y + 0.022*sin(t*0.34);
    let band = sin(18.*x+t*0.14) + 0.48*sin(41.*x-t*0.23) + 0.19*cos(127.*x);
    return smoothstep(0.25,1.4,band) * (1. - 0.75*q.y);
}
fn lantern(delta: vec2f, radius: f32) -> f32 {
    return 1. / (1. + dot(delta,delta)/(radius*radius));
}
fn mist(q: vec2f, t: f32) -> f32 {
    let y = q.y + 0.05*sin(q.x*6.+t*0.18) + 0.024*cos(q.x*13.-t*0.24);
    return smoothstep(0.24,0.88,y) * (0.67 + 0.33*sin(23.*y));
}
fn corona(distanceToDisc: f32) -> f32 {
    return exp(-abs(distanceToDisc)*14.) * smoothstep(-0.008,0.,distanceToDisc);
}
fn illumination(p: vec2i) -> f32 {
    let q = (vec2f(p) + 0.5) / f32(screen.y);
    switch frame.lightMode {
        case 2u: { return shaft(q, -0.52, frame.time); }
        case 3u: { return lantern(frame.pointer * vec2f(screen) - vec2f(p), 126.); }
        case 4u: { return 0.62 * mist(q, frame.time); }
        case 5u: { return corona(length(q - vec2f(1.48, 0.25)) - 0.164); }
        default: { return 0.; }
    }
}
fn lightPaper(p: vec2i, light: f32) -> u32 {
    let grain = stipple(p, 0u);
    switch frame.lightMode {
        case 2u: {
            let test = (f32(bayer[(p.x&3)+4*(p.y&3)]) + 0.5) / 16.;
            if (mix(grain, test, 0.42) < light * 0.52) { return 13u; }
        }
        case 3u: {
            if (light > 0.9985) { return 12u; }
            if (grain < light * 0.68) { return select(15u, 13u, light > 0.58); }
        }
        case 4u: {
            if (grain < light) { return select(7u, 24u, grain < 0.09 * light); }
        }
        case 5u: { return select(0u, rampInk(3u, 1. - light, grain), grain < light * 1.35); }
        default: {}
    }
    return ground(p);
}
// Clear picks only for actual holes. A lit plant can share its paper's ink.
fn revealPaper(p: vec2i, paper: u32) -> u32 {
    atomicStore(&visibility[p.y * screen.x + p.x], 0u);
    return paper;
}
fn plantInk(p: vec2i, slot: u32, paper: u32, light: f32) -> u32 {
    let v = views[slot];
    var local = p - v.origin;
    local.x -= sway(slot, local.y);
    let seed = hash(slot + 1u);
    let grain = stipple(local, seed);
    let neighbour = frame.plateSlot >= 0 && !focused(slot);
    if (!neighbour && frame.overlay != 0u && !focused(slot) && grain < 0.74) { return revealPaper(p, paper); }
    let g = genome(slot);
    let bloom = openness(g, slot);
    var m = 0u;
    if (frame.rung != 0u) { m = material(v, local); }
    var organ = (m >> 12u) & 15u;
    var ramp = (m >> 8u) & 7u;
    let angle = f32((m >> 16u) & 255u) * (6.2831853 / 255.);
    let perp = vec2f(-sin(angle), cos(angle));
    let line = 0.5 + 0.46 * sin(dot(vec2f(local), perp) * 2.37 + f32(seed & 7u));
    var density = f32(m & 255u) / 255.;
    var threshold = grain;
    if (frame.rung <= 1u) {
        let head = select(local.y == 0 || (seed & 3u) == 0u, organ == 4u, frame.rung == 1u);
        let pigment = token(g, 11u);
        let variation = f32((seed >> 16u) & 255u) / 255.;
        if (head && pigment != 0u && f32(seed >> 24u) < bloom * 256.) {
            organ = 4u;
            ramp = pigment;
            density = select(0.14, 0.38, pigment == 2u) + 0.16 * variation;
        } else {
            if ((frame.rung == 1u || local.y == 0) && grain < 0.34 && !neighbour) { return revealPaper(p, paper); }
            organ = 2u;
            ramp = 0u;
            density = 0.73 + 0.19 * variation;
        }
    } else {
        density += -0.072 * dot(perp, vec2f(-0.6, -0.8)) + 0.05 * (f32(local.y) / f32(side()) - 0.5);
        if (organ <= 2u || (organ == 3u && ramp == 0u)) { threshold = line; }
        else { density += 0.2 * (1. - bloom); }
        if (focused(slot)) {
            if (frame.lightMode == 0u && organ == 2u && density > 0.84) { return 6u; }
            if (organ == 1u) { density *= 0.62; }
            else if (density < 0.65) { density *= 0.8; }
        }
    }
    if (frame.lightMode != 0u) {
        let depthLocal = f32(m >> 24u) / 255.;
        let n = bladeNormal(angle, depthLocal);
        let nl = dot(n, normalize(vec3f(0.52, -0.65, -0.72)));
        let rim = 0.86 * pow(1. - abs(nl), 3.);
        switch frame.lightMode {
            case 1u: {
                let back = transmit(organ, nl, depthLocal);
                if (grain < back * 0.36) { return 13u; }
                density += 0.13 - 0.23 * nl - 0.69 * back - 0.38 * rim;
            }
            case 2u: {
                density += 0.22 - light * 0.8 - rim * 0.23;
                let test = (f32(bayer[(p.x&3)+4*(p.y&3)]) + 0.5) / 16.;
                threshold = mix(grain, test, 0.42);
            }
            case 3u: {
                let delta = frame.pointer * vec2f(screen) - vec2f(p);
                let shine = max(0., dot(n, normalize(vec3f(delta, 38.))));
                if (light > 0.9985) { return 12u; }
                if (organ == 2u && grain < light * shine * line * 0.86) { return 13u; }
                density += 0.6 - light * (0.88 + 0.64 * shine);
            }
            case 4u: {
                if (organ == 6u && ((m & 0xff00ffu) == 0u || grain < 0.06)) { return 12u; }
                if (grain < light * 0.32) { return select(7u, 24u, grain < 0.09 * light); }
                ramp = 5u;
                density += 0.26 - 0.54 * rim;
            }
            case 5u: {
                // Probe the atlas, not a neighbouring pixel's mutable picking key.
                let above = local + vec2i(1 + sway(slot, local.y) - sway(slot, local.y - 1), -1);
                let edge = frame.rung == 0u || material(v, above) == 0u;
                ramp = 3u;
                density = 1. - select(0., 0.62, edge) - 0.36 * rim * line;
            }
            default: {}
        }
    }
    // Ramps are ordered light to dark. Dim reflected light, not ink density.
    var tone = 1. - clamp(density, 0., 1.);
    if (neighbour) { tone *= 0.76; }
    return rampInk(ramp, 1. - tone, threshold);
}
fn reticle(p: vec2i) -> bool {
    let left = atomicLoad(&jobs.left);
    if (left == 0u) { return false; }
    let lo = screen - vec2i(i32(left), i32(atomicLoad(&jobs.top))) - 4;
    let hi = vec2i(i32(atomicLoad(&jobs.right)), i32(atomicLoad(&jobs.bottom))) + 4;
    let d = min(p - lo, hi - p);
    return all(d >= vec2i(0)) && all(d < vec2i(10)) && any(d == vec2i(0));
}
@compute @workgroup_size(8, 8)
fn resolveDither(@builtin(global_invocation_id) id: vec3u) {
    let p = vec2i(id.xy);
    let index = id.y * 1280u + id.x;
    let key = atomicLoad(&visibility[index]);
    let light = illumination(p);
    let paper = lightPaper(p, light);
    var ink = paper;
    if (key != 0u) {
        ink = plantInk(p, key & 0x7ffffu, paper, light);
    }
    if (frame.plateSlot >= 0 && frame.plateGalleryMode == 0u && reticle(p)) {
        ink = select(12u, 17u, frame.lightMode == 5u);
    }
    textureStore(resolved, p, inks.rgb[ink]);
}
