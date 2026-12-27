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
fn seedFleck(start: vec2f, flight: vec4f) {
    let kind = u32(flight.w);
    let duration = clamp(distance(flight.xy, start)*0.5, 8., 18.);
    let t = min(1., flight.z + ecoUniform.x/duration);
    let height = select(4.*t*(1.-t)*min(18.,frame.pitch), 0., kind==3u);
    let p = project(mix(start,flight.xy,t)) - vec2i(0,i32(round(height)));
    if !onPaper(p) { return; }
    let color = array<u32,5>(0u,31u,21u,17u,4u)[kind];
    dab(p,color);
    if frame.pitch>=5. && kind!=4u { dab(p+vec2i(1,select(0,-1,kind==1u)),color); }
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
    let phase = ecoUniform.y*select(27.,46.,kind==1u)+agent.w;
    let wing = sin(phase);
    let jitter = vec2f(cos(phase*0.71),wing)*select(0.65,1.25,kind==1u);
    let pos = mix(points.zw,points.xy,ecoUniform.x);
    let p = project(pos+select(jitter,vec2f(0.),state==4u)/frame.pitch);
    if !onPaper(p) { return; }
    if frame.pitch<5. {
        dab(p,array<u32,3>(21u,6u,30u)[kind]);
    } else if kind==0u {
        dab(p,2u);
        dab(p+vec2i(-1,0),21u);
        dab(p+vec2i(1,0),22u);
        dab(p+vec2i(select(-1,0,wing>0.),-1),31u);
        if state==3u { dab(p+vec2i(-1,1),22u); }
    } else if kind==1u {
        dab(p,select(6u,7u,wing>0.));
        if state==4u && sin(ecoUniform.y*9.)>0. { dab(p,24u); }
    } else {
        let lift = select(0,-1,wing>0.);
        dab(p,30u);
        dab(p+vec2i(-1,lift),31u);
        dab(p+vec2i(1,lift),31u);
    }
}
