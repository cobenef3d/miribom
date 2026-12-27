import { median } from '../core/math';
import { dye } from './skinmaps';

/** Atlas-sized guides, RGBA8: colour (sRGB; alpha = how far the photo can be trusted) and (light / 2, treatable skin, height, distance from the midline; 0 = outside the face). */
export interface HairInput { size: number; colour: Uint8Array; guide: Uint8Array; skin: number[]; ref: number[]; mm: number; turned: boolean; alone: boolean /* no other photo: this texture also has to serve seen from the side */; lids: [number, number][] }
export const GUIDE = { y0: -130, yh: 200, xh: 100 } as const;
/** Light with a floor: behind the cheeks the photo's own light is only extrapolated and would turn black. Same as `soft` in the shaders. */
const soft = (l: number) => 0.5 * (l + 0.78 + Math.sqrt((l - 0.78) ** 2 + 0.03));
const LIN = Float32Array.from({ length: 256 }, (_, i) => { const c = i / 255; return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; });
const srgb = (c: number) => Math.round(255 * Math.min(1, Math.max(0, c <= 0.0031308 ? c * 12.92 : 1.055 * c ** (1 / 2.4) - 0.055)));

/**
 * Cleans the face texture of the 3D head: removes head hair (fringe, sideburns, loose strands), rebuilds what no photo shows well,
 * and evens out the tone where photographs with different light meet. Hair is material unlike skin that is connected to the upper
 * border of the face, so brows, lashes, moles and beards stay.
 * `fill`: the skin that belongs there (own complexion, own lighting) and how much of it to use. `gain`: tone correction / 2 for the rest.
 */
export function dehair({ size: n, colour, guide, skin, ref, mm, turned, alone, lids }: HairInput): { fill: Uint8Array; gain: Uint8Array; tone: number[] } {
  const N = n * n, ratio = new Float32Array(N).fill(1), alien = new Uint8Array(N), open = new Uint8Array(N), hair = new Uint8Array(N), albedo = new Float32Array(N * 4), behind = new Float32Array(N), lum = (r: number, g: number, b: number) => 0.3 * r + 0.59 * g + 0.11 * b; let L = lum(skin[0], skin[1], skin[2]);
  const light = turned ? () => 1 : (i: number) => Math.max(0.08, (guide[i * 4] / 255) * 2), // side views were lit for themselves
     side = (i: number) => (guide[i * 4 + 3] / 255) * GUIDE.xh, px = (v: number) => Math.max(1, Math.round(v * mm)), stack: number[] = [];
  const step = (a: number, b: number, v: number) => { const t = Math.min(1, Math.max(0, (v - a) / (b - a))); return t * t * (3 - 2 * t); };
  const blur = (src: Float32Array, r: number) => { let a = src; for (const s of [1, n]) for (let k = 0; k < 2; k++) { const o = new Float32Array(N); for (let u = 0; u < n; u++) { const at = (q: number) => (s === 1 ? u * n + q : q * n + u); let t = 0; for (let q = -r; q < n; q++) { if (q + r < n) t += a[at(q + r)]; if (q - r - 1 >= 0) t -= a[at(q - r - 1)]; if (q >= 0) o[at(q)] = Math.max(0, t / (2 * r + 1)); } } a = o; } return a; };
  // lashes, lid folds and the shade under the brow are dark too, but they stay: 2 = eye itself, 1 = its socket
  const eye = new Uint8Array(N), zone = (mmR: number, v0: number) => { const R = px(mmR); for (const [u, v] of lids) for (let dy = -R; dy <= R; dy++) for (let dx = -R; dx <= R; dx++) if (dx * dx + dy * dy <= R * R) eye[(Math.round(v) + dy) * n + Math.round(u) + dx] = v0; }; zone(11, 1); zone(2, 2);
  const socket = blur(Float32Array.from(eye, (v) => Math.min(v, 1)), px(2.5)); // soft border
  if (turned) { const v: number[] = []; for (let i = 0; i < N; i += 5) { const h = GUIDE.y0 + (guide[i * 4 + 2] / 255) * GUIDE.yh; if (guide[i * 4 + 1] > 200 && colour[i * 4 + 3] > 200 && side(i) > 30 && side(i) < 64 && h > -62 && h < -14) v.push(lum(LIN[colour[i * 4]], LIN[colour[i * 4 + 1]], LIN[colour[i * 4 + 2]])); } if (v.length > 40) L = median(v); } // brightness of skin in the side views
  for (let i = 0; i < N; i++) {
    if (!guide[i * 4 + 3]) continue;
    const c = [LIN[colour[i * 4]], LIN[colour[i * 4 + 1]], LIN[colour[i * 4 + 2]]], y = GUIDE.y0 + (guide[i * 4 + 2] / 255) * GUIDE.yh, d = dye(c[0], c[1], c[2]), l = light(i);
    for (let k = 0; k < 3; k++) albedo[i * 4 + k] = c[k] / l;
    // lighter hair is told by its pigment instead of its darkness
    ratio[i] = Math.min(lum(c[0], c[1], c[2]) / (L * l), 1.15 - Math.max(0, d[0] - ref[0] - 0.35) * 0.9); open[i] = +(eye[i] < 2 && (y > -30 || side(i) > 52)); if (ratio[i] < 0.62 - 0.24 * socket[i] || d[0] < ref[0] - 0.55 || d[1] < ref[1] - 0.42) alien[i] = 1; // hair, or background that slipped in beside the ears
    if (turned && side(i) < 11 && colour[i * 4 + 3] > 60 && d[0] < ref[0] - 0.4 && d[1] < ref[1] - 0.25) behind[i] = 1; // or beyond the profile
  }
  // seeds: foreign texels along the border, above the mouth; then grow through everything that is clearly not lit skin
  const near = [1, -1, n, -n], edge = (i: number) => near.some((d) => !guide[(i + d) * 4 + 3]);
  for (let i = n; i < N - n; i++) if (open[i] && alien[i] && guide[i * 4 + 2] > ((-45 - GUIDE.y0) / GUIDE.yh) * 255 && edge(i)) { hair[i] = 1; stack.push(i); }
  while (stack.length) { const i = stack.pop()!; for (const d of near) { const j = i + d; if (!hair[j] && open[j] && alien[j]) { hair[j] = 1; stack.push(j); } } }

  // loose strands: long thin lines, a little darker than the skin beside them, that come out of the hair or run down the forehead.
  // Horizontal ones are wrinkles; short ones, moles, crow's feet and frown lines stay as well
  const close = blur(Float32Array.from(hair), px(8)), spill = blur(behind, px(0.8)), m = Float32Array.from(hair, (h, i) => +(h || spill[i] > 0.12)), local = blur(Float32Array.from(ratio, (v) => Math.min(v, 1.2)), px(1.6)), sure = (i: number) => colour[i * 4 + 3] > 235 && guide[i * 4 + 1] > 200 && !alien[i] && ratio[i] > 0.6;
  const thin = Uint8Array.from({ length: N }, (_, i) => +(open[i] && !hair[i] && guide[i * 4 + 1] > 120 && ratio[i] < Math.min(0.97, local[i] * (0.978 - 0.1 * socket[i])))), around = [-1, 0, 1].flatMap((a) => [-1, 0, 1].map((q) => a * n + q)).concat([-2, 2, -2 * n, 2 * n]);
  for (let i = 0; i < N; i++) {
    if (thin[i] !== 1) continue; const line = [i]; thin[i] = 2; let x0 = n, x1 = 0, y0 = n, y1 = 0, touch = 0;
    for (let q = 0; q < line.length; q++) { const j = line[q], x = j % n, y = (j - x) / n; x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); touch = Math.max(touch, close[j]); for (const d of around) if (thin[j + d] === 1) { thin[j + d] = 2; line.push(j + d); } }
    const w = x1 - x0 + 1, h = y1 - y0 + 1, long = Math.hypot(w, h), slim = line.length < long * Math.max(2.2, px(1.1)), ends = [line[0], line[line.length - 1]].map(side), frown = Math.min(...ends) < 14, temple = Math.min(...ends) > 50;
    if (temple ? long > px(5) : touch > 0.004 ? long > px(3) || touch > 0.03 : long > px(11) && slim && h > 0.8 * w && !frown) for (const j of line) m[j] = 1;
  }
  // hair also casts a soft shadow: compare the skin next to it with skin farther away
  const far = pullPush(n, albedo, (i) => +(sure(i) && close[i] < 0.004));
  for (let i = 0; i < N; i++) if (!turned && open[i] && !eye[i] && close[i] > 0.004 && guide[i * 4 + 1] > 200 && lum(albedo[i * 4], albedo[i * 4 + 1], albedo[i * 4 + 2]) < 0.93 * lum(far[i * 4], far[i * 4 + 1], far[i * 4 + 2])) m[i] = Math.max(m[i], 0.6);
  // a brow covered by the fringe cannot be told from it: keep the brow's outline, tapering outwards, with a soft edge and less than full density
  const brow = blur(Float32Array.from({ length: N }, (_, i) => +(guide[i * 4 + 1] < 40)), px(2)), under = blur(m, px(1.6)), broad = blur(Float32Array.from(hair), px(4)), use = new Float32Array(N);
  for (let i = 0; i < N; i++) if (guide[i * 4 + 3]) use[i] = Math.max(1 - colour[i * 4 + 3] / 255, open[i] || spill[i] > 0.12 ? Math.max(step(0.03, 0.22, under[i]), step(0.03, 0.4, broad[i]) * (1 - socket[i])) - (0.8 - 0.4 * step(44, 60, side(i))) * step(0.3 + 0.25 * step(30, 56, side(i)), 0.75 + 0.2 * step(30, 56, side(i)), brow[i]) : 0);

  // what the cheek looks like in front of the ear: the shaved head goes on from there
  const cheek = [0, 1, 2].map((k) => { const v: number[] = []; for (let i = 0; i < N; i += 3) { const h = GUIDE.y0 + (guide[i * 4 + 2] / 255) * GUIDE.yh; if (sure(i) && use[i] < 0.02 && side(i) > 48 && h < -8 && h > -60) v.push(albedo[i * 4 + k] * light(i)); } return v.length > 40 ? median(v) : skin[k]; });

  // tone: broad differences between the outer cheeks and the well-lit centre come from the camera, not from the person
  const out = new Uint8Array(N * 4), gain = new Uint8Array(N * 4).fill(128), base = pullPush(n, albedo, (i) => +(sure(i) && use[i] < 0.02 && under[i] < 0.01)), centre = pullPush(n, albedo, (i) => +(sure(i) && use[i] < 0.02 && under[i] < 0.01 && side(i) < 46));
  const ok = Float32Array.from({ length: N }, (_, i) => +(guide[i * 4 + 1] > 200 && use[i] < 0.05)), area = blur(ok, px(5)), low = [0, 1, 2].map((k) => blur(Float32Array.from(ok, (v, i) => v * albedo[i * 4 + k]), px(5)));
  for (let i = 0; i < N; i++) {
    if (!guide[i * 4 + 3]) continue; const l = light(i), w = alone ? step(38, 56, side(i)) : 0;
    for (let k = 0; k < 3; k++) {
      const goal = base[i * 4 + k] * (1 - w) + centre[i * 4 + k] * w; out[i * 4 + k] = srgb(goal * (l + (soft(l) - l) * w));
      if (area[i] > 0.02) gain[i * 4 + k] = Math.round(127.5 * Math.min(1.9, Math.max(0.5, 1 + w * ((goal * (soft(l) / l) * area[i]) / Math.max(1e-4, low[k][i]) - 1))));
    }
    out[i * 4 + 3] = Math.round(use[i] * 255);
  }
  return { fill: out, gain, tone: cheek };
}

/** Averages the trusted texels into ever coarser grids, then fills the holes from the finest level that knows anything. */
function pullPush(n: number, src: Float32Array, trust: (i: number) => number): Float32Array {
  type Level = { n: number; c: Float32Array }; const base = new Float32Array(n * n * 4), levels: Level[] = [{ n, c: base }];
  for (let i = 0; i < n * n; i++) { const w = trust(i); if (w) { for (let k = 0; k < 3; k++) base[i * 4 + k] = src[i * 4 + k] * w; base[i * 4 + 3] = w; } }
  while (levels[levels.length - 1].n > 4) {
    const { n: a, c } = levels[levels.length - 1], h = a >> 1, o = new Float32Array(h * h * 4);
    for (let y = 0; y < h; y++) for (let x = 0; x < h; x++) for (let k = 0; k < 4; k++) { const p = (y * 2 * a + x * 2) * 4 + k; o[(y * h + x) * 4 + k] = (c[p] + c[p + 4] + c[p + a * 4] + c[p + a * 4 + 4]) / 4; }
    levels.push({ n: h, c: o });
  }
  const top = levels[levels.length - 1], sum = [0, 0, 0, 1e-6]; for (let i = 0; i < top.c.length; i++) sum[i & 3] += top.c[i];
  let up: Level = { n: 1, c: Float32Array.from([sum[0] / sum[3], sum[1] / sum[3], sum[2] / sum[3], 1]) };
  for (let q = levels.length - 1; q >= 0; q--) {
    const { n: a, c } = levels[q], o = new Float32Array(a * a * 4), s = up.n / a;
    for (let y = 0; y < a; y++) for (let x = 0; x < a; x++) {
      const fx = Math.max(0, Math.min(up.n - 1, (x + 0.5) * s - 0.5)), fy = Math.max(0, Math.min(up.n - 1, (y + 0.5) * s - 0.5)), x0 = Math.floor(fx), y0 = Math.floor(fy), x1 = Math.min(up.n - 1, x0 + 1), y1 = Math.min(up.n - 1, y0 + 1), u = fx - x0, v = fy - y0, p = (y * a + x) * 4, w = Math.min(1, c[p + 3] * (q ? 1.5 : 1));
      for (let k = 0; k < 3; k++) { const g = (up.c[(y0 * up.n + x0) * 4 + k] * (1 - u) + up.c[(y0 * up.n + x1) * 4 + k] * u) * (1 - v) + (up.c[(y1 * up.n + x0) * 4 + k] * (1 - u) + up.c[(y1 * up.n + x1) * 4 + k] * u) * v; o[p + k] = w ? (c[p + k] / c[p + 3]) * w + g * (1 - w) : g; }
    }
    up = { n: a, c: o };
  }
  return up.c;
}
