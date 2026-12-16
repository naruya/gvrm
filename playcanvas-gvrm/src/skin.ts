// The splats' read code: each splat blended from its joints' dual quaternions (gvrmBones: real, dual), its spherical
// harmonics taken with the view turned back by that blend. Streams: rest centre, scale, rotation (x, y, z, w), colour,
// joints, weights, SH bytes.
export const SKIN_GLSL = `
uniform highp sampler2D gvrmBones;
uniform vec3 gvrmCamera;   // the camera in the splats' space
vec4 gvrmQMul(vec4 a, vec4 b) { return vec4(a.w * b.xyz + b.w * a.xyz + cross(a.xyz, b.xyz), a.w * b.w - dot(a.xyz, b.xyz)); }
vec3 gvrmQRot(vec4 q, vec3 v) { vec3 t = 2.0 * cross(q.xyz, v); return v + q.w * t + cross(q.xyz, t); }
// the splat's blended dual quaternion: its rotation r and translation t
void gvrmSkin(out vec4 r, out vec3 t) {
    uvec4 sl = loadSkinSlots();
    vec4 w = loadSkinWeights();
    vec4 r0 = texelFetch(gvrmBones, ivec2(int(sl.x) * 2, 0), 0);
    r = vec4(0.0); vec4 d = vec4(0.0);
    for (int k = 0; k < 4; k++) {
        if (w[k] > 0.0) {
            vec4 rk = texelFetch(gvrmBones, ivec2(int(sl[k]) * 2, 0), 0);
            float s = dot(rk, r0) < 0.0 ? -w[k] : w[k];
            r += s * rk; d += s * texelFetch(gvrmBones, ivec2(int(sl[k]) * 2 + 1, 0), 0);
        }
    }
    float n = length(r); r /= n; d /= n;
    t = 2.0 * gvrmQMul(d, vec4(-r.xyz, r.w)).xyz;
}
vec3 getCenter() { vec4 r; vec3 t; gvrmSkin(r, t); return gvrmQRot(r, loadDataCenter().xyz) + t; }
vec3 getScale() { return loadDataScale().xyz; }
vec4 getRotation() { vec4 r; vec3 t; gvrmSkin(r, t); return gvrmQMul(r, loadDataRotation()).wxyz; }
#if GVRM_SH_DEGREE > 0
float gvrmShByte(uvec4 a, uvec4 b, uvec4 c, int i) {
    uint word = i < 16 ? a[i >> 2] : (i < 32 ? b[(i - 16) >> 2] : c[(i - 32) >> 2]);
    return (float((word >> uint((i & 3) * 8)) & 255u) - 128.0) / 128.0;
}
vec3 gvrmSh(uvec4 a, uvec4 b, uvec4 c, int j) { return vec3(gvrmShByte(a, b, c, j * 3), gvrmShByte(a, b, c, j * 3 + 1), gvrmShByte(a, b, c, j * 3 + 2)); }
#endif
vec4 getColor() {
    vec4 clr = loadDataColor();
    #if GVRM_SH_DEGREE > 0
        vec4 r; vec3 t; gvrmSkin(r, t);
        // the view direction in the splat's rest frame (the SH are the PLY's)
        vec3 dir = gvrmQRot(vec4(-r.xyz, r.w), normalize(gvrmQRot(r, loadDataCenter().xyz) + t - gvrmCamera));
        float x = dir.x, y = dir.y, z = dir.z;
        uvec4 a = loadSh0(), b = loadSh1(), c = loadSh2();
        vec3 rgb = 0.4886025119029199 * (-y * gvrmSh(a, b, c, 0) + z * gvrmSh(a, b, c, 1) - x * gvrmSh(a, b, c, 2));
        #if GVRM_SH_DEGREE > 1
            float xx = x * x, yy = y * y, zz = z * z, xy = x * y, yz = y * z, xz = x * z;
            rgb += 1.0925484305920792 * xy * gvrmSh(a, b, c, 3) - 1.0925484305920792 * yz * gvrmSh(a, b, c, 4)
                 + 0.31539156525252005 * (2.0 * zz - xx - yy) * gvrmSh(a, b, c, 5) - 1.0925484305920792 * xz * gvrmSh(a, b, c, 6)
                 + 0.5462742152960396 * (xx - yy) * gvrmSh(a, b, c, 7);
            #if GVRM_SH_DEGREE > 2
                rgb += -0.5900435899266435 * y * (3.0 * xx - yy) * gvrmSh(a, b, c, 8) + 2.890611442640554 * xy * z * gvrmSh(a, b, c, 9)
                     - 0.4570457994644658 * y * (4.0 * zz - xx - yy) * gvrmSh(a, b, c, 10)
                     + 0.3731763325901154 * z * (2.0 * zz - 3.0 * xx - 3.0 * yy) * gvrmSh(a, b, c, 11)
                     - 0.4570457994644658 * x * (4.0 * zz - xx - yy) * gvrmSh(a, b, c, 12)
                     + 1.445305721320277 * z * (xx - yy) * gvrmSh(a, b, c, 13) - 0.5900435899266435 * x * (xx - 3.0 * yy) * gvrmSh(a, b, c, 14);
            #endif
        #endif
        clr.rgb = max(clr.rgb + rgb, vec3(0.0));
    #endif
    return clr;
}
`;

export const SKIN_WGSL = `
var gvrmBones: texture_2d<uff>;
uniform gvrmCamera: vec3f;
fn gvrmQMul(a: vec4f, b: vec4f) -> vec4f { return vec4f(a.w * b.xyz + b.w * a.xyz + cross(a.xyz, b.xyz), a.w * b.w - dot(a.xyz, b.xyz)); }
fn gvrmQRot(q: vec4f, v: vec3f) -> vec3f { let t = 2.0 * cross(q.xyz, v); return v + q.w * t + cross(q.xyz, t); }
struct GvrmDq { r: vec4f, t: vec3f };
fn gvrmSkin() -> GvrmDq {
    let sl = loadSkinSlots();
    let w = loadSkinWeights();
    let r0 = textureLoad(gvrmBones, vec2i(i32(sl.x) * 2, 0), 0);
    var r = vec4f(0.0); var d = vec4f(0.0);
    for (var k = 0; k < 4; k++) {
        if (w[k] > 0.0) {
            let rk = textureLoad(gvrmBones, vec2i(i32(sl[k]) * 2, 0), 0);
            let s = select(w[k], -w[k], dot(rk, r0) < 0.0);
            r += s * rk; d += s * textureLoad(gvrmBones, vec2i(i32(sl[k]) * 2 + 1, 0), 0);
        }
    }
    let n = length(r); r /= n; d /= n;
    return GvrmDq(r, 2.0 * gvrmQMul(d, vec4f(-r.xyz, r.w)).xyz);
}
fn getCenter() -> vec3f { let q = gvrmSkin(); return gvrmQRot(q.r, loadDataCenter().xyz) + q.t; }
fn getScale() -> vec3f { return loadDataScale().xyz; }
fn getRotation() -> vec4f { let q = gvrmSkin(); return gvrmQMul(q.r, loadDataRotation()).wxyz; }
#if GVRM_SH_DEGREE > 0
fn gvrmShByte(a: vec4u, b: vec4u, c: vec4u, i: i32) -> f32 {
    var word: u32;
    if (i < 16) { word = a[i >> 2u]; } else if (i < 32) { word = b[(i - 16) >> 2u]; } else { word = c[(i - 32) >> 2u]; }
    return (f32((word >> u32((i & 3) * 8)) & 255u) - 128.0) / 128.0;
}
fn gvrmSh(a: vec4u, b: vec4u, c: vec4u, j: i32) -> vec3f { return vec3f(gvrmShByte(a, b, c, j * 3), gvrmShByte(a, b, c, j * 3 + 1), gvrmShByte(a, b, c, j * 3 + 2)); }
#endif
fn getColor() -> vec4f {
    var clr = loadDataColor();
    #if GVRM_SH_DEGREE > 0
        let q = gvrmSkin();
        let dir = gvrmQRot(vec4f(-q.r.xyz, q.r.w), normalize(gvrmQRot(q.r, loadDataCenter().xyz) + q.t - uniform.gvrmCamera));
        let x = dir.x; let y = dir.y; let z = dir.z;
        let a = loadSh0(); let b = loadSh1(); let c = loadSh2();
        var rgb = 0.4886025119029199 * (-y * gvrmSh(a, b, c, 0) + z * gvrmSh(a, b, c, 1) - x * gvrmSh(a, b, c, 2));
        #if GVRM_SH_DEGREE > 1
            let xx = x * x; let yy = y * y; let zz = z * z; let xy = x * y; let yz = y * z; let xz = x * z;
            rgb += 1.0925484305920792 * xy * gvrmSh(a, b, c, 3) - 1.0925484305920792 * yz * gvrmSh(a, b, c, 4)
                 + 0.31539156525252005 * (2.0 * zz - xx - yy) * gvrmSh(a, b, c, 5) - 1.0925484305920792 * xz * gvrmSh(a, b, c, 6)
                 + 0.5462742152960396 * (xx - yy) * gvrmSh(a, b, c, 7);
            #if GVRM_SH_DEGREE > 2
                rgb += -0.5900435899266435 * y * (3.0 * xx - yy) * gvrmSh(a, b, c, 8) + 2.890611442640554 * xy * z * gvrmSh(a, b, c, 9)
                     - 0.4570457994644658 * y * (4.0 * zz - xx - yy) * gvrmSh(a, b, c, 10)
                     + 0.3731763325901154 * z * (2.0 * zz - 3.0 * xx - 3.0 * yy) * gvrmSh(a, b, c, 11)
                     - 0.4570457994644658 * x * (4.0 * zz - xx - yy) * gvrmSh(a, b, c, 12)
                     + 1.445305721320277 * z * (xx - yy) * gvrmSh(a, b, c, 13) - 0.5900435899266435 * x * (xx - 3.0 * yy) * gvrmSh(a, b, c, 14);
            #endif
        #endif
        clr = vec4f(max(clr.rgb + rgb, vec3f(0.0)), clr.a);
    #endif
    return clr;
}
`;
