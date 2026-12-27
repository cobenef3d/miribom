import { angleDeg, dot, len, mean, sub, unit, type V3 } from './math';

export interface Metric { id: string; group: '얼굴' | '코' | '눈'; label: string; unit: 'mm' | '°' | ''; digits: number; ref?: string; get(p: ArrayLike<number>): number; line?: number[]; view: 'front' | 'side' }
const P = (p: ArrayLike<number>, ...ids: number[]): V3 => mean(...ids.map((i): V3 => [p[i * 3], p[i * 3 + 1], p[i * 3 + 2]]));
const dist = (a: number, b: number) => (p: ArrayLike<number>) => len(sub(P(p, a), P(p, b)));
const planar = (a: number, b: number) => (p: ArrayLike<number>) => { const d = sub(P(p, a), P(p, b)); return Math.hypot(d[0], d[1]); };
/** angle at `o`, measured in the sagittal plane */
const sagittal = (p: ArrayLike<number>, a: number, o: number, b: number) => { const f = (i: number): V3 => { const v = P(p, i); return [0, v[1], v[2]]; }; return angleDeg(sub(f(a), f(o)), sub(f(b), f(o))); };
/** signed distance in front of the nose tip → chin line (E-line), sagittal */
const eline = (i: number) => (p: ArrayLike<number>) => { const a = P(p, 1), b = P(p, 199), d = unit([0, b[1] - a[1], b[2] - a[2]]), v = sub(P(p, i), a); return dot([0, v[1], v[2]], [0, d[2], -d[1]]); };

/** Value as shown to people: fixed digits and a real minus sign. */
export const show = (v: number, digits: number) => (+v.toFixed(digits) || 0).toFixed(digits).replace('-', '−');
export const moved = (m: Metric, before: number, after: number) => show(before, m.digits) !== show(after, m.digits);

export const METRICS: Metric[] = [
  { id: 'bizygoma', group: '얼굴', label: '광대 폭', unit: 'mm', digits: 1, get: planar(234, 454), line: [234, 454], view: 'front' },
  { id: 'bigonial', group: '얼굴', label: '하악각 폭', unit: 'mm', digits: 1, get: planar(172, 397), line: [172, 397], view: 'front' },
  { id: 'ratio', group: '얼굴', label: '하악각 / 광대 비율', unit: '', digits: 2, get: (p) => planar(172, 397)(p) / planar(234, 454)(p), view: 'front' },
  { id: 'lower', group: '얼굴', label: '하안면 길이', unit: 'mm', digits: 1, get: planar(2, 152), line: [2, 152], view: 'front' },
  { id: 'thirds', group: '얼굴', label: '하안면 / 중안면 비율', unit: '', digits: 2, ref: '약 1.0', get: (p) => planar(2, 152)(p) / planar(9, 2)(p), view: 'front' },
  { id: 'eline', group: '얼굴', label: 'E라인 – 아랫입술', unit: 'mm', digits: 1, ref: '약 −2 ~ +2', get: eline(17), line: [1, 199], view: 'side' },
  { id: 'nasolabial', group: '코', label: '비순각', unit: '°', digits: 0, ref: '약 90–110', get: (p) => sagittal(p, 19, 2, 0), line: [19, 2, 0], view: 'side' },
  { id: 'nasofrontal', group: '코', label: '비전두각', unit: '°', digits: 0, ref: '약 130–145', get: (p) => sagittal(p, 9, 168, 195), line: [9, 168, 195], view: 'side' },
  { id: 'goode', group: '코', label: '코끝 돌출비 (Goode)', unit: '', digits: 2, ref: '0.55–0.60', get: (p) => Math.abs(P(p, 1)[2] - P(p, 129, 358)[2]) / dist(168, 1)(p), view: 'side' },
  { id: 'alarWidth', group: '코', label: '콧볼 폭', unit: 'mm', digits: 1, get: planar(48, 278), line: [48, 278], view: 'front' },
  { id: 'mrd', group: '눈', label: 'MRD1 (동공–윗눈꺼풀)', unit: 'mm', digits: 1, ref: '약 4–5', get: (p) => (P(p, 159)[1] - P(p, 468)[1] + P(p, 386)[1] - P(p, 473)[1]) / 2, view: 'front' },
  { id: 'eyeWidth', group: '눈', label: '눈 가로 길이', unit: 'mm', digits: 1, get: (p) => (planar(33, 133)(p) + planar(263, 362)(p)) / 2, line: [33, 133], view: 'front' },
  { id: 'intercanthal', group: '눈', label: '눈 사이 거리', unit: 'mm', digits: 1, get: planar(133, 362), line: [133, 362], view: 'front' },
  { id: 'tilt', group: '눈', label: '눈꼬리 각도', unit: '°', digits: 1, get: (p) => { const t = (o: number, q: number) => { const d = sub(P(p, q), P(p, o)); return (Math.atan2(d[1], Math.abs(d[0])) * 180) / Math.PI; }; return (t(133, 33) + t(362, 263)) / 2; }, view: 'front' },
];
