/** Shared GLSL: colour spaces, skin optics, spherical-harmonics light. */
const COMMON = /* glsl */ `
precision highp float;
const float EPS = 0.004;
// Optical-density axes: melanin (extinction ∝ λ^-3.33), haemoglobin (visible bands), achromatic shading.
const mat3 DYE = mat3(0.33, 0.48, 0.81,  0.15, 0.77, 0.62,  0.5773, 0.5773, 0.5773);
const mat3 UNDYE = mat3(-0.66050, -1.45310, 2.48732,  -2.06957, 2.11361, 0.63384,  2.73007, -0.66050, -1.38896); // inverse of DYE
vec3 toLinear(vec3 c) { return mix(c / 12.92, pow((c + 0.055) / 1.055, vec3(2.4)), step(0.04045, c)); }
vec3 toSrgb(vec3 c) { c = clamp(c, 0.0, 1.0); return mix(c * 12.92, 1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055, step(0.0031308, c)); }
vec3 toDye(vec3 lin) { return UNDYE * -log(lin + EPS); }
vec3 fromDye(vec3 d) { return exp(-(DYE * d)) - EPS; }
vec3 ghost(vec3 rgb) { return vec3(dot(rgb, vec3(0.3, 0.59, 0.11)) * 0.78 + 0.12); } // what untreated areas look like under an analysis lens
float soft(float l) { return 0.5 * (l + 0.78 + sqrt((l - 0.78) * (l - 0.78) + 0.03)); } // light with a floor, for surfaces no photo faces
/** Skin of the shaved head. t: tone the side photos show in front of the ear, and how far the head is turned towards them. */
vec3 shell(float l, float down, vec3 front, vec4 t) { float s = soft(l); return mix(front * s, t.rgb * clamp(0.55 + 0.5 * s, 0.85, 1.12), t.a) * (1.0 - 0.28 * smoothstep(0.05, 0.75, down)); }
float sh(float c[9], vec3 n) {
  return c[0] + c[1] * n.x + c[2] * n.y + c[3] * n.z + c[4] * n.x * n.y + c[5] * n.y * n.z + c[6] * (3.0 * n.z * n.z - 1.0) + c[7] * n.x * n.z + c[8] * (n.x * n.x - n.y * n.y);
}
`;

export const QUAD_VS = /* glsl */ `
out vec2 vUv; void main() { vUv = position.xy * 0.5 + 0.5; gl_Position = vec4(position.xy, 0.0, 1.0); }`;

/** Writes geometry into its own texture space: used for the skin mask and for fusing views into the atlas. */
export const MASK_VS = /* glsl */ `
in float aSkin; out float vSkin; void main() { vSkin = aSkin; gl_Position = vec4(uv * 2.0 - 1.0, 0.0, 1.0); }`;
export const MASK_FS = `precision highp float; in float vSkin; out vec4 o; void main() { o = vec4(vec3(vSkin), 1.0); }`;

export const SPLIT_FS = COMMON + /* glsl */ `
uniform sampler2D uPhoto, uMask; in vec2 vUv; out vec4 o;
void main() { float m = texture(uMask, vUv).r; o = vec4(toDye(toLinear(texture(uPhoto, vUv).rgb)) * m, m); }`;

/** Rejects hair, brows and make-up: compares a 2 mm neighbourhood against the subject's own skin statistics. */
export const GATE_FS = COMMON + /* glsl */ `
uniform sampler2D uRaw, uSoft; uniform vec3 uRef; in vec2 vUv; out vec4 o;
void main() {
  vec4 r = texture(uRaw, vUv), s = texture(uSoft, vUv); vec3 d = s.rgb / max(s.a, 1e-3) - uRef;
  float g = (1.0 - smoothstep(0.55, 0.95, abs(d.x))) * (1.0 - smoothstep(0.65, 1.0, abs(d.y))) * (1.0 - smoothstep(0.85, 1.4, d.z));
  g = max(g, (1.0 - smoothstep(-0.45, -0.2, d.z)) * (1.0 - smoothstep(0.9, 1.3, abs(d.x)))); // shine is skin too
  o = r * mix(0.004, 1.0, g);
}`;

export const BLUR_FS = /* glsl */ `precision highp float;
uniform sampler2D uTex; uniform vec2 uStep; uniform float uSigma; in vec2 vUv; out vec4 o;
void main() {
  vec4 sum = texture(uTex, vUv); float w = 1.0; int r = int(ceil(uSigma * 2.6));
  for (int i = 1; i <= 24; i++) { if (i > r) break; float x = float(i), k = exp(-0.5 * x * x / (uSigma * uSigma)); sum += k * (texture(uTex, vUv + uStep * x) + texture(uTex, vUv - uStep * x)); w += 2.0 * k; }
  o = sum / w;
}`;

export const FUSE_VS = /* glsl */ `
in vec2 uvA, uvB, uvC; in float aSkin; out vec2 vA, vB, vC; out vec3 vN, vP; out float vOpen;
void main() { vP = position; vOpen = 1.0 - aSkin; vA = uvA; vB = uvB; vC = uvC; vN = normal; gl_Position = vec4(uv * 2.0 - 1.0, 0.0, 1.0); }`;
export const FUSE_FS = COMMON + /* glsl */ `
uniform sampler2D uA, uB, uC; uniform mat3 uRA, uRB, uRC; uniform vec3 uGainB, uGainC; uniform int uCount; uniform float uSh[9]; uniform vec3 uSkin; uniform bool uTurn; // false: the frontal photo alone; true: texture for a head turned towards the other photos
in vec2 vA, vB, vC; in vec3 vN, vP; in float vOpen; out vec4 o;
float vis(mat3 R, vec2 p) { float z = (R * normalize(vN)).z; vec2 e = smoothstep(0.0, 0.03, p) * smoothstep(0.0, 0.03, 1.0 - p); return pow(smoothstep(0.12, 0.85, z), 1.6) * e.x * e.y; }
float seen(mat3 R, vec2 p) { vec2 e = smoothstep(0.0, 0.03, p) * smoothstep(0.0, 0.03, 1.0 - p); return smoothstep(0.0, 0.3, (R * normalize(vN)).z) * e.x * e.y; } // shown from where it was taken, so grazing angles are fine
void main() {
  float a = max(vis(uRA, vA) * 1.35, max(vOpen * 0.8, 0.3 * smoothstep(-0.35, 0.05, (uRA * normalize(vN)).z))), b = 0.0, c = 0.0;
  if (uTurn) { // the outline itself still comes from the front, where the side view already shows what lies behind it
    float off = smoothstep(1.5, 5.0, abs(vP.x)); a = max(vis(uRA, vA), 0.5 * vOpen) * 0.3 + 0.05; b = seen(uRB, vB) * off; c = uCount > 2 ? seen(uRC, vC) * off : 0.0;
  }
  // sharpen the blend so that detail comes from one photograph at a time
  float m = max(a, max(b, c)); vec3 w = pow(vec3(a, b, c) / max(m, 1e-4), vec3(4.0)); w /= max(w.x + w.y + w.z, 1e-5);
  vec3 col = toLinear(texture(uA, vA).rgb) * w.x * (uTurn ? 0.86 : 1.0); // the nose bridge shines in frontal light
  if (uCount > 1) col += toLinear(texture(uB, vB).rgb) * uGainB * w.y;
  if (uCount > 2) col += toLinear(texture(uC, vC).rgb) * uGainC * w.z;
  // alpha: how far the photographs can be trusted here. Grazing views smear, so the hair remover rebuilds those parts too
  vec3 fill = uSkin * max(sh(uSh, normalize(uRA * vN)), 0.05); float sure = max(max(vis(uRA, vA), vOpen), max(b, c));
  o = vec4(toSrgb(mix(fill, col, smoothstep(0.02, uTurn ? 0.04 : 0.22, m))), smoothstep(0.06, 0.3, sure));
}`;

/** What `dehair` needs to know about every texel of the atlas. */
export const GUIDE_VS = /* glsl */ `in float aSkin; out vec3 vN, vP; out float vS; void main() { vN = normal; vP = position; vS = aSkin; gl_Position = vec4(uv * 2.0 - 1.0, 0.0, 1.0); }`;
export const GUIDE_FS = COMMON + /* glsl */ `uniform float uSh[9]; uniform mat3 uR; uniform vec3 uMap; in vec3 vN, vP; in float vS; out vec4 o;
void main() { o = vec4(max(sh(uSh, normalize(uR * vN)), 0.05) * 0.5, vS, (vP.y - uMap.x) / uMap.y, max(abs(vP.x) / uMap.z, 0.008)); }`;
export const COPY_FS = /* glsl */ `precision highp float; uniform sampler2D uTex; in vec2 vUv; out vec4 o; void main() { o = texture(uTex, vUv); }`;
/** Lays the reconstructed skin over the hair and gives it a trace of pores, so it does not look airbrushed. */
export const BALD_FS = /* glsl */ `precision highp float; uniform sampler2D uTex, uFill, uGain; uniform float uMm; in vec2 vUv; out vec4 o;
float h(vec2 p) { return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453); }
float v(vec2 p) { vec2 i = floor(p), f = fract(p); f *= f * (3.0 - 2.0 * f); return mix(mix(h(i), h(i + vec2(1, 0)), f.x), mix(h(i + vec2(0, 1)), h(i + 1.0), f.x), f.y) - 0.5; }
void main() { vec4 c = texture(uTex, vUv), f = texture(uFill, vUv); vec2 p = vUv * uMm; c.rgb *= pow(texture(uGain, vUv).rgb * 2.0, vec3(1.0 / 2.2)); f.rgb *= 1.0 + 0.035 * v(p * 2.3) + 0.018 * v(p * 0.9 + 7.0); o = vec4(mix(c.rgb, f.rgb, f.a), 1.0); }`;

const SURFACE_VS = /* glsl */ `
uniform bool uFlat; uniform mat3 uR; uniform vec2 uSize, uEyeSize; uniform float uAmt;
in vec3 aDisp, aNormal1; in vec4 aFxA, aFxB; in vec2 aEye; in float aSkin, aRim;
out float vRim; out vec3 vP0; out vec2 vUv, vE; out vec3 vN0, vN1; out vec4 vFxA, vFxB; out float vSkin, vDev, vFace;
void main() {
  vec3 d = aDisp * uAmt, p = position + d, dc = uR * d;
  vRim = aRim; vP0 = position; vUv = uv; vE = vec2(aEye.x, -aEye.y) * uEyeSize; vSkin = aSkin; vFxA = aFxA * uAmt; vFxB = aFxB * uAmt;
  vN0 = uR * normal; vN1 = uR * mix(normal, aNormal1, uAmt); vDev = dot(d, normal); vFace = normalize(normalMatrix * mix(normal, aNormal1, uAmt)).z;
  if (uFlat) p = vec3(vec2(uv.x, -uv.y) * uSize + dc.xy, (uR * p).z);
  gl_Position = projectionMatrix * modelViewMatrix * vec4(p, 1.0);
}`;
export const SKIN_VS = SURFACE_VS;

/** Which photograph shows a spot best from here: the one that saw it most squarely, weighed by how close the viewer is to where it was taken. */
const SHARE = /* glsl */ `uniform float uMix; uniform vec2 uDir;
float share(vec3 n) { if (uMix > 0.999) return 1.0; float s = pow(max(abs(n.x) * uDir.x + n.z * uDir.y, 0.0), 4.0) * uMix, f = pow(max(n.z, 0.05), 4.0) * (1.0 - uMix); return s / (s + f); }
const vec3 EYE_N = vec3(0.3, 0.0, 0.95); // eye, lids and lashes must come from one photo
`;

const EYE_LIB = /* glsl */ `
struct Eye { vec2 o, ex, ey; float len; vec3 up, lo; vec2 iris; float r; };
vec2 eyeLocal(Eye e, vec2 p) { p -= e.o; return vec2(dot(p, e.ex) / e.len, dot(p, e.ey)); }
float lidCurve(vec3 c, float t) { float u = clamp(t, 0.0, 1.0); return u * (1.0 - u) * (c.x + u * (c.y + u * c.z)); }
`;

export const SKIN_FS = COMMON + SHARE + EYE_LIB + /* glsl */ `
uniform sampler2D uPhoto, uL0, uL1, uL2, uL3; uniform float uSh[9]; uniform vec3 uRef, uSkinRgb; uniform float uAmt; uniform int uLens; uniform Eye uEye[2]; uniform vec2 uCrease, uEyeMm, uLeak, uSpread; uniform bool uFlat, uRing, uProfile; uniform vec4 uTone;
in float vRim; in vec3 vP0; in vec2 vUv, vE; in vec3 vN0, vN1; in vec4 vFxA, vFxB; in float vSkin, vDev, vFace; out vec4 o;

vec4 level(sampler2D t) { vec4 v = texture(t, vUv); return vec4(v.rgb / max(v.a, 1e-4), v.a); }
vec2 excess(vec2 v) { return 0.5 * (v + sqrt(v * v + 0.0025)) - 0.012; } // max(v, 0) without the kink
float hash(float x) { return fract(sin(x * 91.7) * 4375.5); }
float wave(float x) { float i = floor(x), f = fract(x); return mix(hash(i), hash(i + 1.0), f * f * (3.0 - 2.0 * f)); }

/** x: crease shading (optical density), y: how much of the native fold to erase, z: smooth pretarsal platform */
vec3 lidFold(Eye e, float width, float start) {
  vec2 l = eyeLocal(e, vE); float t = l.x;
  if (t < -0.12 || t > 1.3 || width < 0.05) return vec3(0.0);
  float tail = t > 1.0 ? -(e.up.x + e.up.y + e.up.z) * (t - 1.0) * 0.45 : 0.0;
  float y = l.y - lidCurve(e.up, t) - tail;
  float open = mix(min(start, width), width, smoothstep(0.0, 0.42, t)) * (1.0 - 0.32 * smoothstep(0.72, 1.12, t));
  float d = y - open - 0.12 - 0.10 * (wave(t * 9.0) - 0.5), on = smoothstep(0.0, 0.8, width), infold = 1.0 - smoothstep(0.2, 1.2, start);
  float ends = smoothstep(-0.06, 0.12, t - 0.10 * infold) * (1.0 - smoothstep(0.96, 1.2, t)), n = 0.8 + 0.4 * wave(t * 23.0);
  // the fold overhangs: crisp upper lip, soft contact shadow falling on the pretarsal skin below it
  float w = 0.26 + 0.05 * min(width, 3.0), core = d > 0.0 ? exp(-pow(d / w, 2.0)) : exp(-pow(d / (w * 1.5), 2.0));
  float line = core * 0.50 * n + (d < 0.0 ? 0.20 * exp(d / 0.8) : 0.20 * exp(-pow(d / 0.5, 2.0)));
  float under = 0.0, roll = exp(-pow((d - 1.25) / 0.8, 2.0)) * 0.09;
  float erase = on * smoothstep(0.7, 1.3, y) * (1.0 - smoothstep(6.5, 10.0, y)) * smoothstep(-0.1, 0.02, t) * (1.0 - smoothstep(1.1, 1.3, t));
  float plat = on * smoothstep(0.5, 0.9, y) * (1.0 - smoothstep(-0.5, 0.0, d)) * ends;
  return vec3((line + under - roll) * ends * on, erase, plat);
}
vec3 diverge(float x) { vec3 lo = vec3(0.10, 0.32, 0.66), hi = vec3(0.78, 0.16, 0.18), mid = vec3(0.93); return x < 0.0 ? mix(mid, lo, pow(min(-x, 1.0), 0.7)) : mix(mid, hi, pow(min(x, 1.0), 0.7)); }

void main() {
  vec3 n0 = normalize(vN0), n1 = normalize(vN1);
  float light0 = max(sh(uSh, n0), 0.06), light1 = max(sh(uSh, n1), 0.06);

  vec3 src = texture(uPhoto, vUv).rgb, x = toDye(toLinear(src));
  vec4 a = level(uL0), b = level(uL1), c = level(uL2), d = level(uL3);
  float skin = smoothstep(0.25, 0.8, a.a) * vSkin;
  vec3 fine = x - a.rgb, small = a.rgb - b.rgb, mid = b.rgb - c.rgb, large = c.rgb - d.rgb;
  // strong large-scale edges are anatomy (alar groove, jaw shadow), not lesions: leave them alone
  float keep = 1.0 - smoothstep(0.35, 0.8, abs(mid.z) + abs(large.z) * 0.6);
  // detail bands may stop at a hair; slow tone changes need a slow edge or the border of brows and nostrils would show
  float slow = smoothstep(0.25, 1.0, c.a) * smoothstep(0.1, 1.0, min(b.a, vSkin));
  vec4 A = vFxA * skin, B = vFxB * slow; float wrinkle = A.x, fold = A.y * slow, tex = A.z * mix(0.35, 1.0, keep), scar = A.w * keep;
  vec3 pos = max(mid, 0.0), y = x;

  // geometry of the surface: lines, folds, pores, scars. Light scattered inside a groove turns red, so all three channels move together
  const vec3 OD = vec3(0.54, 0.51, 0.577); // mean optical density of a (melanin, haemoglobin, shade) triple
  float ls = dot(small, OD), lm = dot(mid, OD), line = smoothstep(0.008, 0.05, ls + 0.5 * max(lm, 0.0)), clear = wrinkle * mix(0.7, 1.0, keep) * smoothstep(0.55, 0.95, b.a) * smoothstep(0.4, 0.8, c.a);
  y -= clear * (0.95 * max(small, 0.0) + mix(0.25, 0.95, line) * max(fine, 0.0) + 0.92 * pos * line + vec3(0.0, 0.0, 0.45 * min(small.z, 0.0) + 0.5 * min(mid.z, 0.0) + 0.3 * max(large.z, 0.0)));
  y -= fold * (vec3(0.75, 0.75, 0.8) * pos + vec3(0.55, 0.55, 0.75) * max(large, 0.0) + 0.4 * max(small, 0.0));
  y -= tex * vec3(0.7, 0.7, 1.0) * (0.72 * small + 0.4 * fine);
  y -= scar * vec3(0.6, 0.6, 1.0) * (0.85 * small + 0.8 * mid + 0.25 * fine);
  // pigment: excess over the subject's clear skin, after removing the warmth that belongs to shadows
  vec2 blot = excess(large.xy - uLeak * large.z), base = excess(d.xy - uRef.xy - uLeak * (d.z - uRef.z));
  // soft shrinkage: whatever is left of a spot still falls off monotonically, so no ring remains around it
  float q0 = max(small.x + mid.x, 1e-4) / 0.03, lesion = (1.0 - (1.0 - exp(-q0)) / q0) * B.x;
  y -= lesion * max(small + mid, vec3(0.0)) * vec3(0.95, 0.6, 0.75) + B.x * 0.3 * vec3(blot.x, 0.0, 0.0);
  y.y -= B.y * (0.8 * blot.y + 0.8 * excess(mid.xy - uLeak * mid.z).y + 0.6 * max(small.y, 0.0) + 0.6 * base.y + 0.03);
  y.x -= B.z * (0.85 * blot.x + 0.5 * excess(mid.xy - uLeak * mid.z).x + 0.65 * base.x + 0.035);
  y.z -= B.z * 0.035;

  // double-eyelid fold
  if (uCrease.x > 0.0) {
    vec3 f = lidFold(uEye[0], uCrease.x * uAmt, uCrease.y) + lidFold(uEye[1], uCrease.x * uAmt, uCrease.y);
    y.z -= f.y * clamp(0.85 * max(small.z, 0.0) + 0.85 * max(mid.z, 0.0) + 0.35 * max(large.z, 0.0), 0.0, 0.9) * smoothstep(0.02, 0.4, a.a);
    y.z -= f.z * 0.05; y += vec3(0.16, 0.24, 0.85) * f.x;
  }

  vec3 lin = fromDye(y);
  // ratio-image relighting: same photograph, new surface normals
  lin *= clamp(light1 / light0, 0.55, 1.7);
  // hydrated stratum corneum: broader, brighter highlights where the photo already catches light
  float gloss = B.w * (0.35 + 0.65 * smoothstep(0.02, 0.30, -(large.z + 0.7 * mid.z)));
  float lobe = pow(clamp(light1 / (max(uSh[0], 0.1) * 1.45), 0.0, 1.4), 5.0);
  lin += gloss * lobe * 0.075 * vec3(1.0, 0.985, 0.96) * (1.0 - 1.6 * clamp(fine.z + small.z, -0.3, 0.4));
  if (!uFlat) lin = mix(shell(light1, -n1.y, uSkinRgb, uTone), lin, smoothstep(0.0, 0.9, vRim)); // bust: hand over to the head shell
  vec3 rgb = toSrgb(lin);

  if (uLens == 1) { float g = dot(rgb, vec3(0.3, 0.59, 0.11)), q = vDev / 6.0; rgb = mix(ghost(rgb), diverge(q) * (0.35 + 0.75 * g), smoothstep(0.02, 0.16, abs(q)) * 0.85 * (uRing ? vSkin : 1.0)); }
  else if (uLens == 2 || uLens == 3) { // pigment relative to this person's own median, in units of their own spread
    vec3 q = mix(y - fine, y - fine - small, 0.35) - uRef; float ds = clamp(q.z, -0.5, 1.0), v = uLens == 2 ? (q.x - uLeak.x * ds) / uSpread.x : (q.y - uLeak.y * ds) / uSpread.y, k = smoothstep(-2.2, 4.6, v);
    vec3 lo = uLens == 2 ? vec3(0.96, 0.90, 0.82) : vec3(0.97, 0.91, 0.89), hi = uLens == 2 ? vec3(0.30, 0.16, 0.08) : vec3(0.62, 0.05, 0.10);
    float shade = 1.0 - 0.30 * smoothstep(-0.2, 1.4, q.z);
    rgb = mix(ghost(rgb), mix(lo, hi, k) * shade, smoothstep(0.1, 0.9, b.a) * smoothstep(0.1, 0.9, vSkin));
  }
  vec2 edge = min(vUv, 1.0 - vUv) * uEyeMm; float alpha = smoothstep(0.0, 14.0, min(edge.x, edge.y));
  if (uProfile && !uRing) alpha *= smoothstep(0.02, 0.3, n0.z); // the outline itself belongs to the photo below, which moves along
  if (!uFlat) { float eye = 0.0; for (int i = 0; i < 2; i++) { vec2 l = eyeLocal(uEye[i], vE); l = vec2((l.x - 0.55) * uEye[i].len, l.y - 1.0); eye = max(eye, 1.0 - smoothstep(0.75, 1.25, length(l / vec2(25.0, 11.0)))); } alpha = share(normalize(mix(n0, EYE_N, eye))); }
  o = vec4(rgb, alpha);
}`;

/** Eye opening: the globe stays where it is while the lids move over it; newly exposed parts are reconstructed. */
export const EYE_VS = /* glsl */ `
uniform bool uFlat; uniform mat3 uR; uniform vec2 uSize; uniform float uAmt;
in vec3 aDisp; in vec4 aLid; in float aLift; out vec2 vP; out vec4 vLid; out float vLift;
void main() {
  vec3 d = aDisp * uAmt, p = position + d, dc = uR * d; vP = vec2(uv.x, -uv.y) * uSize + dc.xy; vLid = aLid; vLift = aLift * uAmt;
  if (uFlat) p = vec3(vP, (uR * p).z);
  gl_Position = projectionMatrix * modelViewMatrix * vec4(p, 1.0);
}`;
export const EYE_FS = COMMON + SHARE + EYE_LIB + /* glsl */ `
uniform sampler2D uPhoto; uniform vec2 uSize; uniform Eye uEye[2]; uniform float uAmt; uniform int uLens; uniform vec3 uIris[20], uSclera[2]; uniform vec4 uCanthi; // (inner, outer) t after surgery, per eye
in vec2 vP; in vec4 vLid; in float vLift; out vec4 o; // vLid: row 0 top..1 bottom, opening height before / after (mm), eye index
vec3 pick(Eye e, vec2 l) { vec2 p = e.o + e.ex * l.x * e.len + e.ey * l.y; return toLinear(texture(uPhoto, vec2(p.x, -p.y) / uSize).rgb); }
void main() {
  Eye e = uEye[int(vLid.w + 0.5)]; vec2 can = vLid.w < 0.5 ? uCanthi.xy : uCanthi.zw;
  float tin = can.x * uAmt, tout = 1.0 + (can.y - 1.0) * uAmt, gap = mix(vLid.y, vLid.z, uAmt);
  vec2 l = eyeLocal(e, vP); float t = l.x, h = l.y, dTop = vLid.x * gap, dBot = (1.0 - vLid.x) * gap;
  float zi = 1.0 - smoothstep(tin, 0.17, t), zo = smoothstep(0.83, tout, t);
  float ts = t < 0.5 ? mix(t, 0.17 - (0.17 - t) * 0.17 / (0.17 - tin), step(t, 0.17)) : mix(t, 0.83 + (t - 0.83) * 0.17 / (tout - 0.83), step(0.83, t));
  float top = lidCurve(e.up, ts), bot = lidCurve(e.lo, ts), z = max(zi, zo) * smoothstep(0.0, 0.02, abs(tin) + abs(tout - 1.0));
  float hs = mix(h, mix(top, bot, vLid.x), z);
  float raise = vLift, act = smoothstep(0.05, 0.3, raise) * (1.0 - z);
  float opened = smoothstep(0.02, 0.2, gap - vLid.y - raise); // lower lid moved down
  vec3 c = pick(e, vec2(ts, mix(hs, max(hs, bot + 0.45 * exp(min((hs - bot - 0.45) / 0.45, 0.0))), opened)));
  if (act > 0.0) {
    int k = int(vLid.w + 0.5); float r = length(vec2(ts * e.len, h) - e.iris) / e.r, q = clamp(r / 1.15 * 10.0 - 0.5, 0.0, 9.0), i0 = floor(q);
    vec3 ring = mix(uIris[k * 10 + int(i0)], uIris[k * 10 + int(min(i0 + 1.0, 9.0))], q - i0), globe = mix(ring, uSclera[k], smoothstep(1.0, 1.12, r));
    // prefer real texture mirrored from the lower half of the globe where the photo shows it
    float hm = 2.0 * e.iris.y - h, seen = smoothstep(bot + 0.5, bot + 1.5, hm) * (1.0 - smoothstep(top - 2.2, top - 1.4, hm));
    vec3 mirror = mix(globe, pick(e, vec2(ts, hm)), seen * 0.75) * mix(0.72, 1.0, smoothstep(0.6, 3.2, dTop));
    vec3 lid = pick(e, vec2(ts, h - raise));
    c = mix(c, mirror, act * smoothstep(top - 1.9, top - 0.9, h));
    c = mix(c, lid, act * (1.0 - smoothstep(0.5, 1.7, dTop)));
  }
  vec3 rgb = toSrgb(c);
  if (uLens > 0) rgb = ghost(rgb);
  o = vec4(rgb, share(EYE_N));
}`;

export const HEAD_VS = /* glsl */ `
uniform mat3 uR; uniform float uAmt; in vec3 aDisp, aNormal1; in float aFar; out vec3 vN; out float vFace, vFar, vNeck;
void main() { vNeck = smoothstep(-88.0, -128.0, position.y); vec3 d = aDisp * uAmt, n = mix(normal, aNormal1, uAmt); vN = uR * n; vFar = aFar; vFace = normalize(normalMatrix * n).z; gl_Position = projectionMatrix * modelViewMatrix * vec4(position + d, 1.0); }`;
export const HEAD_FS = COMMON + /* glsl */ `
uniform float uSh[9]; uniform vec3 uSkinRgb; uniform vec4 uTone; uniform int uLens; in vec3 vN; in float vFace, vFar, vNeck; out vec4 o;
void main() {
  // the shaved scalp, ears and neck continue the person's own skin tone, a touch paler away from the face
  float l = max(sh(uSh, normalize(vN)), 0.05), far = smoothstep(2.0, 48.0, vFar), rim = mix(1.0, 0.82 + 0.18 * smoothstep(0.0, 0.6, abs(vFace)), uLens == 0 ? far : 1.0);
  vec3 c = uLens == 0 ? shell(l, -normalize(vN).y, uSkinRgb, uTone) : vec3(0.60, 0.585, 0.565) * soft(l);
  o = vec4(toSrgb(mix(c, vec3(dot(c, vec3(0.3, 0.59, 0.11))), uLens == 0 ? far * 0.12 : 0.0) * rim * (1.0 - 0.16 * vNeck)), 1.0); // the jaw shades the neck
}`;

/** Photograph (static part), the soft halo behind it, and the ring that carries contour changes into the background. */
export const PLATE_VS = /* glsl */ `uniform vec2 uSize; uniform mat3 uR; uniform float uAmt; in vec3 aDisp; out vec2 vUv; void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(vec2(uv.x, -uv.y) * uSize + (uR * aDisp).xy * uAmt, position.z, 1.0); }`;
export const PLATE_FS = COMMON + /* glsl */ `
uniform sampler2D uPhoto; uniform int uLens; uniform vec2 uSize; in vec2 vUv; out vec4 o;
void main() {
  vec3 c = texture(uPhoto, vUv).rgb; if (uLens > 0) c = ghost(c);
  vec2 e = min(vUv, 1.0 - vUv) * uSize; o = vec4(c, smoothstep(0.0, 14.0, min(e.x, e.y)));
}`;
export const HALO_FS = /* glsl */ `precision highp float;
uniform sampler2D uPhoto; uniform vec3 uBack; uniform vec4 uMap; uniform int uLens; in vec2 vUv; out vec4 o;
float n(vec2 p) { return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453); }
void main() {
  vec2 p = vUv * uMap.xy + uMap.zw; vec3 c = vec3(0.0); float w = 0.0;
  for (int i = -2; i <= 2; i++) for (int j = -2; j <= 2; j++) { float k = exp(-0.35 * float(i * i + j * j)); c += k * textureLod(uPhoto, clamp(p + vec2(i, j) * 0.045, 0.02, 0.98), 6.0).rgb; w += k; }
  c /= w; if (uLens > 0) c = vec3(dot(c, vec3(0.3, 0.59, 0.11)));
  o = vec4(mix(c, uBack, 0.42) + (n(gl_FragCoord.xy) - 0.5) / 160.0, 1.0);
}`;
export const STUDIO_FS = /* glsl */ `precision highp float; uniform vec3 uBack; uniform float uAspect; in vec2 vUv; out vec4 o;
float n(vec2 p) { return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453); }
void main() { vec2 p = (vUv - vec2(0.5, 0.56)) * vec2(uAspect, 1.0); float r = 1.0 - smoothstep(0.0, 0.95, length(p)); o = vec4(uBack * mix(0.80, 1.05, r) + (n(gl_FragCoord.xy) - 0.5) / 160.0, 1.0); }`;
