import { BROWS, EYES, LIPS_INNER, LIPS_MID, LIPS_OUTER, NOSTRILS } from './landmarks';
import { clamp, mean, smooth, sub, unit, type V3 } from './math';
import { landmark, type Face } from './reconstruct';
import type { Plan } from './procedures';
import { topology as T, vertexNormals } from './topology';

/** Shader gain channels, one float each per vertex. */
export const FX = { wrinkle: 0, fold: 1, texture: 2, scar: 3, spot: 4, red: 5, tone: 6, glow: 7 } as const;
type Channel = keyof typeof FX;

/** Displacement (mm) of a skin point for one unit of amplitude; null = untouched. */
type Field = (p: V3, n: V3) => V3 | null;
type Mask = (p: V3) => number;
interface Effect {
  param: string;
  field?: Field;
  /** slider value -> amplitude passed to the field (default: identity) */
  dose?: (v: number) => number;
  /** field is a thickness profile along the normal, scaled so that its integral equals the retained volume. The value is the share of the graft that lies inside the face mesh; the rest is under the hair. */
  volume?: number;
  fx?: [Channel, (v: number) => number, Mask][];
}

/** Share of grafted fat that survives long term. Published ranges are wide (≈40–80 %); 60 % is used here. */
export const FAT_RETENTION = 0.6;

const saturate = (max: number, k: number) => (v: number) => max * (1 - Math.exp(-v / k));
const sessions = (max: number, perSession: number) => (n: number) => max * (1 - (1 - perSession) ** n);
const bump = (d: number) => (d < 1 ? (1 - d * d) ** 3 : 0);
const dome = (d: number) => 1 - smooth(0.25, 1, d), mesa = (d: number) => 1 - smooth(0.6, 1, d);

/**
 * Skin below the jaw, which the landmark mesh does not cover: rows of points running back from the jaw line and down the neck.
 * They are never drawn. They carry changes of chin, jaw and neck into the photo around the face.
 */
export const BELOW = (() => {
  const jaw = [172, 136, 150, 149, 176, 148, 152, 377, 400, 378, 379, 365, 397], out: { a: number; b: number; t: number; off: V3 }[] = [];
  for (let c = 0; c <= 24; c++) {
    const i = Math.min(11, c >> 1), s = (c - 12) / 12; let off: V3 = [0, 0, 0];
    for (let r = 0; r < 9; r++) { const back = (1 - s * s) * (r < 6 ? 1 : 0.15), d = unit([-s * 0.25, 0.7 * back - 1, -0.2 - 0.8 * back]); off = [off[0] + d[0] * 5.5, off[1] + d[1] * 5.5, off[2] + d[2] * 5.5]; out.push({ a: jaw[i], b: jaw[i + 1], t: (c - 2 * i) / 2, off }); }
  }
  return out;
})();

function effects(face: Face): Effect[] {
  const L = (...i: number[]) => landmark(face, ...i);
  const ell = (c: V3, rx: number, ry: number, rz: number) => (p: V3) => Math.hypot((p[0] - c[0]) / rx, (p[1] - c[1]) / ry, (p[2] - c[2]) / rz);
  const toLine = (pts: V3[], r: number) => (p: V3) => {
    let best = 1e9;
    for (let i = 0; i + 1 < pts.length; i++) {
      const a = pts[i], d = sub(pts[i + 1], a), q = sub(p, a), t = clamp((q[0] * d[0] + q[1] * d[1] + q[2] * d[2]) / (d[0] ** 2 + d[1] ** 2 + d[2] ** 2 + 1e-9));
      best = Math.min(best, Math.hypot(q[0] - d[0] * t, q[1] - d[1] * t, q[2] - d[2] * t));
    }
    return best / r;
  };
  /** evaluates a right/left pair; `s` is −1 for the subject's right (image left) */
  const both = <A,>(make: (s: -1 | 1, pick: (r: number, l: number) => V3) => A): [A, A] => [make(-1, (r) => L(r)), make(1, (_, l) => L(l))];
  const push = (w: Mask, dir: V3): Field => (p) => { const k = w(p); return k ? [dir[0] * k, dir[1] * k, dir[2] * k] : null; };
  const sum = (...f: Field[]): Field => (p, n) => {
    let o: V3 | null = null;
    for (const g of f) { const d = g(p, n); if (d) o = o ? [o[0] + d[0], o[1] + d[1], o[2] + d[2]] : d; }
    return o;
  };
  const normalField = (w: Mask): Field => (p, n) => { const k = w(p); return k ? [n[0] * k, n[1] * k, n[2] * k] : null; };
  const either = (...m: Mask[]): Mask => (p) => Math.max(...m.map((f) => f(p)));

  // --- nose ---------------------------------------------------------------------------------------------
  const root = L(168), tip = L(4, 1), sn = L(2), line = [168, 6, 197, 195, 5, 4].map((i) => L(i));
  const midX = (y: number) => { for (let i = 0; i + 1 < line.length; i++) if (y >= line[i + 1][1]) { const t = clamp((line[i][1] - y) / (line[i][1] - line[i + 1][1])); return line[i][0] + t * (line[i + 1][0] - line[i][0]); } return tip[0]; };
  const span = root[1] - tip[1], along = (p: V3) => (root[1] - p[1]) / span, side = (p: V3) => p[0] - midX(p[1]);
  const nd = unit([0, tip[2] - root[2], span]); // dorsal normal in the sagittal plane
  const front = (p: V3) => smooth(-22, -10, p[2] - root[2] * 0);
  const ridge = (w: (t: number) => number, half: (t: number) => number): Mask => (p) => { const t = along(p), a = w(t); return a > 1e-4 ? a * bump(Math.abs(side(p)) / half(t)) * front(p) : 0; };
  const tipAt = (rx: number, ry: number, rz: number) => { const e = ell(tip, rx, ry, rz); return (p: V3) => bump(e(p)); };
  const tipK = tipAt(17, 17, 24), tipRot: Mask = ((d) => (p: V3) => bump(d(p)))(toLine([tip, mean(tip, sn), sn], 18)), tipSq = tipAt(20, 14, 22);
  const squeeze = (w: Mask, peak: number, fwd = 0): Field => (p) => {
    const x = side(p), q = Math.abs(x) / peak, k = w(p) * q * Math.exp(1 - q) * 0.5; // total width → per side
    return k > 1e-4 ? [-Math.sign(x) * Math.min(k, Math.abs(x) * 0.45), 0, fwd * k] : null;
  };

  // --- lids ---------------------------------------------------------------------------------------------
  const lids = EYES.map((e, i) => {
    const s = i ? 1 : -1, o = L(e.upper[8]), q = L(e.upper[0]), w = Math.abs(q[0] - o[0]), up = e.upper.map((k) => L(k)), lo = e.lower.map((k) => L(k));
    const height = (c: V3[], x: number) => { for (let k = 0; k + 1 < c.length; k++) { const a = c[k], b = c[k + 1], t = (x - a[0]) / (b[0] - a[0] || 1e-6); if (t >= 0 && t <= 1) return a[1] + t * (b[1] - a[1]); } return (x - o[0]) * s < 0 ? o[1] : q[1]; };
    return { s, o, q, t: (p: V3) => ((p[0] - o[0]) * s) / w, above: (p: V3) => p[1] - height(up, p[0]), below: (p: V3) => height(lo, p[0]) - p[1] };
  });
  const raiseLid: Field = sum(...lids.map((e): Field => (p) => {
    const t = e.t(p); if (t <= 0 || t >= 1) return null;
    const h = e.above(p), w = Math.pow(4 * t * (1 - t), 0.7) * smooth(-2, -0.4, h) * bump(Math.max(0, h) / 13) * smooth(-34, -24, p[2]);
    return w > 1e-4 ? [0, w, -0.15 * w] : null;
  }));
  const inner = sum(...lids.map((e): Field => { const k = ell(e.o, 9, 7, 12); return (p) => { const w = bump(k(p)); return w ? [-e.s * w, -0.25 * w, 0.05 * w] : null; }; }));
  const outer = sum(...lids.map((e): Field => { const k = ell(e.q, 11, 8, 14); return (p) => { const w = bump(k(p)); return w ? [e.s * w, -0.12 * w, -0.4 * w] : null; }; }));
  const lowerOuter = sum(...both((s, k) => { const c = k(163, 390), e = lids[s < 0 ? 0 : 1], d = ell(c, 11, 9, 14); return ((p: V3) => { const w = bump(d(p)) * smooth(-1.5, 0.2, e.below(p)); return w ? [0, -w, -0.1 * w] as V3 : null; }) as Field; }));

  // --- contour ------------------------------------------------------------------------------------------
  const at = (c: V3, rx: number, ry: number, rz: number): Mask => { const e = ell(c, rx, ry, rz); return (p) => bump(e(p)); };
  const zygoma = sum(...both((s, k) => push(at(mean(k(117, 346), k(123, 352), k(50, 280)), 30, 27, 32), [-s * 0.72, 0, -0.69])));
  const arch = sum(...both((s, k) => push(at(mean(k(227, 447), k(116, 345), k(234, 454)), 34, 36, 42), [-s, 0, -0.05])));
  /** displacement that follows the mandibular border with its own strength at every station, so the contour stays convex */
  const border = (stations: [V3, number][], r: number): Mask => (p) => {
    let d2 = 1e9, w = 0;
    for (let i = 0; i + 1 < stations.length; i++) {
      const [a, wa] = stations[i], [b, wb] = stations[i + 1], d = sub(b, a), q = sub(p, a), t = clamp((q[0] * d[0] + q[1] * d[1] + q[2] * d[2]) / (d[0] ** 2 + d[1] ** 2 + d[2] ** 2 + 1e-9));
      const e = (q[0] - d[0] * t) ** 2 + (q[1] - d[1] * t) ** 2 + (q[2] - d[2] * t) ** 2;
      if (e < d2) { d2 = e; w = wa + (wb - wa) * t; }
    }
    return w * bump(Math.sqrt(d2) / r);
  };
  const angle = sum(...both((s, k) => push(border([[k(93, 323), 0.35], [k(132, 361), 0.8], [k(58, 288), 1], [k(172, 397), 0.96], [k(136, 365), 0.76], [k(150, 379), 0.5], [k(149, 378), 0.26], [k(176, 400), 0.08]], 42), [-s, 0.08, 0])));
  const labio = L(18), menton = L(152), pog = L(199);
  const lowerThird = (p: V3) => smooth(labio[1], menton[1], p[1]) * (1 - smooth(menton[1] - 6, menton[1] - 46, p[1])) * bump(Math.abs(p[0] - menton[0]) / 52) * smooth(menton[2] - 60, menton[2] - 15, p[2]);
  const chinSide = sum(...both((s, k) => { const w = border([[k(148, 377), 0.7], [k(176, 400), 1], [k(149, 378), 0.95], [k(150, 379), 0.6], [k(136, 365), 0.22], [k(172, 397), 0]], 32); return push((p) => w(p) * smooth(1, 15, (p[0] - menton[0]) * s), [-s * 0.5, 0, 0]); }));

  // --- lift vectors ---------------------------------------------------------------------------------------
  const browLift = sum(...both((s, k) => {
    const pts = [k(46, 276), k(105, 334), k(107, 336)], d = toLine(pts, 1), e = lids[s < 0 ? 0 : 1];
    return push((p) => { const h = d(p), up = p[1] > pts[1][1] - 4; return bump(h / (up ? 30 : 15)) * smooth(-1, 5, up ? 9 : e.above(p)) * smooth(-70, -45, p[2]); }, [s * 0.12, 1, 0]);
  }));
  const midface = sum(...both((s, k) => push(at(mean(k(50, 280), k(205, 425), k(187, 411)), 28, 27, 32), [s * 0.2, 0.42, 0.1])));
  const jowl = sum(...both((s, k) => push(at(mean(k(169, 394), k(136, 365), k(210, 430)), 27, 25, 36), [-s * 0.3, 0.38, -0.08])));
  const neck = push(at([menton[0], menton[1] - 14, menton[2] - 28], 54, 33, 48), [0, 0.86, -0.4]);
  const masseter = sum(...both((s, k) => push(at(mean(k(58, 288), k(172, 397), k(215, 435)), 26, 29, 36), [-s, 0, 0])));

  // --- skin regions -----------------------------------------------------------------------------------------
  const pair = (r: number[], l: number[], rad: V3, shape = dome): Mask => either(...both((_s, k) => { const e = ell(mean(...r.map((x, i) => k(x, l[i]))), ...rad); return (p: V3) => shape(e(p)); }));
  const zone = (c: V3, rad: V3, shape = dome): Mask => { const e = ell(c, ...rad); return (p) => shape(e(p)); };
  const foreheadZone = zone(mean(L(151), L(10)), [72, 42, 80], mesa), glabella = zone(L(9), [18, 17, 25], mesa), crow = pair([35, 226, 143], [265, 446, 372], [18, 22, 26], mesa);
  const cheeks = pair([50, 205], [280, 425], [38, 36, 40]), noseZone = zone(L(5), [24, 30, 40]);
  const smile = either(...both((_s, k) => { const d = toLine([mean(k(129, 358), k(203, 423)), mean(k(206, 426), k(216, 436)), k(57, 287)], 13); return (p: V3) => dome(d(p)); }));
  const frontCheek = either(...both((s, k) => { const w = at(mean(k(50, 280), k(205, 425), k(101, 330)), 36, 31, 38), e = lids[s < 0 ? 0 : 1]; return (p: V3) => w(p) * smooth(8, 22, (p[0] - midX(p[1])) * s) * smooth(1, 14, e.below(p)); })); // fades out before nose and lower lid
  const marionette = pair([210, 169], [430, 394], [17, 24, 26]);
  const tear = both((_s, k) => toLine([k(232, 452), k(231, 451), k(230, 450), k(229, 449)], 1)), under: Mask = (p) => Math.max(...tear.map((d) => dome(d(p) / 11)));
  const hood = either(...lids.map((e): Mask => (p) => { const t = e.t(p); return t > -0.1 && t < 1.25 ? smooth(1, 4, e.above(p)) * dome(Math.max(0, e.above(p) - 6) / 9) : 0; }));
  const whole: Mask = () => 1, pores = either(cheeks, noseZone);

  return [
    { param: 'ptosis', field: raiseLid },
    { param: 'epicanthus', field: inner },
    { param: 'lateral', field: outer },
    { param: 'lowerLateral', field: lowerOuter },

    { param: 'dorsum', field: push(ridge((t) => smooth(-0.3, 0.12, t) * (1 - 0.55 * smooth(0.7, 1, t)) * (1 - smooth(1, 1.28, t)), (t) => 12.5 + 2 * clamp(t)), nd) },
    { param: 'radix', field: push(ridge((t) => bump(Math.abs(t + 0.04) / 0.36), () => 13), nd) },
    { param: 'hump', field: push(ridge((t) => bump(Math.abs(t - 0.45) / 0.42), () => 11), [0, -nd[1], -nd[2]]) },
    { param: 'tipProjection', field: push(tipK, [0, -0.06, 1]) },
    { param: 'tipRotation', dose: (deg) => (deg * Math.PI) / 180, field: (p) => { const w = tipRot(p); return w ? [0, (p[2] - sn[2] + 2) * w, -(p[1] - sn[1]) * w] : null; } },
    { param: 'tipWidth', field: squeeze(tipSq, 8, 0.25) },
    { param: 'boneWidth', field: squeeze((p) => { const t = along(p); return smooth(-0.15, 0.15, t) * (1 - smooth(0.62, 0.92, t)) * bump(Math.abs(side(p)) / 21) * front(p); }, 9) },
    { param: 'alar', field: sum(...both((s, k) => push(at(mean(k(48, 278), k(64, 294), k(129, 358)), 11, 12, 18), [-s * 0.55, 0, 0]))) },

    { param: 'zygoma', field: zygoma },
    { param: 'arch', field: arch },
    { param: 'angle', field: angle },
    { param: 'chinAdvance', field: push(((d) => (p: V3) => smooth(0, 0.8, bump(d(p))))(ell(mean(pog, pog, menton), 27, 25, 32)), [0, 0, 1]) },
    { param: 'chinLength', field: push(lowerThird, [0, -1, 0]) },
    { param: 'chinWidth', field: chinSide },

    { param: 'fatForehead', volume: 0.725, field: normalField(zone(mean(L(151), L(151), L(10)), [58, 36, 70])) },
    { param: 'fatTemple', volume: 0.83, field: normalField(pair([139, 71, 162], [368, 301, 389], [22, 22, 26])), dose: (v) => v * 2 },
    { param: 'fatCheek', volume: 1, field: normalField(frontCheek), dose: (v) => v * 2, fx: [['fold', saturate(0.35, 5), smile]] },
    { param: 'fatNasolabial', volume: 1, field: normalField(smile), dose: (v) => v * 2, fx: [['fold', saturate(0.85, 1.7), smile]] },
    { param: 'fatTear', volume: 1, field: normalField((p) => Math.max(...tear.map((d) => dome(d(p) / 9)))), dose: (v) => v * 2, fx: [['fold', saturate(0.85, 0.8), under]] },

    { param: 'browLift', field: browLift, fx: [['wrinkle', saturate(0.6, 4), foreheadZone], ['fold', saturate(0.5, 4), hood]] },
    { param: 'midface', field: midface, fx: [['fold', saturate(0.75, 4), smile], ['fold', saturate(0.45, 4), under]] },
    { param: 'smas', field: jowl, fx: [['fold', saturate(0.85, 5), marionette], ['fold', saturate(0.5, 8), smile], ['wrinkle', saturate(0.4, 8), cheeks]] },
    { param: 'neck', field: neck },

    { param: 'btxForehead', fx: [['wrinkle', saturate(1, 7), foreheadZone]] },
    { param: 'btxGlabella', fx: [['wrinkle', saturate(1, 7), glabella], ['fold', saturate(0.5, 10), glabella]] },
    { param: 'btxCrow', fx: [['wrinkle', saturate(1, 5), crow]] },
    { param: 'btxMasseter', field: masseter, dose: saturate(4.2, 25) },

    { param: 'picoSpot', fx: [['spot', sessions(0.95, 0.35), whole]] },
    { param: 'picoTone', fx: [['tone', sessions(0.9, 0.12), whole], ['spot', sessions(0.4, 0.06), whole]] },
    { param: 'vascular', fx: [['red', sessions(0.9, 0.32), whole]] },

    { param: 'hydration', fx: [['glow', sessions(1, 0.38), whole], ['texture', sessions(0.3, 0.25), whole]] },
    { param: 'pdrn', fx: [['texture', sessions(0.8, 0.25), whole], ['wrinkle', sessions(0.35, 0.2), whole], ['glow', sessions(0.35, 0.25), whole]] },
    { param: 'eyeRenew', fx: [['wrinkle', sessions(0.7, 0.3), either(under, crow)], ['fold', sessions(0.4, 0.25), under], ['tone', sessions(0.7, 0.28), under], ['red', sessions(0.5, 0.25), under]] },

    { param: 'hifuJaw', field: jowl, dose: saturate(5, 330), fx: [['fold', saturate(0.45, 330), marionette]] },
    { param: 'hifuSubmental', field: neck, dose: saturate(3.8, 150) },
    { param: 'rfCheek', field: midface, dose: saturate(2.6, 450), fx: [['fold', saturate(0.4, 450), smile], ['texture', saturate(0.35, 450), cheeks]] },
    { param: 'rfEye', field: browLift, dose: saturate(1.5, 250), fx: [['wrinkle', saturate(0.5, 250), either(crow, under)], ['fold', saturate(0.25, 250), hood]] },

    { param: 'pore', fx: [['texture', sessions(0.95, 0.3), pores]] },
    { param: 'scar', fx: [['scar', sessions(0.9, 0.25), either(cheeks, zone(L(151), [60, 30, 60]), zone(pog, [40, 26, 40]))]] },
    { param: 'resurface', fx: [['texture', sessions(0.7, 0.28), whole], ['scar', sessions(0.4, 0.2), whole], ['spot', sessions(0.35, 0.2), whole]] },
  ];
}

interface Sparse { idx: Uint32Array; d: Float32Array }
interface Baked { dose: (v: number) => number; field?: Sparse; fx: { ch: number; amp: (v: number) => number; w: Float32Array }[] }

export interface Outcome {
  disp: Float32Array;     // mm
  around: Float32Array;   // the same, followed by the points of `BELOW`
  fx: Uint8Array;         // 8 gains per face vertex, 0..255
  normal: Float32Array;   // post-operative face normals
}

/** Precomputes one sparse displacement basis per slider so that any plan is a weighted sum (sub-millisecond). */
export class SurgeryModel {
  private baked = new Map<string, Baked>();
  readonly skin: Float32Array; // 0 on lips, lids, nostrils; 1 on treatable skin
  private moved: Float32Array;
  readonly out: Outcome;

  constructor(readonly face: Face) {
    const n = T.count, P = face.position, N = face.normal, more = BELOW.flatMap(({ a, b, t, off }) => off.map((o, c) => P[a * 3 + c] * (1 - t) + P[b * 3 + c] * t + o));
    const points = Float32Array.from([...P, ...more]), normals = Float32Array.from([...N, ...BELOW.flatMap(() => [0, -1, 0])]);
    for (const e of effects(face)) {
      const f = e.field && sparse(points, normals, e.field);
      if (f && e.volume) {
        let v = 0; f.idx.forEach((i, k) => { v += Math.hypot(f.d[k * 3], f.d[k * 3 + 1], f.d[k * 3 + 2]) * (face.area[i] ?? 0); });
        const mmPerCc = (1000 * FAT_RETENTION * e.volume) / (v || 1); for (let i = 0; i < f.d.length; i++) f.d[i] *= mmPerCc;
      }
      const fx = (e.fx ?? []).map(([ch, amp, mask]) => ({ ch: FX[ch], amp, w: Float32Array.from({ length: n }, (_, i) => mask([face.position[i * 3], face.position[i * 3 + 1], face.position[i * 3 + 2]])) }));
      this.baked.set(e.param, { dose: e.dose ?? ((v) => v), field: f, fx });
    }
    const base = new Float32Array(468).fill(1), zero = [...BROWS, ...LIPS_OUTER, ...LIPS_INNER, ...LIPS_MID, ...NOSTRILS, ...EYES.flatMap((e) => [...e.upper, ...e.lower])];
    for (const i of zero) base[i] = 0;
    this.skin = T.spread(base);
    this.moved = new Float32Array(n * 3);
    const around = new Float32Array(points.length);
    this.out = { around, disp: around.subarray(0, n * 3), fx: new Uint8Array(n * 8), normal: face.normal.slice() };
  }

  apply(plan: Plan): Outcome {
    const { around, disp, fx, normal } = this.out, keep = new Float32Array(fx.length).fill(1);
    around.fill(0);
    for (const [id, v] of Object.entries(plan)) {
      const b = this.baked.get(id);
      if (!b || !v) continue;
      const a = b.dose(v);
      if (b.field) addScaled(around, b.field, a);
      for (const f of b.fx) { const g = f.amp(v); for (let i = 0; i < f.w.length; i++) if (f.w[i]) keep[i * 8 + f.ch] *= 1 - g * f.w[i]; }
    }
    for (let i = 0; i < T.count; i++) for (let c = 0; c < 8; c++) fx[i * 8 + c] = Math.round((1 - keep[i * 8 + c]) * 255);
    for (let i = 0; i < disp.length; i++) this.moved[i] = this.face.position[i] + disp[i];
    vertexNormals(this.moved, T.tris, normal);
    return this.out;
  }

  /** Landmarks after the plan, for measurements. Dense vertices 0..467 are the landmarks themselves. */
  landmarksAfter(): Float32Array {
    const p = this.face.points.slice();
    for (let i = 0; i < 468 * 3; i++) p[i] += this.out.disp[i];
    return p;
  }
}

function sparse(pos: Float32Array, nrm: Float32Array, f: Field): Sparse {
  const idx: number[] = [], d: number[] = [];
  for (let i = 0; i < pos.length; i += 3) {
    const v = f([pos[i], pos[i + 1], pos[i + 2]], [nrm[i], nrm[i + 1], nrm[i + 2]]);
    if (v && Math.abs(v[0]) + Math.abs(v[1]) + Math.abs(v[2]) > 1e-4) { idx.push(i / 3); d.push(...v); }
  }
  return { idx: Uint32Array.from(idx), d: Float32Array.from(d) };
}
function addScaled(out: Float32Array, s: Sparse, k: number) {
  for (let i = 0; i < s.idx.length; i++) { const j = s.idx[i] * 3; out[j] += s.d[i * 3] * k; out[j + 1] += s.d[i * 3 + 1] * k; out[j + 2] += s.d[i * 3 + 2] * k; }
}
