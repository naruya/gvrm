// a splat's joints blended: the dual quaternion r, d and the rotation R
const BLEND_GLSL = `  vec4 sl = texelFetch(gvrmSlots, p, 0), wt = texelFetch(gvrmWeights, p, 0);
  vec4 r0 = texelFetch(gvrmBones, ivec2(int(sl.x + 0.5) * 2, 0), 0);
  vec4 r = vec4(0.0), d = vec4(0.0);
  for (int k = 0; k < 4; k++) {
    float w = wt[k];
    if (w == 0.0) continue;
    int o = int(sl[k] + 0.5) * 2;
    vec4 br = texelFetch(gvrmBones, ivec2(o, 0), 0);
    if (dot(br, r0) < 0.0) w = -w;
    r += w * br; d += w * texelFetch(gvrmBones, ivec2(o + 1, 0), 0);
  }
  float len = length(r);
  r /= len; d /= len;
  float x = r.x, y = r.y, z = r.z, w = r.w;
  mat3 R = mat3(1.0 - 2.0 * (y * y + z * z), 2.0 * (x * y + z * w), 2.0 * (x * z - y * w),
                2.0 * (x * y - z * w), 1.0 - 2.0 * (x * x + z * z), 2.0 * (y * z + x * w),
                2.0 * (x * z + y * w), 2.0 * (y * z - x * w), 1.0 - 2.0 * (x * x + y * y));
`;
const BLEND_WGSL = `  let sl = textureLoad(gvrmSlots, p, 0);
  let wt = textureLoad(gvrmWeights, p, 0);
  let r0 = textureLoad(gvrmBones, vec2<i32>(i32(sl.x + 0.5) * 2, 0), 0);
  var r = vec4<f32>(0.0);
  var d = vec4<f32>(0.0);
  for (var k = 0; k < 4; k++) {
    var w = wt[k];
    if (w == 0.0) { continue; }
    let o = i32(sl[k] + 0.5) * 2;
    let br = textureLoad(gvrmBones, vec2<i32>(o, 0), 0);
    if (dot(br, r0) < 0.0) { w = -w; }
    r += w * br;
    d += w * textureLoad(gvrmBones, vec2<i32>(o + 1, 0), 0);
  }
  let len = length(r);
  r /= len; d /= len;
  let x = r.x; let y = r.y; let z = r.z; let w = r.w;
  let R = mat3x3<f32>(1.0 - 2.0 * (y * y + z * z), 2.0 * (x * y + z * w), 2.0 * (x * z - y * w),
                      2.0 * (x * y - z * w), 1.0 - 2.0 * (x * x + z * z), 2.0 * (y * z + x * w),
                      2.0 * (x * z + y * w), 2.0 * (y * z - x * w), 1.0 - 2.0 * (x * x + y * y));
`;

// The skinning pass: one fragment a splat. In: the rest centre, the rest covariance (xx xy xz yy | yz zz), four joints and
// weights, the joints' dual quaternions (real, dual). Out, as Babylon's own work buffer: the centre (w: the covariance's
// scale), the covariance over that scale in half floats.
export const SKIN_GLSL = `#extension GL_EXT_draw_buffers : require
precision highp float;
layout(location = 0) out vec4 glFragData[3];
uniform sampler2D gvrmRest;    // rest centre
uniform sampler2D gvrmSigmaA;  // rest covariance: xx xy xz yy
uniform sampler2D gvrmSigmaB;  // yz zz
uniform sampler2D gvrmSlots;   // 4 skin slots
uniform sampler2D gvrmWeights; // 4 weights
uniform sampler2D gvrmBones;   // a slot's dual quaternion: real at (2 slot, 0), dual at (2 slot + 1, 0)
void main() {
  ivec2 p = ivec2(gl_FragCoord.xy);
${BLEND_GLSL}  vec3 t = 2.0 * (r.w * d.xyz - d.w * r.xyz + cross(r.xyz, d.xyz));
  vec4 a = texelFetch(gvrmSigmaA, p, 0), b = texelFetch(gvrmSigmaB, p, 0);
  mat3 S = R * mat3(a.x, a.y, a.z, a.y, a.w, b.x, a.z, b.x, b.y) * transpose(R);
  float f = max(max(max(abs(S[0][0]), abs(S[0][1])), max(abs(S[0][2]), abs(S[1][1]))), max(max(abs(S[1][2]), abs(S[2][2])), 1e-30));
  gl_FragData[0] = vec4(R * texelFetch(gvrmRest, p, 0).xyz + t, f);
  gl_FragData[1] = vec4(S[0][0], S[0][1], S[0][2], S[1][1]) / f;
  gl_FragData[2] = vec4(S[1][2] / f, S[2][2] / f, 0.0, 1.0);
}`;

export const SKIN_WGSL = `var gvrmRest: texture_2d<f32>;
var gvrmSigmaA: texture_2d<f32>;
var gvrmSigmaB: texture_2d<f32>;
var gvrmSlots: texture_2d<f32>;
var gvrmWeights: texture_2d<f32>;
var gvrmBones: texture_2d<f32>;
varying vUV: vec2<f32>;
@fragment
fn main(input: FragmentInputs) -> FragmentOutputs {
  let p = vec2<i32>(fragmentInputs.position.xy);
${BLEND_WGSL}  let t = 2.0 * (r.w * d.xyz - d.w * r.xyz + cross(r.xyz, d.xyz));
  let a = textureLoad(gvrmSigmaA, p, 0);
  let b = textureLoad(gvrmSigmaB, p, 0);
  let S = R * mat3x3<f32>(a.x, a.y, a.z, a.y, a.w, b.x, a.z, b.x, b.y) * transpose(R);
  let f = max(max(max(abs(S[0][0]), abs(S[0][1])), max(abs(S[0][2]), abs(S[1][1]))), max(max(abs(S[1][2]), abs(S[2][2])), 1e-30));
  fragmentOutputs.fragData0 = vec4<f32>(R * textureLoad(gvrmRest, p, 0).xyz + t, f);
  fragmentOutputs.fragData1 = vec4<f32>(S[0][0], S[0][1], S[0][2], S[1][1]) / f;
  fragmentOutputs.fragData2 = vec4<f32>(S[1][2] / f, S[2][2] / f, 0.0, 1.0);
}`;

// The colour pass, for files with SH: each splat seen from the camera, the view turned back by the splat's rotation. In
// besides: the moved centres (the skinning pass's), the colour, and the SH's bytes (12 texels a splat, 4 x 3). (A pass of its
// own: with the colour as a fourth target the skinning pass would exceed what WebGPU grants every device.)
export const colorGlsl = (shDegree: number) => `#extension GL_EXT_draw_buffers : require
precision highp float;
layout(location = 0) out vec4 glFragData[1];
uniform sampler2D gvrmCentres;
uniform sampler2D gvrmColor;
uniform sampler2D gvrmSh;
uniform sampler2D gvrmSlots;
uniform sampler2D gvrmWeights;
uniform sampler2D gvrmBones;
uniform vec3 gvrmCamera; // in the splats' frame
const int SH_DEGREE = ${shDegree};
void main() {
  ivec2 p = ivec2(gl_FragCoord.xy);
${BLEND_GLSL}  vec3 v = normalize(texelFetch(gvrmCentres, p, 0).xyz - gvrmCamera) * R;
  vec4 c[12];
  for (int i = 0; i < 12; i++) c[i] = (texelFetch(gvrmSh, ivec2(p.x * 4 + i % 4, p.y * 3 + i / 4), 0) * 255.0 - 128.0) / 128.0;
  float X = v.x, Y = v.y, Z = v.z, xx = X * X, yy = Y * Y, zz = Z * Z;
  vec4 color = texelFetch(gvrmColor, p, 0);
  color.rgb += 0.4886025 * (-Y * c[0].xyz + Z * vec3(c[0].w, c[1].xy) - X * vec3(c[1].zw, c[2].x));
  if (SH_DEGREE > 1) color.rgb += 1.0925484 * (X * Y * c[2].yzw - Y * Z * c[3].xyz - X * Z * vec3(c[4].zw, c[5].x))
    + 0.3153916 * (2.0 * zz - xx - yy) * vec3(c[3].w, c[4].xy) + 0.5462742 * (xx - yy) * c[5].yzw;
  if (SH_DEGREE > 2) color.rgb += 0.5900436 * (-Y * (3.0 * xx - yy) * c[6].xyz - X * (xx - 3.0 * yy) * vec3(c[10].zw, c[11].x))
    + 2.8906114 * X * Y * Z * vec3(c[6].w, c[7].xy) - 0.4570458 * (4.0 * zz - xx - yy) * (Y * vec3(c[7].zw, c[8].x) + X * c[9].xyz)
    + 0.3731763 * Z * (2.0 * zz - 3.0 * xx - 3.0 * yy) * c[8].yzw + 1.4453057 * Z * (xx - yy) * vec3(c[9].w, c[10].xy);
  gl_FragData[0] = max(color, 0.0);
}`;

export const colorWgsl = (shDegree: number) => `var gvrmCentres: texture_2d<f32>;
var gvrmColor: texture_2d<f32>;
var gvrmSh: texture_2d<f32>;
var gvrmSlots: texture_2d<f32>;
var gvrmWeights: texture_2d<f32>;
var gvrmBones: texture_2d<f32>;
uniform gvrmCamera: vec3<f32>;
varying vUV: vec2<f32>;
const SH_DEGREE = ${shDegree};
@fragment
fn main(input: FragmentInputs) -> FragmentOutputs {
  let p = vec2<i32>(fragmentInputs.position.xy);
${BLEND_WGSL}  let v = normalize(textureLoad(gvrmCentres, p, 0).xyz - uniforms.gvrmCamera) * R;
  var c: array<vec4<f32>, 12>;
  for (var i = 0; i < 12; i++) { c[i] = (textureLoad(gvrmSh, vec2<i32>(p.x * 4 + i % 4, p.y * 3 + i / 4), 0) * 255.0 - 128.0) / 128.0; }
  let X = v.x; let Y = v.y; let Z = v.z; let xx = X * X; let yy = Y * Y; let zz = Z * Z;
  let color = textureLoad(gvrmColor, p, 0);
  var rgb = color.rgb + 0.4886025 * (-Y * c[0].xyz + Z * vec3<f32>(c[0].w, c[1].xy) - X * vec3<f32>(c[1].zw, c[2].x));
  if (SH_DEGREE > 1) { rgb += 1.0925484 * (X * Y * c[2].yzw - Y * Z * c[3].xyz - X * Z * vec3<f32>(c[4].zw, c[5].x))
    + 0.3153916 * (2.0 * zz - xx - yy) * vec3<f32>(c[3].w, c[4].xy) + 0.5462742 * (xx - yy) * c[5].yzw; }
  if (SH_DEGREE > 2) { rgb += 0.5900436 * (-Y * (3.0 * xx - yy) * c[6].xyz - X * (xx - 3.0 * yy) * vec3<f32>(c[10].zw, c[11].x))
    + 2.8906114 * X * Y * Z * vec3<f32>(c[6].w, c[7].xy) - 0.4570458 * (4.0 * zz - xx - yy) * (Y * vec3<f32>(c[7].zw, c[8].x) + X * c[9].xyz)
    + 0.3731763 * Z * (2.0 * zz - 3.0 * xx - 3.0 * yy) * c[8].yzw + 1.4453057 * Z * (xx - yy) * vec3<f32>(c[9].w, c[10].xy); }
  fragmentOutputs.fragData0 = vec4<f32>(max(rgb, vec3<f32>(0.0)), color.a);
}`;
