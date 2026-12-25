const bayer = array<u32, 16>(0,8,2,10, 12,4,14,6, 3,11,1,9, 15,7,13,5);
fn studio() -> bool { return frame.plateGalleryMode!=0u || frame.plateSlot>=0; }
fn worldPx(p: vec2i) -> vec2i { return p+vec2i(floor(frame.cameraPx)); }
fn worldAt(p: vec2i) -> vec2f { return (vec2f(p-screen/2)+frame.cameraPx+0.5)/frame.pitch; }
fn inGarden(w: vec2f) -> bool { return all(w>=vec2f(0.)) && all(w<vec2f(1024.,512.)); }
fn habitatAt(c: vec2i) -> u32 {
    let cell = clamp(c,vec2i(0),vec2i(1023,511));
    let slot = cell.y*1024+cell.x;
    let g = pendingGenomes[slot];
    if g.w==0u { return habitat[slot]; }
    return g.x;
}
fn ground(p: vec2i) -> u32 {
    if studio() || !inGarden(worldAt(p)) { return 0u; }
    let h = habitatAt(vec2i(worldAt(p)));
    let elev = h & 255u;
    let moist = (h >> 8u) & 255u;
    let soil = (h >> 16u) & 255u;
    let sun = h >> 24u;
    let lattice = vec2u(worldPx(p));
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
// Material and light profiles from experiments/vgpu-lighting.
fn bladeNormal(veinAngle: f32, depthLocal: f32) -> vec3f {
    return normalize(vec3f(-sin(veinAngle), cos(veinAngle), 0.18 + depthLocal));
}
fn transmit(organId: u32, nl: f32, depthLocal: f32) -> f32 {
    return select(0., max(-nl,0.) * (1. - 0.65*depthLocal), organId == 4u);
}
fn canCast() -> bool { return frame.rung>=2u && frame.overlay==0u && !studio(); }
fn winner(p: vec2i) -> u32 {
    if any(p<vec2i(0)) || any(p>=screen) { return 0u; }
    return atomicLoad(&visibility[p.y*screen.x+p.x]);
}
fn rootY(slot: u32) -> f32 { return f32(views[slot].origin.y)+f32(side())*(125./128.); }
fn castShadow(foot: vec2f, h0: f32, skip: u32, toLight: vec2f, jitter: f32) -> f32 {
    let step = f32(side())/9.;
    for (var i=0; i<9; i++) {
        let h = h0+(f32(i)+0.35+0.65*jitter)*step;
        let point = foot+toLight*(h-h0);
        let key = winner(vec2i(floor(point-vec2f(0.,h))));
        let slot = key & 0x7ffffu;
        if key!=0u && slot!=skip && abs(rootY(slot)-point.y)<max(1.5,step) { return 1.-0.38*h/f32(side()); }
    }
    return 0.;
}
fn contactAO(p: vec2i) -> f32 {
    var ao = 0.;
    let radius = max(1,i32(side()/20u));
    for (var i= -1; i<=1; i++) {
        let key = winner(p+vec2i(i*radius,-radius));
        if key!=0u && abs(rootY(key & 0x7ffffu)-f32(p.y))<f32(radius)*2. { ao+=0.22; }
    }
    return ao;
}
fn cloudSun(w: vec2f) -> f32 {
    let q = w/32.+frame.time*vec2f(-0.036,0.012);
    return smoothstep(0.32,0.68,0.55*valueNoise(q)+0.30*valueNoise(2.17*q)+0.15*valueNoise(5.4*q));
}
fn basin(c: vec2i) -> f32 {
    let h = habitatAt(c);
    return (1.-smoothstep(1.,5.,f32(h & 255u)))*smoothstep(2.,7.,f32((h>>8u)&255u));
}
fn valley(w: vec2f) -> f32 {
    let c = vec2i(floor(w-0.5));
    let f = fract(w-0.5);
    return mix(mix(basin(c),basin(c+vec2i(1,0)),f.x),mix(basin(c+vec2i(0,1)),basin(c+1),f.x),f.y);
}
fn firefly(p: vec2i) -> f32 {
    let w = worldAt(p);
    let spacing = 4.;
    let c = vec2i(floor(w/spacing));
    let seed = hash(u32(c.x)+u32(c.y)*1024u);
    let home = (vec2f(c)+0.22+0.56*vec2f(dna01(seed,2u),dna01(seed,3u)))*spacing;
    let h = habitatAt(vec2i(home));
    if (seed & 3u)!=0u || !inGarden(home) || ((h>>8u)&255u)<4u || (h&255u)>4u { return 0.; }
    let t = frame.time+6.28*dna01(seed,4u);
    let pos = home+spacing*0.11*vec2f(sin(t*0.56),cos(t*0.81));
    return (0.52+0.48*sin(2.1*t))*(1.-smoothstep(0.6,2.5,length(w-pos)*frame.pitch));
}
fn lampRadius() -> f32 { return clamp(4.*frame.pitch,72.,240.); }
fn lampSlope(foot: vec2f) -> vec2f {
    return (frame.pointer*vec2f(screen)-foot)/max(32.,1.35*f32(side()));
}
fn illumination(p: vec2i, key: u32, grain: f32) -> f32 {
    let w = worldAt(p);
    if frame.lightMode==4u { return valley(w)*(0.65+0.35*valueNoise(w/9.+frame.time*0.03)); }
    if frame.lightMode==5u { return 0.; }
    var sunSlope = select(vec2f(-0.55,-0.35),vec2f(-1.7,-0.55),frame.lightMode==1u);
    var light = 1.;
    if frame.lightMode==2u { light = cloudSun(w); }
    let slot = key & 0x7ffffu;
    var height = 0.;
    if key!=0u { height = max(0.,rootY(slot)-f32(p.y)); }
    let foot = vec2f(p)+vec2f(0.,height);
    if frame.lightMode==3u {
        let d = (frame.pointer*vec2f(screen)-vec2f(p))/lampRadius();
        light = 1./(1.+dot(d,d));
        sunSlope = lampSlope(foot);
    }
    if canCast() && light>0.035 {
        light *= 1.-0.78*castShadow(foot,height,select(0xffffffffu,slot,key!=0u),sunSlope,grain);
        if key==0u { light *= 1.-contactAO(p); }
    }
    return light;
}
fn litGround(p: vec2i, light: f32, grain: f32) -> u32 {
    let paper = ground(p);
    if paper==0u { return 0u; }
    switch frame.lightMode {
        case 3u: {
            if grain<0.085*light*light { return select(15u,13u,grain<0.014*light); }
            if grain>0.33+0.67*light { return 0u; }
        }
        case 4u: { if grain<light*0.52 { return select(7u,24u,grain<light*0.045); } }
        case 5u: {
            if grain<firefly(p) { return 13u; }
            if grain<0.56 { return select(0u,7u,paper==7u); }
        }
        default: { if grain<(1.-light)*0.76 { return select(0u,2u,paper>=4u); } }
    }
    return paper;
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
    let bloom = unpack2x16unorm(v.pose.z).y;
    var m = 0u;
    if (frame.rung != 0u) { m = grownInk(v, local); }
    var organ = inkOrgan(m);
    var ramp = inkRamp(m);
    let angle = f32((m >> 16u) & 127u) * (6.2831853 / 127.);
    let perp = vec2f(-sin(angle), cos(angle));
    let line = 0.5 + 0.46 * sin(dot(vec2f(local), perp) * 2.37 + f32(seed & 7u));
    var density = f32(m & 255u) / 255.;
    var threshold = grain;
    if (frame.rung <= 1u) {
        let cover = smoothstep(0.,0.30,v.growth)*(1.-unpack2x16unorm(v.pose.w).x);
        if grain>=cover { return revealPaper(p,paper); }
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
            density = mix(0.21,0.73+0.19*variation,smoothstep(0.1,0.5,v.growth));
        }
    } else {
        if (m & HEAD)==0u && ramp==0u {
            density -= 0.23*(1.-smoothstep(0.,0.10,v.growth-inkGate(m)));
        }
        density += -0.072 * dot(perp, vec2f(-0.6, -0.8)) + 0.05 * (f32(local.y) / f32(side()) - 0.5);
        if (organ <= 2u || (organ == 3u && ramp == 0u)) { threshold = line; }
        else { density += 0.2 * (1. - bloom); }
        if (focused(slot)) {
            if (frame.lightMode == 0u && organ == 2u && density > 0.84) { return 6u; }
            if (organ == 1u) { density *= 0.62; }
            else if (density < 0.65) { density *= 0.8; }
        }
    }
    let depthLocal = f32(inkLayer(m))/255.;
    let n = bladeNormal(angle,depthLocal);
    let nl = dot(n,normalize(vec3f(-1.7,-0.55,-0.72)));
    let rim = pow(max(0.,1.-abs(nl)),3.);
    let dim = select(1.,0.35,ramp==1u);
    switch frame.lightMode {
        case 1u: {
            let back = transmit(organ,nl,depthLocal);
            if grain<light*rim*0.16 { return 13u; }
            density += dim*0.28*(1.-light)-light*(0.41*back+0.14*rim);
        }
        case 2u: { density += dim*0.32*(1.-light)-0.13*light; }
        case 3u: {
            let delta = frame.pointer*vec2f(screen)-vec2f(p);
            let shine = max(0.,dot(n,normalize(vec3f(delta,38.))));
            if grain<light*shine*0.09 { return 13u; }
            density += dim*0.43*(1.-light)-light*(0.19+0.32*shine);
        }
        case 4u: {
            if organ==6u && grain<0.55 { return 12u; }
            density += 0.09-light*0.23-0.13*rim;
        }
        case 5u: {
            let above = local+vec2i(1+sway(slot,local.y)-sway(slot,local.y-1),-1);
            if frame.rung>=2u && grain<0.46 && grownInk(v,above)==0u { return 24u; }
            density += dim*(0.28-0.16*rim);
        }
        default: { density += dim*0.23*(1.-light); }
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
    let grain = stipple(worldPx(p),0u);
    let light = illumination(p,key,grain);
    var paper = 0u;
    if key==0u || !canCast() { paper = litGround(p,light,grain); }
    var ink = paper;
    if (key != 0u) {
        ink = plantInk(p, key & 0x7ffffu, paper, light);
    }
    if (frame.plateSlot >= 0 && frame.plateGalleryMode == 0u && reticle(p)) {
        ink = 12u;
    }
    textureStore(resolved, p, inks.rgb[ink]);
}
