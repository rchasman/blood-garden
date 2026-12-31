// Generation zero is reserved. Compare serial numbers on the 1..255 ring.
fn newer(next: u32, old: u32) -> bool {
    let delta = (next + 255u - old) % 255u;
    return next != 0u && (old == 0u || (delta > 0u && delta <= 127u));
}
// Growth range and senescence duration in seconds.
fn lifecycle(g: vec4u) -> vec3f {
    switch guild(g) {
        case TREE, CONIFER: { return vec3f(11.,17.,17.); }
        case SHRUB, EVERSHRUB: { return vec3f(12.,18.,9.5); }
        case GRASS, FERN, MOSS: { return vec3f(6.,9.,4.2); }
        default: { return vec3f(4.,6.5,2.6); }
    }
}
fn windAt(g: vec4u, worldX: f32, woody: bool) -> f32 {
    let kind = token(g,5u);
    let response = select(1.,1.6,!woody && (kind==2u || kind==3u || kind==6u || token(g,7u)==12u));
    let tremor = max(0.,response-1.2)*0.14*sin(windPhase(worldX)*6.1);
    return frame.windPx*response*(valleyWind(worldX)+tremor);
}
fn brush(slot: u32, center: vec2i) {
    let dtc = clamp(frame.dt,0.,0.05);
    let cursorPx = frame.pointer*vec2f(screen);
    let delta = vec2f(center)-cursorPx;
    var impulse = 0.;
    if dot(delta,delta)<56.*56. && dtc>0. {
        let prev = springState[CURSOR];
        let sweep = select(0.,clamp(cursorPx.x-prev.x,-24.,24.),any(prev!=vec2f(0.)));
        let d = length(delta);
        impulse = (1.-smoothstep(0.,56.,d))*sweep + (1.-smoothstep(0.,42.,d))*sign(delta.x)*100.*dtc;
    }
    let sp = springState[slot];
    let vel = (sp.y-34.*sp.x*dtc)*exp(-3.8*dtc)+impulse;
    let disp = clamp(sp.x+vel*dtc,-12.,12.);
    springState[slot] = vec2f(disp,vel);
}
@compute @workgroup_size(128)
fn cullRecruit(@builtin(global_invocation_id) id: vec3u) {
    let slot = id.x;
    var state = plantState[slot];
    if (fireState[slot] & 0x01000000u)!=0u {
        activeGenomes[slot] = vec4u(0u);
        plantState[slot] = PlantState(0.,0.,state.seed,state.flags & ~2u);
        return;
    }
    let next = pendingGenomes[slot];
    let current = activeGenomes[slot];
    let old = current.w >> 24u;
    let generation = next.w >> 24u;
    if old==0u { state.flags &= ~2u; }
    let cell = vec2u(slot & 1023u, slot >> 10u);
    if state.flags == 0u { state = PlantState(0., 0., hash(slot + 1u), 1u); }
    let changed = any(current.xyz != next.xyz) || ((current.w ^ next.w) & 0xffffffu) != 0u;
    let landed = (fireState[slot] & 0x02000000u)!=0u;
    let scour = (fireState[slot] & 0x04000000u)!=0u;
    if (landed || scour) && frame.uploading==0u { fireState[slot] &= ~0x06000000u; }
    let snap = frame.turnover == 2u && frame.uploading == 0u;
    if snap {
        if changed || (old==0u && generation!=0u) { state.flags += 256u; }
        state.flags &= ~2u;
        state.age = 0.;
        state.growth = select(0.,1.,generation!=0u);
        activeGenomes[slot] = next;
    } else {
        let woody = isCanopy(current) || isShrub(current);
        if old!=0u {
            if state.growth<1. && (!woody || (state.flags & 2u)==0u) {
                let span = lifecycle(current);
                let pace = dna01(state.seed,7u);
                let duration = mix(span.x,span.y,pace);
                var advance = frame.growthDt/duration;
                if isCanopy(current) {
                    // Retain the slow establishment rate for the first 5%, then reach full height on schedule.
                    let initial = mix(28.,42.,pace);
                    let rooting = clamp((0.05-state.growth)*initial,0.,frame.growthDt);
                    advance = rooting/initial + (frame.growthDt-rooting)*0.95/(duration-0.05*initial);
                }
                state.growth = min(1.,state.growth+advance);
            }
            state.age += select(frame.dt * frame.mortalityRate,frame.growthDt,(state.flags & 2u)!=0u);
        }
        let refine = frame.turnover == 3u;
        let climate = frame.turnover == 1u;
        let wave = refine || climate;
        let candidate = landed || scour || wave || generation==0u || newer(generation,old);
        var due = frame.uploading==0u && candidate;
        if due && wave && !landed && !scour && ((old==0u)!=(generation==0u) || (old!=0u && changed)) {
            let u = 0.60*valueNoise(vec2f(cell)/56.) + 0.25*valueNoise(vec2f(cell)/13.) + 0.15*dna01(slot,31u);
            due = frame.waveAge >= frame.waveSpan*u && (old==0u || frame.waveShare>=1. || dna01(slot,frame.waveId)<frame.waveShare);
        }
        let lifespan = 12.+f32(state.seed & 255u)*(48./255.);
        let replace = due && old!=0u && (changed || generation==0u);
        let wilting = (state.flags & 2u)!=0u;
        let sameWoody = woody && generation!=0u &&
            isCanopy(current)==isCanopy(next) && isShrub(current)==isShrub(next);
        if replace && (scour || (refine && !landed && woody && (sameWoody || state.growth<0.15))) {
            state.flags &= ~2u;
            if scour && generation==0u {
                activeGenomes[slot] = vec4u(0u);
            } else {
                activeGenomes[slot] = next;
                state.flags += 256u;
            }
            state.age = 0.;
            if scour || generation==0u || !sameWoody {
                state.growth = 0.;
            }
        } else if wilting {
            if state.age>=lifecycle(current).z && frame.uploading==0u {
                activeGenomes[slot] = vec4u(0u);
                state.flags &= ~2u;
                state.age = 0.;
                state.growth = 0.;
            }
        } else if due && old==0u && generation!=0u {
            activeGenomes[slot] = next;
            state.flags += 256u;
            state.growth = 0.;
            state.age = 0.;
            atomicAdd(&jobs.recruitedTotal, 1u);
        } else if replace && (landed || wave || (woody && generation==0u) ||
                              (!woody && state.growth>=0.85 && state.age>=lifespan)) {
            state.flags |= 2u;
            state.age = 0.;
        }
    }
    plantState[slot] = state;
    let g = activeGenomes[slot];
    let hasPlant = (g.w >> 24u) != 0u;
    views[slot].growth = select(0., select(state.growth, 1., focused(slot)), hasPlant);
    if (!hasPlant) { return; }
    if old==0u || (snap && changed) { springState[slot] = vec2f(0.); }
    let jitter = (vec2f(vec2u(state.seed, state.seed >> 8u) & vec2u(255u)) / 255. - 0.5) * 0.58;
    let center = screen/2 + vec2i(round((vec2f(cell) + 0.5 + jitter - frame.anchor) * frame.pitch) - frame.cameraPx);
    let tree = isCanopy(g);
    let origin = center - rootAnchorFor(tree);
    let box = select(select(smallBox(),treeBox(),tree),2,frame.rung==0u);
    let pad = vec2i(select(16,0,frame.rung==0u),0);
    if (any(origin >= screen + pad) || any(origin + vec2i(box) <= -pad)) { return; }
    let wither = select(0.,state.age/lifecycle(g).z,(state.flags & 2u)!=0u);
    if frame.rung==0u && wither>0.72 && wither>=0.72+0.26*dna01(plantDNA(g,slot),91u) { return; }
    let want = bakeRung();
    let wantTile = tileIndex(want,cell);
    let wantTag = TAG_BASE[want] + wantTile;
    let key = vec2u(slot,state.flags >> 8u);
    var usedRung = want;
    var ready = all(tags[wantTag] == key);
    if !ready {
        for (var d = 1u; d <= 5u; d++) {
            let hi = want + d;
            if hi <= 6u && all(tags[TAG_BASE[hi] + tileIndex(hi,cell)] == key) {
                usedRung = hi;
                ready = true;
                break;
            }
            if want > d {
                let lo = want - d;
                if all(tags[TAG_BASE[lo] + tileIndex(lo,cell)] == key) {
                    usedRung = lo;
                    ready = true;
                    break;
                }
            }
        }
        let zoomingOut = usedRung > want;
        let mask = select(7u, 15u, zoomingOut);
        if !ready || ((state.seed ^ (frame.packed >> 16u)) & mask) == 0u {
            let miss = atomicAdd(&jobs.missCount,1u);
            if miss < frame.bakeCap {
                jobs.misses[miss] = slot;
                tags[wantTag] = key;
                usedRung = want;
                ready = true;
            }
        }
    }
    let g01 = select(state.growth,1.,focused(slot));
    let woody = tree || isShrub(g);
    let tile = tileIndex(usedRung,cell) | select(0u,WOODY,woody) | (select(usedRung,0u,frame.rung==0u) << 24u);
    var apex = vec2f(0.);
    var tip = vec2f(0.);
    var ambient = 0.;
    if frame.rung!=0u {
        brush(slot,center);
        ambient = windAt(g,f32(cell.x),woody) + springState[slot].x;
        if woody { ambient *= select(0.55,0.28,tree); }
        else {
            let sourceSide = 2u << usedRung;
            apex = stemPoint(g,slot,stemHeight(g,slot),sourceSide);
            let h = (125.-apex.y)*smoothstep(0.06,0.66,g01);
            tip = stemPoint(g,slot,h,sourceSide);
        }
    }
    let sigma = smoothstep(0.42,0.72,g01);
    let bloom = openness(g,slot)*smoothstep(0.55,1.0,g01);
    let wind = select(0u,u32(32768.+round(clamp(ambient,-16.,16.)*2047.)),ready);
    let pose = vec4u(pack2x16unorm(apex/256.),pack2x16unorm(tip/256.),
                     pack2x16unorm(vec2f(sigma,bloom)),pack2x16unorm(vec2f(wither,0.)) | (wind << 16u));
    views[slot] = View(origin,tile,g01,pose);
    if tree && frame.rung != 0u {
        jobs.canopy[atomicAdd(&jobs.canopyCount,1u)] = slot;
    } else {
        jobs.visible[atomicAdd(&jobs.visibleCount,1u)] = slot;
    }
}

fn tileDispatch(offset: u32, count: u32, box: u32) {
    dispatches[offset] = 256u;
    dispatches[offset+1u] = (count * box * box + 16383u) / 16384u;
    dispatches[offset+2u] = 1u;
}

@compute @workgroup_size(1)
fn prepareDispatch() {
    springState[CURSOR] = frame.pointer*vec2f(screen);
    let visible = atomicLoad(&jobs.visibleCount);
    tileDispatch(0u,min(atomicLoad(&jobs.missCount),frame.bakeCap),2u << bakeRung());
    dispatches[3] = (visible + 63u) / 64u;
    dispatches[4] = 1u;
    dispatches[5] = 1u;
    tileDispatch(6u,visible,u32(smallBox()));
    tileDispatch(9u,atomicLoad(&jobs.canopyCount),u32(treeBox()));
}
