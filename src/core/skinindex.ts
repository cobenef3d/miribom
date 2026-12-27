import { dye } from '../render/skinmaps';
import { median } from './math';

/** texture: pores and roughness of cheeks and nose · lines: forehead and eye area · light: mean CIE L* */
export interface SkinIndex { texture: number; lines: number; pigment: number; redness: number; light: number; base: [number, number] }
interface Sample { data: Uint8Array; at: Int32Array; size: number; perMm: number }

function blur(src: Float32Array, n: number, sigma: number) { // three box passes ≈ Gaussian
  const r = Math.max(1, Math.round((Math.sqrt(4 * sigma * sigma + 1) - 1) / 2)), w = 1 / (2 * r + 1); let a = src.slice(), b = new Float32Array(src.length);
  for (let it = 0; it < 3; it++) for (const [step, line] of [[1, n], [n, 1]]) {
    for (let l = 0; l < n; l++) { const o = l * line; let s = a[o] * (r + 1); for (let i = 0; i < r; i++) s += a[o + Math.min(i, n - 1) * step]; for (let i = 0; i < n; i++) { s += a[o + Math.min(i + r, n - 1) * step] - (i ? a[o + Math.max(i - r - 1, 0) * step] : a[o]); b[o + i * step] = s * w; } }
    [a, b] = [b, a];
  }
  return a;
}

const f = (t: number) => (t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116);
/**
 * Descriptors of the simulated photo. `base` is the person's own clear skin (20th percentile of pigment), taken from the
 * first call and passed to later ones, so that pigment and redness mean "excess over clear skin". Only ratios are meaningful.
 */
export function skinIndex(s: Sample, position: Float32Array, area: Float32Array, base?: [number, number]): SkinIndex {
  const m = s.size * s.size, x = new Float32Array(m), y = new Float32Array(m), z = new Float32Array(m), lut = new Float32Array(256);
  for (let i = 0; i < 256; i++) { const c = i / 255; lut[i] = c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; }
  for (let i = 0; i < m; i++) { const q = dye(lut[s.data[i * 4]], lut[s.data[i * 4 + 1]], lut[s.data[i * 4 + 2]]); x[i] = q[0]; y[i] = q[1]; z[i] = 0.54 * q[0] + 0.51 * q[1] + 0.577 * q[2]; } // z: mean optical density
  const g = (a: Float32Array, mm: number) => blur(a, s.size, mm * s.perMm), z0 = g(z, 0.35), z1 = g(z, 1.4), z2 = g(z, 2.2), mx = g(x, 1), my = g(y, 1.5);
  let ids = [...s.at.keys()].filter((i) => s.at[i] >= 0); const mid = median(ids.map((i) => z2[s.at[i]])); ids = ids.filter((i) => z2[s.at[i]] < mid + 0.45); // hair and deep shadow
  const p20 = (a: Float32Array) => ids.map((i) => a[s.at[i]]).sort((p, q) => p - q)[Math.floor(ids.length * 0.2)] ?? 0;
  base ??= [p20(mx), p20(my)];
  const o = { texture: 0, lines: 0, pigment: 0, redness: 0, light: 0 }, W = { ...o };
  for (const i of ids) {
    const p = s.at[i], w = area[i], h = position[i * 3 + 1], q = p * 4, lum = 0.2126 * lut[s.data[q]] + 0.7152 * lut[s.data[q + 1]] + 0.0722 * lut[s.data[q + 2]];
    const add = (k: keyof typeof o, v: number, on = true) => { if (on) { o[k] += w * v; W[k] += w; } };
    add('texture', Math.abs(z[p] - z1[p]), h < -14 && h > -72); add('lines', Math.max(0, z0[p] - z2[p]) ** 1.5, h > 8 || (h > -16 && Math.abs(position[i * 3]) > 38));
    add('pigment', Math.max(0, mx[p] - base[0])); add('redness', Math.max(0, my[p] - base[1])); add('light', 116 * f(lum) - 16);
  }
  for (const k in o) o[k as keyof typeof o] /= W[k as keyof typeof o] || 1;
  return { ...o, base };
}
