import type { FaceLandmarker as Landmarker, FaceLandmarkerResult } from '@mediapipe/tasks-vision';
import { loadParts, taskBundle } from '../binary';
import { PROFILE, shotPose, type Shot } from '../core/reconstruct';
import { FACE_MODEL } from '../data/assets';

export interface Detection { shot: Shot; yaw: number; pitch: number; roll: number; blink: number; smile: number; mouth: number; faces: number }
export type Progress = (ratio: number) => void;

let ready: Promise<Landmarker> | undefined, mode: 'IMAGE' | 'VIDEO' = 'IMAGE', clock = 0;

/** Loads MediaPipe Face Landmarker (Apache-2.0) from our own origin. Runs entirely in the browser. */
export function loadDetector(onProgress: Progress = () => {}): Promise<Landmarker> {
  return (ready ??= (async () => {
    const base = new URL('.', document.baseURI).href, [{ FaceLandmarker, FilesetResolver }, parts] = await Promise.all([import('@mediapipe/tasks-vision'), loadParts(FACE_MODEL, (p) => onProgress(p * 0.5))]), model = taskBundle(parts);
    const files = await FilesetResolver.forVisionTasks(`${base}wasm`); onProgress(0.6);
    const create = (delegate: 'GPU' | 'CPU') => FaceLandmarker.createFromOptions(files, { baseOptions: { modelAssetBuffer: model, delegate }, runningMode: 'IMAGE', numFaces: 2, outputFaceBlendshapes: true, minFaceDetectionConfidence: 0.5, minFacePresenceConfidence: 0.5 });
    // CPU (XNNPACK) keeps full float precision and avoids driver-specific landmark drift on some mobile GPUs
    const lm = await create('CPU'); onProgress(1);
    return lm;
  })().catch((e) => { ready = undefined; throw e; }));
}

function read(r: FaceLandmarkerResult, width: number, height: number): Detection | null {
  if (!r.faceLandmarks.length) return null;
  const size = (l: { x: number }[]) => Math.abs(l[454].x - l[234].x), order = r.faceLandmarks.map((_, i) => i).sort((a, b) => size(r.faceLandmarks[b]) - size(r.faceLandmarks[a])), k = order[0], l = r.faceLandmarks[k];
  const lm = new Float32Array(478 * 3);
  for (let i = 0; i < 478; i++) { lm[i * 3] = l[i].x * width; lm[i * 3 + 1] = l[i].y * height; lm[i * 3 + 2] = l[i].z * width; }
  const s: Record<string, number> = {}; for (const c of r.faceBlendshapes[k]?.categories ?? []) s[c.categoryName] = c.score;
  const shot = { lm, width, height };
  return { shot, ...shotPose(shot), blink: Math.max(s.eyeBlinkLeft ?? 0, s.eyeBlinkRight ?? 0), smile: ((s.mouthSmileLeft ?? 0) + (s.mouthSmileRight ?? 0)) / 2, mouth: s.jawOpen ?? 0, faces: r.faceLandmarks.length };
}

/** Windows for a second look (centre x, centre y, side; in picture widths/heights). The face finder misses full profiles that are off-centre or fill the picture. */
const WINDOWS = [0.6, 0.8, 1, 1.7].flatMap((k) => [0.22, 0.8, 0.5].map((x) => [x, 0.5, k]));

export async function detectImage(c: HTMLCanvasElement): Promise<Detection | null> {
  const lm = await loadDetector();
  if (mode !== 'IMAGE') { await lm.setOptions({ runningMode: 'IMAGE' }); mode = 'IMAGE'; }
  const whole = read(lm.detect(c), c.width, c.height); if (whole) return whole;
  const w = document.createElement('canvas'), g = w.getContext('2d', { willReadFrequently: true })!;
  for (const [x, y, k] of WINDOWS) {
    const side = Math.round(k * c.width), px = Math.round(x * c.width - side / 2), py = Math.round(y * c.height - side / 2), out = Math.min(side, 1280), z = out / side;
    w.width = w.height = out; g.fillStyle = '#d4d4d8'; g.fillRect(0, 0, out, out); g.drawImage(c, -px * z, -py * z, c.width * z, c.height * z);
    const f = read(lm.detect(w), side, side); if (!f || Math.abs(f.yaw) < PROFILE) continue; // an ear can pass for a frontal face
    const l = f.shot.lm; for (let i = 0; i < 478; i++) { l[i * 3] += px; l[i * 3 + 1] += py; }
    return { ...f, shot: { lm: l, width: c.width, height: c.height } };
  }
  return null;
}
export async function detectFrame(v: HTMLVideoElement | HTMLCanvasElement): Promise<Detection | null> {
  const lm = await loadDetector();
  if (mode !== 'VIDEO') { await lm.setOptions({ runningMode: 'VIDEO' }); mode = 'VIDEO'; }
  const w = v instanceof HTMLVideoElement ? v.videoWidth : v.width, h = v instanceof HTMLVideoElement ? v.videoHeight : v.height;
  if (!w || !h) return null;
  clock = Math.max(clock + 1, performance.now()); return read(lm.detectForVideo(v, clock), w, h);
}
