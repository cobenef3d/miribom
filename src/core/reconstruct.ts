import { BROWS, EYES, HVID_MM, OVAL, PAIRS, PD_MM, RIGID } from './landmarks';
import { add, cross, fitLinear, mean, mm3, mv, rbf, similarity, smooth, solve, sub, tr, unit, type M3, type V3 } from './math';
import { topology as T, vertexNormals } from './topology';
import { MIDLINE, profileScale, type Side } from '../vision/profile';

/** One detected photograph. `lm`: 478 x (px, py down, z px; smaller z = nearer). */
export interface Shot { lm: Float32Array; width: number; height: number; side?: Side; iris?: Iris[] }
/** Outline of an iris as seen in the photo, px. `narrow`: width over height, below 1 when the eye looks past the camera. */
export interface Iris { x: number; y: number; r: number; narrow: number }

/** Eye opening in the photo plane, in mm. t: 0 inner → 1 outer canthus, h: height above the canthal line. */
export interface EyeModel { o: [number, number]; ex: [number, number]; ey: [number, number]; len: number; upper: number[]; lower: number[]; iris: [number, number]; r: number; narrow: number }

export interface View {
  width: number; height: number;
  ppm: number;          // pixels per millimetre
  R: M3;                // canonical -> camera rotation
  uv: Float32Array;     // dense texture coordinates (v down)
  z: Float32Array;      // dense camera depth, mm
  eyes: EyeModel[];
  yaw: number; pitch: number; roll: number; // degrees
  miss: number;         // mean distance between the posed 3D face and what was seen here, mm
}

export interface Face {
  points: Float32Array;   // 478 landmarks, canonical frame, mm (origin at the nasal root)
  position: Float32Array; // dense surface
  normal: Float32Array;
  area: Float32Array;     // mm² per dense vertex
  views: View[];          // [0] is the frontal reference
}

export const at = (a: ArrayLike<number>, i: number): V3 => [a[i * 3], a[i * 3 + 1], a[i * 3 + 2]];

const gap = (lm: Float32Array, a: number, b: number) => Math.hypot(lm[a * 3] - lm[b * 3], lm[a * 3 + 1] - lm[b * 3 + 1], lm[a * 3 + 2] - lm[b * 3 + 2]);
export const irisPx = (lm: Float32Array) => (gap(lm, EYES[0].iris + 1, EYES[0].iris + 3) + gap(lm, EYES[1].iris + 1, EYES[1].iris + 3)) / 2;
const pupilPx = (lm: Float32Array) => gap(lm, EYES[0].iris, EYES[1].iris);
/**
 * Scale of a photo without a ruler. Iris width and pupil distance both vary by ≈5 % between adults and their detection
 * errors are unrelated, so the geometric mean is steadier than either. A known pupil distance (from a glasses prescription) settles it.
 */
export const PROFILE = 56, SIDE_YAW = 85; // from PROFILE on (as read by the network, which saturates near 65°) a photo is treated as a side view
export const isProfile = (s: Shot) => !!s.side || Math.abs(shotPose(s).yaw) > PROFILE;
/** Frontal landmarks in millimetres, in the frame of the frontal camera. */
export const frontal = (s: Shot, pd?: number) => toCamera(s, pixelsPerMm(s, pd));
export const pixelsPerMm = (s: Shot, pd?: number) => isProfile(s) ? profileScale(s) : pd ? pupilPx(s.lm) / pd : Math.sqrt((irisPx(s.lm) / HVID_MM) * (pupilPx(s.lm) / PD_MM));

const toCamera = (s: Shot, ppm: number) => {
  const p = new Float32Array(478 * 3);
  for (let i = 0; i < 478; i++) { p[i * 3] = s.lm[i * 3] / ppm; p[i * 3 + 1] = -s.lm[i * 3 + 1] / ppm; p[i * 3 + 2] = -s.lm[i * 3 + 2] / ppm; }
  return p;
};

/** Head axes: average fit for pitch, then left/right landmark pairs fix the lateral axis (removes yaw/roll bias). */
function headRotation(cam: Float32Array): M3 {
  const fit = similarity(T.canonical, cam, RIGID);
  let x: V3 = [0, 0, 0];
  for (const [r, l] of PAIRS) x = add(x, sub(at(cam, l), at(cam, r)));
  x = unit(x);
  const y0: V3 = [fit.R[1], fit.R[4], fit.R[7]], z = unit(cross(x, y0)), y = cross(z, x);
  return [x[0], y[0], z[0], x[1], y[1], z[1], x[2], y[2], z[2]];
}

export function eulerDeg(R: M3) {
  const d = 180 / Math.PI;
  return { yaw: Math.atan2(R[2], R[8]) * d, pitch: Math.asin(Math.max(-1, Math.min(1, -R[5]))) * d, roll: Math.atan2(R[3], R[4]) * d };
}

export function shotPose(s: Shot) { return eulerDeg(headRotation(toCamera(s, 1))); }

/**
 * Builds a metric face from one frontal shot, refined with any number of oblique shots.
 * Oblique views only contribute their in-plane coordinates (reliable); depth is triangulated from them, mostly from those up to
 * about 40°: further round the detector draws a far cheek it cannot see, which made the shape worse in every test.
 * All fitting happens in the frame of the frontal camera, where x and y are measured and only z is a guess.
 */
export function reconstruct(shots: Shot[], pd?: number): Face {
  const ppm0 = pixelsPerMm(shots[0], pd), Y = toCamera(shots[0], ppm0), rel = shots.length > 1 ? triangulate(Y, shots, ppm0) : [];
  const R0 = headRotation(Y), Rt = tr(R0), root = at(Y, 168), X = new Float32Array(478 * 3);
  for (let i = 0; i < 478; i++) X.set(mv(Rt, ...sub(at(Y, i), root)), i * 3);
  const poses = [{ ppm: ppm0, R: R0, t: [0, 0, 0] }, ...rel.map(({ s, R, t }) => ({ ppm: s, R: mm3(R, R0), t: add(t, mv(R, ...root).map((x) => x * s) as V3) }))];

  const position = T.lift(X, 3, 16), normal = new Float32Array(position.length), area = new Float32Array(T.count);
  vertexNormals(position, T.tris, normal, area);

  const views = shots.map((s, k): View => {
    const { ppm, R } = poses[k], px = new Float32Array(468 * 2), z = new Float32Array(T.count);
    const at2 = s.side ? onProfile(X, s, poses[k]) : k ? onTurned(X, normal, s, poses[k]) : s.lm;
    for (let i = 0; i < 468; i++) { px[i * 2] = at2[i * 3] / s.width; px[i * 2 + 1] = at2[i * 3 + 1] / s.height; }
    for (let i = 0; i < T.count; i++) z[i] = R[6] * position[i * 3] + R[7] * position[i * 3 + 1] + R[8] * position[i * 3 + 2];
    let miss = 0; if (k && !s.side) for (const i of RIGID) { const q = mv(R, ...at(X, i)); miss += Math.hypot(q[0] + (poses[k].t[0] - s.lm[i * 3]) / ppm, q[1] + (poses[k].t[1] + s.lm[i * 3 + 1]) / ppm) / RIGID.length; }
    return { miss, width: s.width, height: s.height, ppm, R, uv: T.lift(px, 2, 20), z, eyes: EYES.map((_, e) => eyeModel(s, ppm, e)), ...eulerDeg(R) };
  });
  return { points: X, position, normal, area, views };
}

const rad = Math.PI / 180, rotation = (yaw: number, pitch: number): M3 => { const [c, s, a, b] = [Math.cos(yaw * rad), Math.sin(yaw * rad), Math.cos(pitch * rad), Math.sin(pitch * rad)]; return [c, s * b, s * a, 0, a, -b, -s, c * b, c * a]; };
const MID = new Set<number>(MIDLINE);

const PLANE = [9, 8, 168, 164, 18, 200]; // midline points on the facial plane: they tie the outline's depth to the rest of the face
/**
 * Side views, already measured by `alignProfile`: heights come from the frontal photo, depths from the outline. No average face is involved.
 * Points off the midline also move with their distance from it, for which the usual side view is taken to be 85°.
 */
function outline(Y: Float32Array, shots: Shot[]): Map<number, Pose> {
  const out = new Map<number, Pose>(), fits = shots.flatMap((s, k) => (k && s.side ? [{ s, k, ...s.side, mid: s.side.found.filter((i) => MID.has(i)) }] : [])); if (!fits.length) return out;
  const c = Math.cos(SIDE_YAW * rad), sn = Math.sin(SIDE_YAW * rad), shift = new Map<number, number>();
  for (let round = 0; ; round++) {
    const sum = new Map<number, [number, number]>();
    for (const { s, sign, tilt, scale, found } of fits) {
      const z = (i: number) => ((Math.cos(tilt) * sign * s.lm[i * 3] - (MID.has(i) ? 0 : c * sign * (Y[i * 3] - Y[168 * 3]) * scale)) / sn + Math.sin(tilt) * s.lm[i * 3 + 1]) / scale, plane = PLANE.filter((i) => found.includes(i)), lift = plane.reduce((t, i) => t + (Y[i * 3 + 2] - z(i)) / plane.length, 0);
      for (const i of found) { const q = sum.get(i) ?? [0, 0]; sum.set(i, [q[0] + z(i) + lift - Y[i * 3 + 2], q[1] + 1]); }
    }
    for (const [i, [v, m]] of sum) shift.set(i, v / m); if (round === 4) break;
    // both sides show the same outline: turn and scale each photo until they agree (a similarity in the plane of the midline, solved with complex numbers)
    for (const f of fits) {
      const n = f.mid.length, y = f.mid.map((i) => Y[i * 3 + 1]), z = f.mid.map((i) => Y[i * 3 + 2] + shift.get(i)!), v = f.mid.map((i) => -f.s.lm[i * 3 + 1]), u = f.mid.map((i) => (f.sign * f.s.lm[i * 3]) / sn), avg = (a: number[]) => a.reduce((p, q) => p + q, 0) / n, [my, mz, mv0, mu] = [y, z, v, u].map(avg); let re = 0, im = 0, d = 0;
      for (let q = 0; q < n; q++) { const a = y[q] - my, b = z[q] - mz, g = v[q] - mv0, h = u[q] - mu; re += a * g + b * h; im += a * h - b * g; d += a * a + b * b; }
      f.tilt = Math.atan2(im, re); f.scale = Math.hypot(re, im) / d;
    }
  }
  // features seen from one side only are mirrored
  for (const [r, l] of [...PAIRS, ...EYES[0].upper.map((v, i) => [v, EYES[1].upper[i]]), ...EYES[0].lower.map((v, i) => [v, EYES[1].lower[i]])]) { const a = shift.get(r), b = shift.get(l); if (a !== undefined && b === undefined) shift.set(l, a); if (b !== undefined && a === undefined) shift.set(r, b); }
  // a frontal photo cannot tell how far the head is nodded: that part of the correction grows evenly with height and moves the whole face
  const [slope, base] = fitLinear(PLANE.filter((i) => shift.has(i)).map((i): [number[], number, number] => [[Y[i * 3 + 1], 1], shift.get(i)!, 1]), 2, 0), nod = (i: number) => slope * Y[i * 3 + 1] + base;
  if (shift.has(9)) for (const i of BROWS) shift.set(i, nod(i) + shift.get(9)! - nod(9)); // the brow ridge belongs to the forehead, however deep the eyes lie
  // what is left is local: it fades out smoothly between the measured points and the border of the face
  const known = [...shift.keys()], rim = OVAL.filter((i) => Math.abs(Y[i * 3] - Y[168 * 3]) > 40), flat = (i: number): V3 => [Y[i * 3], Y[i * 3 + 1], 0], local = rbf([...known, ...rim].map(flat), [...known.map((i): V3 => [0, 0, shift.get(i)! - nod(i)]), ...rim.map((): V3 => [0, 0, 0])], 110, 4e-3);
  const move = Array.from({ length: 478 }, (_, i) => nod(i) + local(...flat(i))[2]); move.forEach((d, i) => { Y[i * 3 + 2] += d; });
  for (const { k, s, scale, tilt, sign, mid } of fits) { const R = rotation(sign * SIDE_YAW, tilt / rad); let t: V3 = [0, 0, 0]; for (const i of mid) { const q = mv(R, ...at(Y, i)); t = [t[0] + (s.lm[i * 3] - scale * q[0]) / mid.length, t[1] + (-s.lm[i * 3 + 1] - scale * q[1]) / mid.length, 0]; } out.set(k, { s: scale, R, t }); }
  return out;
}

/** Texture coordinates for a profile: the posed 3D face, corrected by what the reliable landmarks say. */
function onProfile(X: Float32Array, s: Shot, { ppm, R, t }: { ppm: number; R: M3; t: ArrayLike<number> }): Float32Array {
  const ids = s.side!.found.filter((i) => i < 468), out = new Float32Array(1404), p = new Float32Array(1404);
  for (let i = 0; i < 468; i++) { const q = mv(R, ...at(X, i)); p[i * 3] = q[0] * ppm + t[0]; p[i * 3 + 1] = -(q[1] * ppm + t[1]); }
  for (let i = 0; i < 468; i++) {
    let w = 0.05, dx = 0, dy = 0; for (const j of ids) { const g = Math.exp(-((X[i * 3] - X[j * 3]) ** 2 + (X[i * 3 + 1] - X[j * 3 + 1]) ** 2 + (X[i * 3 + 2] - X[j * 3 + 2]) ** 2) / 72); w += g; dx += g * (s.lm[j * 3] - p[j * 3]); dy += g * (s.lm[j * 3 + 1] - p[j * 3 + 1]); }
    out[i * 3] = p[i * 3] + dx / w - s.side!.sign * 0.9 * ppm * Math.exp(-((X[i * 3] / 5) ** 2)) /* never quite on the edge, or the background shows */; out[i * 3 + 1] = p[i * 3 + 1] + dy / w;
  }
  return out;
}

/**
 * Texture coordinates for a turned head. The far side of the nose is out of sight, and the detector guesses it several mm out into the
 * eye corner. It is put where the 3D shape, known from the frames that do show it, says; nearby visible landmarks take out what is left of the misfit.
 */
function onTurned(X: Float32Array, N: Float32Array, s: Shot, { ppm, R, t }: { ppm: number; R: M3; t: ArrayLike<number> }): Float32Array {
  const out = s.lm.slice(), p = new Float32Array(936), facing = new Float32Array(468), nose = (i: number) => (1 - smooth(13, 22, Math.abs(X[i * 3]))) * smooth(-62, -54, X[i * 3 + 1]) * (1 - smooth(4, 12, X[i * 3 + 1]));
  for (let i = 0; i < 468; i++) { const q = mv(R, ...at(X, i)); p[i * 2] = q[0] * ppm + t[0]; p[i * 2 + 1] = -(q[1] * ppm + t[1]); facing[i] = mv(R, ...at(N, i))[2]; }
  for (let i = 0; i < 468; i++) {
    const hidden = nose(i) * (1 - smooth(0.05, 0.4, facing[i])); if (hidden < 0.01) continue; let w = 1e-6, dx = 0, dy = 0;
    for (let j = 0; j < 468; j++) { const g = smooth(0.3, 0.6, facing[j]) * nose(j) * Math.exp(-((X[i * 3] - X[j * 3]) ** 2 + (X[i * 3 + 1] - X[j * 3 + 1]) ** 2 + (X[i * 3 + 2] - X[j * 3 + 2]) ** 2) / 128); w += g; dx += g * (s.lm[j * 3] - p[j * 2]); dy += g * (s.lm[j * 3 + 1] - p[j * 2 + 1]); }
    out[i * 3] += hidden * (p[i * 2] + dx / w - out[i * 3]); out[i * 3 + 1] += hidden * (p[i * 2 + 1] + dy / w - out[i * 3 + 1]);
  }
  return out;
}

type Pose = { s: number; R: M3; t: V3 };
/**
 * Scaled-orthographic bundle adjustment. Rewrites `Y` in place and returns the pose of every extra view.
 * (An affine self-calibration of the depth scale was tried as well: exact on ideal cameras, but nearly twice as far off at the
 * nose once lens perspective and detector noise come in – see tools/lab/accuracy.mjs.)
 */
function triangulate(Y: Float32Array, shots: Shot[], ppm0: number): Pose[] {
  const cams = shots.map((s) => toCamera(s, 1)), N = new Float32Array(468 * 3), prior = Y.slice(), ids = Array.from({ length: 468 }, (_, i) => i).filter((i) => T.canonical[i * 3 + 1] > -45); // skip the mobile jaw
  const side = shots.map((s) => !!s.side), trust = shots.map((s, k) => (k ? Math.min(1, Math.max(0.05, (45 - Math.abs(shotPose(s).yaw)) / 10)) : 1.5)); let poses: Pose[] = [];
  for (let round = 0; round < 6; round++) {
    poses = cams.map((c, k): Pose => {
      if (!k || side[k]) return { s: ppm0, R: [1, 0, 0, 0, 1, 0, 0, 0, 1], t: [0, 0, 0] };
      const f = similarity(Y, c, RIGID); if (!round) return f;
      const mixed = c.slice(); // this view's own depth is replaced by that of the current shape: only x and y drive the pose
      for (const i of ids) mixed[i * 3 + 2] = f.s * mv(f.R, Y[i * 3], Y[i * 3 + 1], Y[i * 3 + 2])[2] + f.t[2];
      return similarity(Y, mixed, ids);
    });
    vertexNormals(Y.subarray(0, 1404), baseTris, N);
    for (let i = 0; i < 468; i++) {
      const A = new Float64Array(9), b = new Float64Array(3), row = (q: V3, y: number, w: number) => { for (let r = 0; r < 3; r++) { b[r] += w * q[r] * y; for (let c = 0; c < 3; c++) A[r * 3 + c] += w * q[r] * q[c]; } };
      row([1, 0, 0], prior[i * 3], 0.02); row([0, 1, 0], prior[i * 3 + 1], 0.02); row([0, 0, 1], prior[i * 3 + 2], 0.12); // x and y were measured, z is a soft hint
      poses.forEach(({ s, R, t }, k) => {
        if (side[k]) return;
        const w = trust[k] * Math.max(0, mv(R, N[i * 3], N[i * 3 + 1], N[i * 3 + 2])[2]) ** 2 + 1e-3;
        row([R[0], R[1], R[2]], (cams[k][i * 3] - t[0]) / s, w); row([R[3], R[4], R[5]], (cams[k][i * 3 + 1] - t[1]) / s, w);
      });
      Y.set(solve(A, b, 3), i * 3);
    }
  }
  outline(Y, shots).forEach((pose, k) => (poses[k] = pose));
  return poses.slice(1);
}

export const lidHeight = (c: ArrayLike<number>, t: number) => t * (1 - t) * (c[0] + t * (c[1] + t * (c[2] + t * c[3])));
export function eyeModel(s: Shot, ppm: number, e: number): EyeModel {
  const { upper, lower, iris } = EYES[e], P = (i: number): [number, number] => [s.lm[i * 3] / ppm, -s.lm[i * 3 + 1] / ppm];
  const o = P(upper[8]), q = P(upper[0]), len = Math.hypot(q[0] - o[0], q[1] - o[1]), ex: [number, number] = [(q[0] - o[0]) / len, (q[1] - o[1]) / len];
  const sgn = Math.sign(ex[0]) || 1, ey: [number, number] = [-ex[1] * sgn, ex[0] * sgn];
  const place = (p: [number, number]) => { const x = p[0] - o[0], y = p[1] - o[1]; return [(x * ex[0] + y * ex[1]) / len, x * ey[0] + y * ey[1]]; };
  const local = (i: number) => place(P(i)), seen = s.iris?.[e];
  // `lidHeight`: exact at both canthi, free in between
  const fit = (chain: readonly number[]) => [...fitLinear(chain.slice(1, -1).map((i) => { const [t, h] = local(i), b = t * (1 - t); return [[b, b * t, b * t * t, b * t * t * t], h, 1] as [number[], number, number]; }), 4, 1e-4)];
  const c = seen ? place([seen.x / ppm, -seen.y / ppm]) : local(iris), r = seen ? seen.r / ppm : gap(s.lm, iris + 1, iris + 3) / 2 / ppm;
  return { o, ex, ey, len, upper: fit(upper), lower: fit(lower), iris: [c[0] * len, c[1]], r, narrow: seen?.narrow ?? 1 };
}

/** Coarse (468-vertex) triangles, used only for visibility estimates. */
import raw from '../data/facemesh.json';
const baseTris = Uint16Array.from(raw.f);

/** Convenience accessor for anatomical points. */
export const landmark = (f: Pick<Face, 'points'>, ...ids: number[]): V3 => mean(...ids.map((i) => at(f.points, i)));
