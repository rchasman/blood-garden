@group(0) @binding(1) var<storage, read> fauna: array<vec4f>;
@group(0) @binding(2) var<storage, read> seeds: array<vec4f>;
@group(0) @binding(3) var<uniform> ecoUniform: vec4f;
@group(0) @binding(4) var<storage, read_write> ink: array<u32>;

fn project(world: vec2f) -> vec2i {
    return screen/2 + vec2i(round((world-frame.anchor)*frame.pitch)-frame.cameraPx);
}
fn onPaper(p: vec2i) -> bool { return all(p>=vec2i(0)) && all(p<screen); }
fn dab(p: vec2i, color: u32) {
    if onPaper(p) { ink[p.y*screen.x+p.x] = color; }
}
fn groundPixel(points: vec4f) -> vec2i {
    return project(mix(points.zw,points.xy,ecoUniform.x));
}

fn seedFleck(start: vec2f, flight: vec4f) {
    let kind = u32(flight.w);
    let duration = clamp(distance(flight.xy, start)*0.5, 8., 18.);
    let t = min(1., flight.z + ecoUniform.x/duration);
    let height = select(4.*t*(1.-t)*min(18.,frame.pitch), 0., kind==3u);
    let p = project(mix(start,flight.xy,t)) - vec2i(0,i32(round(height)));
    if !onPaper(p) { return; }
    // Palette: 12 ivory fluff, 14 ochre wing, 20 pale rose petal, 5 umber seed.
    let color = array<u32,5>(0u,12u,14u,20u,5u)[kind];
    dab(p,color);
    if frame.pitch>=4. && kind!=4u {
        dab(p+vec2i(1,select(0,-1,kind==1u)),select(color,12u,kind==1u));
    }
}

@compute @workgroup_size(64)
fn faunaSeeds(@builtin(global_invocation_id) id: vec3u) {
    if frame.plateSlot>=0 { return; }
    let i = id.x*2u;
    let flight = seeds[i+1u];
    if flight.w>0.5 { seedFleck(seeds[i].zw,flight); }
    let agent = fauna[i+1u];
    if agent.y<0.5 || frame.pitch<2. { return; }
    let kind = u32(agent.x);
    let state = u32(agent.y);
    let points = fauna[i];
    if kind==3u {
        let moving = distance(points.xy,points.zw)>0.01;
        let hop = select(0.,sin(ecoUniform.x*3.141593)*min(4.,frame.pitch*0.4),moving);
        let frog = groundPixel(points)-vec2i(0,i32(round(hop)));
        let face = select(-1,1,points.x>=points.z);
        dab(frog,9u);
        dab(frog+vec2i(0,-1),8u);
        dab(frog+vec2i(face,0),8u);
        if frame.pitch>=3.5 {
            dab(frog+vec2i(-face,0),9u);
            dab(frog+vec2i(-face,1),10u);
            dab(frog+vec2i(face,-1),13u);
        }
        if frame.pitch>=6. {
            dab(frog+vec2i(-2*face,1),10u);
            dab(frog+vec2i(-face,-1),8u);
            dab(frog+vec2i(2*face,0),9u);
            dab(frog+vec2i(face,1),9u);
        }
        return;
    }
    let phase = ecoUniform.y*select(27.,46.,kind==1u)+agent.w;
    let wing = sin(phase);
    let jitter = vec2f(cos(phase*0.71),wing)*select(0.65,1.25,kind==1u);
    let pos = mix(points.zw,points.xy,ecoUniform.x);
    let p = project(pos+select(jitter,vec2f(0.),state==4u)/frame.pitch);
    if !onPaper(p) { return; }
    if frame.pitch<4. {
        // Real 32-ink palette: 13 gold bee, 24 pale-blue fly glint, 12 luminous cream moth.
        dab(p,array<u32,3>(13u,24u,12u)[kind]);
    } else if kind==0u {
        // Golden striped bumblebee with fluttering white wings and pollen basket.
        dab(p,6u);
        dab(p+vec2i(-1,0),13u);
        dab(p+vec2i(1,0),14u);
        dab(p+vec2i(select(-1,0,wing>0.),-1),12u);
        if frame.pitch>=7. {
            dab(p+vec2i(select(0,1,wing>0.),-1),12u);
            dab(p+vec2i(2,0),13u);
        }
        if state==3u { dab(p+vec2i(-1,1),13u); }
    } else if kind==1u {
        dab(p,6u);
        dab(p+vec2i(0,-1),select(24u,12u,wing>0.));
        if state==4u && sin(ecoUniform.y*9.)>0. { dab(p,17u); }
    } else {
        // Luminous cream & pale-gold lantern moth.
        let lift = select(0,-1,wing>0.);
        dab(p,13u);
        dab(p+vec2i(-1,lift),12u);
        dab(p+vec2i(1,lift),12u);
        if frame.pitch>=7. {
            dab(p+vec2i(-2,lift),12u);
            dab(p+vec2i(2,lift),12u);
        }
    }
}
