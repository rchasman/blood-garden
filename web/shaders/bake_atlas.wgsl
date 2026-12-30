// Coordinates are in the 128-pixel plate, y down. Zero is uncovered paper.
var<private> bakeGate: f32;
var<private> bakeFlags: u32;
var<private> whorl: u32;
const TAU = 6.2831853;
fn openingGate(organ: u32) -> f32 {
    if (bakeFlags & HEAD)==0u || organ==1u { return bakeGate; }
    let rank = clamp(bakeGate,0.,1.);
    if organ>=5u { return mix(0.68,0.96,rank); }
    if whorl==2u { return mix(0.52,0.84,rank); }
    if whorl==1u { return mix(0.32,0.68,rank); }
    return mix(0.10,0.44,rank);
}
fn orientedInk(organ: u32, ramp: u32, tone: f32, vein: u32) -> u32 {
    let gate = 1u + u32(round(254.*clamp(openingGate(organ),0.,1.)));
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
    let serrated = token(g,4u)-16u==81u;
    let form = select(token(g,10u),2u,serrated);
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
        case 6u: {
            let scale = dna01(dna,12u);
            if seam<0.045 || fract(seam*(2.+2.*scale)+0.16*r*r)<0.065+0.12*dna01(dna,13u) { tone += 94.; }
        }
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

fn petalRim(dna: u32, seam: f32, r: f32, variation: f32) -> f32 {
    let style = (dna >> 12u) & 3u;
    if style==0u { return 0.; }
    if style==1u { return -0.043*cos(seam*8.); }
    let freq = select(16.,33.,style==3u);
    return 0.076*r*r*sin(freq*seam+variation*3.+r*7.);
}
fn petalSurface(g: vec4u, p: vec2f, r: f32, seam: f32, edge: f32, dna: u32, rolled: bool) -> f32 {
    let pattern = token(g,12u);
    var tone = petalTone(pattern,p,r,seam,dna);
    if pattern==11u && edge-r<0.085 { return 246.; }
    if rolled {
        if edge-r<0.04 { return 26.+13.*p.x; }
        return tone+min(117.,480.*(edge-r));
    }
    if edge-r<0.045 || seam>0.8 { return max(229.,tone+84.); }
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
            return fibonacciDisc(p,false);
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
    edge = edge*(1.+0.13*j.x)+petalRim(dna,seam,r,2.*j.x);
    if r > edge { return 0u; }
    if token(g,5u)<=1u { bakeGate = clamp(r/edge,0.,1.); }
    var tone = petalSurface(g,p,r,seam,edge,dna,false);
    if rays && seam>0.64 { tone = max(229.,tone+84.); }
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

fn panicle(p: vec2f, genus: u32, h: Habit) -> u32 {
    if genus==35u {
        let row = clamp(round((p.y+3.)/3.),0.,8.);
        let base = vec2f(0.,3.*row);
        let end = base+vec2f(6.-0.25*row,-8.);
        if twig(p,base,end,max(h.pen,0.95)) { return specimenInk(4u,2u,123.+8.*row); }
        return 0u;
    }
    let briza = genus==34u;
    let side = select(-1.,1.,p.x>0.);
    let row = clamp(round((p.y+4.)/6.+0.22*side),0.,4.);
    let span = select(3.+0.48*row,6.+1.4*row,briza);
    let node = vec2f(0.,6.*(row-0.22*side));
    let elbow = node+vec2f(side*span,-7.);
    let q = p-elbow;
    if briza && oval(vec2f(q.x,q.y-4.-0.52*abs(q.x)),vec2f(3.6,4.1)) {
        let stripe = fract((q.y-0.66*abs(q.x))*0.43);
        return specimenInk(4u,select(0u,2u,stripe>0.25),85.+105.*stripe+7.*q.x);
    }
    if !briza && oval(vec2f(q.x+0.38*side*q.y,q.y),vec2f(1.65,4.6)) {
        return orientedInk(4u,2u,129.+18.*q.x,select(81u,47u,side>0.));
    }
    if twig(p,node,elbow,h.pen) { return specimenInk(1u,0u,136.); }
    return 0u;
}

fn grassTussock(p: vec2f, genus: u32, h: Habit) -> u32 {
    if p.y>0. { return 0u; }
    let stiff = genus==35u;
    let culms = select(3u+h.dna%3u,6u,stiff);
    for (var i=0u; i<culms; i++) {
        let j = jitter(h.dna,31u+i);
        let spread = 2.*f32(i)/f32(culms-1u)-1.;
        let height = select(105.,82.,stiff)-19.*abs(spread)+13.*j.x;
        let t = -p.y/height;
        let lean = select(35.,26.,stiff)*spread+9.*j.z;
        let x = p.x-lean*t*(0.55+0.45*t);
        bakeGate = 0.14+0.6*t;
        if t<=1. && abs(x)<max(h.pen,0.95) { return specimenInk(1u,0u,142.+45.*j.z); }
        let y = height+p.y;
        if y>= -13. && y<26. && abs(x)<16. {
            bakeGate = 0.71+0.16*t;
            let head = panicle(vec2f(x,y),genus,h);
            if head!=0u { return head; }
        }
    }
    return grassBlades(p,genus,h);
}
fn grassBlades(p: vec2f, genus: u32, h: Habit) -> u32 {
    if p.y< -79. || p.y>0. { return 0u; }
    let stiff = genus==35u;
    let blades = select(select(20u,12u,genus==34u),30u,stiff);
    let side = select(-1.,1.,p.x>0.);
    for (var i=u32(p.x>0.); i<blades; i+=2u) {
        let j = jitter(h.dna,i);
        let f = f32(i)/f32(blades);
        if stiff {
            let axis = vec2f(side*(5.+34.*f),-58.+25.*f+23.*j.y);
            bakeGate = 0.16+0.42*clamp(p.y/axis.y,0.,1.);
            if twig(p,vec2f(side*4.*f,0.),axis,max(h.pen,0.96)) {
                return specimenInk(2u,select(0u,2u,j.x>0.08),143.+86.*j.z);
            }
            continue;
        }
        let span = 9.+49.*f+7.*j.x;
        let t = sqrt(abs(p.x)/span);
        if t>1. { continue; }
        let lift = 119.-42.*f+33.*j.y;
        let droop = lift*(0.48+0.42*f+0.15*j.z);
        let tangent = vec2f(side*2.*t*span,2.*droop*t-lift);
        let d = (p.y+t*(lift-t*droop))*max(1.,abs(tangent.x))/length(tangent);
        if abs(d)>max(h.pen,select(2.4,1.25,genus==34u)*(1.-t)) { continue; }
        bakeGate = 0.1+0.26*f+0.35*t;
        let angle = atan2(tangent.y,tangent.x);
        return orientedInk(2u,0u,119.+61.*j.x+32.*d,u32(fract(angle/TAU)*255.));
    }
    return 0u;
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
    let side = vec2f(abs(p.x),p.y);
    let secondary = vec2f(27.,-height*0.69);
    if twig(side,vec2f(0.),secondary,max(h.pen,1.4)) {
        bakeGate = 0.16+0.51*p.y/secondary.y;
        return specimenInk(1u,0u,select(128.,245.,fract(-p.y/10.)<0.18));
    }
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

// Accumulate all branches, even behind a nearer spray. Only the top ink and
// two bits for the underlying bark need to survive in the material plate.
struct Woodcut { wood: u32, leaves: u32, fruit: u32 }
fn overWood(c: Woodcut) -> u32 {
    let cover = select(c.leaves,c.fruit,c.fruit!=0u);
    if cover==0u { return c.wood; }
    if c.wood==0u { return cover; }
    return cover | STEM_UNDER | select(0u,BUD_UNDER,inkRamp(c.wood)==1u);
}
fn leafCloud(p: vec2f, radii: vec2f, seed: u32, genus: u32) -> u32 {
    let q = p/radii;
    let r2 = dot(q,q);
    if r2>1.4 { return 0u; }
    let cell = p/vec2f(5.,6.)+vec2f(0.36*floor(p.y/6.),0.);
    let grain = scatter(cell,seed);
    let leaf = abs(fract(cell)-0.5);
    let edge = leaf.x+leaf.y;
    var rim = 0.96+0.32*grain-0.45*edge;
    var shade = 105.+54.*q.y+29.*r2+83.*grain-select(0.,62.,leaf.x<0.1);
    if genusGuild(genus)==TREE {
        let lobe = sin(0.47*p.x+grain)*cos(0.43*p.y+f32(seed & 7u));
        rim += 0.19*lobe;
        shade = 86.+75.*q.y+28.*q.x+39.*r2+77.*grain-26.*lobe-select(0.,41.,leaf.x<0.1);
    }
    switch genus {
        case 51u: { rim += 0.25*cos(9.*atan2(q.y,q.x+0.001)+grain); }
        case 52u: { shade += 30.*sin(16.*q.y+4.*q.x*q.x); }
        case 53u,80u,81u: {
            let ray = 13.*atan2(q.y,q.x+0.001)/TAU;
            let rib = abs(ray-round(ray));
            rim = 1.25-2.1*rib+0.13*grain;
            shade += select(21.,-52.,rib<0.06);
        }
        case 54u,97u,106u: { if edge>0.46+0.19*grain { return 0u; } }
        case 55u,59u,96u: {
            if dot(leaf,leaf)>0.31 { return 0u; }
            shade += select(42.,-63.,leaf.y<0.1 && grain>0.62);
        }
        case 56u: { shade += 45.*cos(17.*(leaf.y+leaf.x*0.62)); }
        case 57u,58u: { if leaf.x>0.32+0.14*grain { return 0u; } }
        default: {}
    }
    if r2>rim { return 0u; }
    return orientedInk(2u,0u,shade,u32(25.+80.*grain));
}
fn cone(p: vec2f) -> u32 {
    if !oval(p,vec2f(3.1,6.)) { return 0u; }
    let scale = fract(0.32*(p.y-abs(p.x)));
    return specimenInk(5u,select(3u,2u,scale<0.28),184.+58.*scale+7.*p.x);
}
// Project onto the chord, then refine along the quadratic's local tangent.
// Return distance to the tapered edge and a signed cross-section in [-1,1].
fn limb(p: vec2f, a: vec2f, ctrl: vec2f, b: vec2f, r0: f32, r1: f32) -> vec2f {
    if any(p<min(a,min(ctrl,b))-r0) || any(p>max(a,max(ctrl,b))+r0) { return vec2f(1.,0.); }
    let chord = b-a;
    let bow = 2.*ctrl-a-b;
    var t = clamp(dot(p-a,chord)/max(0.001,dot(chord,chord)),0.,1.);
    let v = chord+(1.-2.*t)*bow;
    let d = p-a-t*(chord+(1.-t)*bow);
    t = clamp(t+dot(d,v)/max(0.001,dot(v,v)),0.,1.);
    let offset = p-a-t*(chord+(1.-t)*bow);
    let radius = mix(r0,r1,t);
    let axis = chord+(1.-2.*t)*bow;
    let across = dot(offset,vec2f(-axis.y,axis.x))*inverseSqrt(max(0.001,dot(axis,axis)));
    return vec2f(length(offset)-radius,across/radius);
}
fn bark(p: vec2f, a: vec2f, ctrl: vec2f, b: vec2f, r0: f32, r1: f32, genus: u32, h: Habit) -> u32 {
    let section = limb(p,a,ctrl,b,max(h.pen,r0),max(h.pen,r1));
    if section.x>0. { return 0u; }
    let axis = b-a;
    let x = section.y;
    let light = x*sign(axis.x-axis.y)*select(1.,-1.,(h.dna & 1u)==0u);
    let roundness = 57.*light+44.*x*x;
    let furrow = sin(2.8*r0*x+0.8*sin(0.23*p.y+h.phase));
    var tone = 141.+roundness+36.*furrow;
    if genus==48u { tone += 26.-93.*smoothstep(29.,83.,-p.y); }
    if genus==52u { tone = 136.+roundness+6.*furrow; }
    if genus==54u {
        let stripe = -0.17*p.y+0.08*x;
        let scar = fract(stripe)<0.19 && abs(x-1.4*jitter(h.dna,u32(stripe)).x)<0.48;
        tone = select(47.+0.75*roundness,255.,scar);
    }
    let angle = atan2(axis.y,axis.x);
    return orientedInk(1u,select(3u,1u,genus==54u),tone,u32(fract(angle/TAU)*255.));
}
fn bole(p: vec2f, ctrl: vec2f, fork: vec2f, width: f32, neck: f32, genus: u32, h: Habit) -> u32 {
    bakeGate = 0.08+0.49*clamp(p.y/fork.y,0.,1.);
    var wood = bark(p,vec2f(0.),ctrl,fork,width,neck,genus,h);
    if p.y> -24. {
        for (var i=0u; i<3u; i++) {
            let u = f32(i)-1.;
            let j = jitter(h.dna,49u+i);
            let heel = vec2f(u*width*0.53,-17.+6.*j.x);
            let knee = vec2f(u*width*0.91,-2.);
            let foot = vec2f(u*(width+10.)+6.*j.y,0.);
            let root = bark(p,heel,knee,foot,width*0.49,1.4,genus,h);
            if root!=0u { wood = root; }
        }
    }
    return wood;
}
fn spire(p: vec2f, genus: u32, h: Habit) -> u32 {
    let larch = genus==50u;
    let trunk = bole(p,vec2f(0.,-60.),vec2f(0.,-121.),5.5,0.7,genus,h);
    var c = Woodcut(trunk,0u,0u);
    let x = abs(p.x);
    let side = u32(p.x>0.);
    for (var i=0u; i<11u; i++) {
        let j = jitter(h.dna,i*2u+side);
        let level = f32(i)*0.1;
        let span = min(55.,(5.+46.*level+6.*j.x)*h.crown);
        let t = x/span;
        let y = p.y+115.-80.*level+4.*j.y;
        if t>1.07 || y< -15. || y>33. { continue; }
        let sweep = select(6.+13.*level,4.+6.*level,larch);
        let tip = select(0.56,-0.33,larch)*sweep;
        let d = y-t*mix(2.*sweep,tip,t);
        bakeGate = 0.5+j.x;
        let arm = bark(vec2f(x,y),vec2f(0.),vec2f(span*0.5,sweep),vec2f(span,tip),1.5+1.2*level,0.63,genus,h);
        if arm!=0u && c.wood==0u { c.wood = arm; }
        let tuft = fract(x/5.-0.09*d+j.z)-0.5;
        let lengthY = (8.+8.*level-5.*t)*(1.-abs(tuft));
        let barb = fract(1.7*tuft-0.32*d);
        if abs(d)<lengthY && !(barb<0.23 && abs(d)>3.) && (!larch || abs(tuft)<0.34) {
            let gold = larch && j.y+barb>1.;
            c.leaves = orientedInk(2u,select(0u,2u,gold),select(132.,68.,larch)+9.*d+62.*barb+29.*(1.-t),select(98u,31u,side==1u));
        }
        if i>2u && (i+side)%3u==0u {
            let pod = cone(vec2f(x-0.78*span,d-select(9.,-4.,larch))*select(1.,1.6,larch));
            if pod!=0u { c.fruit = pod; }
        }
    }
    return overWood(c);
}

fn needlePlate(q: vec2f, seed: u32) -> u32 {
    let fan = round(q.x/5.);
    if abs(fan)>3. { return 0u; }
    let d = q-vec2f(5.*fan,3.+0.26*fan*fan);
    let lengthY = 11.+3.*dna01(seed,u32(fan+3.));
    if d.y>1. || d.y< -lengthY { return 0u; }
    let angle = atan2(d.x,-d.y+0.001);
    let barb = abs(sin(12.*angle))*length(d);
    if barb>8. { return 0u; }
    return orientedInk(2u,0u,167.+7.*d.y+8.*barb,u32(fract(angle/TAU+0.25)*255.));
}

fn magnolia(q: vec2f) -> u32 {
    let t = (3.-q.y)/11.;
    if t<0. || t>1. { return 0u; }
    let x = abs(q.x)-3.*t*t;
    let rim = 11.*t*(1.-t);
    if abs(x)>rim && abs(q.x)>0.75*rim { return 0u; }
    let heart = t>0.58 && abs(x)<rim*0.42;
    return specimenInk(4u,select(4u,1u,heart),46.+118.*(1.-t)+14.*x);
}
fn treeFruit(genus: u32, q: vec2f, seed: u32, h: Habit) -> u32 {
    if genus==97u {
        if (seed & 1u)!=0u { return 0u; }
        return magnolia(q);
    }
    if genus==106u {
        let spray = spike(genus,q/vec2f(0.39,0.48+0.24*dna01(seed,2u)),h);
        if inkOrgan(spray)==1u { return specimenInk(2u,0u,133.); }
        return spray;
    }
    let fruit = q-vec2f(6.*dna01(seed,0u)-3.,select(11.,7.,genus==48u));
    switch genus {
        case 48u: { return cone(fruit); }
        case 51u: {
            if oval(fruit,vec2f(2.6,3.8)) {
                let cap = fruit.y< -1.+0.15*fruit.x;
                return specimenInk(5u,select(2u,3u,cap),select(154.+19.*fruit.x,235.,cap));
            }
        }
        case 52u: {
            if abs(fruit.x)+0.7*abs(fruit.y)<2.5 { return specimenInk(5u,2u,183.); }
        }
        case 53u: {
            let r = length(fruit);
            if r<4.6+1.55*cos(12.*atan2(fruit.y,fruit.x+0.001)) {
                return specimenInk(5u,select(2u,0u,r>3.7),74.+16.*r+11.*fruit.x);
            }
        }
        case 55u: {
            if oval(fruit,vec2f(2.5,4.)) { return specimenInk(5u,3u,224.+31.*cos(3.*fruit.y)); }
        }
        default: {}
    }
    return 0u;
}
fn tree(g: vec4u, genus: u32, p: vec2f, h: Habit) -> u32 {
    if p.y>0. { return 0u; }
    if genus==49u || genus==50u { return spire(p,genus,h); }
    let pine = genus==48u;
    let alpine = pine && token(g,0u)>=5u;
    let birch = genus==54u;
    let habit = jitter(h.dna,64u);
    var height = 45.;
    var width = 8.;
    var radii = vec2f(18.,16.);
    var bend = 7.*habit.x;
    switch genus {
        case 48u: { height = select(68.,32.,alpine); width = 6.8; bend += select(8.,-6.,alpine); }
        case 51u: { width = 10.; height = 38.; bend += 8.; }
        case 52u: { height = 52.; radii = vec2f(17.,20.); bend *= 0.36; }
        case 53u: { width = 9.; radii = vec2f(20.,18.); }
        case 54u: { width = 5.6; height = 56.; radii = vec2f(15.,14.); }
        case 55u: { height = 32.; width = 9.; radii = vec2f(17.,19.); }
        case 97u: { radii = vec2f(15.,13.); }
        case 106u: { bend += 9.; radii = vec2f(19.,12.); }
        default: {}
    }
    let ctrl = vec2f(bend,-0.5*height);
    let fork = vec2f(select(10.*habit.y,20.,alpine),-height);
    let neck = width*0.74;
    var c = Woodcut(bole(p,ctrl,fork,width,neck,genus,h),0u,0u);
    if -p.y<height*0.31-4. { return overWood(c); }
    for (var i=0u; i<5u; i++) {
        let j = jitter(h.dna,70u+i);
        let u = 0.5*f32(i)-1.;
        let outer = abs(u);
        let level = select(1.-0.29*outer,1.-0.67*outer,genus==55u);
        let start = level*mix(2.*ctrl,fork,level);
        var tip = vec2f(38.*u+6.*j.x,-105.+33.*u*u+8.*j.z);
        var bow = vec2f(7.*j.y,8.*outer);
        switch genus {
            case 48u: {
                tip.y = -111.+17.*u*u+5.*j.z;
                if alpine { tip = vec2f(33.*u+8.,-65.+13.*u*u-7.*u+7.*j.z); }
                bow = vec2f(9.*u,8.*outer);
            }
            case 51u: { bow = vec2f(13.*u+10.*j.y,12.*outer+12.*j.x); }
            case 52u: { tip.y += 4.; bow = vec2f(-11.*u,-9.*outer); }
            case 54u: { tip.y -= 4.; bow = vec2f(-5.*u,-13.*outer); }
            case 55u: { bow = vec2f(17.*u,-5.*outer); }
            case 106u: { tip.y -= 9.*u*u; }
            default: {}
        }
        if pine { tip.y = max(tip.y,-112.); }
        else {
            let padding = 1.15*radii*h.crown;
            tip.x = clamp(tip.x,padding.x-62.,62.-padding.x);
            tip.y = max(tip.y,padding.y-124.);
        }
        let elbow = mix(start,tip,0.58)+vec2f(8.*j.z,5.*j.y);
        // Split the parent cross-sectional area evenly between the daughters.
        let collar = neck*inverseSqrt(5.);
        let joint = collar*0.71;
        let arm = bark(p,start,mix(start,elbow,0.5)+bow,elbow,collar,joint,genus,h);
        if arm!=0u && c.wood==0u { c.wood = arm; }
        let count = select(2u,3u,outer==0.5);
        let branch = joint*inverseSqrt(f32(count));
        for (var k=0u; k<count; k++) {
            let seed = h.dna^(i*3u+k);
            let sprig = jitter(seed,93u);
            var end = tip;
            if k==1u { end += vec2f(-14.*u+10.*sprig.x,select(18.,12.,pine)+6.*sprig.y); }
            if k==2u { end += vec2f(23.*u,9.+7.*sprig.y); }
            let arch = mix(elbow,end,0.5)+vec2f(8.*sprig.z-5.*u,select(-6.,-11.,birch)+5.*sprig.x);
            let twigInk = bark(p,elbow,arch,end,branch,0.56,genus,h);
            if twigInk!=0u && c.wood==0u { c.wood = twigInk; }
            let q = p-end;
            if abs(q.x)>27. || q.y< -26. || q.y>49. { continue; }
            bakeGate = dna01(seed,3u);
            if birch {
                let strand = round(q.x/8.);
                let drop = 21.+16.*dna01(seed,u32(strand+4.));
                let v = q.y/drop;
                let d = q.x-strand*8.-3.*v*v;
                if abs(strand)<=1. && v>0. && v<1. {
                    if abs(d)<h.pen && c.wood==0u { c.wood = specimenInk(1u,1u,178.+36.*d); }
                    if abs(d-2.*sign(sin(q.y*0.57)))+abs(fract(q.y/5.5)-0.5)*5.<2.9 {
                        c.leaves = specimenInk(2u,0u,119.+21.*d);
                    }
                    if v>0.7 && abs(d)<1.65 { c.fruit = specimenInk(5u,2u,95.+68.*fract(q.y*0.5)); }
                }
            } else {
                let fruit = treeFruit(genus,q,seed,h);
                if fruit!=0u { c.fruit = fruit; }
            }
            var cloud = 0u;
            if pine { cloud = needlePlate(q,seed); }
            else { cloud = leafCloud(q,radii*h.crown,seed,genus); }
            if cloud!=0u { c.leaves = cloud; }
        }
    }
    return overWood(c);
}

fn shrubFlower(g: vec4u, genus: u32, q: vec2f, seed: u32, h: Habit) -> u32 {
    let phase = h.phase+f32(seed & 7u);
    switch genus {
        case 6u: {
            if oval(q-vec2f(6.,13.),vec2f(3.,4.)) { return specimenInk(5u,3u,109.+22.*(q.x-6.)); }
            let r = length(q);
            if r<2.2 { return specimenInk(5u,2u,103.); }
            let a = atan2(q.y,q.x+0.001)+phase;
            if r<8.1+1.6*cos(5.*a) { return specimenInk(4u,select(4u,3u,seed%3u==0u),162.-11.*r+28.*cos(5.*a)); }
        }
        case 56u: {
            let x = abs(q.x-1.7*sin(0.16*q.y))-4.;
            if q.y>4. && q.y<31. && abs(x)<2.1 { return specimenInk(5u,2u,114.+51.*sin(q.y*2.)+19.*x); }
        }
        case 57u: {
            let row = round(-q.y/3.5);
            let d = vec2f(q.x-2.*cos(row*3.14),q.y+3.5*row);
            if row>=0. && row<=6. && oval(d,vec2f(2.6,3.1)) {
                return specimenInk(4u,select(7u,4u,row<2.),94.+23.*d.x+10.*d.y);
            }
        }
        case 58u: {
            let d = vec2f(abs(q.x)-4.,q.y+4.);
            let t = d.y/9.;
            if t>0. && t<0.9+0.1*cos(2.3*d.x) && abs(d.x)<1.5+2.*t {
                return specimenInk(4u,select(4u,3u,t>0.7),89.+27.*d.x+56.*t);
            }
        }
        case 59u: {
            let a = atan2(q.y,q.x+0.001);
            let axis = polar(round(a*5./TAU)*TAU/5.);
            let floret = q-6.7*axis;
            if length(floret)<1.4 { return specimenInk(5u,1u,48.); }
            if length(floret)<5.8+1.1*cos(5.*atan2(floret.y,floret.x+0.001)) {
                return specimenInk(4u,select(3u,7u,axis.x>0.),119.+14.*floret.y);
            }
        }
        case 80u: { return protea(q/vec2f(14.,19.),scatter(q,seed)); }
        case 81u: { return banksia(q/vec2f(16.,21.),scatter(q,seed)); }
        case 89u: {
            let globe = dome(q/16.,false,phase);
            if inkOrgan(globe)==1u { return specimenInk(2u,0u,140.); }
            return globe;
        }
        case 96u: { return rosette(g,genus,q/10.,h); }
        case 103u: { return hibiscus(q/15.,phase); }
        default: {}
    }
    return 0u;
}
fn quadPt(a: vec2f, b: vec2f, c: vec2f, t: f32) -> vec2f {
    let u = 1.-t;
    return u*u*a + 2.*u*t*b + t*t*c;
}
fn bush(g: vec4u, genus: u32, p: vec2f, h: Habit) -> u32 {
    let cane = genus==6u || genus==56u;
    let heath = genus==57u || genus==58u;
    let fynbos = genus==80u || genus==81u;
    var height = 78.;
    var spread = 42.;
    var radius = vec2f(20.,17.);
    switch genus {
        case 6u: { radius = vec2f(17.,14.); height = 74.; spread = 47.; }
        case 56u: { height = 90.; spread = 43.; radius = vec2f(21.,19.); }
        case 57u: { height = 36.; spread = 48.; radius = vec2f(14.,11.); }
        case 58u: { height = 54.; spread = 44.; radius = vec2f(15.,14.); }
        case 59u: { height = 66.; spread = 42.; radius = vec2f(20.,15.); }
        case 80u,81u: { height = 76.; spread = 38.; radius = vec2f(17.,15.); }
        case 89u: { height = 76.; spread = 42.; radius = vec2f(23.,20.); }
        case 96u: { height = 86.; spread = 34.; radius = vec2f(21.,22.); }
        case 103u: { height = 84.; spread = 39.; radius = vec2f(19.,17.); }
        default: {}
    }
    var c: Woodcut;
    let j0 = jitter(h.dna, 0u);
    bakeGate = 0.08 - 0.005*p.y;
    if heath {
        // Sprawling creeping woody heath base with dense low foliage and upright floral spikes.
        let count = select(6u, 8u, genus==57u);
        let leftBase = bark(p, vec2f(0.,-2.), vec2f(-12.,-5.), vec2f(-26.,-9.), 2.6, 1.1, genus, h);
        let rightBase = bark(p, vec2f(0.,-2.), vec2f(12.,-5.), vec2f(26.,-9.), 2.6, 1.1, genus, h);
        if leftBase!=0u { c.wood = leftBase; }
        if rightBase!=0u { c.wood = rightBase; }
        for (var i=0u; i<count; i++) {
            let seed = hash(h.dna^(i*17u+3u));
            let j = jitter(h.dna, i+1u);
            let u = 2.*f32(i)/f32(count-1u)-1.;
            let start = vec2f(24.*u, -4.-5.*abs(u));
            let tip = vec2f(spread*u+4.*j.z, -height*(1.-0.36*u*u)+8.*j.x);
            let ctrl = mix(start, tip, 0.48) + vec2f(7.*u+5.*j.y, 4.);
            bakeGate = 0.14 - 0.005*p.y;
            let stem = bark(p, start, ctrl, tip, 1.45, 0.72, genus, h);
            if stem!=0u { c.wood = stem; }
            let q = p - tip;
            if genus==57u && q.y>= -19. && q.y<=0. && abs(q.x)<h.pen { c.wood = specimenInk(1u,3u,177.); }
            let mid = quadPt(start, ctrl, tip, 0.55);
            bakeGate = 0.48 + 0.35*j.z;
            let lowLeaf = leafCloud(p - mid, radius*vec2f(1.05, 0.9), seed, genus);
            if lowLeaf!=0u { c.leaves = lowLeaf; }
            let topLeaf = leafCloud(q - vec2f(0., 3.), radius, seed+51u, genus);
            if topLeaf!=0u { c.leaves = topLeaf; }
            if abs(q.x)<=32. && q.y>= -28. && q.y<=40. {
                let flower = shrubFlower(g, genus, q, seed, h);
                if flower!=0u { c.fruit = flower; }
            }
        }
        return overWood(c);
    }
    if cane {
        // Champagnat's Model (Rosa canina, Corylus): gnarled basal root crown -> 3-4 arching primary
        // renewal canes -> acrotonic lateral floriferous shoots from each cane's bending zone.
        let crown = bole(p, vec2f(2.*j0.x, -6.), vec2f(3.*j0.y, -13.), 3.8, 2.2, genus, h);
        if crown!=0u { c.wood = crown; }
        let count = 3u + (h.dna & 1u);
        for (var i=0u; i<count; i++) {
            let seed = hash(h.dna^(i*31u+7u));
            let j = jitter(h.dna, i+1u);
            let u = 2.*f32(i)/f32(count-1u)-1.;
            let base = vec2f(3.5*u + 1.5*j.y, -6. - 4.*(1.-abs(u)));
            let apexY = -height*(0.88 - 0.14*u*u) + 9.*j.x;
            // Arching cane: rises steeply then droops outward under gravity.
            let ctrl = vec2f(spread*0.42*u + 7.*j.y, apexY*1.12);
            let tip = vec2f(spread*u + 5.*j.z, apexY*(0.66 + 0.16*abs(j.x)));
            bakeGate = 0.12 - 0.005*p.y;
            let o1 = bark(p, base, ctrl, tip, 2.15, 0.85, genus, h);
            if o1!=0u { c.wood = o1; }
            // Two acrotonic O2 lateral floriferous shoots rising from the cane's bending zone.
            let bendA = quadPt(base, ctrl, tip, 0.44);
            let bendB = quadPt(base, ctrl, tip, 0.72);
            let dirA = select(-1., 1., (i & 1u)==0u);
            let latA = bendA + vec2f(14.*u + 9.*dirA + 4.*j.z, -18. - 10.*abs(j.y));
            let latCtrlA = mix(bendA, latA, 0.5) + vec2f(4.*dirA, -5.);
            let latB = bendB + vec2f(11.*u - 6.*dirA + 4.*j.x, -11. - 8.*abs(j.z));
            let latCtrlB = mix(bendB, latB, 0.5) + vec2f(4.*u, -4.);
            let o2a = bark(p, bendA, latCtrlA, latA, 1.35, 0.65, genus, h);
            let o2b = bark(p, bendB, latCtrlB, latB, 1.20, 0.62, genus, h);
            if o2a!=0u { c.wood = o2a; }
            if o2b!=0u { c.wood = o2b; }
            if genus==6u {
                let thornBase = quadPt(base, ctrl, tip, 0.34);
                if twig(p-thornBase, vec2f(0.), vec2f(-u*4.5, 3.5), h.pen) { c.wood = specimenInk(1u,3u,211.); }
            }
            // Layered foliage clothing the lower arch, bending zone, and outer tips (billowing mound).
            bakeGate = 0.42 + 0.4*j.z;
            let lowL = leafCloud(p - bendA + vec2f(0., -3.), radius*vec2f(1.15, 1.0), seed, genus);
            if lowL!=0u { c.leaves = lowL; }
            let midL = leafCloud(p - latA, radius*vec2f(1.08, 1.05), seed+29u, genus);
            if midL!=0u { c.leaves = midL; }
            let outL = leafCloud(p - tip + vec2f(0., 2.), radius*vec2f(0.98, 0.92), seed+61u, genus);
            if outL!=0u { c.leaves = outL; }
            let hiL = leafCloud(p - latB, radius*vec2f(0.95, 0.90), seed+97u, genus);
            if hiL!=0u { c.leaves = hiL; }
            // Staggered terminal flowers/rosehips on the lateral and arched outer shoots.
            let f1 = shrubFlower(g, genus, p - latA, seed, h);
            if f1!=0u { c.fruit = f1; }
            let f2 = shrubFlower(g, genus, p - tip, seed+43u, h);
            if f2!=0u { c.fruit = f2; }
            if (i+h.dna)%2u==0u {
                let f3 = shrubFlower(g, genus, p - latB, seed+83u, h);
                if f3!=0u { c.fruit = f3; }
            }
        }
        return overWood(c);
    }
    // Sympodial short-trunk woody shrubs (Rhododendron, Hydrangea, Camellia, Hibiscus, Protea, Banksia):
    // single gnarled basal trunk -> 3 curved primary boughs -> 2 secondary twigs each under domed foliage.
    let forkY = select(17.+5.*abs(j0.x), 22.+5.*abs(j0.x), fynbos || genus==96u);
    let fork = vec2f(3.5*j0.y, -forkY);
    let trunk = bole(p, vec2f(2.5*j0.x, -forkY*0.48), fork, select(4.4, 5.0, fynbos), 2.6, genus, h);
    if trunk!=0u { c.wood = trunk; }
    let primaryCount = 3u;
    for (var i=0u; i<primaryCount; i++) {
        let seed = hash(h.dna^(i*37u+11u));
        let j = jitter(h.dna, i+2u);
        let u = f32(i)-1.; // -1, 0, +1
        let mid = vec2f(spread*0.56*u + 6.*j.y, -forkY - (height-forkY)*(0.50 - 0.08*u*u) + 5.*j.x);
        let ctrl1 = mix(fork, mid, 0.52) + vec2f(7.*u + 5.*j.z, 3.);
        bakeGate = 0.14 - 0.005*p.y;
        let b1 = bark(p, fork, ctrl1, mid, 2.35, 1.35, genus, h);
        if b1!=0u { c.wood = b1; }
        // Mid-canopy foliage nestled around the primary fork so the bush looks full, not leggy.
        bakeGate = 0.45 + 0.35*j.z;
        let midLeaf = leafCloud(p - mid + vec2f(0., -4.), radius*vec2f(1.08, 0.96), seed+19u, genus);
        if midLeaf!=0u { c.leaves = midLeaf; }
        // Two secondary sympodial O2 forks per primary bough.
        for (var k=0u; k<2u; k++) {
            let s = select(-1., 1., k==1u);
            let jk = jitter(seed, k+1u);
            let tipX = clamp(mid.x + s*(14.+7.*abs(jk.x)) + 6.*u, -50., 50.);
            let tipY = -height*(0.96 - 0.22*(tipX/52.)*(tipX/52.)) + 9.*jk.y;
            let tip = vec2f(tipX, min(tipY, mid.y - 10.));
            let ctrl2 = mix(mid, tip, 0.5) + vec2f(5.*s, -4.);
            bakeGate = 0.20 - 0.005*p.y;
            let b2 = bark(p, mid, ctrl2, tip, 1.35, 0.72, genus, h);
            if b2!=0u { c.wood = b2; }
            let q = p - tip;
            if abs(q.x)>36. || q.y< -30. || q.y>54. { continue; }
            bakeGate = 0.52 + 0.35*jk.z;
            let offset = select(5., 15., fynbos);
            let topLeaf = leafCloud(q - vec2f(0., offset), radius, seed+51u+k*31u, genus);
            if topLeaf!=0u { c.leaves = topLeaf; }
            let flower = shrubFlower(g, genus, q, seed+k*73u, h);
            if flower!=0u { c.fruit = flower; }
        }
    }
    return overWood(c);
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
    return lilyPad(pad);
}

fn lilyPad(pad: vec2f) -> u32 {
    bakeGate = 0.12+0.39*length(pad);
    if length(pad)<1. && pad.y<abs(pad.x)*3.2 {
        let vein = fract(atan2(pad.y,pad.x+0.00001)*2.55);
        return specimenInk(2u,0u,94.+57.*pad.y+select(0.,67.,vein<0.08));
    }
    return 0u;
}

fn sedge(p: vec2f, cattail: bool, h: Habit) -> u32 {
    let height = select(96.,111.,cattail);
    bakeGate = 0.12+0.83*clamp(-p.y/height,0.,1.);
    let count = select(4u+h.dna%2u,2u,cattail);
    for (var i=0u; i<count; i++) {
        let j = jitter(h.dna,i);
        let end = vec2f((f32(i)-0.5*f32(count-1u))*19.,-height*(0.94+0.16*j.x));
        let q = p-end;
        if cattail {
            let d = length(vec2f(q.x,q.y-clamp(q.y,0.,32.)));
            if d<5.6 { return specimenInk(3u,3u,179.+52.*scatter(p,h.dna)+6.*q.x); }
            if twig(q,vec2f(0.),vec2f(0.,-11.),h.pen) { return specimenInk(1u,2u,161.); }
        } else {
            let fluff = scatter(p*vec2f(1.,0.24),h.dna^i);
            if oval(q,vec2f(10.,15.)*(0.87+0.32*fluff)) {
                return specimenInk(4u,1u,32.+2.4*q.y+48.*fluff);
            }
        }
        if twig(p,vec2f(0.),end,max(1.,h.pen)) { return specimenInk(1u,0u,136.); }
    }
    if !cattail { return grassBlades(p,74u,h); }
    for (var i=0u; i<8u; i++) {
        let j = jitter(h.dna,i);
        let axis = vec2f(select(-1.,1.,i%2u==0u)*(13.+5.*f32(i)+6.*j.y),-94.+19.*j.x+4.*f32(i));
        let ink = blade(p,axis,0u,110.+62.*j.z,h.pen,0.12+0.045*f32(i));
        if ink!=0u { return ink; }
    }
    return 0u;
}

fn petalInk(layer: u32, rank: f32, ramp: u32, shade: f32, angle: f32) -> u32 {
    whorl = layer;
    bakeGate = rank;
    return orientedInk(4u,ramp,shade,u32(fract(angle/TAU)*255.));
}
fn pollen(rank: f32, ramp: u32, shade: f32) -> u32 {
    bakeGate = rank;
    return specimenInk(5u,ramp,shade);
}
fn protea(p: vec2f, grain: f32) -> u32 {
    let cone = length(vec2f(p.x,(p.y+0.21)*1.08));
    if cone<0.56 && p.y<0.14+0.26*p.x*p.x {
        return pollen(1.-cone/0.56,select(1u,2u,grain>0.68),46.+122.*grain+62.*cone+41.*p.y);
    }
    for (var row=0u; row<3u; row++) {
        let i = f32(row);
        let u = p.x/(0.62+0.18*i);
        if abs(u)>1. { continue; }
        let v = (0.72-0.17*i-p.y-0.39*u*u)/(0.91+0.16*i);
        let sector = u*(1.-0.25*v)*3.6+0.5*i;
        let d = abs(sector-round(sector));
        if v>=0. && v<=1. && d<0.67*(1.-v*v) {
            return petalInk(2u-row,v,select(4u,3u,row==1u),147.-92.*v+105.*d+22.*cos(sector*13.)+18.*i,-1.57+u*0.66);
        }
    }
    return 0u;
}
fn banksia(p: vec2f, grain: f32) -> u32 {
    let u = abs(p.x);
    let row = (p.y+0.38*u+0.09*sin(9.*u)+0.021*p.x)*24.;
    let k = round(row);
    let span = 0.38+0.23*dna01(213u,bitcast<u32>(i32(k)));
    let hook = row-k+0.36*sin(14.*u+0.46*k);
    if abs(k)<22. && u<span*(1.-0.33*pow(abs(k)/22.,4.)) && (abs(hook)<0.33 || u<0.32) {
        return petalInk(u32(u<0.32),(22.-k)/44.,select(2u,6u,p.y+grain*0.29>=0.36),113.+72.*p.y+73.*p.x+123.*hook-69.*u,hook);
    }
    if oval(p,vec2f(0.32,1.02)) { return pollen(grain,2u,215.+33.*grain); }
    return 0u;
}
fn strelitzia(p: vec2f) -> u32 {
    let keel = p.y+0.19*p.x-0.09;
    let u = (p.x-0.3)/0.85;
    if abs(keel)<0.19*(1.-u*u) { return petalInk(0u,abs(u),0u,138.+386.*keel,-0.19); }
    if p.x> -0.18 && abs(p.y+0.27+0.23*p.x)<0.13*(1.-p.x) {
        return petalInk(2u,p.x,5u,147.+71.*sin(p.y*25.),-0.23);
    }
    for (var i=0.; i<5.; i+=1.) {
        let t = (0.09-p.y)/(1.13-0.14*i);
        let d = p.x+0.17-t*(i*0.33-0.39)-t*t*0.12;
        if t>=0. && t<1. && abs(d)<0.43*t*(1.-t)+0.038*(1.-t) {
            return petalInk(1u,0.12*i+0.52*t,select(6u,2u,d<0.),89.+462.*d+18.*i,-1.96+i*0.33);
        }
    }
    return 0u;
}
fn heliconia(p: vec2f) -> u32 {
    for (var i=0; i<7; i++) {
        let side = select(1.,-1.,i%2==1);
        let v = 0.94-f32(i)*0.25-p.y;
        let f = (p.x*side+0.14)/(1.04-0.079*f32(i));
        if f<0. || f>1. { continue; }
        let lift = 0.19*f+0.38*f*f;
        let depth = lift+1.32*f*(1.-f)-v;
        if depth>=0. && v>=lift {
            return petalInk(u32(6-i)/3u,0.32*f32((6-i)%3)+0.36*f,select(2u,3u,depth<0.08),65.+476.*depth+34.*p.x,-0.6*side);
        }
    }
    if abs(p.x)<0.056 && p.y> -0.66 && p.y<0.96 { return specimenInk(1u,0u,121.+740.*p.x); }
    return 0u;
}
fn passion(p: vec2f, phase: f32) -> u32 {
    let a = atan2(p.x,-p.y+0.00001);
    let r = length(p);
    let arm = (a-phase)*5./TAU;
    let d = abs(arm-round(arm));
    if r<0.11 || (r<0.33 && d<0.065) { return pollen(r*2.,0u,98.+128.*r); }
    if length(vec2f(r-0.32,d*0.72))<0.075 { return pollen(0.88,2u,93.); }
    if r<0.71+0.046*cos(11.*a) && sin(a*39.+4.*r)>0.02 {
        let band = cos(30.*r+sin(9.*a));
        return petalInk(1u,r,select(1u,5u,band>0.),103.+53.*band,a-1.57);
    }
    let seam = 2.*abs(2.*arm-round(2.*arm));
    if r<1.-0.58*pow(seam,1.6) { return petalInk(0u,r,1u,64.+44.*p.y+62.*seam,a-1.57); }
    return 0u;
}
fn hearts(p: vec2f) -> u32 {
    let k = clamp(round(p.x/0.39),-2.,2.);
    let x = k*0.39;
    let drop = p.y+0.55-0.58*x*x;
    let u = abs(p.x-x)/0.235;
    let v = (drop-0.17)/0.32-0.57;
    let rank = (k+2.)/4.;
    if oval(vec2f(u,v-0.65),vec2f(0.14,0.52)) { return pollen(rank,1u,26.+193.*u); }
    if oval(vec2f(u-0.33,v),vec2f(0.41,0.49)) || (v>=0. && v<0.78 && u<0.74-0.92*v) {
        let seam = u-0.24*sin(v*3.);
        if v>0.23 && seam< -0.05 { return 0u; }
        return petalInk(u32(v>0.23),rank,4u,65.+112.*u+78.*v+select(0.,67.,abs(seam)<0.06),1.57);
    }
    if (abs(p.x)<0.82 && abs(p.y+0.55-0.58*p.x*p.x)<0.033) || (u<0.095 && drop>=0. && drop<0.28) ||
       (abs(p.x)<0.03 && p.y>= -0.55 && p.y<=0.) { return specimenInk(1u,0u,138.); }
    return 0u;
}
fn spathe(p: vec2f, genus: u32, grain: f32) -> u32 {
    let f = (0.97-p.y)/1.99;
    if f<0. || f>1. { return 0u; }
    let d = p.x-(0.44*f*f*f-0.06);
    var w = 0.7*sin(3.141593*f)*(0.52+f);
    if genus==87u {
        w *= 1.27;
        if p.y< -0.49-0.39*smoothstep(0.,0.4,abs(d)) { w = 0.; }
    }
    if genus==88u { w *= 0.73; }
    let lip = p.y-0.12+0.67*p.x+0.48*p.x*p.x;
    let axis = p.x+0.09-0.12*p.y;
    if lip<0. && oval(vec2f(axis,p.y+0.36),vec2f(0.105,0.51)) {
        return pollen(0.15-p.y,2u,98.+450.*axis+106.*(grain-0.5));
    }
    if abs(d)>w { return 0u; }
    let ramp = select(1u,3u,genus==87u);
    if lip>=0. { return petalInk(0u,f,ramp,select(115.+76.*d+75.*cos(8.*d+3.*p.y),21.,lip<0.054),2.43); }
    return petalInk(1u,f,ramp,select(209.+134.*p.y-78.*d+30.*sin(10.*d-5.*p.y),32.,w-abs(d)<0.045),1.3);
}
fn dome(p: vec2f, blue: bool, phase: f32) -> u32 {
    let r = length(p);
    if r>1.13 { return 0u; }
    let count = select(22.,16.,blue);
    let spacing = 0.86/sqrt(count-1.);
    let span = select(0.257,0.283,blue);
    let low = max(0.,r-span)/spacing;
    let high = (r+span)/spacing;
    for (var i=ceil(low*low); i<=min(count-1.,high*high); i+=1.) {
        let a = i*2.399963+phase;
        let q = p-spacing*sqrt(i)*polar(a);
        let d = length(q);
        if d>span { continue; }
        let rank = 1.-i/(count-1.);
        if d<0.05 { return pollen(rank,2u,84.+80.*p.y); }
        let angle = atan2(q.y,q.x);
        let arm = (angle-a)*select(4.,5.,blue)/TAU;
        let seam = abs(arm-round(arm));
        let edge = span*(1.-select(1.65*seam*seam,1.28*seam,blue));
        if d<edge {
            return petalInk(u32(rank*2.99),fract(3.*rank),select(7u,5u,blue || i%3.==0.),107.+55.*p.x+80.*p.y+28.*r*r+select(35.,-55.,edge-d<0.035),angle);
        }
    }
    if r<0.83 && (!blue || abs(sin(16.*atan2(p.y,p.x+0.00001)))<0.28) { return specimenInk(1u,0u,162.); }
    return 0u;
}

fn fibonacciDisc(p: vec2f, dark: bool) -> u32 {
    // Invert r=c*sqrt(n) to skip distant seeds.
    let c = 0.048;
    let index = i32(dot(p,p)/(c*c));
    for (var i=max(0,index-7); i<=min(51,index+7); i++) {
        let n = f32(i);
        let d = length(p-c*sqrt(n)*polar(n*2.399963));
        if d<0.036 {
            return specimenInk(5u,select(2u,3u,dark),select(66.,144.,dark)+d*2370.+p.y*93.);
        }
    }
    return specimenInk(6u,select(2u,4u,dark),211.+p.y*102.);
}
fn rosette(g: vec4u, genus: u32, p: vec2f, h: Habit) -> u32 {
    let r = length(p);
    if r>1.1 { return 0u; }
    if genus==93u && r<0.5 {
        bakeGate = 1.-2.*r;
        return fibonacciDisc(p*0.69,true);
    }
    let a = atan2(p.y,p.x+0.00001);
    let rays = genus==93u;
    let style = genus-91u;
    let petals = array<f32,6>(15.,12.,23.,17.,8.,6.)[style];
    let depth = array<f32,6>(0.23,0.16,0.06,0.13,0.12,0.14)[style];
    let turns = array<f32,6>(0.41,0.08,0.12,0.57,1.12,0.75)[style];
    let layers = array<u32,6>(4u,3u,2u,4u,4u,3u)[style];
    let ramp = array<u32,6>(4u,6u,2u,2u,4u,select(4u,1u,token(g,11u)==1u))[style];
    if r<select(0.126,0.22,genus==92u) {
        return pollen(1.-r*4.,2u,119.+65.*sin(63.*r)*cos(11.*a));
    }
    for (var i=0u; i<layers; i++) {
        let ring = f32(i)/f32(layers-1u);
        let size = mix(select(0.4,0.84,rays),1.,ring);
        if r>size+0.09 { continue; }
        let n = round(petals*mix(select(0.6,1.,rays),1.,ring));
        let sector = (a+h.phase+f32(i)*1.43-turns*r)*n/TAU+0.5*f32(i);
        let k = round(sector);
        let variation = dna01(h.dna,701u+32u*i+u32((k+n*4.)%n))-0.5;
        let u = 2.*(sector-k);
        let seam = abs(u);
        var edge = size-depth*u*u+0.045*u+0.078*variation-0.026*cos(7.*u);
        if rays {
            edge = size+0.058*variation-0.043*cos(u*8.);
            if seam>0.92-0.43*abs(r-0.7) { continue; }
        } else if genus==94u || genus==95u {
            edge += select(0.062,0.033,genus==95u)*sin(16.*u+11.*variation);
        } else { edge += petalRim(h.dna,seam,r,variation); }
        if r>edge { continue; }
        let tone = petalSurface(g,p,r,seam,edge,h.dna,!rays);
        let tier = min(2u,layers-1u-i);
        let rank = 0.48*(variation+0.5)+0.52*r/size;
        return petalInk(tier,rank,ramp,tone,a);
    }
    return 0u;
}
fn slipper(p: vec2f, grain: f32) -> u32 {
    let u = abs(p.x);
    if oval(p-vec2f(0.,0.12),vec2f(0.34,0.146)) {
        if oval(p-vec2f(0.,0.12),vec2f(0.29,0.09)) { return pollen(u,4u,229.); }
        return petalInk(2u,u,2u,28.,0.);
    }
    if oval(p-vec2f(0.,0.42),vec2f(0.45,0.51)) {
        let gleam = oval(p+vec2f(0.21,-0.38),vec2f(0.082,0.12));
        return petalInk(1u,p.y,2u,select(68.+89.*p.x+139.*p.y+87.*p.x*p.x,24.,gleam),1.57);
    }
    if oval(p+vec2f(0.,0.52),vec2f(0.47,0.55)) {
        let stripe = sin(33.*p.x/(1.1-0.45*p.y));
        return petalInk(0u,-p.y,select(1u,4u,stripe>0.68),117.+74.*p.y+41.*stripe,1.57);
    }
    let fold = sin(12.*u+0.5*p.x);
    let d = p.y+0.23-0.95*u*u*u*u+0.07*fold;
    if u>=0.18 && u<=1.06 && abs(d)<(0.135+0.054*fold)*(1.21-u*u*0.48) {
        return petalInk(0u,u,select(4u,7u,grain<0.16),139.+76.*fold+261.*d,fold);
    }
    return 0u;
}
fn pitcher(p: vec2f, hanging: bool, grain: f32) -> u32 {
    let t = (p.y+0.44)/1.4;
    let x = p.x-select(0.22*t,-0.23*sin(3.14*t),hanging);
    let mouth = vec2f(p.x,p.y+0.44+0.15*p.x);
    let lip = length(mouth/vec2f(0.51,0.215));
    if lip<1. {
        if lip<0.73 { return petalInk(2u,lip,4u,235.,0.); }
        return petalInk(1u,abs(p.x),3u,92.+65.*sin(67.*p.x),-0.15);
    }
    if oval(p+vec2f(0.22,0.84+0.29*p.x),vec2f(0.47,0.19)) ||
       twig(p,vec2f(-0.42,-0.48),vec2f(-0.37,-0.8),0.065) {
        return petalInk(1u,0.5+p.x,select(0u,3u,grain<0.28),101.+110.*grain,-0.29);
    }
    let w = select(0.44-0.31*t,(0.46-0.13*sin(5.8*t))*sqrt(max(0.,1.-t*t*t*t)),hanging);
    if t>=0. && t<1. && abs(x)<w {
        let rib = x/w;
        let vein = abs(sin(13.*rib+2.*t+sin(10.*t)))<0.19;
        return petalInk(0u,t,select(0u,4u,vein || grain<0.19),90.+98.*rib*rib+53.*t,1.57);
    }
    return 0u;
}
fn flytrap(p: vec2f, h: Habit) -> u32 {
    for (var i=0u; i<7u; i++) {
        let angle = -1.57+0.46*(f32(i)-3.);
        let dir = polar(angle);
        let len = 47.+14.*dna01(h.dna,i);
        let t = dot(p,dir)/len;
        let x = dot(p,vec2f(-dir.y,dir.x));
        let y = (t-1.)*len;
        if abs(x)>14. { continue; }
        let edge = 1.-x*x/169.;
        let lobe = abs(y)-8.*edge;
        let teeth = fract((x+sign(y)*0.85)/3.4);
        if edge>0. && (lobe<0. || (lobe<4. && abs(teeth-0.5)<0.23-0.05*lobe)) {
            bakeGate = 0.52+0.28*abs(x)/13.+0.15*abs(y)/12.;
            return orientedInk(4u,select(0u,3u,lobe< -1.7 && abs(y)>0.83),112.+6.*y,u32(fract(angle/TAU)*255.));
        }
        if t>=0. && t<1. && abs(x)<max(h.pen,5.*sin(3.14*t)) {
            bakeGate = 0.12+0.4*t;
            return specimenInk(2u,0u,select(148.+12.*x,56.,abs(x)<1.));
        }
    }
    return 0u;
}
fn fuchsia(p: vec2f) -> u32 {
    let u = abs(p.x);
    if p.y<0. || p.y>2. { return 0u; }
    if oval(p-vec2f(0.,0.13),vec2f(0.115,0.15)) { return specimenInk(1u,0u,104.+352.*p.x); }
    let sweep = u/0.88;
    let back = p.y-0.24-1.14*sweep+1.24*sweep*sweep;
    let front = p.y-0.29-2.1*sweep+2.32*sweep*sweep;
    if abs(back)<0.18*(1.-sweep) { return petalInk(0u,sweep,3u,109.+381.*back+44.*p.x,-sweep); }
    if abs(front)<0.21*(1.-sweep/0.72) { return petalInk(0u,sweep,4u,76.+389.*front+39.*p.x,-sweep); }
    if p.y<0.24 { return 0u; }
    let width = 0.14+0.39*p.y;
    let pleat = cos(p.x*8./width);
    if u<width && p.y<1.29+0.084*pleat {
        return petalInk(1u,p.y-0.24,select(5u,7u,pleat>0.65),127.+67.*p.x+46.*pleat+58.*(1.-p.y),1.57);
    }
    let k = round(p.x/(0.082*p.y));
    let d = p.x-k*0.082*p.y;
    let tip = 1.92-0.093*abs(k)+0.045*k;
    if abs(k)<=2. && p.y>=1. {
        if oval(vec2f(d,p.y-tip),vec2f(0.044,0.071)) { return pollen(0.95,2u,79.+560.*d); }
        if p.y<tip && abs(d)<0.024 { return pollen(p.y-1.,4u,66.); }
    }
    return 0u;
}

fn hibiscus(p: vec2f, phase: f32) -> u32 {
    let h = -p.y;
    let d = p.x-h*(0.29+0.29*h);
    if h>0.49 && h<0.9 && abs(d)<0.2 {
        let row = round((h-0.57)*13.);
        let u = d-0.038*sin(row*4.);
        if oval(vec2f(abs(u)-0.081,h-0.57-row/13.),vec2f(0.058,0.044)) {
            return pollen(h,2u,52.+70.*u+18.*row);
        }
    }
    if h>=0. && h<0.84 && abs(d)<0.048 { return pollen(h,2u,85.+1040.*d); }
    let r = length(p);
    let a = atan2(p.y,p.x+0.00001)-phase;
    let sector = (a-0.62*r)*5./TAU;
    let u = 2.*(sector-round(sector));
    let edge = 1.-0.21*u*u+0.051*sin(19.*u+4.*a);
    if r>edge { return 0u; }
    if r<0.33+0.043*sin(5.*a) { return petalInk(2u,r,3u,244.-166.*r,a+phase); }
    let pleat = cos(21.*u+1.7*r);
    return petalInk(0u,r,3u,96.+41.*p.y+54.*u+33.*pleat-select(0.,58.,edge-r<0.04),a+phase);
}
fn lotus(p: vec2f) -> u32 {
    let disc = p+vec2f(0.,0.28);
    if oval(disc,vec2f(0.34,0.14)) {
        let pit = length(fract(disc*vec2f(8.,10.))-0.5)<0.24;
        return pollen(length(disc)*2.9,2u,select(73.,211.,pit));
    }
    for (var i=0u; i<3u; i++) {
        let ring = f32(i);
        let q = p-vec2f(0.,0.46-0.12*ring);
        let a = atan2(q.x,-q.y+0.00001);
        let k = round(a/0.52+0.5*ring);
        let angle = (k-0.5*ring)*0.52;
        if abs(angle)>1.68-0.32*ring { continue; }
        let dir = vec2f(sin(angle),-cos(angle));
        let t = dot(q,dir)/(0.61+0.28*ring+0.38*abs(angle));
        let d = abs(dot(q,vec2f(-dir.y,dir.x)));
        let width = (0.93-0.11*ring)*t*(1.-t);
        if d<width {
            return petalInk(i,t,select(1u,4u,width-d<0.05 || i==0u),118.-93.*t+197.*d,angle-1.57);
        }
    }
    return 0u;
}
fn morningGlory(p: vec2f, phase: f32) -> u32 {
    let r = length(p);
    let a = atan2(p.y,p.x+0.00001)-phase;
    let sector = (a-0.58*r*r)*5./TAU;
    let seam = 2.*abs(sector-round(sector));
    let edge = 1.-0.18*seam*seam;
    if r>edge { return 0u; }
    if r<0.13 { return pollen(1.-7.*r,2u,120.+680.*r); }
    let star = r<0.22+0.73*(1.-sqrt(seam)) || seam<0.055;
    return petalInk(u32(star),r,select(5u,1u,star),130.+58.*sin(9.*seam+2.*r)+38.*p.y,a+phase);
}
fn spike(genus: u32, q: vec2f, h: Habit) -> u32 {
    let cascade = genus==106u;
    let torch = genus==109u;
    let step = select(7.,3.8,torch);
    let height = select(63.,52.,torch);
    let y = q.y/height;
    if y< -0.19 || y>1.24 || abs(q.x)>36. { return 0u; }
    let axis = select(0.,18.*sin(2.8*y),cascade);
    let x = q.x-axis;
    let side = select(-1.,1.,x>0.);
    let row = q.y/step+0.25*side;
    for (var j= -1; j<=1; j++) {
        let k = round(row)+f32(j);
        let t = k*step/height;
        if t<0. || t>1. { continue; }
        let rank = select(1.-t,t,cascade);
        let scale = 1.-0.54*rank;
        let dx = abs(x);
        let dy = (row-k)*step;
        let tier = min(2u,u32(rank*3.));
        bakeGate = rank*3.-f32(tier);
        whorl = tier;
        if torch {
            let f = dx/(7.+8.*scale);
            let lip = dy-6.*f*f;
            if f<1. && abs(lip)<1.6+0.75*f {
                let ramp = select(select(2u,6u,t<0.65),3u,t<0.32);
                return specimenInk(4u,ramp,95.+39.*lip+select(0.,78.,f>0.84));
            }
            continue;
        }
        let p = vec2f(dx-8.*scale,dy)/(10.*scale);
        if cascade {
            let pea = lateralFlower(vec2f(p.x,p.y-0.28*p.x),3u,5u);
            if pea!=0u { return pea; }
        } else if genus==110u {
            if oval(p+vec2f(0.08,0.25),vec2f(0.84,0.48)) { return specimenInk(4u,4u,75.+99.*p.x); }
            if oval(p-vec2f(0.32,0.23),vec2f(0.78,0.34)) { return specimenInk(4u,select(2u,4u,p.x<0.22),175.-84.*p.y); }
        } else if genus==107u {
            if oval(p-vec2f(0.02,0.12),vec2f(0.57,0.29)) { return specimenInk(4u,1u,69.+120.*p.y); }
            let wing = lateralFlower(p,3u,7u);
            if wing!=0u { return wing; }
        } else {
            let a = atan2(p.y,p.x+0.00001);
            let r = length(p);
            if r<0.19 { return pollen(rank,1u,46.); }
            if r<0.64+0.22*cos(5.*a+h.phase) || (p.x<1.28 && abs(p.y+0.37*p.x)<0.16-0.12*p.x) {
                return specimenInk(4u,5u,137.+77.*cos(5.*a)-55.*r);
            }
        }
    }
    if y>=0. && y<=1. && abs(x)<max(1.35,h.pen) { return specimenInk(1u,0u,133.); }
    return 0u;
}
fn monstera(p: vec2f, h: Habit) -> u32 {
    for (var i=0; i<3; i++) {
        let side = select(-1.,1.,i==1);
        let stem = select(vec2f(side*31.,-46.),vec2f(0.,-76.),i==0);
        let axis = normalize(stem);
        let q = p-stem;
        let size = select(27.,37.,i==0)*h.crown;
        let x = dot(q,vec2f(-axis.y,axis.x))/size;
        let y = dot(q,axis)/size;
        let u = abs(x);
        let t = (y+0.79)/1.88;
        let width = 0.93*sqrt(max(0.,4.*t*(1.-t)))*(1.33-0.92*t);
        if u<=width && y> -0.34-0.43*smoothstep(0.,0.45,u) {
            let rib = (y-0.52*u+0.16*u*u)*3.9;
            let d = abs(rib-round(rib));
            if u>0.33+0.12*sin(round(rib)*7.) && d<0.14*u+0.04 { continue; }
            if oval(vec2f(u-0.245,d),vec2f(0.089,0.123)) { continue; }
            bakeGate = 0.34+0.47*t+0.14*u;
            let vein = u<0.035 || d>0.452;
            return orientedInk(2u,0u,select(128.+43.*x+55.*u,61.,vein),u32(fract(atan2(axis.y,axis.x)/TAU)*255.));
        }
        if twig(p,vec2f(0.),stem,max(1.35,h.pen)) {
            bakeGate = 0.12+0.34*clamp(length(p)/length(stem),0.,1.);
            return specimenInk(1u,0u,154.);
        }
    }
    return 0u;
}
fn exotic(g: vec4u, genus: u32, q: vec2f, h: Habit) -> u32 {
    if genus>=107u { return spike(genus,q,h); }
    let p = q/(30.*h.crown);
    if genus==102u { return fuchsia(p); }
    if abs(p.x)>1.16 || abs(p.y)>1.17 { return 0u; }
    let grain = scatter(q,h.dna);
    switch genus {
        case 82u: { return strelitzia(p); }
        case 83u: { return heliconia(p); }
        case 84u: { return passion(p,h.phase); }
        case 85u: { return hearts(p); }
        case 86u,87u,88u: { return spathe(p,genus,grain); }
        case 90u: { return dome(p,true,h.phase); }
        case 91u,92u,93u,94u,95u: { return rosette(g,genus,p,h); }
        case 98u: { return slipper(p,grain); }
        case 99u,100u: { return pitcher(p,genus==99u,grain); }
        case 104u: { return lotus(p); }
        case 105u: { return morningGlory(p,h.phase); }
        default: { return 0u; }
    }
}

fn botanical(g: vec4u, p: vec2f, size: u32, h: Habit) -> u32 {
    let sym = token(g,6u);
    let genus = token(g,4u) - 16u;
    let special = genus>=80u && genus<=111u;
    // Exotic heads contain their own branching and florets.
    let kind = select(token(g,5u),0u,special && size>16u);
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
    let rooted = vec2f((p.x-64.)*flip,-rise);
    if isCanopy(g) || isShrub(g) {
        if size<=16u {
            let x = abs(rooted.x);
            let canopy = isCanopy(g);
            let alpine = genus==48u && token(g,0u)>=5u;
            let height = select(select(56.,86.,canopy),43.,alpine);
            let branch = twig(vec2f(x,rise),vec2f(0.,0.44*height),vec2f(32.,height-6.),h.pen);
            var c: Woodcut;
            bakeGate = 0.14+0.005*rise;
            if (x<pixel*0.64 && rise<height) || branch {
                let birch = genus==54u;
                c.wood = specimenInk(1u,select(3u,1u,birch),select(220.,38.,birch));
            }
            let spireShape = genus==49u || genus==50u;
            let radii = select(vec2f(56.,49.),vec2f(51.,36.),canopy);
            let crown = oval(rooted+vec2f(0.,height-3.),select(radii,vec2f(52.,23.),alpine));
            if select(crown,rise>25. && x<(125.-rise)*0.51,spireShape) {
                c.leaves = specimenInk(2u,0u,196.-rise+0.8*x);
                if !canopy && rise>49. && scatter(p,dna)<0.36 { c.fruit = specimenInk(4u,pigment,104.); }
            }
            return overWood(c);
        }
        if isCanopy(g) { return tree(g,genus,rooted,h); }
        return bush(g,genus,rooted,h);
    }
    if grassOrRush(genus) {
        if size<=16u {
            let x = abs(rooted.x);
            bakeGate = 0.14+0.005*rise;
            if (rise<52. && x<12.+0.88*rise) || (rise<103. && x<pixel*0.61) {
                return specimenInk(2u,0u,157.-rise);
            }
            return 0u;
        }
        if genus==63u { return horsetail(rooted,104.,h); }
        if genus==73u || genus==74u { return sedge(rooted,genus==73u,h); }
        return grassTussock(rooted,genus,h);
    }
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
    if genus==101u { return flytrap(rooted,h); }
    if genus==111u { return monstera(rooted,h); }
    if abs(x)>62. { return 0u; }
    switch kind {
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
    if q.y<82. && q.y> -40. {
        bakeFlags = HEAD | select(0u,STEM_UNDER,stem);
        var ink = 0u;
        switch kind {
            case 0u, 1u: {
                let local = q/(28.*h.crown);
                bakeGate = length(local);
                if oval(q,vec2f(6.3,10.)) { bakeFlags |= BUD_UNDER; }
                if special { ink = exotic(g,genus,q,h); }
                else { ink = flower(g,local,pigment,h.dna); }
            }
            case 2u, 3u: { ink = umbel(q,kind==3u,token(g,4u)==34u,pigment,h); }
            default: { ink = spray(g,q,kind,pigment,h); }
        }
        if ink!=0u { return ink; }
        if !special && kind<=1u && (bakeFlags & BUD_UNDER)!=0u { return specimenInk(3u,0u,110.); }
        bakeFlags = 0u;
    }
    if rise < -2. { return 0u; }
    if stem {
        bakeGate = stemTime(rise/fullHeight);
        let tone = 145.+x*34.+select(0.,49.*cos(x*3.2),ribbed);
        let axis = atan2(-1.,(dna01(dna,1u)-0.5)*0.44);
        return orientedInk(1u,0u,tone,u32(fract(axis/6.2831853)*255.));
    }
    if genus==104u { return lilyPad((rooted+vec2f(0.,17.))/vec2f(54.*h.crown,16.)); }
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
    textureStore(atlasOut, tileBase(views[slot],s) + task.xy, rung - 1u, vec4u(m));
}

@compute @workgroup_size(8,8)
fn bakeAtlas(@builtin(global_invocation_id) id: vec3u) {
    bakePixel(id);
}
