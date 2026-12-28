import { describe, expect, it } from 'vitest';
import { BELOW, FAT_RETENTION, FX, SurgeryModel } from '../src/core/anatomy';
import { EYES, HVID_MM, PD_MM } from '../src/core/landmarks';
import { fitLinear, similarity, solve } from '../src/core/math';
import { METRICS } from '../src/core/measure';
import { PARAMS, PROCEDURES, sanitize } from '../src/core/procedures';
import { reconstruct, type Shot } from '../src/core/reconstruct';
import { topology as T } from '../src/core/topology';

const rad = Math.PI / 180;
/** The canonical face photographed by an ideal camera; `depth` distorts the detector's z like a single-image estimate would. */
function photo(yaw = 0, pitch = 0, ppm = 6, depth = 1): Shot {
  const c = T.canonical, lm = new Float32Array(478 * 3), P: number[][] = Array.from({ length: 468 }, (_, i) => [c[i * 3], c[i * 3 + 1], c[i * 3 + 2]]);
  const eyes = EYES.map((e) => { const a = P[e.upper[0]], b = P[e.upper[8]]; return a.map((v, k) => (v + b[k]) / 2); }), k = PD_MM / Math.abs(eyes[0][0] - eyes[1][0]);
  EYES.forEach((e, i) => [[0, 0], [1, 0], [0, 1], [-1, 0], [0, -1]].forEach(([x, y], j) => { P[e.iris + j] = [eyes[i][0] + (x * HVID_MM) / 2 / k, eyes[i][1] + (y * HVID_MM) / 2 / k, eyes[i][2]]; }));
  const cy = Math.cos(yaw * rad), sy = Math.sin(yaw * rad), cx = Math.cos(pitch * rad), sx = Math.sin(pitch * rad);
  P.forEach(([x, y, z], i) => { const X = (cy * x + sy * z) * k, Z0 = (-sy * x + cy * z) * k, Y = cx * y * k - sx * Z0, Z = sx * y * k + cx * Z0; lm[i * 3] = 600 + X * ppm; lm[i * 3 + 1] = 700 - Y * ppm; lm[i * 3 + 2] = -Z * ppm * depth; });
  return { lm, width: 1200, height: 1500 };
}
const face = reconstruct([photo()]), model = new SurgeryModel(face);
const value = (id: string, p: ArrayLike<number>) => METRICS.find((m) => m.id === id)!.get(p);
const change = (plan: Record<string, number>, id: string) => { model.apply(plan); return value(id, model.landmarksAfter()) - value(id, face.points); };
const depthOf = (i: number) => (p: ArrayLike<number>) => p[i * 3 + 2];

describe('math', () => {
  it('solves linear systems and least squares', () => {
    expect([...solve(new Float64Array([4, 1, 1, 3]), new Float64Array([1, 2]), 2)].map((v) => +v.toFixed(4))).toEqual([0.0909, 0.6364]);
    const w = fitLinear([0, 1, 2, 3].map((x): [number[], number, number] => [[1, x], 2 + 3 * x, 1]), 2, 0); expect(w[0]).toBeCloseTo(2, 6); expect(w[1]).toBeCloseTo(3, 6);
  });
  it('recovers a similarity transform', () => {
    const b = T.canonical.map((v, i) => 1.3 * v + [5, -2, 9][i % 3]), s = similarity(T.canonical, b, [1, 33, 263, 152, 10, 200]); expect(s.s).toBeCloseTo(1.3, 3); expect(s.t[2]).toBeCloseTo(9, 2);
  });
});

describe('surface', () => {
  it('keeps the detected landmarks on the refined surface', () => { let e = 0; for (let i = 0; i < 468 * 3; i++) e = Math.max(e, Math.abs(face.position[i] - face.points[i])); expect(e).toBeLessThan(0.01); });
  it('has finite, unit normals facing out', () => { for (let i = 0; i < T.count; i++) expect(Math.hypot(face.normal[i * 3], face.normal[i * 3 + 1], face.normal[i * 3 + 2])).toBeCloseTo(1, 3); expect(face.normal[4 * 3 + 2]).toBeGreaterThan(0.5); });
});

describe('reconstruction', () => {
  it('recovers the metric scale, and obeys a known pupil distance', () => {
    expect(face.views[0].ppm).toBeCloseTo(6, 1); const f = reconstruct([photo()], 66); expect(f.views[0].ppm).toBeCloseTo((6 * PD_MM) / 66, 1);
  });
  it.each([[20, 0], [-35, 5], [35, -8], [0, 12]])('measures head pose yaw %i pitch %i', (y, p) => { const v = reconstruct([photo(y, p)]).views[0], v0 = face.views[0]; expect(v.yaw - v0.yaw).toBeCloseTo(y, 0); expect(Math.abs(v.pitch - v0.pitch - p)).toBeLessThan(2.5); });
  it('corrects a wrong single-image depth with oblique views', () => {
    const err = (shots: Shot[]) => { const g = reconstruct(shots).points; let e = 0, n = 0; for (const i of [1, 4, 5, 195, 6, 0, 17, 152, 199, 50, 280, 205, 425]) { e += Math.abs(g[i * 3 + 2] - face.points[i * 3 + 2]); n++; } return e / n; };
    const one = err([photo(0, 0, 6, 0.85)]), three = err([photo(0, 0, 6, 0.85), photo(35, 0, 5.5, 0.85), photo(-35, 0, 6.4, 0.85)]); expect(three).toBeLessThan(one * 0.75);
  });
  it('tells a frame that fits the face from one that does not', () => {
    const odd = photo(-20); for (let i = 0; i < 478; i++) odd.lm[i * 3] = 600 + (odd.lm[i * 3] - 600) * (1 + (odd.lm[i * 3 + 1] - 700) / 500); // melted, as when the detector lost the face
    const v = reconstruct([photo(), photo(20), photo(-10), photo(30), odd]).views.map((x) => x.miss); expect(Math.max(...v.slice(1, 4)), v.join()).toBeLessThan(5 /* MISFIT */); expect(v[4], v.join()).toBeGreaterThan(5);
    expect(Math.max(...reconstruct([photo(), photo(20), photo(-10), photo(30)]).views.map((x) => x.miss))).toBeLessThan(1);
  });
  it('puts every frame where its photo shows the face', () => {
    const yaws = [0, 15, 30, 45, -30], g = reconstruct(yaws.map((y) => photo(y))); yaws.forEach((y, k) => { expect(Math.abs(g.views[k].yaw - g.views[0].yaw - y), `${y}`).toBeLessThan(2); for (const i of [4, 152, 33, 263, 61, 291]) { const lm = photo(y).lm; if (Math.abs(y) < 40) expect(Math.hypot(g.views[k].uv[i * 2] * 1200 - lm[i * 3], g.views[k].uv[i * 2 + 1] * 1500 - lm[i * 3 + 1]) / 6, `${y} ${i}`).toBeLessThan(2); } });
  });
});

describe('procedures', () => {
  it('leaves the face untouched without a plan', () => { model.apply({}); expect(model.out.disp.every((v) => v === 0)).toBe(true); expect(model.out.around.every((v) => v === 0)).toBe(true); expect(model.out.fx.every((v) => v === 0)).toBe(true); });
  it('every slider has a finite, visible effect', () => {
    for (const q of PROCEDURES) { for (const x of q.params) { model.apply({ [x.id]: x.max }); expect(model.out.disp.every(Number.isFinite), x.id).toBe(true); const used = x.id === 'lidCrease' || x.id === 'lidShape' || model.out.disp.some((v) => Math.abs(v) > 0.3) || model.out.around.some((v) => Math.abs(v) > 0.3) || model.out.fx.some((v) => v > 40); expect(used, x.id).toBe(true); expect(x.usual[0]).toBeGreaterThanOrEqual(x.min); expect(x.usual[1]).toBeLessThanOrEqual(x.max); } }
  });
  it('millimetre sliders never move skin further than they say', () => {
    for (const q of Object.values(PARAMS).filter((x) => x.unit === 'mm' && !x.id.startsWith('lid'))) { model.apply({ [q.id]: q.max }); let m = 0; const d = model.out.around; for (let i = 0; i < d.length; i += 3) m = Math.max(m, Math.hypot(d[i], d[i + 1], d[i + 2])); expect(m, q.id).toBeLessThan(q.max * 1.12); expect(m, q.id).toBeGreaterThan(q.max * 0.2); }
  });
  it('stays symmetric', () => { model.apply({ angle: 6, arch: 3, alar: 4, zygoma: 3, smas: 6, lateral: 2 }); for (const [r, l] of [[172, 397], [58, 288], [234, 454], [50, 280], [33, 263], [48, 278]]) { expect(model.out.disp[r * 3]).toBeCloseTo(-model.out.disp[l * 3], 1); expect(model.out.disp[r * 3 + 1]).toBeCloseTo(model.out.disp[l * 3 + 1], 1); } });
  it('measurements change by what the sliders promise', () => {
    expect(change({ alar: 4 }, 'alarWidth')).toBeGreaterThan(-4.6); expect(change({ alar: 4 }, 'alarWidth')).toBeLessThan(-3.2);
    expect(change({ epicanthus: 2 }, 'intercanthal')).toBeCloseTo(-4, 0); expect(change({ lateral: 2 }, 'eyeWidth')).toBeCloseTo(2, 0); expect(change({ ptosis: 1.5 }, 'mrd')).toBeCloseTo(1.5, 0);
    expect(change({ chinLength: -4 }, 'lower')).toBeCloseTo(-4, 0); expect(change({ angle: 6 }, 'bigonial')).toBeLessThan(-9); expect(change({ angle: 6 }, 'bigonial')).toBeGreaterThan(-12.6);
    expect(change({ tipRotation: 10 }, 'nasolabial')).toBeGreaterThan(4); expect(change({ dorsum: 4 }, 'nasofrontal')).toBeGreaterThan(2);
    const tip = (plan: Record<string, number>, i: number) => { model.apply(plan); return depthOf(i)(model.landmarksAfter()) - depthOf(i)(face.points); }; expect(tip({ tipProjection: 3 }, 4)).toBeCloseTo(3, 0); expect(tip({ dorsum: 4 }, 197)).toBeGreaterThan(3); expect(tip({ hump: 3 }, 197)).toBeLessThan(-1.8); expect(tip({ chinAdvance: 5 }, 199)).toBeGreaterThan(4);
  });
  // part of a forehead or temple graft lies under the hair, outside the face mesh
  it.each([['fatForehead', 12, 0.725], ['fatTemple', 5, 1.66], ['fatCheek', 4, 2], ['fatNasolabial', 2, 2], ['fatTear', 1, 2]])('%s adds the retained volume', (id, cc, share) => {
    model.apply({ [id]: cc }); let v = 0; const d = model.out.disp; for (let i = 0; i < T.count; i++) v += Math.hypot(d[i * 3], d[i * 3 + 1], d[i * 3 + 2]) * face.area[i];
    expect(v / 1000).toBeCloseTo(cc * share * FAT_RETENTION, 1);
  });
  it('carries changes of neck, jaw and chin into the photo below the face', () => {
    const below = (plan: Record<string, number>) => { model.apply(plan); return model.out.around.subarray(T.count * 3); }; expect(below({}).length).toBe(BELOW.length * 3);
    const lift = below({ neck: 6 }); let top = 0; for (let i = 0; i < BELOW.length; i++) top = Math.max(top, lift[i * 3 + 1]); expect(top).toBeGreaterThan(3);
    // the rows start where the jaw line moves to, so nothing tears
    for (const plan of [{ angle: 6 }, { chinLength: -4 }, { chinAdvance: 5 }] as Record<string, number>[]) { const b = below(plan), d = model.out.disp; BELOW.forEach((q, i) => { if (i % 9) return; for (let c = 0; c < 3; c++) expect(Math.abs(b[i * 3 + c] - (d[q.a * 3 + c] * (1 - q.t) + d[q.b * 3 + c] * q.t))).toBeLessThan(2.5); }); }
  });
  it('treatment strength grows with sessions and saturates', () => { const at = (n: number) => { model.apply({ pore: n }); let m = 0; for (let i = 0; i < T.count; i++) m = Math.max(m, model.out.fx[i * 8 + FX.texture]); return m; }; expect(at(4)).toBeGreaterThan(at(2)); expect(at(8) - at(6)).toBeLessThan(at(2) - at(1)); });
  it('sanitises foreign plans', () => { expect(sanitize({ dorsum: 99, hump: -4, nonsense: 3, alar: NaN, pore: 2.4, tipRotation: 3.3 })).toEqual({ dorsum: 7, pore: 2, tipRotation: 3.5 }); });
});

it('all measurements are plausible on an average face', () => {
  const range: Record<string, [number, number]> = { bizygoma: [115, 160], bigonial: [85, 135], ratio: [0.6, 0.95], lower: [45, 80], thirds: [0.7, 1.4], eline: [-9, 6], nasolabial: [75, 130], nasofrontal: [115, 165], goode: [0.4, 0.8], alarWidth: [26, 45], mrd: [1, 8], eyeWidth: [22, 36], intercanthal: [24, 42], tilt: [-8, 14] };
  for (const m of METRICS) { const v = m.get(face.points); expect(v, m.id).toBeGreaterThan(range[m.id][0]); expect(v, m.id).toBeLessThan(range[m.id][1]); }
});
