import { EYES, HVID_MM } from '../core/landmarks';
import { clamp, median } from '../core/math';
import { eyeModel, irisPx, lidHeight, type Iris, type Shot } from '../core/reconstruct';

type Point = [number, number];
/** Brightness of the picture, 0..1, within the box around some points (px). */
function reader(image: HTMLCanvasElement, around: Point[]) {
  const [x0, y0] = [0, 1].map((c) => Math.floor(Math.min(...around.map((p) => p[c])))), [w, h] = [0, 1].map((c) => Math.ceil(Math.max(...around.map((p) => p[c]))) - [x0, y0][c] + 1);
  const crop = document.createElement('canvas'); crop.width = w; crop.height = h; const g = crop.getContext('2d', { willReadFrequently: true })!; g.drawImage(image, -x0, -y0);
  const d = g.getImageData(0, 0, w, h).data, l = Float32Array.from({ length: w * h }, (_, i) => (0.3 * d[i * 4] + 0.59 * d[i * 4 + 1] + 0.11 * d[i * 4 + 2]) / 255);
  return ([x, y]: Point) => l[clamp(Math.round(y - y0), 0, h - 1) * w + clamp(Math.round(x - x0), 0, w - 1)];
}

const RIM = Array.from({ length: 36 }, (_, i) => (i / 36) * 2 * Math.PI);
/**
 * Outline of the iris: the ellipse with the sharpest step from dark to light across it, judged only where the lids leave it visible.
 * The detected circle can sit 1 mm low, and then white would show where a raised lid has to uncover more iris.
 * `usual`: size of this person's iris against the detected one, known from the frontal photo. A turned eye gets narrower, not smaller.
 */
export function fitIris(image: HTMLCanvasElement, shot: Shot, eye: number, usual?: number): Iris {
  const e = eyeModel({ ...shot, iris: undefined }, 1, eye), x0 = e.o[0] + e.ex[0] * e.iris[0] + e.ey[0] * e.iris[1], y0 = e.o[1] + e.ex[1] * e.iris[0] + e.ey[1] * e.iris[1], R = irisPx(shot.lm) / 2, size = usual ?? 0.95, pull = usual ? 0.6 : 0.05; // px, y up until returned
  const light = reader(image, [[x0 - 2.4 * R, -y0 - 2.4 * R], [x0 + 2.4 * R, -y0 + 2.4 * R]]);
  const open = (x: number, y: number) => { const a = x - e.o[0], b = y - e.o[1], t = (a * e.ex[0] + b * e.ex[1]) / e.len, h = a * e.ey[0] + b * e.ey[1]; return t > 0.05 && t < 0.95 && h < lidHeight(e.upper, t) - 0.12 * R && h > lidHeight(e.lower, t) + 0.04 * R; };
  const rate = (dx: number, dy: number, k: number, q: number) => {
    let s = 0, n = 0; for (const a of RIM) { const u = Math.cos(a) * R * k * q, v = Math.sin(a) * R * k, x = x0 + dx * R, y = y0 + dy * R; if (!open(x + 1.12 * u, y + 1.12 * v)) continue; n++; s += clamp(light([x + 1.12 * u, -y - 1.12 * v]) - light([x + 0.88 * u, -y + -0.88 * v]), -0.1, 0.35); }
    return n < 8 ? -1 : (s / n) * Math.min(1, n / 16) - 0.03 * (dx * dx + dy * dy) - pull * (k - size) ** 2 - 0.02 * (1 - q);
  };
  let best = [0, 0, size, 1], top = 0.05; const start = [[-3, 3, 0.12], [-3, 4, 0.12], [-2, 2, 0.08], [-4, 0, 0.1]];
  const search = (range: number[][]) => { const c = best; for (let a = range[0][0]; a <= range[0][1]; a++) for (let b = range[1][0]; b <= range[1][1]; b++) for (let k = range[2][0]; k <= range[2][1]; k++) for (let q = range[3][0]; q <= range[3][1]; q++) { const p = [c[0] + a * range[0][2], c[1] + b * range[1][2], c[2] + k * range[2][2], Math.min(1, c[3] + q * range[3][2])], s = rate(p[0], p[1], p[2], p[3]); if (s > top) { top = s; best = p; } } };
  search(start); for (const f of [0.5, 0.25]) search(start.map((r) => [-1, 1, r[2] * f]));
  return { x: x0 + best[0] * R, y: -y0 - best[1] * R, r: R * best[2], narrow: best[3] };
}

const FROM = -3.6, STEP = 0.15, ROWS = 58, PARTS = [0.27, 0.5, 0.73], HALF = 0.1, SURE = 0.16; // mm; stretches of the lid as shares of its length; least contrast
const ABOVE = [[247, 30, 29, 27, 28, 56, 190], [467, 260, 259, 257, 258, 286, 414]]; // the row of landmarks over each upper lid

/** Height of the upper lid's edge over the detected lid line for each stretch of the lid, mm: where dark lashes and iris give way to lid skin. Null where that edge is faint. */
export type Edge = (number | null)[];
export function lidEdge(image: HTMLCanvasElement, shot: Shot, eye: number): Edge {
  const ppm = irisPx(shot.lm) / HVID_MM, e = eyeModel(shot, ppm, eye), at = (t: number, h: number): Point => [(e.o[0] + e.ex[0] * t * e.len + e.ey[0] * h) * ppm, -(e.o[1] + e.ex[1] * t * e.len + e.ey[1] * h) * ppm];
  const light = reader(image, [0, 1].flatMap((t) => [-6, 12].map((h) => at(t, h))));
  return PARTS.map((mid) => {
    const row = Array.from({ length: ROWS }, (_, r) => { let s = 0; for (let c = -3; c <= 3; c++) { const t = mid + (HALF * c) / 3; s += light(at(t, lidHeight(e.upper, t) + FROM + r * STEP)) / 7; } return s; });
    const band = (a: number) => { let s = 0; for (let i = a; i < a + 6; i++) s += row[i]; return s / 6; }; let sure = SURE, height: number | null = null;
    for (let r = 6; r < ROWS - 7; r++) { const k = band(r + 1) - band(r - 6); if (k > sure) { sure = k; height = FROM + r * STEP; } }
    return height;
  });
}

/** On a turned head the detector draws the upper lid up to 1.5 mm off. The same lid in the frontal photo tells by how much. */
export function alignLids(image: HTMLCanvasElement, shot: Shot, front: Edge[]): Shot {
  const lm = shot.lm.slice(), ppm = irisPx(lm) / HVID_MM;
  EYES.forEach(({ upper }, k) => {
    const off = lidEdge(image, shot, k).map((h, i) => { const f = front[k][i]; return h === null || f === null ? null : clamp(h - f, -1.2, 2.2); }), known = off.filter((x) => x !== null); if (!known.length) return;
    const m = median(known), at = off.map((x) => (x === null ? m : clamp(x, m - 0.8, m + 0.8))), { ey, ex, o, len } = eyeModel(shot, ppm, k);
    const by = (t: number) => { const i = t < PARTS[1] ? 0 : 1, u = clamp((t - PARTS[i]) / (PARTS[i + 1] - PARTS[i]), 0, 1); return at[i] * (1 - u) + at[i + 1] * u; };
    for (const [ids, share] of [[upper.slice(1, -1), 1], [ABOVE[k], 0.7]] as const) for (const i of ids) {
      const t = ((lm[i * 3] / ppm - o[0]) * ex[0] + (-lm[i * 3 + 1] / ppm - o[1]) * ex[1]) / len, d = by(t) * share * Math.pow(Math.max(0, 4 * t * (1 - t)), 0.6) * ppm; // the corners stay
      lm[i * 3] += ey[0] * d; lm[i * 3 + 1] -= ey[1] * d;
    }
  });
  return { ...shot, lm };
}
