const bayer = array<u32, 16>(0,8,2,10, 12,4,14,6, 3,11,1,9, 15,7,13,5);
fn studio() -> bool { return frame.plateGalleryMode!=0u || frame.plateSlot>=0; }
fn worldPx(p: vec2i) -> vec2i { return p + vec2i(i32(frame.packed & 63u), i32((frame.packed >> 8u) & 63u)); }
fn worldAt(p: vec2i) -> vec2f { return frame.anchor + (frame.cameraPx + vec2f(p-screen/2) + 0.5)/frame.pitch; }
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
fn canCast() -> bool { return drawSide()>=6. && !studio(); }
fn winner(p: vec2i) -> u32 {
    if any(p<vec2i(0)) || any(p>=screen) { return 0u; }
    return atomicLoad(&visibility[p.y*screen.x+p.x]);
}
fn rootY(slot: u32) -> f32 { return f32(views[slot].origin.y + drawBox()/2) + drawSide()*(61./128.); }
fn castShadow(foot: vec2f, h0: f32, skip: u32, toLight: vec2f, jitter: f32) -> f32 {
    let step = drawSide()/9.;
    for (var i=0; i<9; i++) {
        let h = h0+(f32(i)+0.35+0.65*jitter)*step;
        let point = foot+toLight*(h-h0);
        let key = winner(vec2i(floor(point-vec2f(0.,h))));
        let slot = key & 0x7ffffu;
        if key!=0u && slot!=skip && abs(rootY(slot)-point.y)<max(1.5,step) { return 1.-0.38*h/drawSide(); }
    }
    return 0.;
}
fn contactAO(p: vec2i) -> f32 {
    var ao = 0.;
    let radius = max(1,i32(drawSide()/20.));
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
fn valleyFog(w: vec2f) -> f32 {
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
    return (frame.pointer*vec2f(screen)-foot)/max(32.,1.35*drawSide());
}
struct Light {
    sunSlope: vec2f, sun: f32, lamp: f32, fog: f32, dew: f32, golden: f32, twilight: f32,
}
fn illumination(p: vec2i, key: u32, grain: f32) -> Light {
    let t = clamp(frame.timeOfDay,0.,1.);
    let fogW = 1.-smoothstep(0.,0.28,t);
    let cloudW = smoothstep(0.05,0.25,t)*(1.-smoothstep(0.55,0.78,t));
    let hour = (t-0.68)/0.16;
    let goldenW = exp(-hour*hour);
    let twilightW = smoothstep(0.72,0.98,t);
    let noon = vec2f(-0.55,-0.35);
    let morning = mix(vec2f(1.35,-0.55),noon,smoothstep(0.,0.35,t));
    let sunSlope = mix(morning,vec2f(-1.75,-0.55),smoothstep(0.35,0.72,t));
    let w = worldAt(p);
    var fog = 0.;
    if fogW>0. && !studio() { fog = fogW*valleyFog(w)*(0.65+0.35*valueNoise(w/9.+frame.time*0.03)); }
    var sun = 1.-twilightW;
    if cloudW>0. { sun *= 1.-0.23*cloudW*(1.-cloudSun(w)); }
    let slot = key & 0x7ffffu;
    var height = 0.;
    if key!=0u { height = max(0.,rootY(slot)-f32(p.y)); }
    let foot = vec2f(p)+vec2f(0.,height);
    let skip = select(0xffffffffu,slot,key!=0u);
    var lamp = 0.;
    if frame.lanternOn != 0u {
        let d = (frame.pointer*vec2f(screen)-vec2f(p))/lampRadius();
        lamp = 1./(1.+dot(d,d));
        if canCast() && lamp>0.035 { lamp *= 1.-0.91*castShadow(foot,height,skip,lampSlope(foot),grain); }
    }
    if canCast() {
        if sun>0. {
            let slope = sunSlope + vec2f(0.,(grain-0.5)*fogW*0.32);
            sun *= 1.-(0.78-0.28*fogW)*castShadow(foot,height,skip,slope,grain);
        }
        if key==0u {
            let contact = 1.-contactAO(p);
            sun *= contact;
            lamp *= contact;
        }
    }
    return Light(sunSlope,sun,lamp,fog,fogW,goldenW,twilightW);
}
fn litGround(p: vec2i, light: Light, grain: f32) -> u32 {
    let paper = ground(p);
    if paper==0u { return 0u; }
    if light.twilight>0. && grain<light.twilight*firefly(p) { return 13u; }
    let warmth = light.lamp*light.lamp;
    if grain<0.085*warmth { return select(15u,13u,grain<0.014*warmth); }
    if grain<0.52*light.fog { return select(7u,24u,grain<0.045*light.fog); }
    let shade = (0.76-0.20*light.twilight)*(1.-light.sun)*(1.-0.74*light.lamp);
    if grain<shade { return select(0u,7u,paper==7u || grain<0.12*light.twilight); }
    if grain>1.-0.032*light.golden*light.sun { return 15u; }
    return paper;
}
// Clear picks only for actual holes. A lit plant can share its paper's ink.
fn revealPaper(p: vec2i, paper: u32) -> u32 {
    atomicStore(&visibility[p.y * screen.x + p.x], 0u);
    return paper;
}
fn plantInk(p: vec2i, slot: u32, paper: u32, light: Light) -> u32 {
    let v = views[slot];
    let usedRung = v.tile >> 24u;
    let s = plateSide(v);
    var d = p - v.origin;
    let dx = sway(slot,sourceRow(v,d.y),s);
    d.x -= dx;
    let seed = hash(slot + 1u);
    let grain = stipple(d - drawBox()/2, seed);
    let neighbour = frame.plateSlot >= 0 && !focused(slot);
    let g = genome(slot);
    let bloom = unpack2x16unorm(v.pose.z).y;
    var hit = PlateHit(d,0u);
    if usedRung != 0u { hit = samplePlate(v,d); }
    let m = hit.ink;
    let local = hit.p;
    var organ = inkOrgan(m);
    var ramp = inkRamp(m);
    let angle = f32((m >> 16u) & 127u) * (6.2831853 / 127.);
    let perp = vec2f(-sin(angle), cos(angle));
    let line = 0.5 + 0.46 * sin(dot(vec2f(local), perp) * 2.37 + f32(seed & 7u));
    var density = f32(m & 255u) / 255.;
    var threshold = grain;
    if (usedRung <= 1u) {
        let cover = smoothstep(0.,0.30,v.growth)*(1.-unpack2x16unorm(v.pose.w).x);
        if grain>=cover { return revealPaper(p,paper); }
        let head = select(local.y == 0 || (seed & 3u) == 0u, organ == 4u, usedRung == 1u);
        let pigment = token(g, 11u);
        let variation = f32((seed >> 16u) & 255u) / 255.;
        if (head && pigment != 0u && f32(seed >> 24u) < bloom * 256.) {
            organ = 4u;
            ramp = pigment;
            density = select(0.14, 0.38, pigment == 2u) + 0.16 * variation;
        } else {
            if ((usedRung == 1u || local.y == 0) && grain < 0.34 && !neighbour) { return revealPaper(p, paper); }
            organ = 2u;
            ramp = 0u;
            density = mix(0.21,0.73+0.19*variation,smoothstep(0.1,0.5,v.growth));
        }
    } else {
        if (m & HEAD)==0u && ramp==0u {
            density -= 0.23*(1.-smoothstep(0.,0.10,v.growth-inkGate(m)));
        }
        density += -0.072 * dot(perp, vec2f(-0.6, -0.8)) + 0.05 * (f32(local.y) / f32(s) - 0.5);
        if (organ <= 2u || (organ == 3u && ramp == 0u)) { threshold = line; }
        else { density += 0.2 * (1. - bloom); }
        if (focused(slot)) {
            if (organ == 2u && density > 0.84 && light.lamp < 0.1) { return 6u; }
            if (organ == 1u) { density *= 0.62; }
            else if (density < 0.65) { density *= 0.8; }
        }
    }
    let depthLocal = f32(inkLayer(m))/255.;
    let n = bladeNormal(angle,depthLocal);
    let nl = dot(n,normalize(vec3f(light.sunSlope,-0.72)));
    let rim = pow(max(0.,1.-abs(nl)),3.);
    let dim = select(1.,0.35,ramp==1u);
    let glow = light.golden*light.sun;
    if organ==6u && grain<0.55*light.dew { return 12u; }
    if grain<glow*rim*0.16 { return 13u; }
    density += dim*(0.23*(1.-light.sun)+light.twilight*(0.05-0.16*rim));
    density -= glow*(0.41*transmit(organ,nl,depthLocal)+0.14*rim);
    density += light.dew*(0.09-0.13*rim)-0.23*light.fog;
    if light.lamp>0. {
        let delta = frame.pointer*vec2f(screen)-vec2f(p);
        let shine = max(0.,dot(n,normalize(vec3f(delta,38.))));
        if grain<light.lamp*shine*0.12 { return 13u; }
        density -= light.lamp*(0.19+0.32*shine);
    }
    if usedRung>=2u && organ==4u && grain<0.46*light.twilight*(1.-light.lamp) {
        let above = d+vec2i(dx-sway(slot,sourceRow(v,d.y-1),s),-1);
        if samplePlate(v,above).ink==0u { return 24u; }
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
    if key==0u || (views[key & 0x7ffffu].tile >> 24u)<=1u { paper = litGround(p,light,grain); }
    var ink = paper;
    if (key != 0u) {
        ink = plantInk(p, key & 0x7ffffu, paper, light);
    }
    if (frame.plateSlot >= 0 && frame.plateGalleryMode == 0u && reticle(p)) {
        ink = 12u;
    }
    textureStore(resolved, p, inks.rgb[ink]);
}
