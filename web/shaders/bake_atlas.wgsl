// Coordinates are in the 128-pixel plate, y down. Zero is uncovered paper.
var<private> bakeGate: f32;
var<private> bakeFlags: u32;
fn orientedInk(organ: u32, ramp: u32, tone: f32, vein: u32) -> u32 {
    let gate = 1u + u32(round(254.*clamp(bakeGate,0.,1.)));
    return (gate << 24u) | bakeFlags | ((vein >> 1u) << 16u) | (organ << 12u) | (ramp << 8u) | u32(clamp(tone,0.,255.));
}
fn floret(p: vec2f, radius: f32, idx: f32, count: f32) {
    bakeGate = 0.55*idx/max(count-1.,1.) + 0.45*clamp(length(p)/radius,0.,1.);
    bakeFlags &= ~BUD_UNDER;
    if oval(p,vec2f(0.38,0.61)*radius) { bakeFlags |= BUD_UNDER; }
}

fn specimenInk(organ: u32, ramp: u32, tone: f32) -> u32 {
    return orientedInk(organ,ramp,tone,64u);
}

struct Habit {
    dna: u32, slot: u32, phase: f32, crown: f32, pen: f32,
}

// One hash per organ: independent length, angle and droop offsets.
fn jitter(dna: u32, organIdx: u32) -> vec3f {
    let h = hash(dna ^ organIdx);
    return vec3f(vec3u(h,h>>8u,h>>16u) & vec3u(255u)) / 255. - 0.5;
}

fn polar(a: f32) -> vec2f { return vec2f(cos(a), sin(a)); }

fn scatter(p: vec2f, dna: u32) -> f32 {
    let cell = bitcast<vec2u>(vec2i(floor(p)));
    return dna01(dna ^ cell.x,cell.y);
}

fn twig(p: vec2f, a: vec2f, b: vec2f, width: f32) -> bool {
    let v = b - a;
    let d = p - a - v * clamp(dot(p-a, v) / max(dot(v,v), 0.001), 0., 1.);
    return dot(d,d) <= width*width;
}

fn oval(p: vec2f, radii: vec2f) -> bool {
    let q = p / radii;
    return dot(q,q) <= 1.;
}

// Invert the expanding blade envelope about its petiole. The tip and
// both margins meet at the same growth contour.
fn nestedLeaf(form: u32, x: f32, y: f32) -> f32 {
    var width = 0.16;
    switch form {
        case 0u,10u,14u,15u: { return min(1.,length(vec2f(x,y/select(0.055,0.105,form==10u)))); }
        case 2u: { width = 0.22; }
        case 8u,9u: { width = 0.33; }
        case 6u,7u: { width = 0.55; }
        case 11u: { width = 0.125; }
        default: {}
    }
    return min(1.,x+y*y/(4.*width*width*max(x,0.001)));
}

// Local blade space: petiole at x=0, apex at x=1. Fold the two halves
// about the rachis, but light the adaxial and abaxial sides differently.
fn blade(p: vec2f, axis: vec2f, form: u32, shade: f32, pen: f32, start: f32) -> u32 {
    let len = length(axis);
    let u = axis / len;
    let x = dot(p,u) / len;
    if x < 0. || x > 1. { return 0u; }
    let y = dot(p,vec2f(-u.y,u.x));
    let d = abs(y);
    let arch = 4.*x*(1.-x);
    let rib = d < pen;
    var w = 0.16 * len * arch;
    var tone = shade + select(32., -22., y*u.x < 0.);
    switch form {
        case 0u, 10u, 14u, 15u: {
            w = select(0.055, 0.105, form == 10u) * len * (1.-x*x);
        }
        case 2u, 8u, 9u: {
            w = len * sqrt(arch) * select(0.22, 0.33, form != 2u) * (1.3-0.6*x);
            w *= 1.-select(0.12,0.25,form==9u)*fract(x*select(11.,5.,form==9u));
        }
        case 3u, 4u, 5u, 12u, 13u: {
            let pinna = form == 5u;
            let count = select(5.,8.,pinna);
            let off = (x - d*0.62/len)*count;
            let lobe = abs(fract(off)-0.5);
            w = len * (0.11 + 0.15*arch) * (1.-x*x);
            if form == 13u { w *= 0.46+x; }
            if form == 4u || form == 12u { w *= 1.-0.24*fract(off*4.); }
            if !rib && (off < 0. || lobe > select(0.41,0.17,pinna)) { return 0u; }
            if pinna && fract(d*0.48-lobe) < 0.36 && lobe > 0.07 { return 0u; }
            tone += 90.*lobe;
        }
        case 6u, 7u: {
            let side = vec2f(x-0.22,d/len);
            let fingers = select(3.,2.,form==7u);
            let angle = round(atan2(side.y,side.x)*fingers/1.55)*1.55/fingers;
            let finger = vec2f(cos(angle),sin(angle));
            if !rib && !oval(vec2f(dot(side,finger),dot(side,vec2f(-finger.y,finger.x))) - vec2f(0.38,0.),vec2f(0.39,0.13)) { return 0u; }
            w = len;
        }
        case 11u: { w = 0.125*len*sqrt(arch); tone += 40.*d/max(w,1.); }
        default: {}
    }
    if d > max(w,pen) { return 0u; }
    if rib { tone = shade-48.; }
    else if w-d < 0.8 { tone += 50.; }
    else if form == 2u || form == 8u || form == 9u {
        if fract((x-d*0.68/len)*7.) < 0.13 { tone -= 40.; }
    }
    bakeGate = start + 0.26 * unease(nestedLeaf(form,x,d/len));
    return orientedInk(2u,0u,tone,u32(fract(atan2(u.y,u.x)/6.2831853)*255.));
}

fn foliage(g: vec4u, p: vec2f, height: f32, h: Habit) -> u32 {
    let phase = h.phase;
    let pen = h.pen;
    let order = token(g,9u);
    let form = token(g,10u);
    if token(g,7u)==12u {
        // Distichous ribbons: y(t) rises steeply from the sheath, then bends
        // under the weight of the tip. The tangent rotates the hatch marks.
        for (var i=0; i<5; i++) {
            let j = jitter(h.dna,u32(i));
            let dir = select(1.,-1.,i%2==0);
            let span = (46.-5.*f32(i)+6.*j.x);
            let t = p.x*dir/span;
            if t<0. || t>1. { continue; }
            let curl = (42.+12.*j.z);
            let lift = (58.+9.*j.y);
            let d = p.y+height*(0.04+0.093*f32(i))+t*(lift-curl*t);
            if abs(d) < max(pen,2.6*(1.-t)) {
                bakeGate = max(stemTime(0.04+0.093*f32(i)),0.12+0.045*f32(i))+0.26*unease(t);
                let angle = atan2(2.*curl*t-lift,dir*span);
                return orientedInk(2u,0u,122.+d*35.,u32(fract(angle/6.2831853)*255.));
            }
        }
        return 0u;
    }
    let basal = order == 4u;
    let paired = order == 2u || order == 3u;
    let nodes = select(7u,10u,paired || basal);
    let step = select(3.141593,2.399828,order==0u || basal);
    for (var i = 0u; i < nodes; i++) {
        let level = select(i,i/2u,paired);

        let t = f32(level)/select(7.,5.,paired);
        let base = -height*select(0.05+0.62*t,0.025+0.065*t,basal);
        let q = p-vec2f(0.,base);
        if q.y > 10. || q.y < -55. { continue; }
        var az = phase + step*f32(i);
        if paired { az = phase+f32(level)*select(1.570796,2.094395,order==3u)+f32(i%2u)*3.141593; }
        let j = jitter(h.dna,i);
        az += 0.24*j.y;
        let side = cos(az);
        let spread = sign(side)*(0.23+0.77*abs(side));
        var len = select(44.*(1.-0.52*t),38.+8.*sin(az),basal);
        if form == 15u { len *= 0.26; }
        if order == 5u { len *= 0.57; }
        let rise = select(0.40+0.34*t,0.23+0.74*t,basal);
        let matureDir = vec2f(spread,select(-rise,-1.12,form==10u)+0.22*j.z);
        let axis = len*(1.+0.22*j.x)*matureDir;
        // A changing growth gradient bows the midrib; the endpoints stay attached.
        let u = clamp(dot(q,axis)/dot(axis,axis),0.,1.);
        let bow = u*(1.-u)*axis.x*(0.35+0.3*j.z);
        let start = max(stemTime(-base/height),0.12+0.045*f32(level));
        let leaf = blade(q+vec2f(0.,abs(bow)),axis,form,109.+32.*sin(az)+24.*t,pen,start);
        if leaf != 0u { return leaf; }
        if token(g,7u)==3u && (form==3u || form==4u) {
            let dir = sign(axis.x);
            let hook = (q-axis)*vec2f(dir,1.);
            if twig(hook,vec2f(0.),vec2f(4.,-6.),pen) ||
               (abs(length(hook-vec2f(7.,-6.))-3.) < pen && (hook.x>7. || hook.y< -6.)) {
                bakeGate = start+0.26;
                return specimenInk(1u,0u,164.);
            }
        }
        if order == 3u {
            let whorl = blade(q,vec2f(axis.x*0.5,-len*0.83),form,155.,pen,start);
            if whorl != 0u { return whorl; }
        }
    }
    return 0u;
}

fn petalTone(pattern: u32, p: vec2f, r: f32, seam: f32, dna: u32) -> f32 {
    var tone = 110. + 35.*p.y + 46.*seam - 42.*r;
    switch pattern {
        case 0u, 14u: { tone -= 65.; }
        case 2u: { tone += 67.; }
        case 3u: { if r < 0.46 { tone += 118.; } }
        case 4u: { if r < 0.52 { tone -= 90.; } }
        case 5u: { if seam < 0.16 && r < 0.78 { tone += 106.; } }
        case 6u: { if fract(seam*3.) < 0.24 { tone += 56.; } }
        case 7u: { if scatter(p*12.,dna) < 0.17 { tone += 108.; } }
        case 8u: { tone += 80.*f32(i32(floor(p.x*6.)+floor(p.y*6.)) & 1); }
        case 9u: { tone -= 54.; }
        case 10u: { if abs(r-0.54)<0.12 { tone -= 86.; } }
        case 11u: { if r > 0.83 { tone += 110.; } }
        case 12u: { tone += 106.*r*r; }
        case 13u: { tone += 58.*sin(24.*p.x+sin(16.*p.y)); }
        case 15u: { tone -= 35.+35.*sin(32.*p.y+6.*dna01(dna,12u)); }
        default: {}
    }
    return tone;
}

// One angular sector draws a whole whorl. Ray florets have a narrow claw,
// parallel sides and a notched outer edge around a separate golden disc.
fn corolla(g: vec4u, p: vec2f, pigment: u32, dna: u32) -> u32 {
    let r = length(p);
    if r > 1.08 { return 0u; }
    let form = token(g,7u);
    let sym = token(g,6u);
    let rays = form!=15u && (form==8u || token(g,5u)==1u);
    if form==15u {
        // A projected trumpet: fluted wall, scalloped lip and recessed throat.
        let cup = p-vec2f(0.06,-0.15);
        let rim = length(cup*vec2f(1.,1.28))+0.027*cos(10.*atan2(cup.y,cup.x+0.00001));
        if rim<0.35 { return specimenInk(5u,select(2u,3u,rim<0.24),select(182.-480.*rim,36.,rim>0.28)); }
        if oval(p,vec2f(0.28,0.33)) { return specimenInk(4u,2u,156.+72.*p.y); }
    }
    let a = atan2(p.x, -p.y+0.00001);
    let stamens = array<f32,16>(5.,1.,18.,16.,6.,10.,6.,4.,15.,3.,3.,10.,5.,5.,2.,5.);
    let disc = select(0.19,0.345,rays);
    if r < disc {
        if rays {
            // Fibonacci disc: invert r=c*sqrt(n) to skip distant florets.
            let c = 0.048;
            let index = i32(r*r/(c*c));
            for (var i=max(0,index-7); i<=min(51,index+7); i++) {
                let n = f32(i);
                let centre = c*sqrt(n)*vec2f(cos(n*2.399963),sin(n*2.399963));
                let d = length(p-centre);
                if d<0.036 { return specimenInk(5u,2u,66.+d*2370.+p.y*93.); }
            }
            return specimenInk(6u,2u,211.+p.y*102.);
        }
        let dots = cos(a*stamens[token(g,8u)]+r*32.)*sin(r*74.);
        let shade = 118.+p.y*185.+dots*53.+select(0.,68.,r>disc*0.84);
        return specimenInk(5u,2u,shade);
    }
    var n = select(3.+f32(sym%4u),11.,sym==4u);
    if form==2u { n = 4.; }
    if rays { n = 21.+f32(token(g,4u)%5u); }
    n = max(3.,n+f32(i32(dna%5u)-2));
    if form==15u { n = 6.; }
    let sector = fract(a/6.2831853+0.12*dna01(dna,8u))*n;
    let j = jitter(dna,u32(round(sector))%u32(n));
    let seam = 2.*abs(sector-round(sector)+0.13*j.y+0.16*j.z*r*r);
    var edge = 1.-0.45*seam*seam;
    switch form {
        case 1u: { edge = 1.-0.62*seam; }
        case 2u: { edge = 1.-0.86*seam*seam; }
        case 9u: {
            // Columbine: the five hollow spurs hook away from the inner cup.
            let t = clamp((r-0.42)/0.64,0.,1.);
            let spur = abs(fract(sector+0.5-0.26*t*t)-0.5);
            if r>0.42 && spur<0.18-0.14*t {
                return orientedInk(4u,pigment,121.+72.*t+260.*spur,u32(fract(a/6.2831853-0.25)*255.));
            }
            edge = 0.63-0.27*seam*seam;
            if r<edge { return specimenInk(4u,1u,55.+97.*seam); }
        }
        case 13u: { edge = 0.8-0.52*seam; }
        case 14u, 15u: { edge = 1.-0.69*pow(seam,1.45); }
        default: {}
    }
    if rays {
        edge = 0.97+0.05*j.x-0.043*cos(seam*8.);
        if seam > 0.92-0.43*abs(r-0.7) { return 0u; }
    }
    edge *= 1.+0.13*j.x;
    if r > edge { return 0u; }
    if token(g,5u)<=1u { bakeGate = clamp(r/edge,0.,1.); }
    var tone = petalTone(token(g,12u),p,r,seam,dna);
    if edge-r < 0.045 || seam>select(0.8,0.64,rays) { tone = max(229.,tone+84.); }
    if rays && seam < 0.12 { tone += 53.; }
    return orientedInk(4u,pigment,tone,u32(fract(a/6.2831853-0.25)*255.));
}

// A mirror plane rather than rotational symmetry: the column sits above
// the velvet labellum, with two pollinia and a pale, hooked speculum.
fn orchid(p: vec2f, pigment: u32) -> u32 {
    let q = vec2f(abs(p.x),p.y);
    if oval(q-vec2f(0.11,-0.14),vec2f(0.074,0.115)) { return specimenInk(5u,2u,90.); }
    if oval(q-vec2f(0.,0.35),vec2f(0.46,0.54)) || oval(q-vec2f(0.42,0.22),vec2f(0.22,0.25)) {
        let spot = length((q-vec2f(0.21,0.32))*vec2f(1.3,1.));
        if abs(spot-0.21)<0.066 && q.y<0.46 { return specimenInk(6u,5u,24.); }
        if q.y>0.72 && q.x<0.14 { return specimenInk(6u,2u,67.); }
        return specimenInk(4u,4u,218.+32.*sin(q.x*28.));
    }
    let wing = vec2f(q.x-0.58,q.y+0.24);
    if oval(q+vec2f(0.,0.53),vec2f(0.25,0.50)) || oval(vec2f(wing.x,wing.y+0.43*wing.x),vec2f(0.49,0.25)) {
        let axis = select(select(144u,240u,p.x>0.),191u,q.x<0.25);
        return orientedInk(3u,pigment,54.+select(0.,82.,q.x<0.05 || abs(wing.y+0.43*wing.x)<0.05),axis);
    }
    if oval(q-vec2f(0.31,-0.48),vec2f(0.12,0.27)) { return specimenInk(4u,0u,118.); }
    return 0u;
}

fn lateralFlower(p: vec2f, form: u32, pigment: u32) -> u32 {
    // Vexillum, paired alae and a projecting, upturned keel.
    if form == 3u {
        let keel = vec2f(p.x-0.35,p.y-0.44+0.48*(p.x-0.35)*(p.x-0.35));
        if oval(keel,vec2f(0.57,0.18)) { return specimenInk(4u,pigment,204.); }
        if oval(p-vec2f(0.06,0.12),vec2f(0.59,0.22)) { return specimenInk(4u,pigment,119.); }
        if oval(p-vec2f(0.36,-0.04),vec2f(0.43,0.19)) { return specimenInk(4u,pigment,160.); }
        if oval(vec2f(p.x,p.y+0.35+0.27*p.x),vec2f(0.76,0.43)) {
            return specimenInk(4u,pigment,select(45.,154.,abs(p.x+0.2)<0.09));
        }
    } else {
        if form==10u {
            // Helmet with an overhanging beak and a dark recessed throat.
            if oval(p+vec2f(0.12,0.39),vec2f(0.63,0.68)) && p.y<0.09-0.2*p.x {
                return specimenInk(4u,pigment,113.+89.*p.x+52.*p.y);
            }
            if oval(p-vec2f(0.2,-0.16),vec2f(0.67,0.15)) { return specimenInk(4u,pigment,209.); }
            if oval(p-vec2f(0.07,0.32),vec2f(0.5,0.2)) { return specimenInk(4u,pigment,135.); }
            return 0u;
        }
        let hood = 0.37;
        if oval(p+vec2f(0.13,0.32),vec2f(0.73,hood)) { return specimenInk(4u,pigment,86.); }
        if oval(p-vec2f(0.21,0.31),vec2f(0.70,0.28)) { return specimenInk(4u,pigment,159.); }
    }
    return 0u;
}

// Daucus: each primary ray ends in a second fan, not a single flower.
fn umbel(p: vec2f, compound: bool, daucus: bool, pigment: u32, h: Habit) -> u32 {
    let pen = h.pen;
    let node = vec2f(0.,32.);
    let count = 9u+h.dna%5u;
    var ink = 0u;
    for (var i=0u; i<count; i++) {
        let jtr = jitter(h.dna,i);
        let t = 2.*f32(i)/f32(count-1u)-1.;
        let tip = vec2f((t*39.+2.*jtr.y)*h.crown,11.*t*t+3.*f32(i%2u)+4.*jtr.z);
        if twig(p,node,tip,pen) { ink = specimenInk(1u,0u,135.+42.*t); }
        let local = p-tip;
        if abs(local.x)>11. || abs(local.y)>13. { continue; }
        if !compound {
            floret(local,6.,f32(i),f32(count));
            if length(local)<6. { return specimenInk(4u,pigment,78.+local.y*14.); }
            continue;
        }
        for (var j=-2; j<=2; j++) {
            let a = f32(j)*0.56+t*0.42;
            let end = vec2f(sin(a),-cos(a))*(6.+f32(abs(j)%2)*2.);
            if twig(local,vec2f(0.),end,pen*0.74) { ink = specimenInk(1u,0u,105.); }
            let d = length(local-end);
            floret(local-end,2.85,f32(i),f32(count));
            if d < 2.85 {
                if daucus && i==count/2u && j==0 { return specimenInk(4u,4u,224.); }
                if d<0.86 { return specimenInk(5u,2u,128.); }
                return specimenInk(4u,pigment,select(28.,158.,d>2.));
            }
        }
    }
    return ink;
}

// Briza: hairline pedicels arch out, then turn down under hanging,
// heart-shaped spikelets. Oblique scales alternate across the rachilla.
fn panicle(p: vec2f, h: Habit) -> u32 {
    let pen = h.pen;
    var ink = 0u;
    for (var i=0; i<12; i++) {
        let t = f32(i)/11.;
        let dir = select(-1.,1.,i%2==0);
        let j = jitter(h.dna,u32(i));
        let node = vec2f(0.,12.+49.*t);
        let elbow = node+vec2f(dir*(5.+23.*t+5.*j.x),-14.-12.*j.y);
        let end = elbow+vec2f(dir*(4.+9.*t),6.+5.*j.z);
        if twig(p,node,elbow,pen) || twig(p,elbow,end,pen*0.83) { ink = specimenInk(1u,0u,159.); }
        let q = (p-end)/1.04;
        floret(q,11.,11.-f32(i),12.);
        let width = 5.4*sqrt(max(0.,1.-abs(q.y-3.)/8.));
        if q.y< -0.52*abs(q.x) || q.y>11. || abs(q.x)>width { continue; }
        let stripe = fract((q.y-0.66*abs(q.x))*0.31+select(0.,0.38,q.x>0.));
        let ramp = select(0u,2u,stripe>0.25);
        return specimenInk(4u,ramp,85.+105.*stripe+7.*q.x);
    }
    return ink;
}

fn flower(g: vec4u, p: vec2f, pigment: u32, dna: u32) -> u32 {
    if any(abs(p)>vec2f(1.1)) { return 0u; }
    let form = token(g,7u);
    if form==6u || form==7u {
        // Pendant fused corolla, scalloped mouth, and protruding style.
        let t = (p.y+0.87)/1.54;
        let width = select(0.56*sqrt(max(0.,t))+0.24,0.17+0.76*t*t,form==7u);
        if abs(p.x)<0.07 && p.y>0.45 && p.y<0.96 { return specimenInk(5u,2u,147.); }
        if t<0. || abs(p.x)>width || t>0.95+0.095*cos(11.*p.x) { return 0u; }
        return specimenInk(4u,pigment,95.+62.*p.x+select(21.*cos(13.*p.x),107.,t>0.82));
    }
    if form==11u {
        // Three upright standards above three recurved falls with gold beards.
        let q = vec2f(abs(p.x),p.y);
        if oval(q-vec2f(0.,0.49),vec2f(0.28,0.54)) || oval(vec2f(q.x-0.52,q.y-0.46*q.x),vec2f(0.51,0.23)) {
            if q.y<0.53 && (q.x<0.065 || abs(q.y-0.46*q.x)<0.064) { return specimenInk(5u,2u,106.); }
            return specimenInk(4u,pigment,157.+63.*q.y);
        }
        if oval(q+vec2f(0.,0.46),vec2f(0.24,0.56)) || oval(vec2f(q.x+0.69*q.y,q.y+0.38),vec2f(0.27,0.42)) {
            return specimenInk(4u,pigment,59.+57.*q.x);
        }
        return 0u;
    }
    if form==5u { return orchid(p,pigment); }
    if form==3u || form==4u || form==10u { return lateralFlower(p,form,pigment); }
    return corolla(g,p,pigment,dna);
}

fn spray(g: vec4u, p: vec2f, kind: u32, pigment: u32, h: Habit) -> u32 {
    let pen = h.pen;
    let bee = token(g,7u)==5u;
    let pea = token(g,7u)==3u;
    let bell = digitalis(g);
    let count = select(select(9+i32(h.dna%5u),3,bee),5+i32(h.dna%4u),bell);
    var ink = 0u;
    for (var i=0; i<count; i++) {
        let t = f32(i)/f32(count-1);
        let dir = select(-1.,1.,i%2==0 || pea);
        var node = vec2f(0.,t*43.);
        var end = node+vec2f(dir*(8.+7.*t),-4.);
        var radius = 6.8;
        switch kind {
            case 4u: {
                if bee { end = node+vec2f(dir*10.,-3.); radius = 16.; }
                if pea { end = node+vec2f(9.+13.*t+5.*f32(i%2),4.); radius = 9.; }
            }
            case 5u: {
                if bee { end = node+vec2f(dir*6.,0.); radius = 13.; }
                else { end = node+vec2f(dir*3.,0.); radius = 5.; }
            }
            case 7u, 8u: {
                node = vec2f(0.,22.+19.*t);
                end = vec2f(dir*36.*t,select(14.*t*t,0.,kind==8u));
            }
            case 9u: {
                node = vec2f(0.,13.);
                end = vec2f(cos(2.4*f32(i)),sin(2.4*f32(i)))*sqrt(t)*17.;
                radius = 9.;
            }
            case 10u: {
                node = vec2f(0.,f32(i/4)*18.);
                end = node+vec2f(dir*select(6.,14.,i%4<2),f32(i%4)*2.);
            }
            default: {}
        }
        if bell {
            node.y = t*57.;
            end = node+vec2f(dir*(7.+7.*t),-3.);
            radius = 8.+2.*t;
        }
        let idx = count-1-i; // basal node first, terminal bud last
        let seed = h.dna ^ u32(idx);
        let j = jitter(h.dna,u32(idx));
        end = (end+vec2f(3.*j.y,4.*j.z));
        radius *= h.crown*(1.+0.16*j.x);
        if twig(p,node,end,pen) { ink = specimenInk(1u,0u,139.); }
        let local = (p-end)*vec2f(dir,1.);
        floret(local,radius,f32(idx),f32(count));
        if bell {
            // A pendant tube bends outward, then flares around its spotted lip.
            let y = local.y/(radius*2.2);
            let x = local.x/radius-y*(0.86-0.38*y);
            if y<0. || y>0.96+0.06*cos(x*12.) || abs(x)>0.21+0.47*y { continue; }
            bakeGate = 0.55*f32(idx)/f32(count-1)+0.45*clamp(y,0.,1.);
            if y>0.44 && scatter(local*0.68,seed)<0.21 { return specimenInk(6u,7u,237.); }
            return specimenInk(4u,pigment,126.+117.*x+select(0.,-72.,y>0.72));
        } else if token(g,7u)==12u {
            // Sessile grass spike: alternating glumes clasp the rachis,
            // each tipped with a long outward-pointing awn.
            let axis = vec2f(0.48,-0.88);
            let d = dot(local,axis);
            let rib = abs(dot(local,vec2f(-axis.y,axis.x)));
            if d>0. && d<13. && rib<max(pen,2.5*sin(0.39*d)) {
                return orientedInk(3u,2u,90.+rib*54.,select(171u,212u,dir>0.));
            }
        } else {
            let petal = flower(g,local/radius,pigment,seed);
            if petal!=0u { return petal; }
        }
    }
    return ink;
}

// Invert a two-turn Archimedean spiral. The outer turn starts at the
// rachis tip (0,0) and is tangent to the rising stem.
fn crozier(p: vec2f, radius: f32, pen: f32) -> bool {
    let q = p-vec2f(radius,0.);
    if radius<0.3 || dot(q,q)>(radius+pen)*(radius+pen) { return false; }
    let turn = fract(atan2(-q.y,-q.x+0.00001)/6.2831853);
    let gap = radius*0.48;
    let d = length(q)-radius+turn*gap;
    return min(abs(d),abs(d+gap))<pen;
}

fn frond(p: vec2f, fullHeight: f32, h: Habit) -> u32 {
    let bend = 12.+12.*dna01(h.dna,9u);
    let t = -p.y/fullHeight;
    bakeGate = 0.12+0.64*t;
    if t>=0. && t<=1. && abs(p.x-bend*t*t)<max(h.pen,1.8-t) { return specimenInk(1u,0u,136.); }
    let count = 9u+h.dna%6u;
    for (var i=0u; i<count; i++) {
        let u = 0.12+0.84*f32(i)/f32(count-1u);
        let q = p-vec2f(bend*u*u,-fullHeight*u);
        if q.y>4. || q.y< -24. { continue; }
        let dir = select(-1.,1.,q.x>0.);
        let j = jitter(h.dna,2u*i+u32(q.x>0.));
        let span = (6.+33.*(1.-u*u)+5.*j.x)*h.crown;
        let x = abs(q.x)/span;
        if x>1. { continue; }
        let y = q.y+x*span*(0.18+0.45*u+0.16*j.y+dir*u*0.2)+(3.+3.*j.z)*x*(1.-x);
        let edge = (1.9+2.35*(1.-u))*(1.-0.66*x);
        if abs(y)>max(h.pen,edge*(1.-0.62*fract(x*10.-abs(y)*0.29))) { continue; }
        bakeGate = 0.12+0.64*u+0.19*x;
        if y>0.45 && y<1.8 && fract(x*7.+j.x)<0.30 { return specimenInk(5u,2u,188.); }
        let rib = abs(y)<0.55 || fract(x*10.-abs(y)*0.29)<0.14;
        return orientedInk(2u,0u,104.+y*17.+select(0.,74.,rib),select(151u,233u,dir>0.));
    }
    return 0u;
}

fn horsetail(p: vec2f, height: f32, h: Habit) -> u32 {
    let nodes = 6u+h.dna%4u;
    bakeGate = 0.12+0.64*(-p.y/height);
    let joint = -p.y*f32(nodes)/height;
    if joint>=0. && joint<=f32(nodes) && abs(p.x)<max(2.5,h.pen) {
        return specimenInk(1u,0u,select(102.+p.x*27.,252.,fract(joint)<0.16));
    }
    for (var i=1u; i<=nodes; i++) {
        let t = f32(i)/f32(nodes);
        let q = vec2f(abs(p.x),p.y+height*t);
        if q.y>2. || q.y< -32. { continue; }
        let j = jitter(h.dna,i);
        let span = (33.-16.*t+6.*j.x);
        for (var k=0; k<4; k++) {
            let axis = vec2f((1.-0.22*f32(k)),-0.14-0.23*f32(k)+0.15*j.z);
            bakeGate = 0.12+0.64*t+0.19*clamp(length(q)/length(axis*span),0.,1.);
            if twig(q,vec2f(0.),axis*span,h.pen) { return specimenInk(2u,0u,96.+26.*f32(k)); }
        }
    }
    return 0u;
}

fn tree(p: vec2f, height: f32, pine: bool, leaf: u32, h: Habit) -> u32 {
    let t = -p.y/height;
    let tiers = 3u+h.dna%3u;
    let dir = select(-1.,1.,p.x>0.);
    let q = vec2f(abs(p.x),p.y);
    for (var i=0u; i<tiers; i++) {
        let u = f32(i)/f32(tiers-1u);
        let seed = 2u*i+u32(dir>0.);
        let j = jitter(h.dna,seed);
        let root = vec2f(0.,-height*(0.33+0.57*u+0.05*j.y));
        let span = (39.-select(20.,29.,pine)*u+7.*j.x)*h.crown;
        let axis = vec2f(span,select(-19.+11.*u,10.,pine)+8.*j.z);
        if abs(q.y-root.y-axis.y*0.5)>abs(axis.y)*0.5+22. { continue; }
        let start = 0.12+0.52*(-root.y/height);
        bakeGate = start+0.19*clamp(q.x/span,0.,1.);
        if twig(q,root,root+axis,max(h.pen,1.6-u)) { return specimenInk(1u,0u,224.); }
        let fruit = q-root-axis*0.71-vec2f(0.,7.);
        if oval(fruit,vec2f(select(1.9,4.3,pine),8.)) {
            let scale = fract((fruit.y-abs(fruit.x))*0.31);
            let hatch = min(scale,fract((fruit.y+abs(fruit.x))*0.31));
            return specimenInk(5u,2u,select(70.+99.*scale,select(236.,145.,hatch<0.25),pine));
        }
        if pine {
            // Nearest fascicle on the bough, with a fan of engraved needles.
            let k = clamp(round(dot(q-root,axis)/dot(axis,axis)*6.),0.,6.);
            let needle = q-root-axis*(k/6.);
            let r = length(needle);
            if r>(15.-4.*u) || needle.y>4. { continue; }
            let a = atan2(needle.y,needle.x+0.00001);
            if abs(sin(10.*a+j.y+k))*r<6.*h.pen {
                bakeGate = start+0.19*k/6.+0.13*r/15.;
                return orientedInk(2u,0u,172.-5.*r+38.*cos(10.*a),u32(fract(a/6.2831853)*255.));
            }
        } else {
            for (var k=0u; k<4u; k++) {
                let v = jitter(h.dna,40u+4u*seed+k);
                let fork = root+axis*(0.31+0.21*f32(k));
                let shoot = polar(-2.3+0.85*f32(k)+0.5*v.y);
                if twig(q,fork,fork+5.*shoot,h.pen) { return specimenInk(1u,0u,212.); }
                let form = select(2u,4u,leaf==3u || leaf==4u);
                let ink = blade(q-fork-5.*shoot,shoot*(15.+6.*v.x),form,116.+61.*v.z,h.pen,start+0.08);
                if ink!=0u { return ink; }
            }
        }
    }
    bakeGate = 0.12+0.52*t;
    if t>=0. && t<=1. && q.x<max(h.pen,4.1-3.*t) { return specimenInk(1u,0u,228.+19.*sin(5.*p.x)); }
    return 0u;
}

fn moss(p: vec2f, height: f32, h: Habit) -> u32 {
    let grain = scatter(p,h.dna);
    let q = p/vec2f(5.+43.*h.crown,3.+22.);
    let tuft = length(q)+0.14*grain+0.07*sin(27.*atan2(q.y,q.x+0.00001));
    bakeGate = 0.12+0.35*length(q);
    if p.y<2. && tuft<1.1 { return specimenInk(2u,0u,51.+grain*114.+62.*tuft); }
    let count = 3u+h.dna%3u;
    for (var i=0u; i<count; i++) {
        let j = jitter(h.dna,i);
        let x = (f32(i)/f32(count-1u)-0.5)*68.;
        let len = height*(0.77+0.38*j.x);
        let t = clamp(-p.y/len,0.,1.);
        let bend = 7.+12.*j.z;
        let d = p-vec2f(x*(0.5+0.5*t)+bend*t*t,-len);
        let pod = vec2f(d.x-4.,d.y-0.44*d.x);
        bakeGate = 0.80+0.15*clamp(length(pod)/7.,0.,1.);
        if oval(pod,vec2f(7.,3.3)) { return specimenInk(5u,2u,135.+18.*pod.y+select(0.,80.,pod.x>3.)); }
        bakeGate = 0.36+0.44*t;
        if abs(d.x)<h.pen && d.y>=0. { return specimenInk(1u,3u,110.+86.*t); }
    }
    return 0u;
}

fn sundew(p: vec2f, height: f32, h: Habit) -> u32 {
    let count = 7u+h.dna%3u;
    for (var i=0u; i<count; i++) {
        let j = jitter(h.dna,i);
        let a = (0.42+1.02*f32(i/2u)/f32(count/2u)+0.20*j.y)*select(-1.,1.,i%2u==0u);
        let axis = polar(-1.570796+a);
        let end = axis*(36.+17.*j.x+6.*f32(i%2u));
        let q = p-end;
        if dot(q,q)<324. {
            let pad = vec2f(dot(q,axis)*0.79,dot(q,vec2f(-axis.y,axis.x)));
            let r = length(pad);
            bakeGate = 0.55+0.40*clamp(r/14.,0.,1.);
            if r<7.5 { return specimenInk(2u,select(0u,3u,r>5.5),101.+9.*pad.y); }
            let n = 13.+f32((h.dna+i)%5u);
            let k = round(atan2(pad.y,pad.x)*n/6.2831853);
            let ray = polar(k*6.2831853/n);
            let tip = ray*(11.8+1.7*sin(k*7.+j.z));
            if length(pad-tip)<max(1.22,h.pen) { return specimenInk(6u,1u,6.); }
            if twig(pad,ray*7.,tip,0.8*h.pen) { return specimenInk(1u,3u,139.); }
        }
        bakeGate = 0.12+0.43*clamp(length(p)/length(end),0.,1.);
        if twig(p,vec2f(0.),end,max(1.2,h.pen)) { return specimenInk(2u,3u,181.); }
    }
    bakeGate = 0.12+0.83*clamp(-p.y/height,0.,1.);
    let len = height;
    if len>0. && ((p.y<=0. && p.y>= -len && abs(p.x)<h.pen) || crozier(p+vec2f(0.,len),8.,h.pen)) {
        return specimenInk(1u,0u,153.);
    }
    return 0u;
}

fn succulent(p: vec2f, h: Habit) -> u32 {
    let count = 19u+h.dna%5u;
    let q = (p+vec2f(0.,32.))*vec2f(1.,1.52);
    bakeGate = 0.12+0.83*clamp(length(q)/60.,0.,1.);
    if dot(q,q)>3600. { return 0u; }
    // Draw inside out so the newest, smallest leaves overlap older whorls.
    for (var i=count; i>0u; i--) {
        let j = jitter(h.dna,i);
        let axis = polar(h.phase+2.399963*f32(i));
        let len = (53.-41.*f32(i)/f32(count)+6.*j.x)*h.crown;
        let t = dot(q,axis)/len;
        if t<0. || t>1. { continue; }
        let edge = dot(q,vec2f(-axis.y,axis.x))/len+0.08*j.z*t;
        let w = (1.08+0.2*j.y)*t*(1.-t);
        if abs(edge)<w { return specimenInk(2u,select(0u,7u,t>0.78),105.+213.*edge+46.*t+select(0.,57.,abs(edge)>w*0.85)); }
    }
    return 0u;
}

fn waterLily(p: vec2f, h: Habit) -> u32 {
    let centre = vec2f(0.,-16.);
    let pad = (p-centre)/vec2f(54.*h.crown,17.);
    let cup = p-centre+vec2f(0.,9.);
    bakeGate = 0.49+0.13*clamp(length(cup)/13.,0.,1.);
    if oval(cup+vec2f(0.,7.),vec2f(10.,6.)) { return specimenInk(5u,2u,43.+153.*scatter(cup,h.dna)); }
    for (var i=0u; i<3u; i++) {
        let ring = f32(i);
        let v = cup*vec2f(1.,1.4)-vec2f(0.,7.-ring*6.);
        // Keep the outer tepals upright and leave the pad's cleft visible.
        let n = 4.+ring*1.5+f32(h.dna%3u);
        let a = atan2(v.x,-v.y+0.00001);
        if abs(a)>2.25-0.31*ring { continue; }
        let k = round(a*n/3.141593+0.5*ring);
        let j = jitter(h.dna,bitcast<u32>(i32(k))+i*16u);
        let axis = polar((k-0.5*ring)*3.141593/n-1.570796+0.05*j.y);
        let t = dot(v,axis)/(21.+10.*ring+6.*j.x);
        let d = abs(dot(v,vec2f(-axis.y,axis.x))+j.z*t);
        bakeGate = 0.52+0.43*clamp(t,0.,1.);
        if t>0. && t<1. && d<22.*t*(1.-t) { return specimenInk(4u,1u,112.-95.*t+9.*d); }
    }
    bakeGate = 0.12+0.39*length(pad);
    if length(pad)<1. && pad.y<abs(pad.x)*3.2 {
        let vein = fract(atan2(pad.y,pad.x+0.00001)*2.55);
        return specimenInk(2u,0u,94.+57.*pad.y+select(0.,67.,vein<0.08));
    }
    return 0u;
}

fn sedge(p: vec2f, height: f32, cattail: bool, h: Habit) -> u32 {
    bakeGate = 0.12+0.83*clamp(-p.y/height,0.,1.);
    let count = select(3u+h.dna%3u,1u,cattail);
    for (var i=0u; i<count; i++) {
        let j = jitter(h.dna,i);
        let end = vec2f((f32(i)-0.5*f32(count-1u))*17.,-height*(0.85+0.26*j.x));
        let q = p-end;
        if cattail {
            let d = length(vec2f(q.x,q.y-clamp(q.y,0.,32.)));
            if d<5.6 { return specimenInk(3u,3u,179.+52.*scatter(p,h.dna)+6.*q.x); }
            if twig(q,vec2f(0.),vec2f(0.,-11.),h.pen) { return specimenInk(1u,2u,161.); }
        } else {
            let fluff = scatter(p,h.dna^i);
            if oval(q,vec2f(10.,15.)*(0.87+0.32*fluff)) {
                return specimenInk(4u,1u,32.+2.4*q.y+48.*fluff);
            }
        }
        if twig(p,vec2f(0.),end,max(1.,h.pen)) { return specimenInk(1u,0u,136.); }
    }
    for (var i=0u; i<6u; i++) {
        let j = jitter(h.dna,i);
        let axis = vec2f(select(-1.,1.,i%2u==0u)*(9.+5.*f32(i)+6.*j.y),-64.+19.*j.x);
        let ink = blade(p,axis,0u,110.+62.*j.z,h.pen,0.12+0.045*f32(i));
        if ink!=0u { return ink; }
    }
    return 0u;
}

fn botanical(g: vec4u, p: vec2f, size: u32, h: Habit) -> u32 {
    let kind = token(g,5u);
    let sym = token(g,6u);
    let form = token(g,7u);
    let leaf = token(g,10u);
    let pigment = token(g,11u);
    let dna = h.dna;
    let pen = h.pen;
    let pixel = 128./f32(size);
    let baseY = 125.;
    let rise = baseY-p.y;
    let flip = select(-1.0, 1.0, (dna & 1u) != 0u);
    let fern = kind==13u && sym==11u && token(g,9u)!=3u && leaf!=15u;
    let broad = kind<=1u || kind==9u;
    let cattail = kind==5u && form==13u && leaf==10u;
    let cotton = kind==9u && form==12u && pigment==1u;
    let fullHeight = stemHeight(g,h.slot);
    let x = (p.x-stemPoint(g,h.slot,rise,size).x)*flip;
    bakeGate = stemTime(rise/fullHeight);
    let q = vec2f(x,fullHeight-rise);
    let base = vec2f(x,-rise);
    // Landscape rungs keep the stage silhouette without organ loops.
    if size<=16u {
        let head = select(vec2f(14.,24.),vec2f(23.,19.),broad || kind==3u)*h.crown;
        if kind<11u && oval(q,head+pixel*0.5) {
            bakeFlags = HEAD;
            if abs(x)<pixel*0.58 && q.y>=0. { bakeFlags |= STEM_UNDER; }
            if oval(q,head*0.45+pixel*0.5) { bakeFlags |= BUD_UNDER; }
            bakeGate = length(q/(head+pixel*0.5));
            return specimenInk(4u,pigment,95.+q.y*2.);
        }
        if kind>=14u && sym!=15u {
            bakeGate = 0.12+0.83*clamp(length(base)/52.,0.,1.);
            if oval(base,vec2f(42.,24.)+pixel*0.55) { return specimenInk(2u,0u,130.+x); }
            return 0u;
        }
        if rise<0. || rise>fullHeight+pixel*0.5 { return 0u; }
        if abs(x)<pixel*0.58 { return specimenInk(1u,0u,178.); }
        bakeGate = 0.16+0.35*clamp(abs(x)/42.,0.,1.);
        if oval(vec2f(abs(x)-19.,rise-0.5*abs(x)-fullHeight*0.19),vec2f(23.,11.+pixel*0.25)) {
            return specimenInk(2u,0u,124.+x);
        }
        return 0u;
    }
    if abs(x)>62. { return 0u; }
    switch kind {
        case 12u: { return tree(base,fullHeight,sym==10u,leaf,h); }
        case 13u: {
            if fern { return frond(base,fullHeight,h); }
            return horsetail(base,fullHeight,h);
        }
        case 14u: { return moss(base,fullHeight,h); }
        case 15u: {
            if sym==15u { return sundew(base,fullHeight,h); }
            if sym==13u { return waterLily(base,h); }
            return succulent(base,h);
        }
        default: {}
    }
    if cattail || cotton { return sedge(base,fullHeight,cattail,h); }
    if kind==11u {
        // Salicornia: swollen, opposed internodes, constricted at each
        // joint. Reserve betacyanin for the exposed terminal segments.
        for (var branch=0; branch<7; branch++) {
            let mainStem = branch==0;
            let level = f32((branch+1)/2);
            let node = select(fullHeight*level*0.18,0.,mainStem);
            let len = select(fullHeight*(0.62-0.08*level),fullHeight,mainStem);
            let t = (rise-node)/len;
            if t<0. || t>1. { continue; }
            let slope = select(select(-1.,1.,branch%2==0)*(0.85-level*0.14),0.,mainStem);
            let off = x - slope*(rise-node);
            let joint = fract((rise-node)/10.);
            let width = select(3.1,4.2,mainStem)*(0.7+0.3*sin(joint*3.141593));
            if abs(off)>width { continue; }
            bakeGate = 0.12+0.83*clamp(rise/fullHeight,0.,1.);
            let tip = t>0.73;
            let shade = 114.+off*19.+select(0.,76.,joint<0.12);
            return orientedInk(select(1u,3u,tip),select(0u,pigment,tip),shade,
                u32(fract(atan2(-1.,slope)/6.2831853)*255.));
        }
        return 0u;
    }
    let ribbed = kind==2u || kind==3u;
    let width = select(1.15+0.64*rise/fullHeight,2.35,ribbed);
    let stem = rise>= -2. && q.y>=0. && abs(x)<=max(width,pen);
    if q.y<82. && q.y> -36. {
        bakeFlags = HEAD | select(0u,STEM_UNDER,stem);
        var ink = 0u;
        switch kind {
            case 0u, 1u: {
                let local = q/(28.*h.crown);
                bakeGate = length(local);
                if oval(q,vec2f(6.3,10.)) { bakeFlags |= BUD_UNDER; }
                ink = flower(g,local,pigment,h.dna);
            }
            case 2u, 3u: { ink = umbel(q,kind==3u,token(g,4u)==34u,pigment,h); }
            case 6u: { ink = panicle(q,h); }
            default: { ink = spray(g,q,kind,pigment,h); }
        }
        if ink!=0u { return ink; }
        if kind<=1u && (bakeFlags & BUD_UNDER)!=0u { return specimenInk(3u,0u,110.); }
        bakeFlags = 0u;
    }
    if rise < -2. { return 0u; }
    if stem {
        bakeGate = stemTime(rise/fullHeight);
        let tone = 145.+x*34.+select(0.,49.*cos(x*3.2),ribbed);
        let axis = atan2(-1.,(dna01(dna,1u)-0.5)*0.44);
        return orientedInk(1u,0u,tone,u32(fract(axis/6.2831853)*255.));
    }
    return foliage(g,base,fullHeight,h);
}

fn bakePixel(id: vec3u) {
    let rung = bakeRung();
    let s = 2u << rung;
    let task = pixelJob(id,s);
    if (task.z >= min(atomicLoad(&jobs.missCount),frame.bakeCap)) { return; }
    let slot = jobs.misses[task.z];
    let g = activeGenomes[slot];
    let dna = plantDNA(g,slot);
    let pixel = 128./f32(s);
    let h = Habit(dna,slot,phaseAt(slot),0.88+0.23*dna01(dna,5u),max(0.58,0.47*pixel));
    let p = (vec2f(task.xy)+0.5)*pixel;
    var m = botanical(g,p,s,h);
    if m!=0u {
        let tone = f32(m & 255u) + (dna01(dna, 7u) - 0.5) * 24.0;
        m = (m & 0xffffff00u) | u32(clamp(tone,0.,255.));
    }
    textureStore(atlasOut, tileBase(views[slot].tile & 0xffffffu,s) + task.xy, rung - 1u, vec4u(m));
}

@compute @workgroup_size(8,8)
fn bakeAtlas(@builtin(global_invocation_id) id: vec3u) {
    bakePixel(id);
}
