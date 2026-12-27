import * as THREE from 'three';
import { fitLinear, median } from '../core/math';
import type { Face } from '../core/reconstruct';
import { topology as T } from '../core/topology';
import { BLUR_FS, GATE_FS, MASK_FS, MASK_VS, QUAD_VS, SPLIT_FS } from './shaders';

/** Band limits in millimetres. Physical units make the analysis independent of photo resolution. */
export const BANDS_MM = [0.45, 1.5, 4.5, 14] as const;

const UNDYE = (() => { // CPU twin of the shader constant
  const a = [0.33, 0.15, 0.5773, 0.48, 0.77, 0.5773, 0.81, 0.62, 0.5773], [m, h, s, m1, h1, s1, m2, h2, s2] = a;
  const d = m * (h1 * s2 - s1 * h2) - h * (m1 * s2 - s1 * m2) + s * (m1 * h2 - h1 * m2);
  return [h1 * s2 - s1 * h2, s * h2 - h * s2, h * s1 - s * h1, s1 * m2 - m1 * s2, m * s2 - s * m2, s * m1 - m * s1, m1 * h2 - h1 * m2, h * m2 - m * h2, m * h1 - h * m1].map((x) => x / d);
})();
const lin = (c: number) => { c /= 255; return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; };
export const dye = (r: number, g: number, b: number) => { const o = [r, g, b].map((c) => -Math.log(c + 0.004)); return [0, 3, 6].map((k) => UNDYE[k] * o[0] + UNDYE[k + 1] * o[1] + UNDYE[k + 2] * o[2]); };

export interface Statistics { ref: THREE.Vector3; skin: THREE.Vector3; sh: number[]; leak: THREE.Vector2; spread: THREE.Vector2; brightness: number; evenness: number; clipped: number }

/** Subject-specific skin reference and a 2nd-order spherical-harmonics light, both estimated from the photo. */
export function analyse(image: CanvasImageSource, face: Face, k: number, skin: Float32Array): Statistics {
  const v = face.views[k], w = Math.max(24, Math.round(v.width / v.ppm / 3)), h = Math.max(24, Math.round(v.height / v.ppm / 3)); // ≈3 mm per pixel
  const c = document.createElement('canvas'); c.width = w; c.height = h;
  const g = c.getContext('2d', { willReadFrequently: true })!; g.imageSmoothingQuality = 'high';
  let src: CanvasImageSource = image, sw = v.width, sh = v.height;
  while (sw > w * 2.5) { // halve step by step: drawImage alone would alias
    const t = document.createElement('canvas'); t.width = Math.round(sw / 2); t.height = Math.round(sh / 2);
    const q = t.getContext('2d')!; q.imageSmoothingQuality = 'high'; q.drawImage(src, 0, 0, t.width, t.height); src = t; sw = t.width; sh = t.height;
  }
  g.drawImage(src, 0, 0, w, h);
  const d = g.getImageData(0, 0, w, h).data, R = v.R, N = face.normal, samples: { n: number[]; rgb: number[]; dye: number[]; w: number }[] = [];
  let clipped = 0;
  for (let i = 0; i < T.count; i++) {
    const nx = N[i * 3], ny = N[i * 3 + 1], nz = N[i * 3 + 2], z = R[6] * nx + R[7] * ny + R[8] * nz;
    if (skin[i] < 0.7 || z < 0.15) continue;
    const x = Math.floor(v.uv[i * 2] * w), y = Math.floor(v.uv[i * 2 + 1] * h);
    if (x < 0 || y < 0 || x >= w || y >= h) continue;
    const p = (y * w + x) * 4, rgb = [lin(d[p]), lin(d[p + 1]), lin(d[p + 2])];
    if (Math.max(d[p], d[p + 1], d[p + 2]) > 250 || Math.max(d[p], d[p + 1], d[p + 2]) < 12) clipped++;
    samples.push({ n: [R[0] * nx + R[1] * ny + R[2] * nz, R[3] * nx + R[4] * ny + R[5] * nz, z], rgb, dye: dye(rgb[0], rgb[1], rgb[2]), w: face.area[i] });
  }
  if (samples.length < 200) throw new Error('not enough visible skin');
  // central cheeks/forehead/nose first, then reject hair and shadow outliers
  const core = samples.filter((s) => s.n[2] > 0.6), ref = [0, 1, 2].map((j) => median(core.map((s) => s.dye[j])));
  const good = samples.filter((s) => Math.abs(s.dye[0] - ref[0]) < 0.6 && Math.abs(s.dye[1] - ref[1]) < 0.5 && s.dye[2] - ref[2] < 0.75);
  const col = [0, 1, 2].map((j) => median(good.map((s) => s.rgb[j]))), lum = (r: number[]) => 0.3 * r[0] + 0.59 * r[1] + 0.11 * r[2], L0 = lum(col);
  const phi = ([x, y, z]: number[]) => [1, x, y, z, x * y, y * z, 3 * z * z - 1, x * z, x * x - y * y];
  let weights = good.map((s) => s.w), sol: Float64Array = new Float64Array(9);
  for (let it = 0; it < 4; it++) { // robust: spots, hair strands and cast shadows lose influence
    const total = weights.reduce((a, b) => a + b, 0);
    sol = fitLinear(good.map((s, i): [number[], number, number] => [phi(s.n), lum(s.rgb) / L0, weights[i] / total]), 9, 0.004);
    weights = good.map((s) => { const e = Math.abs(phi(s.n).reduce((a, b, j) => a + b * sol[j], 0) - lum(s.rgb) / L0); return s.w / (1 + (e / 0.12) ** 2); });
  }
  // shadows are redder than lit skin (inter-reflection): regress that out of the pigment maps
  const slope = (j: number) => { let a = 0, b = 0; for (const s of good) { const x = s.dye[2] - ref[2]; a += x * (s.dye[j] - ref[j]); b += x * x; } return Math.max(-0.2, Math.min(0.8, a / (b + 1e-6))); };
  const leak = [slope(0), slope(1)], spread = [0, 1].map((j) => 1.48 * median(good.map((s) => Math.abs(s.dye[j] - ref[j] - leak[j] * (s.dye[2] - ref[2])))));
  const side = (sg: number) => median(good.filter((s) => s.n[0] * sg > 0.25).map((s) => lum(s.rgb))) || L0, a = side(1), b = side(-1);
  return { ref: new THREE.Vector3(...ref), skin: new THREE.Vector3(...col), sh: [...sol], leak: new THREE.Vector2(...leak), spread: new THREE.Vector2(Math.max(0.05, spread[0]), Math.max(0.04, spread[1])), brightness: L0, evenness: Math.min(a, b) / Math.max(a, b), clipped: clipped / Math.max(1, samples.length) };
}

const quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2)), quadScene = new THREE.Scene(), cam = new THREE.Camera();
quad.frustumCulled = false; quadScene.add(quad);
export const shader = (vertexShader: string, fragmentShader: string, uniforms: Record<string, unknown>, extra: THREE.ShaderMaterialParameters = {}) =>
  new THREE.ShaderMaterial({ glslVersion: THREE.GLSL3, vertexShader, fragmentShader, uniforms: Object.fromEntries(Object.entries(uniforms).map(([k, value]) => [k, { value }])), depthTest: false, depthWrite: false, toneMapped: false, ...extra });

export function drawQuad(r: THREE.WebGLRenderer, m: THREE.Material, target: THREE.WebGLRenderTarget | null) { quad.material = m; r.setRenderTarget(target); r.render(quadScene, cam); }

export interface SkinMaps { levels: THREE.WebGLRenderTarget[]; dispose(): void }

/**
 * Splits the photo into melanin / haemoglobin / shading and blurs each at four physical scales.
 * Runs once per photo; afterwards every treatment slider is only a different recombination of these maps.
 */
export function skinMaps(r: THREE.WebGLRenderer, photo: THREE.Texture, size: [number, number], ppm: number, maskGeometry: THREE.BufferGeometry[], ref: THREE.Vector3): SkinMaps {
  const rt = (div: number, type: THREE.TextureDataType = THREE.HalfFloatType) =>
    new THREE.WebGLRenderTarget(Math.max(8, Math.round(size[0] / div)), Math.max(8, Math.round(size[1] / div)), { type, depthBuffer: false, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter });
  const temp: THREE.WebGLRenderTarget[] = [], tmp = (div: number, type?: THREE.TextureDataType) => { const t = rt(div, type); temp.push(t); return t; };
  const old = r.getClearColor(new THREE.Color()), oldA = r.getClearAlpha(); r.setClearColor(0x000000, 1);

  const mask = tmp(2, THREE.UnsignedByteType), maskMat = shader(MASK_VS, MASK_FS, {}, { side: THREE.DoubleSide }), s = new THREE.Scene();
  maskGeometry.forEach((g, i) => { const m = new THREE.Mesh(g, maskMat); m.frustumCulled = false; m.renderOrder = i; s.add(m); }); r.setRenderTarget(mask); r.clear(); r.render(s, cam);

  const split = shader(QUAD_VS, SPLIT_FS, { uPhoto: photo, uMask: mask.texture }), blur = shader(QUAD_VS, BLUR_FS, { uTex: null, uStep: new THREE.Vector2(), uSigma: 1 });
  const pass = (from: THREE.WebGLRenderTarget, to: THREE.WebGLRenderTarget, mid: THREE.WebGLRenderTarget, mm: number, div: number) => {
    const sigma = Math.max(0.35, (mm * ppm) / div);
    blur.uniforms.uSigma.value = Math.min(sigma, 9);
    blur.uniforms.uTex.value = from.texture; blur.uniforms.uStep.value.set(1 / to.width, 0); drawQuad(r, blur, mid);
    blur.uniforms.uTex.value = mid.texture; blur.uniforms.uStep.value.set(0, 1 / to.height); drawQuad(r, blur, to);
  };
  const raw = tmp(2), soft = tmp(4), softMid = tmp(4), gated = tmp(2);
  drawQuad(r, split, raw); pass(raw, soft, softMid, 1.6, 4);
  const gate = shader(QUAD_VS, GATE_FS, { uRaw: raw.texture, uSoft: soft.texture, uRef: ref }); drawQuad(r, gate, gated);

  const levels: THREE.WebGLRenderTarget[] = [];
  let prev = gated, sPrev = 0;
  BANDS_MM.forEach((mm, i) => {
    const div = 2 ** (i + 1), to = rt(div); // each octave adds the missing variance to the previous one
    pass(prev, to, tmp(div), Math.sqrt(mm * mm - sPrev * sPrev), div); levels.push(to); prev = to; sPrev = mm;
  });
  [maskMat, split, blur, gate].forEach((m) => m.dispose()); temp.forEach((t) => t.dispose());
  r.setRenderTarget(null); r.setClearColor(old, oldA);
  return { levels, dispose: () => levels.forEach((l) => l.dispose()) };
}

