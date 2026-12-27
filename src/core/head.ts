import { OVAL, RIGID } from './landmarks';
import { add, mv, rbf, similarity, sub, type V3 } from './math';
import { at, type Face } from './reconstruct';
import { topology as T, vertexNormals } from './topology';

export interface Head { position: Float32Array; normal: Float32Array; area: Float32Array /* mm² per vertex */; tris: Uint16Array; own: number; far: Float32Array /* mm from the face border */; seam: Uint32Array /* directed edges close to the border */ }

/**
 * Fits the generic head (ICT-FaceKit, MIT) around the reconstructed face: similarity transform plus a compactly
 * supported RBF on the face border. The last 144 vertices are copies of the face boundary, so the seam is closed.
 */
export function fitHead(buf: ArrayBuffer, face: Face): Head {
  const [nv, nt] = new Uint32Array(buf, 0, 2), q = new Int16Array(buf, 8, nv * 3), tris = new Uint16Array(buf.slice(8 + nv * 6, 8 + nv * 6 + nt * 6));
  const { s, R, t } = similarity(T.canonical, face.points, RIGID), n = nv + T.oval.length, position = new Float32Array(n * 3);
  const place = (x: number, y: number, z: number): V3 => { const v = mv(R, x, y, z); return [s * v[0] + t[0], s * v[1] + t[1], s * v[2] + t[2]]; };

  const anchors = [...new Set([...OVAL, 151, 108, 337, 69, 299, 71, 301, 139, 368, 227, 447, 137, 366, 177, 401, 215, 435, 138, 367, 135, 364, 169, 394, 170, 395, 140, 369, 171, 396, 175])];
  const src = anchors.map((i) => place(T.canonical[i * 3], T.canonical[i * 3 + 1], T.canonical[i * 3 + 2])), pull = rbf(src, src.map((a, i) => sub(at(face.points, anchors[i]), a)), 130);
  for (let i = 0; i < nv; i++) { const p = place(q[i * 3] / 100, q[i * 3 + 1] / 100, q[i * 3 + 2] / 100); position.set(add(p, pull(...p)), i * 3); }
  weld(position, nv, face.position);
  const far = new Float32Array(n);
  for (let i = 0; i < n; i++) { let d = 1e9; for (let k = 0; k < T.oval.length; k += 2) { const v = T.oval[k] * 3; d = Math.min(d, Math.hypot(position[i * 3] - face.position[v], position[i * 3 + 1] - face.position[v + 1], position[i * 3 + 2] - face.position[v + 2])); } far[i] = d; }
  const seam: number[] = [];
  for (let i = 0; i < tris.length; i += 3) for (let k = 0; k < 3; k++) { const a = tris[i + k], b = tris[i + ((k + 1) % 3)]; if (far[a] < 40) seam.push(a, b); if (far[b] < 40) seam.push(b, a); }
  const head: Head = { position, normal: new Float32Array(n * 3), area: new Float32Array(n), tris, own: nv, far, seam: Uint32Array.from(seam) };
  vertexNormals(position, tris, head.normal, head.area); headNormals(position, head, face.normal, head.normal);
  return head;
}

export function weld(head: Float32Array, own: number, facePos: Float32Array) {
  T.oval.forEach((v, k) => { for (let c = 0; c < 3; c++) head[(own + k) * 3 + c] = facePos[v * 3 + c]; });
}

/** Seam vertices take the face normal; a few diffusion steps near the border hide the change of mesh density. */
export function headNormals(p: Float32Array, h: Pick<Head, 'tris' | 'own' | 'seam' | 'far'>, faceNormal: Float32Array, out: Float32Array) {
  vertexNormals(p, h.tris, out);
  const pin = () => T.oval.forEach((v, k) => { for (let c = 0; c < 3; c++) out[(h.own + k) * 3 + c] = faceNormal[v * 3 + c]; }), acc = new Float32Array(out.length);
  pin();
  for (let it = 0; it < 10; it++) {
    acc.fill(0);
    for (let e = 0; e < h.seam.length; e += 2) { const a = h.seam[e] * 3, b = h.seam[e + 1] * 3; acc[a] += out[b]; acc[a + 1] += out[b + 1]; acc[a + 2] += out[b + 2]; }
    for (let i = 0; i < h.own; i++) {
      if (h.far[i] >= 40) continue;
      const j = i * 3, w = 0.75 * (1 - h.far[i] / 40), l = Math.hypot(acc[j], acc[j + 1], acc[j + 2]) || 1; let q = 0;
      for (let c = 0; c < 3; c++) { out[j + c] += (acc[j + c] / l - out[j + c]) * w; q += out[j + c] ** 2; }
      q = Math.sqrt(q) || 1; for (let c = 0; c < 3; c++) out[j + c] /= q;
    }
  }
  return out;
}
