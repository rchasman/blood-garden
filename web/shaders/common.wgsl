// Shared binary layout. The host prepends this file to each compute module.
struct Frame {
    cameraPx: vec2f, pitch: f32, season: f32,
    time: f32, dt: f32, mortalityRate: f32, windPx: f32,
    rung: u32, uploading: u32, plateSlot: i32, fireballCount: u32,
    lanternOn: u32, breedRadius: f32, @size(8) pad0: u32,
    pointer: vec2f, anchor: vec2f,
    @size(176) fireballs: array<vec4f, 8>,
    growthDt: f32, waveAge: f32, waveSpan: f32, waveShare: f32,
    turnover: u32, waveId: u32, bakeCap: u32, @size(20) packed: u32,
}
struct PlantState { age: f32, growth: f32, seed: u32, flags: u32 }
struct View { origin: vec2i, tile: u32, growth: f32, pose: vec4u }
struct Jobs {
    visibleCount: atomic<u32>, missCount: atomic<u32>, recruitedTotal: atomic<u32>,
    left: atomic<u32>, top: atomic<u32>, right: atomic<u32>, bottom: atomic<u32>,
    visible: array<u32, 524288>, misses: array<u32, 524288>,
}
@group(0) @binding(0) var<uniform> frame: Frame;
@group(0) @binding(1) var<storage, read_write> activeGenomes: array<vec4u>;
@group(0) @binding(2) var<storage, read> pendingGenomes: array<vec4u>;
@group(0) @binding(3) var<storage, read_write> plantState: array<PlantState>;
@group(0) @binding(4) var<storage, read_write> views: array<View>;
@group(0) @binding(5) var<storage, read_write> jobs: Jobs;
@group(0) @binding(6) var<storage, read_write> tags: array<vec2u>;
@group(0) @binding(7) var<storage, read_write> dispatches: array<u32>;
@group(0) @binding(8) var atlasOut: texture_storage_2d_array<r32uint, write>;
@group(0) @binding(9) var atlas: texture_2d_array<u32>;
@group(0) @binding(10) var<storage, read_write> visibility: array<atomic<u32>>;
@group(0) @binding(11) var<uniform> noise: array<vec4u, 1024>;
struct Inks { rgb: array<vec4f, 32>, ramps: array<vec4u, 8> }
@group(0) @binding(12) var<uniform> inks: Inks;
@group(0) @binding(13) var<storage, read_write> resolved: array<u32>;

@group(0) @binding(14) var<storage, read_write> fireState: array<u32>;
@group(0) @binding(15) var<storage, read_write> springState: array<vec2f>;
const WOODY = 1u << 23u;
const CURSOR = 524288u;
const screen = vec2i(1280, 720);
fn hash(n: u32) -> u32 {
    var x = (n ^ (n >> 16u)) * 0x7feb352du;
    x = (x ^ (x >> 15u)) * 0x846ca68bu;
    return x ^ (x >> 16u);
}
fn token(g: vec4u, pos: u32) -> u32 {
    return (g[pos >> 2u] >> ((pos & 3u) * 8u)) & 255u;
}
fn focused(slot: u32) -> bool {
    return i32(slot) == frame.plateSlot;
}
fn openness(g: vec4u, slot: u32) -> f32 {
    if (focused(slot)) { return 1.; }
    let delay = f32(token(g, 0u)) * 0.45;
    let distanceToPeak = abs(frame.season - f32(token(g, 13u)) - delay);
    return 1. - smoothstep(0.45, 3.6, distanceToPeak);
}
const TAG_BASE = array<u32, 7>(0u, 0u, 524288u, 655360u, 688128u, 696320u, 698368u);
fn bakeRung() -> u32 { return max(1u, frame.rung); }
fn plateSide(v: View) -> u32 { return 2u << (v.tile >> 24u); }
fn drawSide() -> f32 { return select(2.5 * frame.pitch, 2., frame.rung == 0u); }
fn drawBox() -> i32 { return 2 * i32(ceil(0.5 * drawSide() - 0.001)); }
fn rootAnchor() -> vec2i {
    let box = drawBox();
    let rootPad = select(i32(round(drawSide()*3./128.)),1,frame.rung==0u);
    return vec2i(box/2,box-rootPad);
}
const TREE = 1u;
const SHRUB = 2u;
const EVERSHRUB = 3u;
const CONIFER = 4u;
const GRASS = 5u;
const FERN = 6u;
const MOSS = 7u;
const FLOATER = 8u;
const ROSETTE = 9u;
const HERB = 10u;
// Eight genera per word in flora.blood order, first genus in the low nibble.
const GUILDS: array<u32, 14> = array<u32, 14>(
    0xa2aaaaaau, 0xaaaaaaaau, 0xaaaaaaaau, 0xaaaaaaaau, 0xaaaa555au, 0xaaaaaaaau,
    0x11111144u, 0x56663332u, 0x99999777u, 0xaaaaa558u, 0xaaaaaa33u, 0xaaaaaa2au,
    0x2a9aaa13u, 0xaaaaa1a8u);
fn genusGuild(genus: u32) -> u32 {
    if genus >= 112u { return HERB; }
    return (GUILDS[genus >> 3u] >> (4u * (genus & 7u))) & 15u;
}
fn guild(g: vec4u) -> u32 { return genusGuild(token(g,4u)-16u); }
fn isCanopy(g: vec4u) -> bool {
    let kind = guild(g);
    return kind==TREE || kind==CONIFER;
}
fn isShrub(g: vec4u) -> bool {
    let kind = guild(g);
    return kind==SHRUB || kind==EVERSHRUB;
}
fn grassOrRush(genus: u32) -> bool { return genusGuild(genus)==GRASS; }
fn plantScale(g: vec4u) -> f32 {
    let genus = token(g,4u)-16u;
    let stature = f32(token(g,14u))/15.;
    if isCanopy(g) { return mix(1.95,2.35,stature); }
    if isShrub(g) { return mix(1.30,1.55,stature); }
    if grassOrRush(genus) { return mix(1.05,1.22,stature); }
    if (genus>=64u && genus<=71u) || genus==101u || genus==31u || (stature<=0.27 && (genus<60u || genus>62u)) {
        return mix(0.72,0.90,stature);
    }
    return mix(0.88,1.08,stature);
}
fn tileIndex(r: u32, cell: vec2u) -> u32 {
    let cols = 2048u >> r;
    let rows = 1024u >> r;
    return (cell.y % rows) * cols + cell.x % cols;
}
fn tileBase(v: View, s: u32) -> vec2u {
    let tile = v.tile & 0x7fffffu;
    let stride = 4096u / s;
    return vec2u(tile % stride, tile / stride) * s;
}
// Each dispatch row covers 256 workgroups of 8x8. Keep both axes below 65535.
fn pixelJob(id: vec3u, s: u32) -> vec3u {
    let linear = id.y * 2048u + id.x;
    return vec3u(linear % s, (linear / s) % s, linear / (s*s));
}
fn sway(slot: u32, v: View, row: i32) -> i32 {
    if focused(slot) || frame.rung == 0u { return 0; }
    // The upper half of pose.w is zero on an atlas miss, otherwise biased wind.
    let wind = v.pose.w >> 16u;
    let ambient = select((f32(wind)-32768.)/2047.,0.,wind==0u);
    var bend = ambient*(0.15+0.85*v.growth);
    if (v.tile & WOODY)!=0u { bend *= 1.-smoothstep(0.,0.12,unpack2x16unorm(v.pose.w).x); }
    let h = clamp(1.-f32(row+1)/f32(plateSide(v)),0.,1.25);
    return i32(floor(bend*h*sqrt(h)+0.5));
}
const STEM_UNDER = 1u << 11u;
const HEAD = 1u << 15u;
const BUD_UNDER = 1u << 23u;
fn inkGate(i: u32) -> f32 { return f32((i >> 24u) - 1u) / 254.; }
fn inkOrgan(i: u32) -> u32 { return (i >> 12u) & 7u; }
fn inkRamp(i: u32) -> u32 { return (i >> 8u) & 7u; }
fn inkLayer(i: u32) -> u32 { return 32u + 36u * inkOrgan(i); }
fn unease(y: f32) -> f32 { return 0.5 - sin(asin(clamp(1. - 2.*y, -1., 1.)) / 3.); }
fn stemTime(s: f32) -> f32 { return 0.08 + 0.58 * unease(clamp(s, 0., 1.)); }
fn dna01(dna: u32, salt: u32) -> f32 {
    return f32(hash(dna ^ (salt * 747796405u)) & 65535u) / 65535.;
}
fn scatter(p: vec2f, dna: u32) -> f32 {
    let cell = bitcast<vec2u>(vec2i(floor(p)));
    return dna01(dna ^ cell.x,cell.y);
}

fn valueNoise(p: vec2f) -> f32 {
    let c = bitcast<vec2u>(vec2i(floor(p)));
    let f = smoothstep(vec2f(0.),vec2f(1.),fract(p));
    return mix(mix(dna01(c.x,c.y),dna01(c.x+1u,c.y),f.x),
               mix(dna01(c.x,c.y+1u),dna01(c.x+1u,c.y+1u),f.x),f.y);
}
fn plantDNA(g: vec4u, slot: u32) -> u32 {
    return hash(slot ^ g.x ^ (g.y * 2246822519u) ^ (g.z * 3266489917u) ^ (g.w & 0xffffffu));
}
fn phaseAt(slot: u32) -> f32 { return 6.2831853*f32((slot*324027u) & 524287u)/524288.; }
fn digitalis(g: vec4u) -> bool {
    let kind = token(g,5u);
    let form = token(g,7u);
    return (kind==4u || kind==5u) && (form==6u || form==7u) && token(g,12u)==7u;
}
fn tallStem(g: vec4u) -> bool {
    let kind = token(g,5u);
    return digitalis(g) || (kind==5u && token(g,7u)==13u && token(g,10u)==10u) || kind==12u || kind==13u;
}
fn stemHeight(g: vec4u, slot: u32) -> f32 {
    let cm = array<f32,16>(3.,4.,6.,8.,11.,15.,20.,28.,38.,52.,70.,95.,125.,160.,190.,220.);
    let stature = log(cm[token(g,14u)]/3.) / log(220./3.);
    let scale = 0.80 + 0.42 * dna01(plantDNA(g,slot), 2u);
    let broad = token(g,5u)<=1u || token(g,5u)==9u;
    let genus = token(g,4u)-16u;
    if genus==101u { return 36.; }
    if genus>=80u && genus<=111u {
        if genus>=106u && genus<=110u { return 94.+9.*stature; }
        return min(87.,(62.+32.*stature)*scale);
    }
    return select(min(select(104.,91.,broad),(66.+stature*39.)*scale),88.+14.*(scale-0.8)+10.*stature,tallStem(g));
}
fn stemPoint(g: vec4u, slot: u32, rise: f32, s: u32) -> vec2f {
    let dna = plantDNA(g,slot);
    let height = stemHeight(g,slot);
    let t = clamp(rise/height,0.,1.);
    let lean = (dna01(dna,1u)-0.5)*0.44;
    var bend = 0.;
    if s>16u { bend = (1.5+3.*dna01(dna,3u))*(sin(phaseAt(slot)+6.28*t)-sin(phaseAt(slot))); }
    let flip = select(-1.,1.,(dna & 1u)!=0u);
    let genus = token(g,4u)-16u;
    let heavy = genus==27u || genus==75u || genus==85u || genus==91u || genus==93u || genus==95u || genus==104u;
    let f5 = t*t*t*t*t;
    bend += f5*(height/90.)*select(1.25,6.5,heavy);
    return vec2f(64.+flip*(lean*t*height+bend)*select(1.,0.48,token(g,5u)>=12u || tallStem(g)),125.-rise);
}

fn loadPlate(v: View, q: vec2f) -> u32 {
    if any(q < vec2f(0.)) || any(q >= vec2f(128.)) { return 0u; }
    let s = plateSide(v);
    let base = tileBase(v, s);
    return textureLoad(atlas, base + vec2u(q * (f32(s) / 128.)), (v.tile >> 24u) - 1u, 0).x;
}
fn green(organ: u32, tone: u32) -> u32 { return (1u << 24u) | (32u << 16u) | (organ << 12u) | tone; }
fn seedlingInk(P: vec2f, tip: vec2f, growth: f32, sigma: f32, s: u32) -> u32 {
    let pixel = 128./f32(s);
    let sprout = smoothstep(0.,0.14,growth);
    let span = max(13.,pixel)*sprout*(1.-smoothstep(0.28,0.45,growth));
    let x = abs(P.x-64.);
    if x<span {
        let t = x/span;
        let d = 125.-P.y-span*t*(1.45-0.84*t+0.13*sign(P.x-64.));
        if abs(d)<max(pixel*0.65,span*t*(1.-t)) { return green(2u,83u); }
    }
    let bud = max(4.,pixel)*sprout*(1.-smoothstep(0.35,0.60,sigma));
    if length((P-tip)*vec2f(1.25,0.85))<bud { return green(3u,115u); }
    return 0u;
}
// Five bowed green sepals peeling backward 115 degrees as the bud opens (ported from flower-maker).
fn calyxInk(bx: f32, by: f32, open: f32) -> u32 {
    if open>=0.73 || abs(bx)>1.55 || by< -1.25 || by>1.15 { return 0u; }
    let reach = 1.-smoothstep(0.54,0.73,open);
    if reach<=0.01 { return 0u; }
    let sides = array<f32,5>(0.08,-0.54,0.61,-1.,1.);
    for (var i=0; i<5; i++) {
        let side = sides[i];
        let peel = pow(smoothstep(0.16+f32(4-i)*0.02,0.55,open),1.3);
        let angle = peel*2.0071286;
        let len = (1.56-0.13*abs(side)-0.69*peel)*reach;
        let dx = side*sin(angle)*len;
        let dy = -cos(angle)*len;
        let inv = 1./max(0.0001,dx*dx+dy*dy);
        let h = (bx*dx+(by-0.72)*dy)*inv;
        if h<=0. || h>=1. { continue; }
        let bow = 4.*h*(1.-h);
        let d = ((by-0.72)*dx-bx*dy)*sqrt(inv)-side*bow*(0.22-0.12*peel)*reach;
        let w = (0.10+0.22*sqrt(h))*(1.-h)*(1.45-0.46*peel)*reach;
        if abs(d)>w { continue; }
        let rib = d/max(0.001,w);
        var tone = 138.+55.*rib+44.*bx-49.*h;
        if abs(rib)>0.86 { tone += 60.; }
        if abs(rib)<0.10 { tone -= 60.; }
        let vein = u32(fract(atan2(dy,dx)/6.2831853)*255.) >> 1u;
        return (1u << 24u) | (vein << 16u) | (3u << 12u) | u32(clamp(tone,0.,255.));
    }
    return 0u;
}
fn headSample(v: View, apex: vec2f, delta: vec2f, scale: f32, flare: f32, twist: f32) -> u32 {
    let dx = delta.x/max(0.05,scale*flare)-0.14*twist*delta.y/max(1.,scale*24.);
    return loadPlate(v,apex+vec2f(dx,delta.y/scale));
}
// xy is the plate position, z the texel footprint of one screen pixel.
fn sourceAt(slot: u32, v: View, d: vec2i) -> vec3f {
    let s = f32(plateSide(v));
    let side = 1.6 * frame.pitch * (plantScale(activeGenomes[slot])/1.56);
    let k = s/side;
    let root = vec2f(0.5,125./128.)*s;
    return vec3f(root+(vec2f(d-rootAnchor())+0.5)*k,k);
}

// Compare at the same UNORM16 precision as the packed wither clock.
const LIVE_END = round(0.001*65535.)/65535.;
const GONE = round(0.999*65535.)/65535.;
const LIVE = 0u;
const GOLD = 1u;
const RUST = 2u;
const STRAW = 3u;
const HUMUS = 4u;
const PEAT = 5u;
const WATER = 6u;
const PAPER = 7u;
const ROOT = vec2f(64.,125.);
struct PlateHit { p: vec2i, ink: u32, mat: u32 }

fn woodySource(v: View, P: vec2f) -> vec2f {
    return ROOT+(P-ROOT)/mix(0.10,1.,smoothstep(0.,1.,v.growth));
}
fn liveWood(v: View, q: vec2f) -> u32 {
    let m = loadPlate(v,q);
    if inkOrgan(m)>=4u {
        let open = smoothstep(0.72+0.14*inkGate(m),0.98,v.growth);
        if open<0.22 { return green(3u,116u) | (m & (STEM_UNDER | BUD_UNDER)); }
        if open<0.999 {
            let fresh = u32(44.*(1.-open));
            let tone = select(0u,(m & 255u)-fresh,(m & 255u)>fresh);
            return (m & ~255u) | tone;
        }
    }
    return m;
}
fn liveHerb(v: View, P: vec2f, o: f32, sprout: bool) -> u32 {
    let tip = unpack2x16unorm(v.pose.y)*256.;
    let sigma = unpack2x16unorm(v.pose.z).x;
    if sigma>0. {
        let apex = unpack2x16unorm(v.pose.x)*256.;
        let delta = P-tip;
        if o>=0.999 && sigma>=0.999 {
            let head = loadPlate(v,apex+delta);
            if (head & HEAD)!=0u { return head; }
        } else {
            let outer = smoothstep(0.10,0.72,o);
            let middle = smoothstep(0.25,0.86,o);
            let inner = smoothstep(0.42,0.98,o);
            let twist = 0.65*pow(1.-smoothstep(0.15,0.92,o),2.);
            let flare = 0.34+0.66*(0.68*outer+0.32*middle);
            let rad = (0.54+0.46*smoothstep(0.,1.,o))*mix(0.68,1.,sigma);
            let unit = 26.*rad;
            let bx = delta.x/max(1.,unit);
            let by = delta.y/max(1.,unit);
            let folded = 1.-middle;
            let wrap = 1.-smoothstep(0.14,0.46,o);
            let hip = (1.-smoothstep(0.51,0.73,o))*smoothstep(0.28,0.43,o);
            let vb = (by+0.21*folded)/max(0.4,1.-0.19*folded);
            let ub = (bx/max(0.25,flare)-0.13*twist*vb)/max(0.32,1.-folded*0.46*clamp(-vb,0.,1.));
            let head = loadPlate(v,apex+vec2f(ub,vb)*26.);
            let core = loadPlate(v,apex);
            let isBloom = (core & HEAD)!=0u || (head & HEAD)!=0u;
            if isBloom && o<0.73 {
                let sepal = calyxInk(bx,by,o);
                if sepal!=0u { return sepal; }
            }
            var mark = 0u;
            if (head & HEAD)!=0u && (inkOrgan(head)==1u || (o>0. && inkGate(head)<=o)) {
                mark = head;
            }
            if mark==0u && isBloom && hip>0.01 {
                let hr = vec2f(bx/(0.23*hip),(by-0.49)/0.33);
                if dot(hr,hr)<=1. {
                    return (1u << 24u) | (32u << 16u) | (3u << 12u) | u32(clamp(137.+210.*bx+42.*by,0.,255.));
                }
            }
            if isBloom && wrap>0.01 && abs(bx)<0.30*wrap && by<0.72 && by> -1.02 {
                let h = (0.72-by)/1.74;
                let bw = 0.27*sqrt(max(0.,4.*h*(1.-h)))*wrap;
                if abs(bx)<bw {
                    let seam = fract(1.6*bx/max(0.001,bw)+2.2*h);
                    let ramp = select(inkRamp(head),inkRamp(core),(core & HEAD)!=0u && inkRamp(core)!=0u);
                    let tone = u32(clamp(86.+132.*seam+36.*h,0.,255.));
                    mark = (1u << 24u) | HEAD | (94u << 16u) | (4u << 12u) | (ramp << 8u) | tone;
                }
            }
            if mark!=0u {
                if o<0.999 && inkOrgan(mark)==4u {
                    let fresh = u32(48.*(1.-inner)*clamp(vb+0.66,0.,1.));
                    let tone = select(0u,(mark & 255u)-fresh,(mark & 255u)>fresh);
                    return (mark & ~255u) | tone;
                }
                return mark;
            }
            if (head & BUD_UNDER)!=0u && o<0.55 { return green(3u,107u); }
        }
    }
    let m = loadPlate(v,P);
    if (m & STEM_UNDER)!=0u && P.y>=tip.y { return green(1u,145u); }
    if (m & HEAD)==0u && inkOrgan(m)==1u && inkGate(m)<=v.growth { return m; }
    let young = 1.-smoothstep(0.18,0.75,v.growth);
    var leaf = m;
    if young>0. {
        let dx = P.x-64.;
        leaf = loadPlate(v,P+vec2f(0.30*young*dx,0.40*young*abs(dx)));
    }
    if leaf!=0u && (leaf & HEAD)==0u && inkOrgan(leaf)!=1u && inkGate(leaf)<=v.growth { return leaf; }
    if sprout { return seedlingInk(P,tip,v.growth,sigma,plateSide(v)); }
    return 0u;
}

// Each warped plate cell detaches once. Inverse translation recovers the same
// source cell in flight, so a leaf cannot remain attached while it falls.
struct Shed { cell: vec2f, start: f32, stagger: f32, duration: f32, travel: vec2f, flutter: f32 }
const LEAVES = Shed(vec2f(5.,4.),0.18,0.095,0.21,vec2f(23.,125.),7.);
const NEEDLES = Shed(vec2f(2.,5.),0.23,0.095,0.17,vec2f(10.,125.),2.);
const SEEDS = Shed(vec2f(3.,4.),0.20,0.05,0.13,vec2f(68.,26.),5.);
const PETALS = Shed(vec2f(6.,5.),0.16,0.08,0.20,vec2f(54.,40.),6.);
fn shedBatch(q: vec2f, S: Shed, seed: u32) -> u32 {
    let warp = 1.7*sin(q.yx*vec2f(0.34,0.27));
    let c = bitcast<vec2u>(vec2i(floor((q+warp)/S.cell)));
    return hash(seed ^ (c.x*747796405u) ^ c.y) & 3u;
}
fn shedGone(q: vec2f, w: f32, S: Shed, seed: u32) -> bool {
    return w>=S.start && w>=S.start+S.stagger*f32(shedBatch(q,S,seed));
}
fn airborne(v: View, q: vec2f, w: f32, S: Shed, seed: u32, shift: vec2f, headOnly: bool) -> u32 {
    if w<S.start || w>=S.start+3.*S.stagger+S.duration || q.y>125. { return 0u; }
    for (var i=0u; i<4u; i++) {
        let t = (w-S.start-f32(i)*S.stagger)/S.duration;
        if t<0. || t>=1. { continue; }
        let phase = 6.283185*dna01(seed,20u+i);
        let flutter = S.flutter*t*vec2f(sin(12.*t+phase),cos(9.*t+phase));
        let src = q-shift-S.travel*vec2f(t,t*t)-flutter;
        let m = loadPlate(v,src);
        if m==0u { continue; }
        if headOnly {
            if inkOrgan(m)!=4u || (m & HEAD)==0u || inkGate(m)>unpack2x16unorm(v.pose.z).y { continue; }
        } else if (v.tile & WOODY)==0u {
            if inkOrgan(m)<3u || inkGate(m)>v.growth { continue; }
        } else if inkOrgan(m)!=2u { continue; }
        if shedBatch(src,S,seed)==i { return m; }
    }
    return 0u;
}
fn bareWood(m: u32) -> u32 {
    if inkOrgan(m)==1u { return m; }
    if (m & STEM_UNDER)==0u { return 0u; }
    if (m & BUD_UNDER)!=0u { return green(1u,32u) | (1u << 8u); }
    return green(1u,222u) | (3u << 8u);
}
fn toppleSource(q: vec2f, pivot: f32, dir: f32, t: f32) -> vec2f {
    let th = 1.5708*t*t;
    let c = cos(th);
    let s = sin(th);
    // The bole swings into depth as it falls. Flatten the branches on impact.
    let x = dir*(q.x-64.);
    let y = 125.-q.y-mix(pivot,3.5,s*s);
    let across = (c*x-s*y)/(1.-0.63*s*s);
    let along = (s*x+c*y)/(1.-0.48*s*s);
    return ROOT+vec2f(dir*across,-pivot-along);
}
fn duff(q: vec2f, w: f32, seed: u32) -> vec2u {
    let spread = smoothstep(0.26,0.68,w);
    let dx = q.x-64.;
    let rise = 125.-q.y;
    let ridge = 6.+1.2*sin(dx*0.48+f32(seed & 7u))+0.9*sin(dx*1.06);
    if rise>=0. && rise<spread*ridge-dx*dx*0.005 {
        return vec2u(green(2u,176u),select(RUST,HUMUS,w>0.70));
    }
    return vec2u(0u);
}
fn woodyDeath(v: View, P: vec2f, w: f32, kind: u32, seed: u32, air: bool) -> vec2u {
    let ground = woodySource(v,P);
    let bury = smoothstep(0.90,1.,w);
    let q = ground-vec2f(0.,29.*bury);
    if w>0.70 {
        if ground.y>125. { return vec2u(0u); }
        let pivot = select(0.,9.,kind==TREE);
        if kind==TREE && 125.-q.y<pivot {
            let stump = bareWood(loadPlate(v,q));
            if stump!=0u { return vec2u(stump,select(LIVE,HUMUS,w>0.90)); }
        }
        let t = min(1.,(w-0.70)/0.12);
        let src = toppleSource(q,pivot,select(-1.,1.,(seed & 1u)!=0u),t);
        if 125.-src.y>=pivot {
            let logInk = bareWood(loadPlate(v,src));
            if logInk!=0u { return vec2u(logInk,select(LIVE,HUMUS,w>0.86)); }
        }
        return duff(q,w,seed);
    }
    let m = liveWood(v,q);
    if inkOrgan(m)==1u { return vec2u(m,LIVE); }
    var S = LEAVES;
    if kind==CONIFER { S = NEEDLES; }
    if m!=0u && !shedGone(q,w,S,seed) {
        let cluster = scatter(q/9.,seed);
        if w<0.025+0.11*cluster { return vec2u(m,LIVE); }
        let gold = (kind==TREE || kind==SHRUB) && w<0.17+0.24*cluster;
        return vec2u(m,select(RUST,GOLD,gold));
    }
    let wood = bareWood(m);
    if wood!=0u { return vec2u(wood,LIVE); }
    if air {
        let leaf = airborne(v,q,w,S,seed,vec2f(0.),false);
        if leaf!=0u { return vec2u(leaf,select(RUST,GOLD,w<0.31 && (kind==TREE || kind==SHRUB))); }
    }
    return duff(q,w,seed);
}

// In root coordinates y is rise. Rotate the tangent at the base, then bend
// around a circle. R * angle preserves the length of the blade along its arc.
struct Arc { dir: f32, tangent: vec2f, radius: f32, width: f32, lift: f32 }
fn makeArc(dir: f32, lodge: f32, nod: f32, height: f32) -> Arc {
    let turn = 1.08*sin(3.141593*lodge)+nod*(1.-lodge);
    let angle = 1.570796*lodge-0.36*turn+0.36*nod*(1.-lodge);
    let radius = select(0.,height/max(0.001,turn),turn>0.001);
    return Arc(dir,vec2f(cos(angle),sin(angle)),radius,1.-0.81*lodge*lodge,5.*lodge*lodge);
}
fn arcSource(a: Arc, P: vec2f) -> vec2f {
    let d = vec2f(a.dir*(P.x-64.),125.-P.y-a.lift);
    var x = dot(d,vec2f(a.tangent.x,-a.tangent.y));
    var y = dot(d,a.tangent.yx);
    if a.radius>0. {
        let radial = vec2f(a.radius-x,y);
        x = a.radius-length(radial);
        y = a.radius*atan2(radial.y,radial.x);
    }
    return ROOT+vec2f(a.dir*x/a.width,-y);
}
fn tipShift(a: Arc, tip: vec2f) -> vec2f {
    let d = vec2f(a.dir*(tip.x-64.),125.-tip.y);
    if a.radius==0. { return vec2f(0.); }
    let th = d.y/a.radius;
    let x = a.radius-(a.radius-d.x)*cos(th);
    let y = (a.radius-d.x)*sin(th);
    return vec2f(a.dir*(x-d.x),d.y-y);
}
fn floater(v: View, P: vec2f, w: f32, seed: u32, bloom: f32) -> vec2u {
    let close = smoothstep(0.04,0.30,w);
    let sink = smoothstep(0.50,1.,w);
    let level = 125.+sink*(1.7*sin(0.21*P.x+f32(seed & 7u))-1.);
    if sink>0. && P.y>level { return vec2u(0u); }
    let q = ROOT+(P-ROOT-vec2f(0.,8.*sink))/vec2f(1.,1.-0.94*sink);
    var m = liveHerb(v,q,bloom*(1.-close),false);
    // The lily's cup is part of its pad plate. Lotus has a gated HEAD instead.
    if inkOrgan(m)>=4u && (m & HEAD)==0u && close>0. {
        let cup = loadPlate(v,vec2f(64.+(q.x-64.)/(1.-0.77*close),q.y));
        m = select(0u,cup,inkOrgan(cup)>=4u);
    }
    let rim = length((q-vec2f(64.,109.))/vec2f(55.,18.));
    let wet = w>0.48-0.30*min(1.,rim);
    return vec2u(m,select(LIVE,WATER,wet));
}
fn groundCover(v: View, P: vec2f, w: f32, seed: u32, kind: u32) -> vec2u {
    let sink = smoothstep(0.80,1.,w);
    let d = P-ROOT-vec2f(0.,12.*sink);
    if kind==MOSS {
        let shrink = smoothstep(0.30,0.85,w);
        let q = ROOT+d/vec2f(1.-0.25*shrink,1.-0.49*shrink-0.50*sink);
        let cluster = valueNoise(q*0.095+vec2f(f32(seed & 255u),f32((seed >> 8u) & 255u)));
        return vec2u(loadPlate(v,q),select(LIVE,PEAT,w>=0.05+0.45*cluster));
    }
    let curl = smoothstep(0.20,0.80,w);
    let centre = vec2f(0.,-28.);
    let delta = d/(1.-0.94*sink)-centre*(1.-0.5*curl);
    let r = length(delta*vec2f(1.,1.3));
    let q = ROOT+centre+delta*(1.+curl*(0.23+r/34.));
    let scallop = 0.07*cos(9.*atan2(delta.y,delta.x+0.0001)+f32(seed & 7u));
    let dry = w>=0.55-0.50*clamp(r/50.+scallop,0.,1.);
    return vec2u(loadPlate(v,q),select(LIVE,PAPER,dry));
}
fn herbDeath(v: View, P: vec2f, w: f32, kind: u32, seed: u32, air: bool) -> vec2u {
    let bloom = unpack2x16unorm(v.pose.z).y;
    if kind==FLOATER { return floater(v,P,w,seed,bloom); }
    if kind==MOSS || kind==ROSETTE { return groundCover(v,P,w,seed,kind); }
    let tip = unpack2x16unorm(v.pose.y)*256.;
    let height = max(1.,125.-tip.y);
    var dir = select(-1.,1.,(seed & 1u)!=0u);
    var lodge = smoothstep(0.62,0.86,w);
    var nod = 0.32*smoothstep(0.04,0.58,w);
    if kind==GRASS {
        lodge = smoothstep(0.48,0.76,w);
        nod = 0.;
    } else if kind==FERN {
        lodge = smoothstep(0.35,0.80,w);
        dir = select(-1.,1.,P.x>64.);
        nod = 0.;
    }
    let bury = smoothstep(0.90,1.,w);
    if lodge>0. && P.y>125. { return vec2u(0u); }
    let a = makeArc(dir,lodge,nod,select(height,115.,kind==GRASS));
    var q = arcSource(a,P-vec2f(0.,19.*bury));
    if kind==FERN {
        q = ROOT+(q-ROOT)*(1.+0.18*smoothstep(0.20,0.70,w));
        let extent = min(1.,length((q-ROOT)/vec2f(42.,height)));
        let dry = 0.04+0.27*(1.-extent);
        let mat = select(RUST,HUMUS,w>dry+0.14);
        return vec2u(loadPlate(v,q),select(LIVE,mat,w>dry));
    }
    if kind==GRASS {
        let m = loadPlate(v,q);
        if m!=0u && inkGate(m)<=v.growth && !(inkOrgan(m)>=3u && shedGone(q,w,SEEDS,seed)) {
            let cured = w>=0.04+0.31*clamp(q.y/125.,0.,1.);
            return vec2u(m,select(LIVE,select(STRAW,HUMUS,w>0.92),cured));
        }
        if air { return vec2u(airborne(v,P,w,SEEDS,seed,vec2f(0.),false),STRAW); }
        return vec2u(0u);
    }
    let m = liveHerb(v,q,bloom,false);
    if m!=0u {
        if (m & HEAD)!=0u && inkOrgan(m)==4u {
            if !shedGone(q,w,PETALS,seed) { return vec2u(m,select(LIVE,PAPER,w>0.04+0.11*inkGate(m))); }
            if (m & STEM_UNDER)!=0u { return vec2u(green(1u,145u),STRAW); }
        } else {
            let dry = w>0.25+0.37*clamp(q.y/125.,0.,1.);
            return vec2u(m,select(LIVE,select(STRAW,HUMUS,w>0.90),dry));
        }
    }
    if air && bloom>0. && w>=0.16 && w<0.60 {
        return vec2u(airborne(v,P,w,PETALS,seed,tipShift(a,tip),true),PAPER);
    }
    return vec2u(0u);
}
fn plantTap(slot: u32, v: View, p: vec2i, air: bool) -> PlateHit {
    let side = plateSide(v);
    let P = (vec2f(p)+0.5)*(128./f32(side));
    let wr = unpack2x16unorm(v.pose.w);
    let w = wr.x;
    let woody = (v.tile & WOODY)!=0u;
    let empty = PlateHit(p,0u,LIVE);
    if w<=LIVE_END {
        if any(p<vec2i(0)) || any(p>=vec2i(i32(side))) { return empty; }
        if wr.y==0. {
            if woody { return empty; }
            return PlateHit(p,seedlingInk(P,ROOT,min(v.growth,0.14),0.,side),LIVE);
        }
        if woody { return PlateHit(p,liveWood(v,woodySource(v,P)),LIVE); }
        return PlateHit(p,liveHerb(v,P,unpack2x16unorm(v.pose.z).y,true),LIVE);
    }
    if wr.y==0. || w>=GONE { return empty; }
    let g = activeGenomes[slot];
    let seed = plantDNA(g,slot);
    let kind = guild(g);
    var pigment: vec2u;
    if woody { pigment = woodyDeath(v,P,w,kind,seed,air); }
    else { pigment = herbDeath(v,P,w,kind,seed,air); }
    return PlateHit(p,pigment.x,pigment.y);
}
fn samplePlant(slot: u32, v: View, d0: vec2i) -> PlateHit {
    let source = sourceAt(slot,v,d0);
    let p = vec2i(floor(source.xy));
    let hit = plantTap(slot,v,p,true);
    if hit.ink!=0u || source.z<=1.001 { return hit; }
    let w = unpack2x16unorm(v.pose.w).x;
    if w<=LIVE_END && (any(p<vec2i(0)) || any(p>=vec2i(i32(plateSide(v))))) { return hit; }
    // Across the stem while upright, across the mat or log when flat.
    let flat = w>0.76;
    let coord = select(source.x,source.y,flat);
    let o = select(-1,1,fract(coord)>=0.5);
    if abs(floor(coord)+f32(o)+0.5-coord)>0.5*source.z { return hit; }
    let other = p+select(vec2i(o,0),vec2i(0,o),flat);
    let probe = plantTap(slot,v,other,false);
    // Sway always uses the original row, including a vertical second probe.
    return PlateHit(vec2i(other.x,p.y),probe.ink,probe.mat);
}
