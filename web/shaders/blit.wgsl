@group(0) @binding(0) var source: texture_2d<f32>;
@group(0) @binding(1) var<uniform> placement: vec4f; // device origin, square pixel scale, contain flag

@vertex fn vertexMain(@builtin(vertex_index) i: u32) -> @builtin(position) vec4f {
    let corner = vec2f(f32((i << 1u) & 2u), f32(i & 2u));
    return vec4f(corner * 2. - 1., 0., 1.);
}
@fragment fn fragmentMain(@builtin(position) p: vec4f) -> @location(0) vec4f {
    let texel = vec2i(floor((p.xy - placement.xy) / placement.z));
    if (placement.w > 0. && (any(texel < vec2i(0)) || any(texel >= vec2i(1280, 720)))) {
        return vec4f(vec3f(9. / 255.), 1.);
    }
    return textureLoad(source, clamp(texel, vec2i(0), vec2i(1279, 719)), 0);
}
