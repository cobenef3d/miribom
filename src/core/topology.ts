import raw from '../data/facemesh.json';
import { EYES, OVAL } from './landmarks';

/** Compressed sparse rows: every output vertex is a fixed linear blend of the 468 input landmarks. */
interface CSR { start: Uint32Array; idx: Uint16Array; w: Float32Array }

export interface Topology {
  canonical: Float32Array; // 468 x 3, mm
  uv: Float32Array;        // dense atlas uv
  tris: Uint16Array;       // dense triangles, eye openings removed
  count: number;           // dense vertex count
  rim: Float32Array;       // 0 on the face border, 1 from the next landmark ring inwards
  oval: number[];          // dense boundary loop, starts at 10 heading to 338 (matches data/head.bin)
  lids: { upper: number[]; lower: number[] }[]; // dense lid margins, outer -> inner canthus, equal length
  lift(base: ArrayLike<number>, dim: number, iterations?: number): Float32Array;
  spread(values: ArrayLike<number>): Float32Array;
}

const LEVELS = 2;

function build(): Topology {
  const canonical = new Float32Array(raw.v);
  const lidSets = EYES.map((e) => new Set<number>([...e.upper, ...e.lower]));
  let tris: number[] = [];
  for (let i = 0; i < raw.f.length; i += 3) {
    const t = raw.f.slice(i, i + 3);
    if (!lidSets.some((s) => t.every((v) => s.has(v)))) tris.push(...t);
  }
  let n = 468;
  let chains = [[...OVAL, OVAL[0]], ...EYES.flatMap((e) => [[...e.upper], [...e.lower]])] as number[][];
  let rows: Map<number, number>[] = Array.from({ length: n }, (_, i) => new Map([[i, 1]]));
  let linear = rows.map((r) => new Map(r));
  const blend = (src: Map<number, number>[], terms: [number, number][]) => {
    const m = new Map<number, number>();
    for (const [v, w] of terms) for (const [k, x] of src[v]) m.set(k, (m.get(k) ?? 0) + x * w);
    return m;
  };

  for (let level = 0; level < LEVELS; level++) {
    const key = (a: number, b: number) => (a < b ? a * 65536 + b : b * 65536 + a);
    const edges = new Map<number, { a: number; b: number; opp: number[]; id: number }>();
    const ring: Set<number>[] = Array.from({ length: n }, () => new Set());
    for (let i = 0; i < tris.length; i += 3)
      for (let k = 0; k < 3; k++) {
        const a = tris[i + k], b = tris[i + ((k + 1) % 3)], c = tris[i + ((k + 2) % 3)], id = key(a, b);
        if (!edges.has(id)) edges.set(id, { a, b, opp: [], id: 0 });
        edges.get(id)!.opp.push(c); ring[a].add(b); ring[b].add(a);
      }
    const border: number[][] = Array.from({ length: n }, () => []);
    for (const e of edges.values()) if (e.opp.length === 1) { border[e.a].push(e.b); border[e.b].push(e.a); }
    const next: Map<number, number>[] = [], nextLin: Map<number, number>[] = [];
    for (let v = 0; v < n; v++) {
      if (border[v].length === 2) next.push(blend(rows, [[v, 0.75], [border[v][0], 0.125], [border[v][1], 0.125]]));
      else if (border[v].length) next.push(rows[v]); // non-manifold corner: pin
      else {
        const k = ring[v].size, c = 3 / 8 + Math.cos((2 * Math.PI) / k) / 4, beta = (5 / 8 - c * c) / k;
        next.push(blend(rows, [[v, 1 - k * beta], ...[...ring[v]].map((u): [number, number] => [u, beta])]));
      }
      nextLin.push(linear[v]);
    }
    for (const e of edges.values()) {
      e.id = next.length;
      next.push(blend(rows, e.opp.length === 2 ? [[e.a, 3 / 8], [e.b, 3 / 8], [e.opp[0], 1 / 8], [e.opp[1], 1 / 8]] : [[e.a, 0.5], [e.b, 0.5]]));
      nextLin.push(blend(linear, [[e.a, 0.5], [e.b, 0.5]]));
    }
    const mid = (a: number, b: number) => edges.get(key(a, b))!.id, out: number[] = [];
    for (let i = 0; i < tris.length; i += 3) {
      const [a, b, c] = [tris[i], tris[i + 1], tris[i + 2]], ab = mid(a, b), bc = mid(b, c), ca = mid(c, a);
      out.push(a, ab, ca, ab, b, bc, ca, bc, c, ab, bc, ca);
    }
    chains = chains.map((c) => c.flatMap((v, i) => (i + 1 < c.length ? [v, mid(v, c[i + 1])] : [v])));
    tris = out; rows = next; linear = nextLin; n = next.length;
  }

  const pack = (r: Map<number, number>[]): CSR => {
    const total = r.reduce((s, m) => s + m.size, 0), start = new Uint32Array(r.length + 1), idx = new Uint16Array(total), w = new Float32Array(total);
    let p = 0;
    r.forEach((m, i) => { for (const [k, x] of m) { idx[p] = k; w[p++] = x; } start[i + 1] = p; });
    return { start, idx, w };
  };
  const S = pack(rows), Lin = pack(linear);
  const apply = (m: CSR, src: ArrayLike<number>, dim: number, rowsOut: number) => {
    const out = new Float32Array(rowsOut * dim);
    for (let i = 0; i < rowsOut; i++)
      for (let p = m.start[i]; p < m.start[i + 1]; p++) for (let d = 0; d < dim; d++) out[i * dim + d] += src[m.idx[p] * dim + d] * m.w[p];
    return out;
  };

  /**
   * Smooth surface that still passes through the landmarks: Loop subdivision is approximating, so the
   * control net is first relaxed until the subdivided surface interpolates the input (progressive interpolation).
   */
  const lift = (base: ArrayLike<number>, dim: number, iterations = 16) => {
    const ctrl = Float32Array.from({ length: 468 * dim }, (_, i) => base[i]);
    for (let it = 0; it < iterations; it++) {
      const now = apply(S, ctrl, dim, 468);
      for (let i = 0; i < ctrl.length; i++) ctrl[i] += (base[i] - now[i]) * 1.15;
    }
    return apply(S, ctrl, dim, n);
  };

  return {
    canonical, tris: Uint16Array.from(tris), count: n, uv: apply(Lin, raw.uv, 2, n), oval: chains[0].slice(0, -1),
    lids: [0, 1].map((e) => ({ upper: chains[1 + e * 2], lower: chains[2 + e * 2] })),
    rim: apply(Lin, Float32Array.from({ length: 468 }, (_, i) => +!OVAL.includes(i)), 1, n),
    lift, spread: (v) => apply(Lin, v, 1, n),
  };
}

export const topology = build();

/** Area-weighted vertex normals (optionally returns the per-vertex area in mm²). */
export function vertexNormals(p: ArrayLike<number>, tris: ArrayLike<number>, out: Float32Array, area?: Float32Array) {
  out.fill(0); area?.fill(0);
  for (let i = 0; i < tris.length; i += 3) {
    const a = tris[i] * 3, b = tris[i + 1] * 3, c = tris[i + 2] * 3;
    const ux = p[b] - p[a], uy = p[b + 1] - p[a + 1], uz = p[b + 2] - p[a + 2], vx = p[c] - p[a], vy = p[c + 1] - p[a + 1], vz = p[c + 2] - p[a + 2];
    const x = uy * vz - uz * vy, y = uz * vx - ux * vz, z = ux * vy - uy * vx;
    out[a] += x; out[a + 1] += y; out[a + 2] += z; out[b] += x; out[b + 1] += y; out[b + 2] += z; out[c] += x; out[c + 1] += y; out[c + 2] += z;
    if (area) { const s = Math.hypot(x, y, z) / 6; area[a / 3] += s; area[b / 3] += s; area[c / 3] += s; }
  }
  for (let i = 0; i < out.length; i += 3) { const l = Math.hypot(out[i], out[i + 1], out[i + 2]) || 1; out[i] /= l; out[i + 1] /= l; out[i + 2] /= l; }
  return out;
}
