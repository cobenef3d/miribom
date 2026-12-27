export type V3 = [number, number, number];
export const sub = (a: V3, b: V3): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
export const add = (a: V3, b: V3): V3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
export const mul = (a: V3, k: number): V3 => [a[0] * k, a[1] * k, a[2] * k];
export const dot = (a: V3, b: V3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
export const cross = (a: V3, b: V3): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
export const len = (a: V3) => Math.hypot(a[0], a[1], a[2]);
export const unit = (a: V3): V3 => mul(a, 1 / (len(a) || 1));
export const mean = (...p: V3[]): V3 => mul(p.reduce(add, [0, 0, 0]), 1 / p.length);
export const clamp = (x: number, a = 0, b = 1) => (x < a ? a : x > b ? b : x);
export const smooth = (a: number, b: number, x: number) => { const t = clamp((x - a) / (b - a)); return t * t * (3 - 2 * t); };
export const angleDeg = (a: V3, b: V3) => (Math.acos(clamp(dot(unit(a), unit(b)), -1, 1)) * 180) / Math.PI;

/** Row-major 3x3. */
export type M3 = [number, number, number, number, number, number, number, number, number];
export const mv = (m: M3, x: number, y: number, z: number): V3 => [m[0] * x + m[1] * y + m[2] * z, m[3] * x + m[4] * y + m[5] * z, m[6] * x + m[7] * y + m[8] * z];
export const mm3 = (a: M3, b: M3): M3 => { const o = new Array(9) as M3; for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) o[r * 3 + c] = a[r * 3] * b[c] + a[r * 3 + 1] * b[c + 3] + a[r * 3 + 2] * b[c + 6]; return o; };
export const tr = (m: M3): M3 => [m[0], m[3], m[6], m[1], m[4], m[7], m[2], m[5], m[8]];

/** In-place Gaussian elimination with partial pivoting; b holds `k` right-hand sides (row-major n x k). */
export function solve(A: Float64Array, b: Float64Array, n: number, k = 1): Float64Array {
  for (let c = 0; c < n; c++) {
    let p = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(A[r * n + c]) > Math.abs(A[p * n + c])) p = r;
    if (Math.abs(A[p * n + c]) < 1e-14) throw new Error('singular system');
    if (p !== c) {
      for (let j = c; j < n; j++) { const t = A[c * n + j]; A[c * n + j] = A[p * n + j]; A[p * n + j] = t; }
      for (let j = 0; j < k; j++) { const t = b[c * k + j]; b[c * k + j] = b[p * k + j]; b[p * k + j] = t; }
    }
    const inv = 1 / A[c * n + c];
    for (let r = c + 1; r < n; r++) {
      const f = A[r * n + c] * inv;
      if (!f) continue;
      for (let j = c + 1; j < n; j++) A[r * n + j] -= f * A[c * n + j];
      for (let j = 0; j < k; j++) b[r * k + j] -= f * b[c * k + j];
    }
  }
  for (let r = n - 1; r >= 0; r--)
    for (let j = 0; j < k; j++) {
      let s = b[r * k + j];
      for (let c = r + 1; c < n; c++) s -= A[r * n + c] * b[c * k + j];
      b[r * k + j] = s / A[r * n + r];
    }
  return b;
}

/** Weighted least squares through the normal equations with ridge term. rows: basis(i) -> phi, target y. */
export function fitLinear(rows: Iterable<[ArrayLike<number>, number, number]>, n: number, ridge = 0): Float64Array {
  const A = new Float64Array(n * n), b = new Float64Array(n);
  for (const [phi, y, w] of rows)
    for (let i = 0; i < n; i++) { const f = phi[i] * w; b[i] += f * y; for (let j = 0; j < n; j++) A[i * n + j] += f * phi[j]; }
  for (let i = 0; i < n; i++) A[i * n + i] += ridge + 1e-9;
  return solve(A, b, n);
}

/** Smooth interpolation of scattered values: compactly supported Wendland kernel, always solvable and zero beyond `radius`. */
export function rbf(at: V3[], values: V3[], radius: number, ridge = 1e-3): (x: number, y: number, z: number) => V3 {
  const n = at.length, phi = (d: number) => { const r = d / radius; return r < 1 ? (1 - r) ** 4 * (4 * r + 1) : 0; }, A = new Float64Array(n * n), w = Float64Array.from(values.flat());
  at.forEach((a, i) => at.forEach((b, j) => { A[i * n + j] = phi(Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2])) + (i === j ? ridge : 0); })); solve(A, w, n, 3);
  return (x, y, z) => { const o: V3 = [0, 0, 0]; for (let j = 0; j < n; j++) { const f = phi(Math.hypot(x - at[j][0], y - at[j][1], z - at[j][2])); if (f) for (let k = 0; k < 3; k++) o[k] += f * w[j * 3 + k]; } return o; };
}

export interface Similarity { s: number; R: M3; t: V3 }

/** Horn's closed-form absolute orientation: b ≈ s·R·a + t. */
export function similarity(a: ArrayLike<number>, b: ArrayLike<number>, ids: readonly number[]): Similarity {
  const ca: V3 = [0, 0, 0], cb: V3 = [0, 0, 0], n = ids.length;
  for (const i of ids) for (let k = 0; k < 3; k++) { ca[k] += a[i * 3 + k] / n; cb[k] += b[i * 3 + k] / n; }
  const S = new Float64Array(9); let va = 0;
  for (const i of ids)
    for (let r = 0; r < 3; r++) {
      const p = a[i * 3 + r] - ca[r]; va += p * p;
      for (let c = 0; c < 3; c++) S[r * 3 + c] += p * (b[i * 3 + c] - cb[c]);
    }
  const [xx, xy, xz, yx, yy, yz, zx, zy, zz] = S;
  const N = [
    [xx + yy + zz, yz - zy, zx - xz, xy - yx], [yz - zy, xx - yy - zz, xy + yx, zx + xz],
    [zx - xz, xy + yx, -xx + yy - zz, yz + zy], [xy - yx, zx + xz, yz + zy, -xx - yy + zz],
  ];
  const [w, x, y, z] = maxEigen4(N);
  const R: M3 = [
    1 - 2 * (y * y + z * z), 2 * (x * y - w * z), 2 * (x * z + w * y), 2 * (x * y + w * z), 1 - 2 * (x * x + z * z), 2 * (y * z - w * x),
    2 * (x * z - w * y), 2 * (y * z + w * x), 1 - 2 * (x * x + y * y),
  ];
  let num = 0;
  for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) num += R[r * 3 + c] * S[c * 3 + r];
  const s = num / va, q = mv(R, ...ca);
  return { s, R, t: [cb[0] - s * q[0], cb[1] - s * q[1], cb[2] - s * q[2]] };
}

function maxEigen4(m: number[][]): number[] {
  const V = [0, 1, 2, 3].map((i) => [0, 1, 2, 3].map((j) => +(i === j)));
  for (let sweep = 0; sweep < 24; sweep++) {
    let off = 0;
    for (let p = 0; p < 3; p++)
      for (let q = p + 1; q < 4; q++) {
        off += Math.abs(m[p][q]);
        if (Math.abs(m[p][q]) < 1e-18) continue;
        const th = (m[q][q] - m[p][p]) / (2 * m[p][q]), t = Math.sign(th || 1) / (Math.abs(th) + Math.hypot(th, 1)), c = 1 / Math.hypot(t, 1), s = t * c;
        for (let k = 0; k < 4; k++) { const a = m[k][p], b = m[k][q]; m[k][p] = c * a - s * b; m[k][q] = s * a + c * b; }
        for (let k = 0; k < 4; k++) { const a = m[p][k], b = m[q][k]; m[p][k] = c * a - s * b; m[q][k] = s * a + c * b; }
        for (let k = 0; k < 4; k++) { const a = V[k][p], b = V[k][q]; V[k][p] = c * a - s * b; V[k][q] = s * a + c * b; }
      }
    if (off < 1e-12) break;
  }
  let j = 0;
  for (let i = 1; i < 4; i++) if (m[i][i] > m[j][j]) j = i;
  return V.map((r) => r[j]);
}

export const median = (v: number[]) => { const s = [...v].sort((a, b) => a - b); return s.length ? s[s.length >> 1] : 0; };
