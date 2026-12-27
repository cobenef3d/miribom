import * as THREE from 'three';
import type { EyeModel, View } from '../core/reconstruct';

export const IRIS_BINS = 10; // radius 0 … 1.15 r
const curve = (c: number[], t: number) => t * (1 - t) * (c[0] + t * (c[1] + t * c[2]));
const lin = (c: number) => { c /= 255; return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; };

export interface GlobeColour { iris: THREE.Vector3[]; sclera: THREE.Vector3 }

/**
 * Radial colour profile of the visible iris plus the scleral tone. Lids usually hide the top of the iris, so raising the lid
 * must reveal something that is not in the photo; the profile supplies it from the part that is.
 */
export function globeColour(image: HTMLCanvasElement, v: View, e: EyeModel): GlobeColour {
  const xs = [0, 1].flatMap((t) => [-9, 9].map((h) => e.o[0] + e.ex[0] * t * e.len + e.ey[0] * h)), ys = [0, 1].flatMap((t) => [-9, 9].map((h) => e.o[1] + e.ex[1] * t * e.len + e.ey[1] * h));
  const x0 = Math.max(0, Math.floor(Math.min(...xs) * v.ppm)), y0 = Math.max(0, Math.floor(-Math.max(...ys) * v.ppm)), w = Math.max(1, Math.min(v.width - x0, Math.ceil((Math.max(...xs) - Math.min(...xs)) * v.ppm))), h = Math.max(1, Math.min(v.height - y0, Math.ceil((Math.max(...ys) - Math.min(...ys)) * v.ppm)));
  const crop = document.createElement('canvas'); crop.width = w; crop.height = h; const g = crop.getContext('2d', { willReadFrequently: true })!; g.drawImage(image, x0, y0, w, h, 0, 0, w, h);
  const d = g.getImageData(0, 0, w, h).data, bins: number[][][] = Array.from({ length: IRIS_BINS }, () => []), white: number[][] = [], step = Math.max(1, Math.round(v.ppm / 6));
  for (let y = 0; y < h; y += step) for (let x = 0; x < w; x += step) {
    const px = (x + x0) / v.ppm - e.o[0], py = -(y + y0) / v.ppm - e.o[1], t = (px * e.ex[0] + py * e.ex[1]) / e.len, q = px * e.ey[0] + py * e.ey[1];
    if (t <= 0.08 || t >= 0.92 || q > curve(e.upper, t) - 1.1 || q < curve(e.lower, t) + 0.5) continue;
    const i = (y * w + x) * 4, rgb = [lin(d[i]), lin(d[i + 1]), lin(d[i + 2])], r = Math.hypot(t * e.len - e.iris[0], q - e.iris[1]) / e.r;
    if (r < 1.15) bins[Math.min(IRIS_BINS - 1, Math.floor((r / 1.15) * IRIS_BINS))].push(rgb); else if (r > 1.25) white.push(rgb);
  }
  const med = (s: number[][], q = 0.45) => new THREE.Vector3(...([0, 1, 2].map((c) => s.map((p) => p[c]).sort((a, b) => a - b)[Math.floor(s.length * q)]) as [number, number, number]));
  const sclera = white.length > 6 ? med(white, 0.6) : new THREE.Vector3(0.42, 0.38, 0.36);
  const iris = bins.map((b, i) => (b.length > 2 ? med(b) : i === IRIS_BINS - 1 ? sclera.clone().multiplyScalar(0.8) : null));
  for (let i = 0; i < IRIS_BINS; i++) if (!iris[i]) { // nearest measured ring; without any, a dark brown iris
    let best: THREE.Vector3 | null = null; for (let k = 1; k < IRIS_BINS && !best; k++) best = iris[i - k] ?? (i + k < IRIS_BINS - 1 ? iris[i + k] : null);
    iris[i] = best?.clone() ?? new THREE.Vector3(0.03, 0.018, 0.012);
  }
  return { iris: iris as THREE.Vector3[], sclera };
}
