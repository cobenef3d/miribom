import { SurgeryModel } from './core/anatomy';
import { frontal, irisPx, isProfile, reconstruct, type Face, type Shot } from './core/reconstruct';
import type { Stage } from './render/stage';
import type { Detection } from './vision/detector';
import { alignLids, fitIris, lidEdge } from './vision/eyes';
import { alignProfile } from './vision/profile';

/** A photo that passed detection, normalised to a canvas no larger than the GPU budget. */
export interface Capture { image: HTMLCanvasElement; found: Detection }
export interface Subject<C extends Capture = Capture> { captures: C[]; face: Face; model: SurgeryModel }

const MISFIT = 5; // mm. A frame this far from the shape all others agree on was misread (blur, a hand, hair over the face)
/** Photos → metric face with the pose of every photo. The first capture must be the frontal one. */
export function buildSubject<C extends Capture>(captures: C[], pd?: number): Subject<C> {
  const front = captures[0], Y = frontal(front.found.shot, pd), lids = [0, 1].map((e) => lidEdge(front.image, front.found.shot, e)), irides = [0, 1].map((e) => fitIris(front.image, front.found.shot, e)), usual = (irides[0].r + irides[1].r) / irisPx(front.found.shot.lm);
  const shots = captures.map(({ image, found: { shot, yaw } }, k): Shot => {
    if (k && isProfile(shot)) return alignProfile(image, shot, Y, yaw);
    const s = k ? alignLids(image, shot, lids) : shot; return { ...s, iris: k ? [0, 1].map((e) => fitIris(image, s, e, usual)) : irides };
  }), face = reconstruct(shots, pd);
  const good = captures.filter((_, k) => face.views[k].miss < MISFIT); if (good.length < captures.length) return buildSubject(good, pd);
  return { captures, face, model: new SurgeryModel(face) };
}
export const mount = (stage: Stage, s: Subject) => stage.load(s.face, s.model, s.captures.map((c) => c.image));

export function toCanvas(src: CanvasImageSource, w: number, h: number, max: number): HTMLCanvasElement {
  const k = Math.min(1, max / Math.max(w, h)), c = document.createElement('canvas'); c.width = Math.round(w * k); c.height = Math.round(h * k);
  const g = c.getContext('2d')!; g.imageSmoothingQuality = 'high'; g.drawImage(src, 0, 0, c.width, c.height); return c;
}
