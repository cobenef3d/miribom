import { loadParts } from './binary';
import { HEAD_MODEL } from './data/assets';
import { SurgeryModel } from './core/anatomy';
import { fitHead, type Head } from './core/head';
import { frontal, isProfile, reconstruct, type Face } from './core/reconstruct';
import { alignProfile } from './vision/profile';
import type { Stage } from './render/stage';
import type { Detection } from './vision/detector';

/** A photo that passed detection, normalised to a canvas no larger than the GPU budget. */
export interface Capture { image: HTMLCanvasElement; found: Detection }
export interface Subject { captures: Capture[]; face: Face; head: Head; model: SurgeryModel }

let headAsset: Promise<ArrayBuffer> | undefined;
export const loadHead = () => (headAsset ??= loadParts(HEAD_MODEL).then((p) => p.head.buffer).catch((e) => { headAsset = undefined; throw e; }));

/** Photos → metric 3D subject. The first capture must be the frontal one. */
export async function buildSubject(captures: Capture[], pd?: number): Promise<Subject> {
  const Y = frontal(captures[0].found.shot, pd), face = reconstruct(captures.map(({ image, found }, k) => (k && isProfile(found.shot) ? alignProfile(image, found.shot, Y, found.yaw) : found.shot)), pd), head = fitHead(await loadHead(), face);
  const model = new SurgeryModel(face, head);
  return { captures, face, head, model };
}
export const mount = (stage: Stage, s: Subject) => stage.load(s.face, s.head, s.model, s.captures.map((c) => c.image));

export function toCanvas(src: CanvasImageSource, w: number, h: number, max: number): HTMLCanvasElement {
  const k = Math.min(1, max / Math.max(w, h)), c = document.createElement('canvas'); c.width = Math.round(w * k); c.height = Math.round(h * k);
  const g = c.getContext('2d')!; g.imageSmoothingQuality = 'high'; g.drawImage(src, 0, 0, c.width, c.height); return c;
}
