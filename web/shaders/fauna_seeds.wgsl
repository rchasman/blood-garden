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
    var size = vec2i(select(3,5,kite),1);
    if frame.pitch>=3. {
        size = vec2i(select(5,9,kite || frame.pitch>=8.),select(2,3,kite || frame.pitch>=8.));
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
    // Palette: 12 ivory fluff, 14 ochre wing, 20 pale rose petal, 5 umber seed, 16 coral berry.
    let color = array<u32,6>(0u,12u,14u,20u,5u,16u)[kind];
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

@compute @workgroup_size(64)
fn birdBodies(@builtin(global_invocation_id) id: vec3u) {
    let i = id.x;
    if i>=228u || frame.plateSlot>=0 { return; }
    let info = birds[3u*i+1u];
    if info.y<0.5 { return; }
    let points = birds[3u*i];
    let height = round(info.z*clamp(frame.pitch*0.65,2.5,5.5));
    let p = groundPixel(points)-vec2i(0,i32(height));
    if any(p<vec2i(-10,-5)) || any(p>=screen+vec2i(10,5)) { return; }
    let face = select(-1,1,points.x>=points.z);
    let guild = u32(info.x);
    let kite = guild==2u;
    let body = array<u32,3>(12u,24u,14u)[guild];
    let bright = array<u32,3>(13u,12u,12u)[guild];
    let tip = array<u32,3>(5u,25u,15u)[guild];
    let time = ecoUniform.y;
    let offset = f32(i)*2.4;
    let speed = array<f32,3>(18.,24.,5.5)[guild];
    let flee = info.y==4.;
    let beat = sin(time*speed*select(1.,1.65,flee)+offset);
    let glide = smoothstep(select(-1.,-0.25,kite),0.7,sin(time*1.8+offset));
    let flap = select(beat*select(glide,1.,flee),0.,info.y==5.);
    if frame.pitch<3. {
        // Crisp V-winged silhouette readable as a bird even at 1x overview!
        let wy = select(-1,1,flap>0.25);
        dab(p,bright);
        dab(p+vec2i(-1,0),body);
        dab(p+vec2i(1,0),body);
        dab(p+vec2i(-2,wy),tip);
        dab(p+vec2i(2,wy),tip);
        if kite {
            dab(p+vec2i(-3,wy),tip);
            dab(p+vec2i(3,wy),tip);
            dab(p+vec2i(0,1),body);
        }
        return;
    }
    if frame.pitch<8. {
        let span = select(3,5,kite);
        let wy = i32(round(flap*1.4));
        dab(p,bright);
        dab(p+vec2i(face,0),body);
        dab(p+vec2i(2*face,0),bright);
        dab(p+vec2i(-face,0),body);
        dab(p+vec2i(-2*face,0),tip);
        if guild==1u {
            dab(p+vec2i(-3*face,-1),tip);
            dab(p+vec2i(-3*face,1),tip);
        }
        for (var k=1; k<=span; k++) {
            let rise = i32(round(f32(wy*k)/f32(span)));
            let c = select(body,tip,k==span);
            dab(p+vec2i(-k*face,rise-1),c);
            dab(p+vec2i((k-1)*face,rise-1),select(bright,c,k>1));
        }
        return;
    }
    // High-zoom graceful swept-wing bird silhouette.
    let span = select(5,7,kite);
    let wy = i32(round(2.4*flap));
    // Slender horizontal torso, head, beak, and forked/tapered tail.
    for (var x=-3; x<=2; x++) { dab(p+vec2i(x*face,0),select(body,bright,x>=0)); }
    dab(p+vec2i(3*face,-1),body);
    dab(p+vec2i(4*face,-1),bright);
    dab(p+vec2i(-4*face,0),tip);
    if guild==1u {
        dab(p+vec2i(-5*face,-1),tip);
        dab(p+vec2i(-5*face,1),tip);
    } else if kite {
        dab(p+vec2i(-5*face,-1),tip);
        dab(p+vec2i(-5*face,0),body);
        dab(p+vec2i(-5*face,1),tip);
    }
    // Swept upper and trailing wing feathers.
    for (var k=1; k<=span; k++) {
        let rise = i32(round(f32(wy*k)/f32(span)));
        let c = select(body,tip,k>=span-1);
        dab(p+vec2i((-k+1)*face,rise-1),c);
        if k<span { dab(p+vec2i((-k+2)*face,rise-1),select(bright,body,k>2)); }
    }
}
