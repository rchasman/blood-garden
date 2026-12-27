@group(0) @binding(1) var<storage, read> fauna: array<vec4f>;
@group(0) @binding(2) var<storage, read> seeds: array<vec4f>;
@group(0) @binding(3) var<uniform> ecoUniform: vec4f;
@group(0) @binding(4) var<storage, read_write> ink: array<u32>;
@group(0) @binding(5) var<storage, read> birds: array<vec4f>;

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

@compute @workgroup_size(64)
fn birdShadows(@builtin(global_invocation_id) id: vec3u) {
    let i = id.x;
    if i>=228u || frame.plateSlot>=0 { return; }
    let info = birds[3u*i+1u];
    if info.y<0.5 { return; }
    let p = groundPixel(birds[3u*i]);
    let kite = info.x==2.;
    var size = vec2i(select(1,2,kite),1);
    if frame.pitch>=3. {
        size = vec2i(select(3,5,kite || frame.pitch>=8.),2);
    }
    for (var y=0; y<size.y; y++) {
        for (var x=0; x<size.x; x++) {
            let w = p + vec2i(x-size.x/2,y);
            if frame.pitch<3. || ((w.x+w.y)&1)==0 { dab(w,6u); }
        }
    }
}

fn seedFleck(start: vec2f, flight: vec4f) {
    let kind = u32(flight.w);
    let duration = clamp(distance(flight.xy, start)*0.5, 8., 18.);
    let t = min(1., flight.z + ecoUniform.x/duration);
    let height = select(4.*t*(1.-t)*min(18.,frame.pitch), 0., kind==3u);
    let p = project(mix(start,flight.xy,t)) - vec2i(0,i32(round(height)));
    if !onPaper(p) { return; }
    let color = array<u32,6>(0u,31u,21u,17u,4u,15u)[kind];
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
    if kind==3u {
        let moving = distance(points.xy,points.zw)>0.01;
        let hop = select(0.,sin(ecoUniform.x*3.141593)*min(2.,frame.pitch*0.25),moving);
        let frog = groundPixel(points)-vec2i(0,i32(round(hop)));
        let face = select(-1,1,points.x>=points.z);
        dab(frog,9u);
        dab(frog+vec2i(0,-1),8u);
        if frame.pitch>=4. {
            dab(frog+vec2i(-face,0),9u);
            dab(frog+vec2i(face,0),9u);
            dab(frog+vec2i(-2*face,1),9u);
        }
        if frame.pitch>=6. {
            dab(frog+vec2i(-face,-1),8u);
            dab(frog+vec2i(face,-1),13u);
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

@compute @workgroup_size(64)
fn birdBodies(@builtin(global_invocation_id) id: vec3u) {
    let i = id.x;
    if i>=228u || frame.plateSlot>=0 { return; }
    let info = birds[3u*i+1u];
    if info.y<0.5 { return; }
    let points = birds[3u*i];
    let height = round(info.z*clamp(frame.pitch*0.5,1.,4.));
    let p = groundPixel(points)-vec2i(0,i32(height));
    if any(p<vec2i(-6,-2)) || any(p>=screen+vec2i(6,2)) { return; }
    let face = select(-1,1,points.x>=points.z);
    let guild = u32(info.x);
    let kite = guild==2u;
    let body = array<u32,3>(12u,24u,14u)[guild];
    let bright = array<u32,3>(13u,12u,12u)[guild];
    let tip = array<u32,3>(5u,25u,15u)[guild];
    let time = ecoUniform.y;
    let offset = f32(i)*2.4;
    let speed = array<f32,3>(21.,27.,6.)[guild];
    let flee = info.y==4.;
    let beat = sin(time*speed*select(1.,1.65,flee)+offset);
    let glide = smoothstep(select(-1.,-0.25,kite),0.7,sin(time*2.+offset));
    let flap = select(beat*select(glide,1.,flee),0.,info.y==5.);
    if frame.pitch<3. {
        let wing = select(-1,0,flap>0.25);
        dab(p,body);
        dab(p+vec2i(face,0),bright);
        dab(p+vec2i(-face,wing),body);
        dab(p+vec2i(0,-1),body);
        if kite {
            dab(p+vec2i(-2*face,wing),tip);
            dab(p+vec2i(2*face,0),bright);
        }
        return;
    }
    if frame.pitch<8. {
        let span = select(2,3,kite);
        let wing = i32(round(flap));
        for (var x=1-span; x<span; x++) { dab(p+vec2i(x,0),body); }
        dab(p+vec2i(-span*face,wing),tip);
        dab(p+vec2i(-face,wing),tip);
        dab(p+vec2i(face,-1),select(body,bright,kite));
        dab(p+vec2i(span*face,0),body);
        dab(p+vec2i(0,1),bright);
        if guild==1u { dab(p+vec2i(-span*face,-wing),tip); }
        return;
    }
    let span = select(4,6,kite);
    let wing = i32(round(2.*flap));
    for (var x=1-span; x<span; x++) { dab(p+vec2i(x,0),body); }
    for (var x=-1; x<=2; x++) {
        dab(p+vec2i(x*face,-1),select(body,bright,kite));
        dab(p+vec2i(x*face,1),select(body,bright,x>=0 && !kite));
    }
    // The head and forked tail stay level while the wing sweeps back.
    dab(p+vec2i((span-1)*face,-1),body);
    dab(p+vec2i((span-1)*face,-2),body);
    dab(p+vec2i(span*face,0),bright);
    dab(p+vec2i(-span*face,1),tip);
    dab(p+vec2i((1-span)*face,1),body);
    if guild==1u { dab(p+vec2i(-span*face,-1),tip); }
    dab(p+vec2i(0,2),select(bright,body,kite));
    for (var x=1; x<span; x++) {
        let rise = i32(round(f32(wing*x)/f32(span-1)));
        dab(p+vec2i(-x*face,rise),select(body,tip,x>=span-2));
    }
}
