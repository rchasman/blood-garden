// Coordinates are in the 128-pixel plate, y down. Zero is uncovered paper.
// Low to high: tone, ramp, organ (stem/leaf/bract/petal/anther/guide), vein, layer.
fn orientedInk(organ: u32, ramp: u32, tone: f32, vein: u32) -> u32 {
    let layer = 32u + organ * 36u;
    return (layer << 24u) | (vein << 16u) | (organ << 12u) | (ramp << 8u) | u32(clamp(tone, 0., 255.));
}

fn specimenInk(organ: u32, ramp: u32, tone: f32) -> u32 {
    return orientedInk(organ,ramp,tone,64u);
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

// Local blade space: petiole at x=0, apex at x=1. Fold the two halves
// about the rachis, but light the adaxial and abaxial sides differently.
fn blade(p: vec2f, axis: vec2f, form: u32, shade: f32, pen: f32) -> u32 {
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
    return orientedInk(2u,0u,tone,u32(fract(atan2(u.y,u.x)/6.2831853)*255.));
}

fn foliage(g: vec4u, p: vec2f, height: f32, phase: f32, pen: f32) -> u32 {
    let order = token(g,9u);
    let form = token(g,10u);
    if token(g,7u)==12u {
        // Distichous ribbons: y(t) rises steeply from the sheath, then bends
        // under the weight of the tip. The tangent rotates the hatch marks.
        for (var i=0; i<5; i++) {
            let dir = select(1.,-1.,i%2==0);
            let t = p.x*dir/(46.-5.*f32(i));
            if t<0. || t>1. { continue; }
            let curl = 42.+7.*sin(phase+f32(i));
            let d = p.y+height*(0.04+0.093*f32(i))+t*(58.-curl*t);
            if abs(d) < max(pen,2.6*(1.-t)) {
                let angle = atan2(2.*curl*t-58.,dir*(46.-5.*f32(i)));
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
        let side = cos(az);
        let spread = sign(side)*(0.23+0.77*abs(side));
        var len = select(44.*(1.-0.52*t),38.+8.*sin(az),basal);
        if form == 15u { len *= 0.26; }
        if order == 5u { len *= 0.57; }
        let rise = select(0.40+0.34*t,0.23+0.74*t,basal);
        let axis = len*vec2f(spread,select(-rise,-1.12,form==10u));
        let leaf = blade(q,axis,form,109.+32.*sin(az)+24.*t,pen);
        if leaf != 0u { return leaf; }
        if token(g,7u)==3u && (form==3u || form==4u) {
            let dir = sign(axis.x);
            let hook = (q-axis)*vec2f(dir,1.);
            if twig(hook,vec2f(0.),vec2f(4.,-6.),pen) ||
               (abs(length(hook-vec2f(7.,-6.))-3.) < pen && (hook.x>7. || hook.y< -6.)) {
                return specimenInk(1u,0u,164.);
            }
        }
        if order == 3u {
            let whorl = blade(q,vec2f(spread*len*0.5,-len*0.83),form,155.,pen);
            if whorl != 0u { return whorl; }
        }
    }
    return 0u;
}

fn petalTone(pattern: u32, p: vec2f, r: f32, seam: f32) -> f32 {
    var tone = 110. + 35.*p.y + 46.*seam - 42.*r;
    switch pattern {
        case 0u, 14u: { tone -= 65.; }
        case 2u: { tone += 67.; }
        case 3u: { if r < 0.46 { tone += 118.; } }
        case 4u: { if r < 0.52 { tone -= 90.; } }
        case 5u: { if seam < 0.16 && r < 0.78 { tone += 106.; } }
        case 6u: { if fract(seam*3.) < 0.24 { tone += 56.; } }
        case 7u: { if length(fract(p*5.)-0.5) < 0.22 { tone += 108.; } }
        case 8u: { tone += 80.*f32(i32(floor(p.x*6.)+floor(p.y*6.)) & 1); }
        case 9u: { tone -= 54.; }
        case 10u: { if abs(r-0.54)<0.12 { tone -= 86.; } }
        case 11u: { if r > 0.83 { tone += 110.; } }
        case 12u: { tone += 106.*r*r; }
        case 13u: { tone += 58.*sin(24.*p.x+sin(16.*p.y)); }
        case 15u: { tone -= 35.+35.*sin(32.*p.y); }
        default: {}
    }
    return tone;
}

// One angular sector draws a whole whorl. Ray florets have a narrow claw,
// parallel sides and a notched outer edge around a separate golden disc.
fn corolla(g: vec4u, p: vec2f, pigment: u32) -> u32 {
    let r = length(p);
    if r > 1.08 { return 0u; }
    let form = token(g,7u);
    let sym = token(g,6u);
    let rays = form == 8u || token(g,5u)==1u;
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
    let sector = a*(n/6.2831853);
    let seam = 2.*abs(fract(sector+0.5)-0.5);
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
        default: {}
    }
    if rays {
        edge = 0.97+0.058*sin(round(sector)*17.)-0.043*cos(seam*8.);
        if seam > 0.92-0.43*abs(r-0.7) { return 0u; }
    }
    if r > edge { return 0u; }
    var tone = petalTone(token(g,12u),p,r,seam);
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
fn umbel(p: vec2f, compound: bool, daucus: bool, pigment: u32, bloom: f32, pen: f32) -> u32 {
    let node = vec2f(0.,32.);
    var ink = 0u;
    for (var i=0; i<11; i++) {
        let t = f32(i-5)*0.2;
        let tip = vec2f(t*39.,11.*t*t+3.*f32(i%2));
        if twig(p,node,tip,pen) { ink = specimenInk(1u,0u,135.+42.*t); }
        let local = p-tip;
        if abs(local.x)>11. || abs(local.y)>13. { continue; }
        if !compound {
            if length(local)<2.+4.*bloom { return specimenInk(4u,pigment,78.+local.y*14.); }
            continue;
        }
        for (var j=-2; j<=2; j++) {
            let a = f32(j)*0.56+t*0.42;
            let end = vec2f(sin(a),-cos(a))*(6.+f32(abs(j)%2)*2.);
            if twig(local,vec2f(0.),end,pen*0.74) { ink = specimenInk(1u,0u,105.); }
            let d = length(local-end);
            if d < 1.2+1.65*bloom {
                if daucus && i==5 && j==0 && bloom>0.5 { return specimenInk(4u,4u,224.); }
                if d<0.86 && bloom>0.5 { return specimenInk(5u,2u,128.); }
                return specimenInk(4u,pigment,select(28.,158.,d>2.));
            }
        }
    }
    return ink;
}

// Briza: hairline pedicels arch out, then turn down under hanging,
// heart-shaped spikelets. Oblique scales alternate across the rachilla.
fn panicle(p: vec2f, bloom: f32, pen: f32, phase: f32) -> u32 {
    var ink = 0u;
    for (var i=0; i<12; i++) {
        let t = f32(i)/11.;
        let dir = select(-1.,1.,i%2==0);
        let node = vec2f(0.,12.+49.*t);
        let elbow = vec2f(dir*(5.+23.*t),node.y-14.-6.*sin(phase+f32(i)*2.));
        let end = elbow+vec2f(dir*(4.+9.*t),6.);
        if twig(p,node,elbow,pen) || twig(p,elbow,end,pen*0.83) { ink = specimenInk(1u,0u,159.); }
        let q = (p-end)/(0.76+bloom*0.28);
        let width = 5.4*sqrt(max(0.,1.-abs(q.y-3.)/8.));
        if q.y< -0.52*abs(q.x) || q.y>11. || abs(q.x)>width { continue; }
        let stripe = fract((q.y-0.66*abs(q.x))*0.31+select(0.,0.38,q.x>0.));
        let ramp = select(0u,2u,bloom>0.45 && stripe>0.25);
        return specimenInk(4u,ramp,85.+105.*stripe+7.*q.x);
    }
    return ink;
}

fn flower(g: vec4u, p: vec2f, pigment: u32) -> u32 {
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
    return corolla(g,p,pigment);
}

fn spray(g: vec4u, p: vec2f, kind: u32, pigment: u32, bloom: f32, pen: f32) -> u32 {
    let bee = token(g,7u)==5u;
    let pea = token(g,7u)==3u;
    let count = select(11,3,bee);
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
        if twig(p,node,end,pen) { ink = specimenInk(1u,0u,139.); }
        let local = (p-end)*vec2f(dir,1.);
        let opening = clamp(1.4*bloom+0.4*t-0.4,0.,1.);
        if token(g,7u)==12u {
            // Sessile grass spike: alternating glumes clasp the rachis,
            // each tipped with a long outward-pointing awn.
            let axis = vec2f(0.48,-0.88);
            let d = dot(local,axis);
            let rib = abs(dot(local,vec2f(-axis.y,axis.x)));
            if d>0. && d<13. && rib<max(pen,2.5*sin(0.39*d)) {
                return orientedInk(3u,select(0u,2u,bloom>0.42),90.+rib*54.,select(171u,212u,dir>0.));
            }
        } else if opening<0.15 {
            if oval(local,vec2f(radius*0.64,radius*0.89)) { return specimenInk(3u,pigment,122.+local.x*9.); }
        } else {
            let petal = flower(g,local/(radius*(0.51+0.49*opening)),pigment);
            if petal!=0u { return petal; }
        }
    }
    return ink;
}

fn botanical(g: vec4<u32>, seed: u32, p: vec2f, size: u32, bloom: f32) -> u32 {
    // Species range from 3 cm to 2.2 m. Compress measured height in log
    // space so the shortest cushions remain legible beside tall umbels.
    let cm = array<f32,16>(3.,4.,6.,8.,11.,15.,20.,28.,38.,52.,70.,95.,125.,160.,190.,220.);
    let stature = log(cm[token(g,14u)]/3.) / log(220./3.);
    let kind = token(g,5u);
    let broad = kind<=1u || kind==9u;
    let height = 66.+stature*select(39.,26.,broad);
    let phase = f32(seed & 255u)/255.;
    let rise = 125.-p.y;
    let x = p.x-64.-(phase-0.5)*14.*rise/height;
    let q = vec2f(x,height-rise);
    let pigment = select(0u,token(g,11u),bloom>0.15);
    let pixel = 128./f32(size);
    // The small rungs sample a leaf pair and a single bloom impression.
    // No per-organ loops, trig or under-sampled hairlines at landscape scale.
    if size<=16u {
        let head = select(vec2f(14.,24.),vec2f(23.,19.),broad || kind==3u);
        if oval(q,head*(0.44+0.56*bloom)+pixel*0.5) { return specimenInk(4u,pigment,95.+q.y*2.); }
        if rise<0. || rise>height { return 0u; }
        if abs(x)<pixel*0.53 { return specimenInk(1u,0u,178.); }
        if oval(vec2f(abs(x)-19.,rise-0.5*abs(x)-height*0.19),vec2f(23.,11.+pixel*0.25)) {
            return specimenInk(2u,0u,124.+x);
        }
        return 0u;
    }
    if abs(x)>54. || q.y < -32. { return 0u; }
    let pen = max(0.58,0.47*pixel);
    if kind==11u {
        // Salicornia: swollen, opposed internodes, constricted at each
        // joint. Reserve betacyanin for the exposed terminal segments.
        for (var branch=0; branch<7; branch++) {
            let mainStem = branch==0;
            let level = f32((branch+1)/2);
            let node = select(height*level*0.18,0.,mainStem);
            let len = select(height*(0.62-0.08*level),height,mainStem);
            let t = (rise-node)/len;
            if t<0. || t>1. { continue; }
            let slope = select(select(-1.,1.,branch%2==0)*(0.85-level*0.14),0.,mainStem);
            let off = x - slope*(rise-node);
            let joint = fract((rise-node)/10.);
            let width = select(3.1,4.2,mainStem)*(0.7+0.3*sin(joint*3.141593));
            if abs(off)>width { continue; }
            let tip = t>0.73 && bloom>0.15;
            let shade = 114.+off*19.+select(0.,76.,joint<0.12);
            return orientedInk(select(1u,3u,tip),select(0u,pigment,tip),shade,
                u32(fract(atan2(-1.,slope)/6.2831853)*255.));
        }
        return 0u;
    }
    var start = 0.;
    var ink = 0u;
    if kind==2u || kind==3u { start = 32.; }
    if kind==6u { start = 12.; }
    if q.y<68. {
        switch kind {
            case 0u, 1u: {
                if bloom<0.15 {
                    if oval(q,vec2f(6.,10.)) { return specimenInk(3u,0u,122.+x*10.); }
                } else { ink = flower(g,q/(7.+21.*bloom),pigment); }
            }
            case 2u, 3u: { ink = umbel(q,kind==3u,token(g,4u)==34u,pigment,bloom,pen); }
            case 6u: { ink = panicle(q,bloom,pen,phase*6.28); }
            default: { ink = spray(g,q,kind,pigment,bloom,pen); }
        }
        if ink!=0u { return ink; }
    }
    if rise < -2. || q.y<start { return 0u; }
    let ribbed = kind==2u || kind==3u;
    let width = select(1.15+0.64*rise/height,2.35,ribbed);
    if abs(x)<=max(width,pen) {
        let tone = 145.+x*34.+select(0.,49.*cos(x*3.2),ribbed);
        let axis = atan2(-height,(phase-0.5)*14.);
        return orientedInk(1u,0u,tone,u32(fract(axis/6.2831853)*255.));
    }
    return foliage(g,vec2f(x,-rise),height,phase*6.2831853,pen);
}

fn bakePixel(id: vec3u) {
    let task = pixelJob(id);
    if (task.z >= atomicLoad(&jobs.missCount)) { return; }
    let slot = jobs.misses[task.z];
    let g = genome(slot);
    let bloom = round(openness(g, slot) * 7.) / 7.;
    let p = (vec2f(task.xy) + 0.5) * (128. / f32(side()));
    let m = botanical(g, hash(slot + 1u), p, side(), bloom);
    textureStore(atlasOut, tileBase(views[slot].tile) + task.xy, vec4u(m));
}

@compute @workgroup_size(8,8)
fn bakeAtlas(@builtin(global_invocation_id) id: vec3u) {
    bakePixel(id);
}
