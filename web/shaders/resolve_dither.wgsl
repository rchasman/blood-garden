@group(0) @binding(16) var<storage, read> groundField: array<u32>;
const bayer = array<u32, 16>(0,8,2,10, 12,4,14,6, 3,11,1,9, 15,7,13,5);
fn studio() -> bool { return frame.plateSlot>=0; }
fn worldPx(p: vec2i) -> vec2i { return p + vec2i(i32(frame.packed & 63u), i32((frame.packed >> 8u) & 63u)); }
fn worldAt(p: vec2i) -> vec2f { return frame.anchor + (frame.cameraPx + vec2f(p-screen/2) + 0.5)/frame.pitch; }
fn inGarden(w: vec2f) -> bool { return all(w>=vec2f(0.)) && all(w<vec2f(1024.,512.)); }
fn stipple(p: vec2i, seed: u32) -> f32 {
    let q = vec2u(p) + vec2u(seed, seed >> 8u);
    let i = (q.x & 63u) + (q.y & 63u) * 64u;
    return (f32(noise[i >> 2u][i & 3u]) + 0.5) / 256.;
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
fn drawSide() -> f32 { return select(treeSide(), 2., frame.rung == 0u); }
fn canCast() -> bool { return drawSide()>=6. && !studio(); }
fn winner(p: vec2i) -> u32 {
    if any(p<vec2i(0)) || any(p>=screen) { return 0u; }
    return atomicLoad(&visibility[p.y*screen.x+p.x]);
}
fn rootY(slot: u32) -> f32 { return f32(views[slot].origin.y + rootAnchorFor(isCanopy(activeGenomes[slot])).y); }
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
fn lampRadius() -> f32 { return clamp(4.*frame.pitch,72.,240.); }
fn lampSlope(foot: vec2f, source: vec2f) -> vec2f {
    return (source-foot)/max(32.,1.35*drawSide());
}
struct Light { sun: f32, lamp: f32 }
fn illumination(p: vec2i, key: u32, grain: f32) -> Light {
    let sunSlope = vec2f(-0.55, -0.35);
    var sun = 1.-0.23*(1.-cloudSun(worldAt(p)));
    let slot = key & 0x7ffffu;
    var height = 0.;
    if key!=0u { height = max(0.,rootY(slot)-f32(p.y)); }
    let foot = vec2f(p)+vec2f(0.,height);
    let skip = select(0xffffffffu,slot,key!=0u);
    var lamp = 0.;
    if frame.lanternOn != 0u {
        let d = (frame.pointer*vec2f(screen)-vec2f(p))/lampRadius();
        lamp = 1.-smoothstep(0.,2.25,dot(d,d));
        if canCast() && lamp>0. { lamp *= 1.-0.72*castShadow(foot,height,skip,lampSlope(foot,frame.pointer*vec2f(screen)),grain); }
    }
    if canCast() {
        sun *= 1.-0.78*castShadow(foot,height,skip,sunSlope,grain);
        if key==0u {
            let contact = 1.-contactAO(p);
            sun *= contact;
            lamp *= contact;
        }
    }
    return Light(sun,lamp);
}
struct GroundCell { elev: f32, moist: f32, soil: f32, sun: f32, water: f32, cover: f32, nutrients: f32, flow: vec2f }
fn readGroundCell(c: vec2i) -> GroundCell {
    let q = clamp(c, vec2i(0), vec2i(1023, 511));
    let idx = q.y * 1024 + q.x;
    let h = pendingGenomes[idx].x;
    let gf = groundField[idx];
    let elev = h & 255u;
    let moist = (h >> 8u) & 255u;
    let soil = (h >> 16u) & 255u;
    let sun = h >> 24u;
    let isWater = select(0., 1., moist >= 7u || (moist >= 6u && elev <= 1u));
    let cover = 1. - f32(gf & 255u) / 7.;
    let nutrients = f32((gf >> 8u) & 255u) / 255.;
    let flow = (vec2f(f32((gf >> 16u) & 255u), f32(gf >> 24u)) - 128.) / 64.;
    return GroundCell(f32(elev), f32(moist), f32(soil), f32(sun), isWater, cover, nutrients, flow);
}
fn groundWarp(w: vec2f) -> vec2f {
    // Organic multi-scale domain warp breaks 1-cell squares into natural shorelines & scree seams up close.
    let n1 = vec2f(valueNoise(w * 1.15 + vec2f(3.1, 7.4)), valueNoise(w * 1.15 + vec2f(11.7, 2.3))) - 0.5;
    let n2 = vec2f(valueNoise(w * 3.7 + vec2f(19.2, 5.8)), valueNoise(w * 3.7 + vec2f(4.6, 13.9))) - 0.5;
    return w - 0.5 + n1 * 0.55 + n2 * 0.18;
}
fn sampleGround(w: vec2f) -> GroundCell {
    let warped = groundWarp(w);
    let c = vec2i(floor(warped));
    let f = smoothstep(vec2f(0.), vec2f(1.), fract(warped));
    let a = readGroundCell(c);
    let b = readGroundCell(c + vec2i(1, 0));
    let d = readGroundCell(c + vec2i(0, 1));
    let e = readGroundCell(c + vec2i(1, 1));
    let wx0 = 1. - f.x;
    let wy0 = 1. - f.y;
    let w00 = wx0 * wy0;
    let w10 = f.x * wy0;
    let w01 = wx0 * f.y;
    let w11 = f.x * f.y;
    return GroundCell(
        a.elev * w00 + b.elev * w10 + d.elev * w01 + e.elev * w11,
        a.moist * w00 + b.moist * w10 + d.moist * w01 + e.moist * w11,
        a.soil * w00 + b.soil * w10 + d.soil * w01 + e.soil * w11,
        a.sun * w00 + b.sun * w10 + d.sun * w01 + e.sun * w11,
        a.water * w00 + b.water * w10 + d.water * w01 + e.water * w11,
        a.cover * w00 + b.cover * w10 + d.cover * w01 + e.cover * w11,
        a.nutrients * w00 + b.nutrients * w10 + d.nutrients * w01 + e.nutrients * w11,
        a.flow * w00 + b.flow * w10 + d.flow * w01 + e.flow * w11
    );
}
fn fungiInk(w: vec2f, g: GroundCell, light: Light, grain: f32) -> u32 {
    let patchId = floor(w * 2.2);
    let f = fract(w * 2.2);
    let seed = hash(u32(patchId.x) + 4096u * u32(patchId.y));
    let fertility = smoothstep(0.54, 0.78, g.nutrients) * smoothstep(0.22, 0.65, g.cover);
    if f32(seed & 255u) >= 256. * (0.06 + 0.16 * fertility) { return 0u; }

    let jitter = vec2u(seed >> 8u, seed >> 16u) & vec2u(255u);
    let center = 0.24 + vec2f(jitter) * (0.52 / 255.);
    let q = f - center;
    let species = seed >> 24u;
    let dim = light.sun < 0.5 && light.lamp <= 0.2;
    let ivory = select(12u, 5u, dim);
    // Stagger the two caps and let both stems curve towards a common foot.
    let side = select(-1., 1., q.x > 0.);
    let y = q.y + side * 0.055;
    let x = abs(q.x) - 0.13;
    let stem = abs(x + 0.36 * max(y, 0.));
    if species < 102u {
        let rim = y + 0.065 + 0.52 * abs(x);
        if abs(x) < 0.13 && rim >= 0. && rim < 0.16 - 0.46 * abs(x) {
            if rim < 0.045 { return select(13u, 14u, dim); }
            return select(14u, 15u, rim > 0.092 || dim);
        }
        if y >= 0. && y < 0.18 && stem < 0.044 { return select(12u, 15u, dim || grain < 0.35); }
    } else if species < 166u {
        let dome = q * vec2f(4.4, 5.6);
        if dot(dome,dome) < 1. && q.y < 0.035 {
            let spot = vec2f(abs(q.x) - 0.082, q.y + 0.081 + side * 0.028);
            if dot(spot,spot) < 0.0025 { return ivory; }
            return select(17u, 18u, dim || q.y > -0.026 || q.x > 0.14);
        }
        if q.y >= 0.035 && q.y < 0.22 && abs(q.x) < 0.055 { return select(ivory, 5u, q.x > 0.022); }
    } else {
        if y > -0.16 && y < 0. && abs(x) < 0.045 + 0.07 * (1. + y / 0.16) {
            return select(ivory, 5u, (y < -0.145 && abs(x) > 0.025) || x > 0.055 || y > -0.025);
        }
        if y >= 0. && y < 0.18 && stem < 0.032 { return select(ivory, 5u, grain < 0.32); }
    }
    return 0u;
}
override TURF: bool = true;
fn vitalityCell(c: vec2i) -> f32 {
    let q = clamp(c,vec2i(0),vec2i(1023,511));
    let slot = q.y*1024+q.x;
    if (activeGenomes[slot].w >> 24u)==0u { return 0.; }
    return smoothstep(0.05,0.60,views[slot].growth);
}
fn vitality(w: vec2f) -> f32 {
    let warped = groundWarp(w);
    let c = vec2i(floor(warped));
    let f = smoothstep(vec2f(0.),vec2f(1.),fract(warped));
    return mix(mix(vitalityCell(c),vitalityCell(c+vec2i(1,0)),f.x),
               mix(vitalityCell(c+vec2i(0,1)),vitalityCell(c+vec2i(1,1)),f.x),f.y);
}
fn tuftLayer(w: vec2f, n: f32, salt: u32, density: f32, tallBias: f32, moss: bool, alpine: f32, light: Light) -> u32 {
    let cell = floor(w*n);
    let seed = hash((u32(cell.x) ^ (u32(cell.y)*747796405u)) ^ salt);
    let thresh = dna01(seed,1u);
    if thresh>=density { return 0u; }
    let jitter = vec2f(dna01(seed,2u),dna01(seed,3u))-0.5;
    let lamped = light.lamp>0.2;
    let dim = light.sun<0.55 && !lamped;
    if moss {
        let d = (fract(w*n)-0.5-0.46*jitter)*vec2f(2.5,3.8);
        let r = dot(d,d)+0.38*(valueNoise(w*n*4.5+vec2f(f32(salt & 31u)))-0.5);
        if r>1. { return 0u; }
        return select(2u,11u,!dim && r>0.58+0.2*d.y);
    }
    let root = vec2f(0.5,0.68)+jitter*vec2f(0.68,0.58);
    let d = fract(w*n)-root;
    let sprout = smoothstep(0.,0.22,density-thresh);
    let height = (0.38+0.36*dna01(seed,4u))*tallBias*(1.-0.28*alpine)*mix(0.42,1.,sprout);
    let h = -d.y/height;
    if h<0. || h>1. { return 0u; }
    let bend = smoothstep(0.24,1.,h)*turfWind((cell+root)/n)*0.22*(1.-alpine);
    let lean = (dna01(seed,5u)-0.5)*0.28;
    let x = d.x-bend-h*lean;
    let spread = (0.24+0.14*dna01(seed,8u))*h*(1.65-0.65*h);
    let outerSpread = spread*1.65;
    let width = max(0.48*n/frame.pitch,0.072-0.038*h);
    let sideHeight = 0.64+0.20*sign(x)*(dna01(seed,6u)-0.5);
    let outerHeight = 0.44+0.16*dna01(seed,9u);
    let hitCenter = abs(x)<=width;
    let hitMid = h<=sideHeight && abs(abs(x)-spread)<=width;
    let hitOuter = (seed & 3u)!=0u && h<=outerHeight && abs(abs(x)-outerSpread)<=width;
    if !hitCenter && !hitMid && !hitOuter { return 0u; }
    if dim { return 2u; }
    let gleam = select(0.14,0.28,lamped);
    return select(11u,10u,alpine==0. && h>0.86 && dna01(seed,7u)<gleam);
}
fn tuftInk(w: vec2f, n: f32, density: f32, moss: bool, alpine: f32, light: Light) -> u32 {
    let a = tuftLayer(w,n,0u,density,1.,moss,alpine,light);
    if a!=0u { return a; }
    // Diagonal staggered understory layer eliminates both horizontal scanlines and square-grid alignment.
    return tuftLayer(w+vec2f(0.47,0.53)/n,n,0x9e3779b9u,density*0.80,0.78,moss,alpine,light);
}
fn turfInk(w: vec2f, q: vec2i, g: GroundCell, shoreline: f32, light: Light) -> u32 {
    if shoreline>=0.42 || g.elev>=5.8 { return 0u; }
    let alive = vitality(w);
    let ash = ashAt(w);
    if alive<=0. || ash>=12. { return 0u; }
    let alpine = smoothstep(4.,5.8,g.elev);
    let bank = smoothstep(3.5,4.5,g.moist)*smoothstep(0.06,0.14,shoreline);
    // Broad 7-cell rolling meadow drifts + finer 1.7-cell clump variation eliminate uniform wallpaper.
    let broadDrift = valueNoise(w*0.13+vec2f(1.9,6.4));
    let clumpNoise = valueNoise(w*0.57+vec2f(4.2,7.6));
    let meadowPatch = smoothstep(0.16,0.86,0.62*broadDrift+0.38*clumpNoise);
    let moss = smoothstep(0.25,0.35,g.cover)>clumpNoise;
    let density = alive*(1.-smoothstep(2.,12.,ash))*(1.-alpine)*(1.-smoothstep(0.34,0.42,shoreline))
        *min(1.,0.12+0.84*meadowPatch+0.22*bank);
    let detail = smoothstep(5.,8.,frame.pitch);
    if stipple(q,351u)>=detail {
        let dash = vec2i(q.x,(q.y & 63) >> 1u);
        let paired = stipple(dash,731u)<0.15*density;
        if !paired && stipple(q,182u)>=0.13*density { return 0u; }
        let dim = light.sun<0.55 && light.lamp<=0.2;
        return select(11u,2u,dim || (moss && !paired));
    }
    // Dither between adjacent world grids with readable 12-24 px blade octaves up close.
    let octave = max(0.,log2(frame.pitch/16.));
    let n = exp2(floor(octave));
    let fine = stipple(q,927u)<smoothstep(0.,1.,fract(octave));
    return tuftInk(w,select(n,2.*n,fine),density,moss,alpine,light);
}
fn flowNoise(w: vec2f, flow: vec2f) -> f32 {
    let a = fract(frame.time * 0.9);
    let b = fract(a + 0.5);
    let zoom = clamp(8. / frame.pitch, 1., 6.);
    let scale = vec2f(2.4, 4.8) / zoom;
    // Reset each drifting layer only while the other has full weight.
    let first = valueNoise((w - flow * (a - 0.5)) * scale);
    let second = valueNoise((w - flow * (b - 0.5)) * scale + vec2f(17.3, 9.1));
    return mix(first, second, abs(2. * a - 1.));
}
fn litGround(p: vec2i, light: Light, grain: f32) -> u32 {
    let w = worldAt(p);
    if studio() || !inGarden(w) { return 0u; }
    let g = sampleGround(w);
    let micro = valueNoise(w * 6.5 + vec2f(2.7, 9.1)) * 0.65 + valueNoise(w * 19.0 + vec2f(8.3, 1.4)) * 0.35;
    let lattice = vec2u(worldPx(p));
    let test = (f32(bayer[(lattice.x & 3u) + (lattice.y & 3u) * 4u]) + 0.5) / 16.;
    let shoreline = g.water + (micro - 0.5) * 0.18;
    if shoreline > 0.50 {
        let speed = length(g.flow);
        var ripple: f32;
        if speed > 0.04 {
            let current = flowNoise(w, g.flow);
            let rapid = smoothstep(1.05, 1.65, speed);
            let crest = abs(current - 0.55 + (micro - 0.5) * 0.12);
            if crest < 0.085 * rapid && grain < 0.72 * light.sun { return 24u; }
            ripple = smoothstep(0.25, 0.75, current) * 2. - 1.;
        } else {
            ripple = sin(dot(w, vec2f(1.7, 5.3)) + frame.time * 2. + micro * 2.2);
        }
        if shoreline < 0.60 && grain < (0.60 - shoreline) * 7.5 { return select(1u, 7u, micro > 0.45); }
        return select(7u, 1u, grain < 0.22 + 0.07 * ripple);
    }
    if frame.pitch >= 4.0 && g.nutrients > 0.54 && g.cover > 0.22 && g.moist >= 3.0 && g.elev < 5.5 && shoreline <= 0.42 {
        let fungus = fungiInk(w, g, light, grain);
        if fungus != 0u { return fungus; }
    }
    if TURF {
        let turf = turfInk(w,worldPx(p),g,shoreline,light);
        if turf!=0u { return turf; }
    }
    let lit = light.lamp * light.lamp;
    let shade = (0.74 * (1. - light.sun) + 0.34 * g.cover) * (1. - 0.74 * light.lamp);
    if grain < shade * g.cover * 0.52 { return 6u; }
    if grain < shade { return 0u; }
    // Damp dark shore band beside rivers and marshes.
    if shoreline > 0.30 {
        let wet = smoothstep(0.30, 0.50, shoreline);
        if grain < wet * 0.65 { return select(1u, 0u, micro < 0.45); }
    }
    if g.nutrients > 0.56 {
        let litter = (g.nutrients - 0.56) / 0.44;
        if grain < 0.02 + 0.055 * litter * (0.6 + 0.8 * micro) {
            if test < 0.14 { return 16u; }
            return select(4u, 15u, micro > 0.58);
        }
    }
    // Continuous multi-ink terrain tone from coastal dark humus -> loam -> limestone scree.
    let exposure = (g.soil + g.sun - g.moist) / 14. + 0.16 * lit;
    let scree = smoothstep(4.3, 6.8, g.elev + (micro - 0.5) * 0.75);
    let tone = clamp(0.85 + exposure * 1.15 + scree * 3.15 + (micro - 0.5) * 0.68, 0.25, 4.95);
    let base = u32(floor(tone));
    let frac = fract(tone);
    return min(5u, base + select(0u, 1u, grain < frac));
}
// Clear picks only for actual holes. A lit plant can share its paper's ink.
fn revealPaper(p: vec2i, paper: u32) -> u32 {
    atomicStore(&visibility[p.y * screen.x + p.x], 0u);
    return paper;
}
const MAT = array<vec2u,8>(
    vec2u(0u), vec2u(13u,14u), vec2u(15u,18u), vec2u(14u,5u),
    vec2u(3u,2u), vec2u(15u,4u), vec2u(7u,1u), vec2u(5u,4u));
fn overviewMat(kind: u32, w: f32) -> u32 {
    if kind==FLOATER { return WATER; }
    if kind==MOSS { return PEAT; }
    if kind==ROSETTE { return PAPER; }
    if w>0.70 { return HUMUS; }
    if kind==TREE || kind==SHRUB { return select(GOLD,RUST,w>0.30); }
    if kind==CONIFER || kind==EVERSHRUB || kind==FERN { return RUST; }
    return select(STRAW,PAPER,kind==HERB && w<0.40);
}
fn barkInk(species: u32, density: f32, grain: f32, line: f32) -> u32 {
    if species==70u {
        if density>0.74 { return select(3u,2u,grain<0.42); }
        if density>0.52 { return select(4u,3u,density>0.64+0.14*grain); }
        if density<0.21 && grain<0.28 { return 12u; }
        return select(5u,4u,density>0.34+0.18*grain);
    }
    if species==68u {
        if density<0.38 && grain>0.74 { return 15u; }
        return select(5u,4u,density>0.51+0.32*grain);
    }
    let shade = density+0.13*(line-0.5)+0.11*(grain-0.5);
    if species==64u {
        if shade<0.22 && grain>0.72 { return 14u; }
        if shade<0.49 { return 15u; }
        return select(4u,3u,shade>0.72);
    }
    if shade<0.47 && grain>0.76 { return 15u; }
    if shade<0.41 { return 5u; }
    if shade<0.61 { return 4u; }
    return select(3u,2u,shade>0.83);
}
fn plantInk(p: vec2i, slot: u32, paper: u32, light: Light) -> u32 {
    let v = views[slot];
    let usedRung = v.tile >> 24u;
    let s = plateSide(v);
    var d = p - v.origin;
    var hit = PlateHit(d,0u,LIVE);
    if usedRung!=0u {
        let row = i32(floor(sourceAt(slot,v,d).y));
        d.x -= sway(slot,v,row);
        hit = samplePlant(slot,v,d);
    }
    let g = activeGenomes[slot];
    let w = unpack2x16unorm(v.pose.w).x;
    if usedRung==0u && w>LIVE_END {
        return MAT[overviewMat(guild(g),w)][u32(d.y!=0)];
    }
    let seed = hash(slot + 1u);
    let grain = stipple(d - rootAnchorFor(isCanopy(g)), seed);
    if usedRung != 0u && hit.ink == 0u {
        let paperGrain = stipple(worldPx(p), 0u);
        return revealPaper(p, litGround(p, illumination(p, 0u, paperGrain), paperGrain));
    }
    let neighbour = frame.plateSlot >= 0 && !focused(slot);
    let bloom = unpack2x16unorm(v.pose.z).y;
    let m = hit.ink;
    let local = hit.p;
    let organ = inkOrgan(m);
    var ramp = inkRamp(m);
    let angle = f32((m >> 16u) & 127u) * (6.2831853 / 127.);
    let perp = vec2f(-sin(angle), cos(angle));
    var phase = f32(seed & 7u);
    if hit.mat!=LIVE { phase = f32(plantDNA(g,slot) & 7u); }
    let line = 0.5 + 0.46 * sin(dot(vec2f(local), perp) * 2.37 + phase);
    var density = f32(m & 255u) / 255.;
    var threshold = grain;
    let woody = (v.tile & WOODY)!=0u;
    if hit.mat!=LIVE {
        let shade = density+0.22*(1.-light.sun)-0.14*light.lamp;
        return MAT[hit.mat][u32(shade>line)];
    }
    if woody && usedRung==0u {
        if grain>=smoothstep(0.,0.30,v.growth) { return revealPaper(p,paper); }
        density = select(0.53,0.87,local.y!=0);
    } else if usedRung<=1u && !woody && w<=LIVE_END {
        let cover = smoothstep(0.,0.30,v.growth);
        if grain>=cover { return revealPaper(p,paper); }
        let head = select(local.y == 0 || (seed & 3u) == 0u, organ == 4u, usedRung == 1u);
        let pigment = token(g, 11u);
        let variation = f32((seed >> 16u) & 255u) / 255.;
        if (head && pigment != 0u && f32(seed >> 24u) < bloom * 256.) {
            ramp = pigment;
            density = select(0.14, 0.38, pigment == 2u) + 0.16 * variation;
        } else {
            if ((usedRung == 1u || local.y == 0) && grain < 0.34 && !neighbour) { return revealPaper(p, paper); }
            ramp = 0u;
            density = mix(0.21,0.73+0.19*variation,smoothstep(0.1,0.5,v.growth));
        }
    } else {
        if !woody && (m & HEAD)==0u && ramp==0u {
            density -= 0.23*(1.-smoothstep(0.,0.10,v.growth-inkGate(m)));
        }
        density += -0.072 * dot(perp, vec2f(-0.6, -0.8)) + 0.05 * (f32(local.y) / f32(s) - 0.5);
        if (organ <= 2u || (organ == 3u && ramp == 0u)) { threshold = line; }
        else { density += 0.2 * (1. - bloom); }
        if (focused(slot)) {
            if (organ == 2u && density > 0.84 && light.lamp < 0.1) { return 6u; }
            if (organ == 1u) {
                if !woody { density *= 0.62; }
            } else if (density < 0.65) { density *= 0.8; }
        }
    }
    let dim = select(1.,0.35,ramp==1u);
    density += dim*0.23*(1.-light.sun);
    if light.lamp>0. {
        let n = normalize(vec3f(perp,0.18+f32(inkLayer(m))/255.));
        let delta = frame.pointer*vec2f(screen)-vec2f(p);
        let shine = max(0.,dot(n,normalize(vec3f(delta,38.))));
        if ramp==0u && grain<light.lamp*shine*0.025 { return 13u; }
        density -= light.lamp*(0.075+0.12*shine);
    }
    if woody && organ==1u { return barkInk(token(g,4u),density,grain,line); }
    // Ramps are ordered light to dark. Dim reflected light, not ink density.
    var tone = 1. - clamp(density, 0., 1.);
    if (neighbour) { tone *= 0.76; }
    return rampInk(ramp, 1. - tone, threshold);
}
fn fireAt(c: vec2i) -> u32 {
    if any(c<vec2i(0)) || any(c>=vec2i(1024,512)) { return 0u; }
    return fireState[c.y*1024+c.x];
}
fn burning() -> bool { return (frame.packed & 0x100000u)!=0u; }
const FIRE_RADIUS = 2;
var<workgroup> tileHot: atomic<u32>;
fn fireTileHot(p: vec2i, lane: u32) -> bool {
    if lane==0u { atomicStore(&tileHot,0u); }
    workgroupBarrier();
    // worldAt is monotone on each axis. Include both end cells and the 5x5 halo.
    let origin = p & vec2i(-8);
    let lo = vec2i(floor(worldAt(origin))) - FIRE_RADIUS;
    let hi = vec2i(floor(worldAt(origin+7))) + FIRE_RADIUS;
    let span = hi-lo+1;
    for (var i=i32(lane); i<span.x*span.y; i+=64) {
        let cell = lo + vec2i(i%span.x,i/span.x);
        if (fireAt(cell) & 0xffffffu)!=0u { atomicStore(&tileHot,1u); }
    }
    workgroupBarrier();
    return atomicLoad(&tileHot)!=0u;
}
fn flameInk(power: f32, grain: f32) -> u32 {
    let ramp = array<u32,5>(18u,17u,14u,13u,12u);
    return ramp[u32(clamp(power*4.3+grain,0.,4.))];
}
fn ashAt(w: vec2f) -> f32 {
    let n = vec2f(valueNoise(w * 1.4 + vec2f(5.2, 1.9)), valueNoise(w * 1.4 + vec2f(9.7, 6.4))) - 0.5;
    let x = w - 0.5 + n * 0.45;
    let c = vec2i(floor(x));
    let f = smoothstep(vec2f(0.), vec2f(1.), fract(x));
    let a00 = f32((fireAt(c) >> 8u) & 255u);
    let a10 = f32((fireAt(c + vec2i(1, 0)) >> 8u) & 255u);
    let a01 = f32((fireAt(c + vec2i(0, 1)) >> 8u) & 255u);
    let a11 = f32((fireAt(c + vec2i(1, 1)) >> 8u) & 255u);
    return mix(mix(a00, a10, f.x), mix(a01, a11, f.x), f.y);
}
fn firelight(p: vec2i, key: u32, delta: vec2f, strength: f32, grain: f32) -> f32 {
    if strength<=0.02 || !canCast() { return strength; }
    let slot = key & 0x7ffffu;
    var height = 0.;
    if key!=0u { height = max(0.,rootY(slot)-f32(p.y)); }
    let foot = vec2f(p)+vec2f(0.,height);
    let slope = lampSlope(foot,vec2f(p)+delta);
    return strength*(1.-0.94*castShadow(foot,height,select(0xffffffffu,slot,key!=0u),slope,grain));
}
fn fireEffects(p: vec2i, key: u32, base: u32, grain: f32, nearby: bool) -> u32 {
    let w = worldAt(p);
    let slot = key & 0x7ffffu;
    var ink = base;
    if key==0u && nearby {
        let ash = ashAt(w);
        let heat = fireAt(vec2i(floor(w))) & 255u;
        if ash>12. && grain<ash/255. {
            ink = select(6u,0u,grain>0.48);
            if grain>0.85 { ink = 1u; }
            if heat>10u && ash>100. && grain<f32(heat)*0.00038 { ink = select(18u,15u,grain<0.016); }
        }
    } else if key!=0u {
        // The root of a visible canopy can be outside the tile's fire halo.
        let scorch = fireState[slot] & 255u;
        if scorch>20u && (views[slot].tile & WOODY)!=0u {
            let heat = smoothstep(20.,210.,f32(scorch));
            let g = activeGenomes[slot];
            let dna = plantDNA(g,slot);
            let offset = p-views[slot].origin-rootAnchorFor(isCanopy(g))+rootAnchorFor(true);
            let cluster = valueNoise((vec2f(offset)/drawSide())*13.+f32(dna & 63u));
            if heat>0.78*cluster+0.16*grain {
                ink = select(6u,0u,grain>0.48);
                if cluster+0.12*grain>heat*0.83 { ink = select(18u,15u,grain<0.28); }
            }
        } else if scorch>20u && grain<smoothstep(20.,160.,f32(scorch)) { ink = select(4u,15u,grain<0.26); }
    }
    var orbLight = 0.;
    for (var i = 0u; i < frame.fireballCount; i++) {
        let orb = frame.fireballs[i];
        if orb.w<=0.01 { continue; }
        let q = (w-orb.xy)/orb.z;
        let d = length(q);
        if d<5. {
            let tail = max(0.,-dot(q,vec2f(0.51,0.86)));
            let eddy = valueNoise(q*2.+frame.time*vec2f(6.,10.));
            let width = abs(dot(q,vec2f(0.86,-0.51))+(eddy-0.5)*tail*0.42);
            let plume = select(0.,(1.-tail*0.22)*(0.88+eddy-width*1.8),tail>0.);
            let power = max(1.14-d+0.24*(eddy-0.5),plume*0.52);
            if power>0. && grain<min(1.,power*5.)*orb.w { return flameInk(power,grain); }
            if tail>0. && width<1.4 && grain<0.055*orb.w { return 17u; }
        }
        if d<10. {
            let glow = orb.w*(1.-smoothstep(0.,10.,d));
            orbLight += firelight(p,key,(orb.xy-w)*frame.pitch,glow,grain);
        }
    }
    if nearby && burning() {
        return fireInk(p,key,ink,grain,orbLight);
    }
    return glowInk(p,ink,orbLight);
}
fn fireInk(p: vec2i, key: u32, ink: u32, grain: f32, orbLight: f32) -> u32 {
    let w = worldAt(p);
    let cell = vec2i(floor(w));
    var strength = 0.;
    var delta = vec2f(0.);
    var flame = 0.;
    var mist = 0.;
    for (var y = -FIRE_RADIUS; y<=FIRE_RADIUS; y++) {
        for (var x = -FIRE_RADIUS; x<=FIRE_RADIUS; x++) {
            let c = cell+vec2i(x,y);
            let fire = fireAt(c);
            if (fire & 0xff00ffu)==0u { continue; }
            let heat = f32(fire & 255u);
            let steam = f32((fire >> 16u) & 255u);
            let offset = w-vec2f(c)-0.5;
            if heat>60. {
                let glow = (heat/255.)*(1.-smoothstep(0.,2.6,length(offset)));
                if glow>strength { strength = glow; delta = -offset*frame.pitch; }
            }
            let seed = hash(u32(c.x+1024*c.y));
            let jitter = (vec2f(vec2u(seed,seed >> 8u) & vec2u(255u))/255.-0.5)*0.68;
            let rise = 0.14+jitter.y-offset.y;
            if rise< -0.6 || rise>2.3 { continue; }
            let crosswind = abs(offset.x-jitter.x-0.31*max(0.,rise));
            let baseFade = 2.6*max(0.,-rise);
            if heat>45. {
                let taper = max(0.,rise)/(0.72+heat*0.005+0.42*jitter.x);
                flame = max(flame,0.83-taper-baseFade-crosswind*(1.15+taper)+heat*0.001);
            }
            if steam>15. { mist = max(mist,steam/255.-baseFade-rise*0.35-crosswind*0.76); }
        }
    }
    if flame>0. || mist>0. {
        let flow = w+frame.time*vec2f(-0.53,1.85);
        let eddy = valueNoise(flow*vec2f(3.6,1.6));
        let detail = valueNoise(flow*vec2f(9.,4.)+eddy);
        let power = flame+0.62*(eddy-0.58)+0.31*(detail-0.5);
        if flame>0. && power>grain*0.38 { return flameInk(power-0.12,grain); }
        if grain<mist*(0.12+0.84*eddy)*detail {
            if grain<0.035*mist { return 12u; }
            return select(7u,24u,grain<0.23*mist);
        }
    }
    return glowInk(p,ink,orbLight + firelight(p,key,delta,strength,grain));
}
fn glowInk(p: vec2i, ink: u32, light: f32) -> u32 {
    let w = worldAt(p);
    var strength = light;
    if strength>0.02 {
        strength *= 0.69+0.46*valueNoise(w*0.7+vec2f(frame.time*8.,0.));
        let fleck = stipple(worldPx(p),139u);
        if fleck<strength*0.4 { return select(15u,14u,fleck<strength*0.14); }
    }
    return ink;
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
fn resolveDither(@builtin(global_invocation_id) id: vec3u, @builtin(local_invocation_index) lane: u32) {
    // Ash remains after the last fire goes out.
    var nearby = true;
    if burning() && !studio() {
        nearby = fireTileHot(vec2i(id.xy),lane);
    }
    resolvePixel(id,nearby);
}
fn resolvePixel(id: vec3u, nearby: bool) {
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
    if !studio() { ink = fireEffects(p,winner(p),ink,grain,nearby); }
    if (studio() && reticle(p)) {
        ink = 12u;
    }
    if frame.breedRadius > 0.5 && !studio() {
        let cursorW = worldAt(vec2i(round(frame.pointer * vec2f(screen))));
        let delta = worldAt(p) - cursorW;
        let dist = length(delta);
        let pxW = 1. / max(frame.pitch, 0.5);
        const TAU = 6.2831853;
        if dist < 1.5 * pxW || (abs(dist - frame.breedRadius) < 0.75 * pxW &&
            fract(atan2(delta.y, delta.x) * 16. / TAU) < 0.52) {
            ink = 8u;
        }
    }
    resolved[index] = ink;
}
