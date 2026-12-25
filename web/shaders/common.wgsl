// Shared binary layout. The host prepends this file to each compute module.
struct Frame {
    cameraPx: vec2f, pitch: f32, season: f32,
    time: f32, dt: f32, mortalityRate: f32, windPx: f32,
    rung: u32, uploading: u32, plateSlot: i32, fireballCount: u32,
    @size(16) lanternOn: u32,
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
@group(0) @binding(11) var<storage, read> noise: array<u32>;
struct Inks { rgb: array<vec4f, 32>, ramps: array<vec4u, 8> }
@group(0) @binding(12) var<uniform> inks: Inks;
@group(0) @binding(13) var resolved: texture_storage_2d<rgba8unorm, write>;

@group(0) @binding(14) var<storage, read> fireState: array<u32>;

@group(0) @binding(16) var<storage, read_write> springState: array<vec2f>;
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
fn drawSide() -> f32 { return select(1.6 * frame.pitch, 2., frame.rung == 0u); }
fn drawBox() -> i32 { return 2 * i32(ceil(0.5 * drawSide() - 0.001)); }
fn tileIndex(r: u32, cell: vec2u) -> u32 {
    let cols = 2048u >> r;
    let rows = 1024u >> r;
    return (cell.y % rows) * cols + cell.x % cols;
}
fn tileBase(tile: u32, s: u32) -> vec2u {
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
    let bend = clamp((ambient+springState[slot].x)*(0.15+0.85*v.growth),-16.,16.);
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
    let base = tileBase(v.tile & 0xffffffu, s);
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
fn grownInk(v: View, pixel: vec2i) -> u32 {
    let s = plateSide(v);
    let P = (vec2f(pixel)+0.5)*(128./f32(s));
    let wr = unpack2x16unorm(v.pose.w);
    if wr.x>0. && dna01(u32(pixel.x),u32(pixel.y))<=wr.x { return 0u; }
    let tip = unpack2x16unorm(v.pose.y)*256.;
    let sb = unpack2x16unorm(v.pose.z);
    if wr.y==0. { return seedlingInk(P,vec2f(64.,125.),min(v.growth,0.14),0.,s); }
    if sb.x>0. {
        let apex = unpack2x16unorm(v.pose.x)*256.;
        let o = sb.y;
        let outer = smoothstep(0.10,0.72,o);
        let middle = smoothstep(0.25,0.86,o);
        let twist = 0.65*pow(1.-smoothstep(0.15,0.92,o),2.);
        let flare = 0.34+0.66*(0.68*outer+0.32*middle);
        let delta = P-tip;
        let dx = delta.x/max(0.05,sb.x*flare)-0.14*twist*delta.y/max(1.,sb.x*24.);
        let head = loadPlate(v,apex+vec2f(dx,delta.y/max(0.05,sb.x)));
        if (head & HEAD)!=0u {
            if inkOrgan(head)==1u || (sb.y>0. && inkGate(head)<=sb.y) { return head; }
            if (head & BUD_UNDER)!=0u { return green(3u,107u); }
        }
    }
    let m = loadPlate(v,P);
    if (m & STEM_UNDER)!=0u && P.y>=tip.y { return green(1u,145u); }
    if (m & HEAD)==0u && inkOrgan(m)==1u && inkGate(m)<=v.growth { return m; }
    let young = 1.-smoothstep(0.18,0.75,v.growth);
    let dx = P.x-64.;
    var leaf = m;
    if young>0. { leaf = loadPlate(v,P+vec2f(0.30*young*dx,0.40*young*abs(dx))); }
    if leaf!=0u && (leaf & HEAD)==0u && inkOrgan(leaf)!=1u && inkGate(leaf)<=v.growth { return leaf; }
    return seedlingInk(P,tip,v.growth,sb.x,s);
}

struct PlateHit { p: vec2i, ink: u32 }
fn sourceAt(v: View, d: vec2i) -> vec2f {
    let s = f32(plateSide(v));
    return (vec2f(d - drawBox()/2) + 0.5) * (s / drawSide()) + 0.5*s;
}
fn sourceRow(v: View, y: i32) -> i32 {
    return i32(floor(sourceAt(v, vec2i(0,y)).y));
}
fn samplePlate(v: View, d: vec2i) -> PlateHit {
    let s = plateSide(v);
    let q = sourceAt(v,d);
    let p = vec2i(floor(q));
    if any(p < vec2i(0)) || any(p >= vec2i(i32(s))) { return PlateHit(p,0u); }
    let ink = grownInk(v,p);
    let k = f32(s) / drawSide();
    if ink != 0u || k <= 1.001 { return PlateHit(p,ink); }
    // Test the adjacent column within the pixel footprint for narrow stems.
    let offset = select(-1,1,fract(q.x) >= 0.5);
    let other = p + vec2i(offset,0);
    if other.x >= 0 && other.x < i32(s) && abs(f32(other.x)+0.5-q.x) <= 0.5*k {
        return PlateHit(other,grownInk(v,other));
    }
    return PlateHit(p,0u);
}
