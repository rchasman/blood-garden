struct Params {
  pointer: vec2f, time: f32, mode: u32,
  elevation: f32, azimuth: f32, haze: f32, rim: f32,
  radius: f32,
}
@group(0) @binding(0) var<uniform> params: Params;
@group(0) @binding(1) var plate: texture_2d<f32>;
@group(0) @binding(2) var noise: texture_2d<f32>;
@group(0) @binding(3) var inks: texture_2d<f32>;
@group(0) @binding(4) var samp: sampler;

const bayer = array<u32,16>(0,8,2,10, 12,4,14,6, 3,11,1,9, 15,7,13,5);
fn rampInk(ramp: u32, tone: f32, threshold: f32) -> u32 {
  var density = tone;
  if (ramp == 1u) { density = 0.19*tone + 0.49*smoothstep(0.55,0.93,tone); }
  if (ramp == 6u) { density *= 0.73; }
  let shade = clamp(density,0.,1.) * 3.;
  let index = ramp*4u + min(3u, u32(shade) + u32(fract(shade) > threshold));
  return u32(round(textureLoad(inks,vec2i(i32(index),0),0).a * 255.));
}

fn bladeNormal(veinAngle: f32, depthLocal: f32) -> vec3f {
  return normalize(vec3f(-sin(veinAngle), cos(veinAngle), 0.18 + depthLocal));
}
fn transmit(organId: u32, nl: f32, depthLocal: f32) -> f32 {
  return select(0., max(-nl,0.) * (1. - 0.65*depthLocal), organId == 4u);
}
fn shaft(q: vec2f, slope: f32, t: f32) -> f32 {
  let x = q.x - slope*q.y + 0.022*sin(t*0.34);
  let band = sin(18.*x+t*0.14) + 0.48*sin(41.*x-t*0.23) + 0.19*cos(127.*x);
  return smoothstep(0.25,1.4,band) * (1. - 0.75*q.y);
}
fn lantern(delta: vec2f, radius: f32) -> f32 {
  return 1. / (1. + dot(delta,delta)/(radius*radius));
}
fn mist(q: vec2f, t: f32) -> f32 {
  let y = q.y + 0.05*sin(q.x*6.+t*0.18) + 0.024*cos(q.x*13.-t*0.24);
  return smoothstep(0.24,0.88,y) * (0.67 + 0.33*sin(23.*y));
}
fn corona(distanceToDisc: f32) -> f32 {
  return exp(-abs(distanceToDisc)*14.) * smoothstep(-0.008,0.,distanceToDisc);
}

fn terrain(q: vec2f, grain: f32) -> u32 {
  let x = q.x;
  let rock = 0.028*sin(32.*x)+0.011*sin(63.*x)+0.005*cos(181.*x);
  let ridge = 0.71 - 0.34*smoothstep(0.45,2.4,x) + 0.12*sin(7.*x) + rock;
  let hill = 0.77 - 0.1*x + 0.07*sin(8.*x+1.) + rock*0.27;
  if (q.y > 0.81 + 0.014*sin(11.*x) && x < 1.35) {
    return select(1u,7u,grain < 0.38 + 0.28*sin(331.*q.y+sin(x*20.)));
  }
  if (q.y > hill) { return 1u + u32(grain < 0.3); }
  if (q.y > ridge) { return 2u + u32(grain < 0.6) + u32(q.y-ridge < 0.05+rock); }
  return u32(grain < params.haze*q.y);
}
fn covered(p: vec2f) -> f32 {
  let uv = (p+0.5)/vec2f(textureDimensions(plate));
  return step(0.01,textureSampleLevel(plate,samp,uv,0.).a);
}
fn resolve(p: vec2i, m: u32, grain: f32) -> u32 {
  let dims = vec2f(textureDimensions(plate));
  let q = (vec2f(p)+0.5)/dims.y;
  let rampId = (m >> 8u) & 7u;
  let organId = (m >> 12u) & 15u;
  let veinAngle = f32((m >> 16u) & 255u)*(6.2831853/255.);
  let depthLocal = f32(m >> 24u)/255.;
  let n = bladeNormal(veinAngle,depthLocal);
  let sun = vec3f(sin(params.azimuth)*cos(params.elevation),-sin(params.elevation),-cos(params.azimuth)*cos(params.elevation));
  let nl = dot(n,sun);
  let rim = params.rim * pow(1.-abs(nl),3.);
  let line = 0.5+0.5*sin(dot(vec2f(p),n.xy)*2.37);
  var tone = f32(m & 255u)/255. + 0.13 - 0.23*nl;
  var paper = terrain(q,grain);
  switch params.mode {
    case 1u: {
      let back = transmit(organId,nl,depthLocal);
      if (m != 0u && grain < back*0.36) { return 13u; }
      tone -= 0.69*back + 0.38*rim;
    }
    case 2u: {
      let rays = shaft(q,-sun.x/(0.35-sun.y),params.time);
      let test = (f32(bayer[(p.x&3)+4*(p.y&3)])+0.5)/16.;
      if (mix(grain,test,0.42) < rays*(0.32+0.61*params.haze)) { paper = 13u; }
      tone += 0.22 - rays*0.8 - rim*0.23;
    }
    case 3u: {
      let delta = params.pointer*dims - vec2f(p);
      let light = lantern(delta,params.radius);
      let dir = normalize(vec3f(delta,38.));
      var shadow = 0.;
      for (var i = 1; i <= 8; i++) { shadow += covered(vec2f(p)+dir.xy*f32(i)*2.5)/8.; }
      if (grain < light*(1.-shadow)*(0.4+params.haze)) { paper = select(15u,13u,light>0.58); }
      if (length(delta)<5.) { return 12u; }
      let shine = max(0.,dot(n,dir));
      if (organId == 2u && grain < light*shine*line*params.rim) { return 13u; }
      tone += 0.6 - light*(0.88+0.64*shine);
      if (m != 0u && grain > 0.14+light*2.8) { return 0u; }
    }
    case 4u: {
      let fog = params.haze*mist(q,params.time);
      if (organId == 6u && (m & 255u) == 0u && ((m >> 16u)&255u)==0u) { return 12u; }
      if (grain < fog*select(1.,0.32,m != 0u)) { return select(7u,24u,grain<0.09*fog); }
      if (m != 0u) { return rampInk(5u,tone+0.26-0.54*rim,grain); }
    }
    default: {
      let d = length(q-vec2f(1.72+0.12*sun.x,0.33+0.16*sun.y))-0.164;
      let halo = corona(d);
      if (m == 0u) { return select(0u,rampInk(3u,1.-halo,grain),grain < halo*(1.+params.haze)); }
      let edge = 1.-covered(vec2f(p)+2.*normalize(sun.xy+vec2f(0.001)));
      let red = params.rim*edge + rim*line*0.6;
      return select(0u,rampInk(3u,1.-0.62*red,grain),grain < red);
    }
  }
  if (m == 0u) { return paper; }
  return rampInk(rampId,tone,select(grain,mix(grain,line,0.54),organId==2u));
}
@fragment fn fs_main(@location(0) uv: vec2f) -> @location(0) vec4f {
  let p = vec2i(uv*vec2f(textureDimensions(plate)));
  let m = pack4x8unorm(textureLoad(plate,p,0));
  let grain = (textureLoad(noise,p & vec2i(63),0).r*255.+0.5)/256.;
  let ink = resolve(p,m,grain);
  return vec4f(textureLoad(inks,vec2i(i32(ink),0),0).rgb,1.);
}
