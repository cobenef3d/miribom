import { EYES } from '../core/landmarks';
import { median } from '../core/math';
import type { Shot } from '../core/reconstruct';

/** Facial midline from forehead to chin: in a side view this is the outline itself. */
export const MIDLINE = [10, 151, 9, 8, 168, 6, 197, 195, 5, 4, 1, 19, 94, 2, 164, 0, 11, 17, 18, 200, 199, 175, 152] as const;
/** Pixels per mm of a side view, where the iris is foreshortened: nasal root to chin tip, mean adult ≈ 118 mm. */
export const profileScale = ({ lm }: Shot) => Math.hypot(lm[168 * 3] - lm[152 * 3], lm[168 * 3 + 1] - lm[152 * 3 + 1]) / 118;

/** Side view measured by `alignProfile`: tilt (rad), px per mm, and the landmarks whose position was really found. */
export interface Side { sign: number; tilt: number; scale: number; found: number[] }
type P2 = [number, number];
const arg = (n: number, f: (i: number) => number) => { let b = 0, v = -Infinity; for (let i = 0; i < n; i++) { const x = f(i); if (x > v) { v = x; b = i; } } return b; };

/**
 * Finds the features of a side view by the rules of cephalometric tracing, because the landmark network was never trained on one
 * (it misses eyes and lips by up to 10 mm there). 1. The outline is traced as the strongest continuous edge. 2. Nose tip, nose base,
 * lips and chin are its extreme points. 3. Their heights in the frontal photo give scale and tilt. 4. Every other midline landmark is read
 * off the outline at its own height; iris and mouth corner are located by darkness and redness at theirs.
 * `Y`: the frontal landmarks in mm (y up, z towards the camera).
 */
export function alignProfile(c: HTMLCanvasElement, shot: Shot, Y: Float32Array, yaw: number): Shot {
  const sign = Math.sign(yaw), lm = shot.lm.slice(), k = profileScale(shot), P = (i: number): P2 => [lm[i * 3], lm[i * 3 + 1]];
  const top = P(10), brow = P(9), net = [[2 * top[0] - brow[0], 2 * top[1] - brow[1]] as P2, ...MIDLINE.map(P)], xs = net.map((p) => p[0]), ys = net.map((p) => p[1]), x0 = Math.max(0, Math.floor(Math.min(...xs) - (sign > 0 ? 55 : 22) * k)), y0 = Math.max(0, Math.floor(Math.min(...ys) - 12 * k));
  const w = Math.min(c.width, Math.ceil(Math.max(...xs) + (sign > 0 ? 22 : 55) * k)) - x0, h = Math.min(c.height, Math.ceil(Math.max(...ys) + 25 * k)) - y0, px = c.getContext('2d', { willReadFrequently: true })!.getImageData(x0, y0, w, h).data;
  const pick = (x: number, y: number, ch: number) => px[(Math.min(h - 1, Math.max(0, Math.round(y - y0))) * w + Math.min(w - 1, Math.max(0, Math.round(x - x0)))) * 4 + ch];

  // 1. outline -----------------------------------------------------------------------------------------------
  const resample = (p: P2[], d: number) => { const o: P2[] = [p[0]]; let rest = d; for (let i = 1; i < p.length; i++) { let [ax, ay] = p[i - 1]; const [bx, by] = p[i]; let l = Math.hypot(bx - ax, by - ay); while (l >= rest) { ax += ((bx - ax) * rest) / l; ay += ((by - ay) * rest) / l; o.push([ax, ay]); l -= rest; rest = d; } rest -= l; } return o; };
  const smoothLine = (p: P2[], n: number) => { for (let it = 0; it < n; it++) p = p.map((q, i) => (i && i < p.length - 1 ? [(p[i - 1][0] + 2 * q[0] + p[i + 1][0]) / 4, (p[i - 1][1] + 2 * q[1] + p[i + 1][1]) / 4] : q)); return p; };
  const trace = (path: P2[], from: number, to: number, step: number, bend: number): P2[] => {
    const n = path.length, D = Math.round((to - from) / step) + 1, cost: Float32Array[] = [], N: P2[] = [];
    for (let j = 0; j < n; j++) {
      const a = path[Math.max(0, j - 3)], b = path[Math.min(n - 1, j + 3)], l = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1, t: P2 = [(b[0] - a[0]) / l, (b[1] - a[1]) / l], o: P2 = [sign * t[1], -sign * t[0]], [x, y] = path[j]; N.push(o);
      cost.push(Float32Array.from({ length: D }, (_, q) => {
        const e = (from + q * step) * k; let edge = 0, wild = 0;
        for (let ch = 0; ch < 3; ch++) {
          let A = 0, B = 0, F = 0; for (let u = -1; u <= 1; u++) { const bx = x + t[0] * u * 0.5 * k, by = y + t[1] * u * 0.5 * k; for (const v of [0.35, 0.8]) { A += pick(bx + o[0] * (e - v * k), by + o[1] * (e - v * k), ch) / 6; B += pick(bx + o[0] * (e + v * k), by + o[1] * (e + v * k), ch) / 6; F += pick(bx + o[0] * (e + (2 + v * 3) * k), by + o[1] * (e + (2 + v * 3) * k), ch) / 6; } }
          edge += (A - B) ** 2; wild += (B - F) ** 2;
        }
        return -Math.min(1.5, Math.sqrt(edge) / 60) + 0.3 * Math.min(1, Math.sqrt(wild) / 40) + 0.0015 * (from + q * step) ** 2; // a face in front of something even
      }));
    }
    const back = cost.map(() => new Uint8Array(D)), R = Math.ceil(1.6 / step); let best = cost[0];
    for (let j = 1; j < n; j++) { const next = new Float32Array(D); for (let q = 0; q < D; q++) { let v = 1e9; for (let r = Math.max(0, q - R); r <= Math.min(D - 1, q + R); r++) { const z = best[r] + bend * ((q - r) * step) ** 2; if (z < v) { v = z; back[j][q] = r; } } next[q] = cost[j][q] + v; } best = next; }
    const out: P2[] = []; let q = arg(D, (i) => -best[i]); for (let j = n - 1; j >= 0; j--) { const e = (from + q * step) * k; out[j] = [path[j][0] + N[j][0] * e, path[j][1] + N[j][1] * e]; q = back[j][q]; }
    return out;
  };
  const chin = net[net.length - 1]; net.push([chin[0] - sign * 12 * k, chin[1] + 4 * k], [chin[0] - sign * 24 * k, chin[1] + 4 * k]);
  let line = trace(resample(smoothLine(net, 1), k), -10, 13, 0.33, 0.25);
  line = smoothLine(trace(resample(smoothLine(line, 6), 0.7 * k), -4, 4, 0.2, 0.35), 2);

  // 2.–3. extreme points and pose, refined together -------------------------------------------------------------
  const U = line.map((p) => sign * p[0]), V = line.map((p) => -p[1]), n = line.length, yOf = (i: number) => Y[i * 3 + 1], stomion = (yOf(13) + yOf(14)) / 2;
  let a = 0, b = 0, o = 0, y = new Float32Array(n), d = new Float32Array(n), marks = { n: 0, tip: 0, base: 0, st: 0, me: 0 };
  const range = (hi: number, lo: number, after = 0) => { const r: number[] = []; for (let j = after; j < n; j++) if (y[j] <= hi && y[j] >= lo) r.push(j); return r.length ? r : [after]; }, between = (p: number, q: number) => Array.from({ length: Math.max(1, q - p - 1) }, (_, i) => Math.min(n - 1, p + 1 + i));
  const most = (r: number[], f: (j: number) => number) => r[arg(r.length, (i) => f(r[i]))], inward = (p: number, q: number) => most(between(p, q), (j) => (y[p] - y[q]) * (d[p] - d[j]) - (d[p] - d[q]) * (y[p] - y[j])); // farthest behind the chord
  /** Nose tip and chin bottom are unmistakable and carry the scale; the tilt is the one that puts nose base, lips and nasal root at the heights of the frontal photo. */
  const pose = (t: number) => {
    const [sn, c] = [Math.sin(t), Math.cos(t)], front = (j: number) => c * U[j] - sn * V[j], up = (j: number) => sn * U[j] + c * V[j], all = Array.from({ length: n }, (_, j) => j), tip = most(all.filter((j) => Math.abs(V[j] + lm[4 * 3 + 1]) < 22 * k), front), me = most(all.slice(tip + 1), (j) => -up(j));
    const l = (yOf(4) - yOf(152)) / (up(tip) - up(me)); a = sn * l; b = c * l; o = yOf(4) - l * up(tip); for (let j = 0; j < n; j++) { y[j] = a * U[j] + b * V[j] + o; d[j] = b * U[j] - a * V[j]; }
    const nas = most(range(yOf(168) + 8, yOf(168) - 8).filter((j) => j < tip), (j) => -d[j]) ?? 0, lipU = most(range(yOf(2) - 4, stomion + 1, tip), (j) => d[j]), base = inward(tip, lipU), lipL = most(range(stomion - 2, yOf(17) - 3, lipU), (j) => d[j]), st = inward(lipU, lipL);
    marks = { n: nas, tip, base, st, me }; return (y[base] - yOf(2)) ** 2 + (y[st] - stomion) ** 2 + 0.15 * (y[nas] - yOf(168)) ** 2 + (t / 0.2) ** 2;
  };
  let tilt = 0, err = Infinity; for (let t = -0.4; t <= 0.4; t += 0.02) { const e = pose(t); if (e < err) { err = e; tilt = t; } } pose(tilt);
  const l2 = a * a + b * b, put = (i: number, depth: number, height: number) => { const q = height - o; lm[i * 3] = (sign * (a * q + b * depth)) / l2; lm[i * 3 + 1] = -(b * q - a * depth) / l2; }, found: number[] = [];

  // 4. midline landmarks at their own heights, between the marks that enclose them ---------------------------------
  const spans: [number, number, number[]][] = [[0, marks.n, [9, 8]], [marks.n, marks.tip, [6, 197, 195, 5]], [marks.tip, marks.base, [19, 94]], [marks.base, marks.st, [164, 0, 11]], [marks.st, marks.me, [17, 18, 200, 199, 175]]], fix = (i: number, j: number) => { lm[i * 3] = line[j][0]; lm[i * 3 + 1] = line[j][1]; found.push(i); };
  for (const [from, to, ids] of spans) for (const i of ids) { const r = Array.from({ length: Math.max(1, to - from + 1) }, (_, q) => from + q), j = most(r, (q) => -Math.abs(y[q] - yOf(i))); if (Math.abs(y[j] - yOf(i)) < 3) fix(i, j); }
  fix(168, most(range(yOf(168) + 1, yOf(168) - 1), (j) => d[j])); fix(1, most(between(marks.tip, marks.base), (j) => -Math.abs(y[j] - yOf(1)))); fix(4, marks.tip); fix(2, marks.base); fix(152, marks.me);

  const at = (depth: number, height: number) => { const q = height - o, x = (sign * (a * q + b * depth)) / l2, v = -(b * q - a * depth) / l2; return [0, 1, 2].map((ch) => pick(x, v, ch)); }, lum = (p: number[]) => 0.3 * p[0] + 0.59 * p[1] + 0.11 * p[2], red = (p: number[]) => p[0] / (p[0] + p[1] + p[2] + 1);
  const e = sign > 0 ? 0 : 1, eye = EYES[e], root = d[marks.n], hEye = yOf(eye.iris), cheek: number[][] = []; for (let q = 14; q < 34; q += 2) for (let v = 24; v < 40; v += 2) cheek.push(at(root - q, hEye - v));
  const skin = median(cheek.map(lum)), pink = median(cheek.map(red)), scan = (from: number, to: number, f: (depth: number) => number) => Array.from({ length: Math.round((from - to) / 0.25) }, (_, i) => ({ z: from - i * 0.25, v: f(from - i * 0.25) })), rows = (h0: number, r: number, f: (p: number[]) => number) => (z: number) => { let s = 0, m = 0; for (let v = -r; v <= r; v += 0.5) { s += f(at(z, h0 + v)); m++; } return s / m; };
  // iris: the densest dark patch behind the nasal root, near the height it has in the frontal photo. The network flattens the eye, hence 1.6
  const gloom = (z: number, v: number) => Math.max(0, 1 - lum(at(z, v)) / skin), W = 41, H = 33, map = Float32Array.from({ length: W * H }, (_, q) => gloom(root - 2 - (q % W) * 0.75, hEye + 12 - Math.floor(q / W) * 0.75)), patch = (q: number) => { const x = q % W, r = Math.floor(q / W); if (x < 3 || r < 3 || x > W - 4 || r > H - 4) return 0; let s = 0; for (let v = -3; v <= 3; v++) for (let u = -3; u <= 3; u++) if (u * u + v * v < 11) s += Math.min(0.8, map[q + v * W + u]); return s / 37; };
  const spot = arg(W * H, (q) => patch(q) - 0.0006 * ((Math.floor(q / W) - H / 2) * 0.75) ** 2), zEye = root - 2 - (spot % W) * 0.75, dy = hEye + 12 - Math.floor(spot / W) * 0.75 - hEye, wide = (i: number) => Math.abs(Y[i * 3] - Y[168 * 3]);
  if (patch(spot) > 0.3) for (const i of new Set([...eye.upper, ...eye.lower, eye.iris])) { put(i, zEye + (Y[i * 3 + 2] - Y[eye.iris * 3 + 2]) * 1.6 - 0.09 * (wide(i) - wide(eye.iris)), yOf(i) + dy); found.push(i); }
  // forehead: only where bare skin lies behind the outline, not a fringe
  for (const i of [10, 151]) { const j = most(Array.from({ length: marks.n + 1 }, (_, q) => q), (q) => -Math.abs(y[q] - yOf(i))), p = [2, 3.5, 5].map((q) => at(d[j] - q, y[j])); if (Math.abs(y[j] - yOf(i)) < 3 && p.every((q) => lum(q) > 0.72 * skin && lum(q) < 1.35 * skin && red(q) > pink - 0.05)) fix(i, j); }
  const m = e ? 291 : 61, lip = scan(d[marks.st] - 3, d[marks.st] - 40, rows(yOf(m), 1.5, (p) => Math.max((red(p) - pink) / 0.035, (1 - lum(p) / skin) / 0.3))); let last = -1; for (let i = 0, gapped = 0; i < lip.length && gapped < 10; i++) if (lip[i].v > 0.8) { last = i; gapped = 0; } else gapped++;
  if (last > 24) { put(m, lip[last].z, yOf(m)); found.push(m); }
  return { ...shot, lm, side: { sign, tilt, scale: 1 / Math.sqrt(l2), found } };
}
