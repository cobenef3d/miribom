/** Renders ICT-FaceKit identities with a known metric shape, runs the real pipeline on the pictures and reports the error. */
import * as THREE from 'three';
import { toCanvas } from '../../src/engine';
import { similarity } from '../../src/core/math';
import { reconstruct } from '../../src/core/reconstruct';
import { detectImage, type Detection } from '../../src/vision/detector';

/** iBUG-68 (17..67) → MediaPipe */
const MP = [71, 63, 105, 66, 107, 336, 296, 334, 293, 301, 168, 197, 5, 4, 75, 97, 2, 326, 305, 33, 160, 158, 133, 153, 144, 362, 385, 387, 263, 373, 380, 61, 39, 37, 0, 267, 269, 291, 405, 314, 17, 84, 181];
const R: Record<string, number[]> = { nose: [168, 6, 197, 195, 5, 4, 1, 48, 278, 129, 358, 209, 429, 198, 420], forehead: [151, 108, 337, 69, 299, 10, 109, 338, 9], cheek: [50, 280, 205, 425, 117, 346, 123, 352, 187, 411, 101, 330], jaw: [172, 397, 58, 288, 136, 365, 150, 379, 215, 435, 138, 367], chin: [152, 199, 175, 148, 377, 18, 200, 201, 421] };
const USED = Object.values(R).flat();
let F: any, gl: THREE.WebGLRenderer, mesh: THREE.Mesh, scene: THREE.Scene;
async function load() {
  const b = await (await fetch('/test/fixtures/heads.bin')).arrayBuffer(), [nv, nt, nm] = new Uint32Array(b, 0, 3); let o = 12;
  const shapes = Array.from({ length: nm }, () => { const a = new Float32Array(b, o, nv * 3); o += nv * 12; return a; }), tris = new Uint32Array(b, o, nt * 3); o += nt * 12;
  const col = new Uint8Array(b, o, nv * 3); o += Math.ceil((nv * 3) / 4) * 4; const lm = new Uint32Array(b, o, 68);
  F = { nv, shapes, tris, col, lm };
  gl = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true }); gl.setSize(1200, 1500, false); scene = new THREE.Scene(); scene.background = new THREE.Color(0x9aa4a8);
  const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(nv * 3), 3)); g.setAttribute('color', new THREE.BufferAttribute(col, 3, true)); g.setIndex(new THREE.BufferAttribute(tris, 1));
  const m = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.6, side: THREE.DoubleSide });
  m.onBeforeCompile = (s) => { // iris and pupil painted on the globe with a true diameter of 11.7 mm
    s.uniforms.uEyes = { value: F.eyes = [new THREE.Vector3(), new THREE.Vector3()] };
    s.vertexShader = s.vertexShader.replace('#include <common>', '#include <common>\nout vec3 vO;').replace('#include <begin_vertex>', '#include <begin_vertex>\nvO = position;');
    s.fragmentShader = s.fragmentShader.replace('#include <common>', '#include <common>\nin vec3 vO; uniform vec3 uEyes[2];').replace('#include <color_fragment>', `
      float isEye = step(0.8, vColor.b); diffuseColor.rgb = pow(vColor.rgb, vec3(2.2)); vec3 q = vO - (vO.x > 0.0 ? uEyes[0] : uEyes[1]); float r = length(q.xy);
      if (isEye > 0.5 && q.z > 0.0) diffuseColor.rgb = mix(vec3(0.02), mix(vec3(0.10, 0.05, 0.025), diffuseColor.rgb, smoothstep(5.7, 6.0, r)), smoothstep(1.9, 2.2, r));`);
  };
  mesh = new THREE.Mesh(g, m); scene.add(mesh); scene.add(new THREE.HemisphereLight(0xffffff, 0x8a7a70, 2.2)); const d = new THREE.DirectionalLight(0xffffff, 1.6); d.position.set(0.5, 0.8, 1); scene.add(d);
}
const rnd = (i: number) => { const x = Math.sin(i * 12.9898) * 43758.5453; return x - Math.floor(x); };
function shape(id: number) { // neutral plus a blend of real scanned identity modes (about ±1.3 σ each)
  const p = F.shapes[0].slice(); if (id) for (let k = 1; k < F.shapes.length; k++) { const w = (rnd(id * 17 + k) - 0.5) * 2.6; for (let i = 0; i < p.length; i++) p[i] += F.shapes[k][i] * w; }
  return p;
}
function shot(p: Float32Array, yaw: number, pitch: number, dist: number) {
  const a = mesh.geometry.getAttribute('position') as THREE.BufferAttribute; (a.array as Float32Array).set(p); a.needsUpdate = true; mesh.geometry.computeVertexNormals();
  if (F.eyes) { let c = [0, 0, 0, 0], q = [0, 0, 0, 0]; for (let i = 0; i < F.nv; i++) if (F.col[i * 3 + 2] > 220) { const s = p[i * 3] > 0 ? 0 : 1; c[s] += p[i * 3]; c[s + 2] += p[i * 3 + 1]; q[s]++; q[s + 2] += p[i * 3 + 2]; } for (const s of [0, 1]) F.eyes[s].set(c[s] / q[s], c[s + 2] / q[s], q[s + 2] / q[s]); }
  mesh.rotation.set((pitch * Math.PI) / 180, (yaw * Math.PI) / 180, 0); const c = new THREE.PerspectiveCamera((2 * Math.atan(170 / dist) * 180) / Math.PI, 0.8, 10, 9000); c.position.set(0, 10, dist + 90); c.lookAt(0, 10, 0);
  gl.render(scene, c); gl.render(scene, c); return toCanvas(gl.domElement, 1200, 1500, 2048);
}
type M = { s: number; R: ArrayLike<number>; t: ArrayLike<number> };
const put = (m: M, x: ArrayLike<number>, i: number) => [0, 1, 2].map((r) => m.s * (m.R[r * 3] * x[i * 3] + m.R[r * 3 + 1] * x[i * 3 + 1] + m.R[r * 3 + 2] * x[i * 3 + 2]) + m.t[r]);
/** Scan-style evaluation: iterative closest point (with scale), then signed distance of every landmark to the true surface. */
function compare(got: Float32Array, p: Float32Array) {
  const nrm = mesh.geometry.getAttribute('normal').array, a = new Float32Array(MP.length * 3), b = a.slice(); MP.forEach((m, k) => { for (let c = 0; c < 3; c++) { a[k * 3 + c] = got[m * 3 + c]; b[k * 3 + c] = p[F.lm[17 + k] * 3 + c]; } });
  let fit: M = similarity(a, b, MP.map((_, i) => i)), foot = new Map<number, number[]>(); const dist = new Map<number, number>();
  for (let it = 0; it < 40; it++) {
    const src = new Float32Array(USED.length * 3), dst = src.slice();
    USED.forEach((i, k) => {
      const q = put(fit, got, i); let best = 1e9, j = 0; for (let v = 0; v < 9409; v++) { const d = (p[v * 3] - q[0]) ** 2 + (p[v * 3 + 1] - q[1]) ** 2 + (p[v * 3 + 2] - q[2]) ** 2; if (d < best) { best = d; j = v; } }
      const h = [0, 1, 2].reduce((s, c) => s + (q[c] - p[j * 3 + c]) * nrm[j * 3 + c], 0); dist.set(i, h); foot.set(i, q.map((x, c) => x - h * nrm[j * 3 + c]));
      for (let c = 0; c < 3; c++) { src[k * 3 + c] = got[i * 3 + c]; dst[k * 3 + c] = foot.get(i)![c]; }
    });
    fit = similarity(src, dst, USED.map((_, i) => i));
  }
  return { scale: 1 / fit.s, dist };
}
export async function accuracy(ids: number[], yaws: number[][], dist = 700) {
  if (!F) await load(); const rows: any[] = [];
  for (const id of ids) {
    const p = shape(id); shot(p, 0, 0, dist); const seen = new Map<number, Detection>();
    for (const y of new Set(yaws.flat())) { const f = await detectImage(shot(p, y, 0, dist)); if (f) seen.set(y, f); }
    for (const set of yaws) {
      const f = set.map((y) => seen.get(y)!); if (f.some((x) => !x)) { rows.push({ id, set, miss: true }); continue; }
      const { scale, dist: e } = compare(reconstruct(f.map((x) => x.shot)).points, p), mean = (ids: number[]) => +(ids.reduce((t, i) => t + Math.abs(e.get(i)!), 0) / ids.length).toFixed(2);
      rows.push({ id, set: set.join('/'), scale: +scale.toFixed(3), pose: f.map((x) => [x.yaw, x.pitch].map((v) => +v.toFixed(1)).join(',')).join(' '), all: mean(USED), ...Object.fromEntries(Object.entries(R).map(([k, v]) => [k, mean(v)])), tip: +e.get(4)!.toFixed(1), bridge: +e.get(197)!.toFixed(1), pog: +e.get(199)!.toFixed(1), angle: +e.get(172)!.toFixed(1) });
    }
  }
  return rows;
}
export const picture = async (id: number, yaw: number, dist = 700) => { if (!F) await load(); const p = shape(id); shot(p, yaw, 0, dist); return shot(p, yaw, 0, dist); };

/** Iris width/height and pupil distance in px as seen by the detector, for scale calibration. */
export async function iris(ids: number[], dist: number) {
  if (!F) await load(); const out = [];
  for (const id of ids) { const p = shape(id); shot(p, 0, 0, dist); const c = shot(p, 0, 0, dist), f = (await detectImage(c))!; out.push(measure(f.shot.lm, (1500 / 340) * (dist / (dist + 90 - F.eyes[0].z - 14)), 2 * F.eyes[0].x)); }
  return out;
}
export async function irisOf(url: string) { const b = await createImageBitmap(await (await fetch(url)).blob()); const f = (await detectImage(toCanvas(b, b.width, b.height, 2048)))!; return measure(f.shot.lm); }
function measure(l: Float32Array, ppm = 0, ipd = 0) {
  const d = (a: number, b: number) => Math.hypot(l[a * 3] - l[b * 3], l[a * 3 + 1] - l[b * 3 + 1]), w = [d(469, 471), d(474, 476)], h = [d(470, 472), d(475, 477)], g = d(468, 473), k = ppm || 1;
  return { w: w.map((x) => +(x / k).toFixed(2)), h: h.map((x) => +(x / k).toFixed(2)), ipd: +(g / k).toFixed(1), trueIpd: +ipd.toFixed(1), ipdByWidth: +((g / (w[0] + w[1])) * 2 * 11.7).toFixed(1), ipdByMax: +((g / (Math.max(w[0], h[0]) + Math.max(w[1], h[1]))) * 2 * 11.7).toFixed(1), bizygoma: +((d(234, 454) / (w[0] + w[1])) * 2 * 11.7).toFixed(0) };
}
