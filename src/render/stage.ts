import * as THREE from 'three';
import { BELOW, type Outcome, type SurgeryModel } from '../core/anatomy';
import { smooth } from '../core/math';
import type { Plan } from '../core/procedures';
import type { EyeModel, Face, View } from '../core/reconstruct';
import { topology as T } from '../core/topology';
import { globeColour } from './iris';
import * as S from './shaders';
import { analyse, drawQuad, shader, skinMaps, type SkinMaps, type Statistics } from './skinmaps';

export type Lens = 'real' | 'change' | 'melanin' | 'blood';
const LENS: Record<Lens, number> = { real: 0, change: 1, melanin: 2, blood: 3 };
export interface Insets { left: number; top: number; right: number; bottom: number }
/** What the camera should frame: canonical centre and half-height in mm. */
export interface Frame { at: [number, number, number]; half: number }

const EYE_ROWS = 9, GRID = [70, 88] as const, RINGS = [-7, 0, 9, 18, 28, 40, 54], SECTORS = 120;

/**
 * One photograph with the face lying in it. Unedited it is the photo, pixel for pixel; surgery shifts the face inside the picture as
 * seen from where it was taken. A turning head is a row of plates, one for every frame.
 */
interface Plate { scene: THREE.Scene; photo: THREE.Texture; maps: SkinMaps; stats: Statistics; skin: THREE.ShaderMaterial; eyes: THREE.ShaderMaterial; all: THREE.ShaderMaterial[]; plane: THREE.Mesh; drift: Drift; ring: Ring; size: THREE.Vector2; halo: THREE.ShaderMaterial; version: number }
interface Ring { mesh: THREE.Mesh; anchor: Int32Array; skin: Float32Array }
/** Every point follows a fixed blend of its nearest surface points, less so the farther away it is. */
interface Drift { idx: Uint16Array; w: Float32Array; under: [number, number][] } // `under`: points led by the rows below the jaw; these overlap when seen from the side and have to be evened out

/** Owns the WebGL2 context. Plates are built when first needed (`prepare` does it ahead of time); `update` + `draw` are cheap enough for slider drags. */
export class Stage {
  readonly gl: THREE.WebGLRenderer;
  private readonly cam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.1, 2000);
  private face!: Face; private model!: SurgeryModel; private images: HTMLCanvasElement[] = [];
  private plates: (Plate | undefined)[] = []; private version = 0; private crease = new THREE.Vector2();
  private attr!: { disp: THREE.BufferAttribute; normal1: THREE.BufferAttribute; fx: THREE.InterleavedBuffer; eyeDisp: THREE.BufferAttribute; lid: THREE.BufferAttribute; lift: THREE.BufferAttribute };
  private shared: Record<string, THREE.BufferAttribute | THREE.InterleavedBufferAttribute> = {}; private eyeRest!: THREE.BufferAttribute;
  private readonly index = new THREE.BufferAttribute(T.tris, 1); private readonly eyeIndex = new THREE.BufferAttribute(eyeTriangles(), 1);
  private frameId = 0; private size = { w: 1, h: 1, dpr: 1 };

  private shown = 0;           // plate on screen
  lens: Lens = 'real';
  split: number | null = null; // 0..1 of canvas width: left of it shows "before"
  amount = 1; amountGoal = 1;  // 0 = before, 1 = after
  still = false;               // reduced motion: jump instead of easing
  back = new THREE.Color(0.62, 0.67, 0.7);
  insets: Insets = { left: 0, top: 0, right: 0, bottom: 0 };
  pan = { x: 0, y: 0, half: 100 }; private panGoal = { x: 0, y: 0, half: 100 };
  private anchor: [number, number, number] = [0, -36, -45]; // the point of the head that stays put while the head turns
  onFrame?: () => void;

  constructor(readonly canvas: HTMLCanvasElement, onRestore: () => void) {
    this.gl = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
    if (!this.gl.extensions.has('EXT_color_buffer_float') && !this.gl.extensions.has('EXT_color_buffer_half_float')) throw new Error('float render targets unavailable');
    this.gl.autoClear = false; this.gl.outputColorSpace = THREE.LinearSRGBColorSpace; // shaders write display values themselves
    canvas.addEventListener('webglcontextlost', (e) => e.preventDefault());
    canvas.addEventListener('webglcontextrestored', onRestore);
  }

  setBack(css: string) { this.back.setStyle(css, THREE.LinearSRGBColorSpace); } // display values, no conversion
  get maxPhoto() { return Math.min(2048, this.gl.capabilities.maxTextureSize); }

  resize(w: number, h: number, dpr = Math.min(devicePixelRatio || 1, 2)) {
    if (w === this.size.w && h === this.size.h && dpr === this.size.dpr) return;
    this.size = { w, h, dpr }; this.gl.setPixelRatio(dpr); this.gl.setSize(w, h, false); this.invalidate();
  }

  // ------------------------------------------------------------------------------------------- loading
  /** `images[k]` belongs to `face.views[k]`; the first one is the frontal photo. */
  load(face: Face, model: SurgeryModel, images: HTMLCanvasElement[]) {
    this.unload();
    this.face = face; this.model = model; this.images = images; this.plates = images.map(() => undefined); if (this.shown >= images.length) this.shown = 0;
    const eyeCount = 2 * T.lids[0].upper.length * EYE_ROWS, live = (n: number, k: number, a: Float32Array = new Float32Array(n * k)) => new THREE.BufferAttribute(a, k).setUsage(THREE.DynamicDrawUsage), fixed = (a: Float32Array, n: number) => new THREE.BufferAttribute(a, n);
    this.attr = { disp: live(0, 3, model.out.disp), normal1: live(0, 3, model.out.normal), fx: new THREE.InterleavedBuffer(model.out.fx, 8).setUsage(THREE.DynamicDrawUsage), eyeDisp: live(eyeCount, 3), lid: live(eyeCount, 4), lift: live(eyeCount, 1) };
    this.shared = { position: fixed(face.position, 3), normal: fixed(face.normal, 3), aSkin: fixed(model.skin, 1), aRim: fixed(T.rim, 1), aDisp: this.attr.disp, aNormal1: this.attr.normal1, aFxA: new THREE.InterleavedBufferAttribute(this.attr.fx, 4, 0, true), aFxB: new THREE.InterleavedBufferAttribute(this.attr.fx, 4, 4, true) };
    this.eyeRest = fixed(eyeGrid(face.position, 3, true), 3);
    this.plate(0); this.update({}); // keeps the framing: a restored context must not move the picture
  }

  /** Builds the missing plate closest to the one on screen. False when there is nothing left to do. */
  prepare(): boolean {
    const yaw = (k: number) => this.face.views[k].yaw, next = this.plates.flatMap((p, k) => (p ? [] : [k])).sort((a, b) => Math.abs(yaw(a) - yaw(this.shown)) - Math.abs(yaw(b) - yaw(this.shown)))[0];
    if (next === undefined) return false; this.plate(next); return true;
  }

  private plate(k: number): Plate {
    const made = this.plates[k]; if (made) return made;
    const { face, shared } = this, v = face.views[k], image = this.images[k], size = new THREE.Vector2(v.width / v.ppm, v.height / v.ppm);
    let stats: Statistics; try { stats = analyse(image, face, k, this.model.skin); } catch (e) { if (!k) throw e; stats = this.plate(0).stats; } // too little bare skin in this one
    const photo = new THREE.CanvasTexture(image); photo.flipY = false; photo.colorSpace = THREE.NoColorSpace; photo.generateMipmaps = true; photo.minFilter = THREE.LinearMipmapLinearFilter; photo.anisotropy = Math.min(4, this.gl.capabilities.getMaxAnisotropy());
    const g = new THREE.BufferGeometry(); for (const n in shared) g.setAttribute(n, shared[n]); const eyeUv = eyeGrid(v.uv, 2); g.setAttribute('uv', new THREE.BufferAttribute(v.uv, 2)); g.setAttribute('aInner', new THREE.BufferAttribute(innerOf(v, eyeUv), 1)); g.setIndex(this.index);
    const rg = ringGeometry(face, k), maps = skinMaps(this.gl, photo, [v.width, v.height], v.ppm, [rg.geometry, g], stats.ref), [l0, l1, l2, l3] = maps.levels.map((l) => l.texture);
    const base = { uPhoto: photo, uR: new THREE.Matrix3().set(...(v.R as Parameters<THREE.Matrix3['set']>)), uSize: size, uAmt: 1, uLens: 0 }, over = { depthTest: true, depthWrite: true, side: THREE.DoubleSide, transparent: true }, eye = v.eyes.map(eyeUniform);
    const skinOf = (ring: boolean) => shader(S.SKIN_VS, S.SKIN_FS, { ...base, uSh: stats.sh, uEye: eye, uRing: ring, uL0: l0, uL1: l1, uL2: l2, uL3: l3, uRef: stats.ref, uLeak: stats.leak, uSpread: stats.spread, uCrease: new THREE.Vector2() }, over);
    const globes = v.eyes.map((e) => globeColour(image, v, e)), eg = new THREE.BufferGeometry(); eg.setAttribute('position', this.eyeRest); eg.setAttribute('uv', new THREE.BufferAttribute(eyeUv, 2)); eg.setAttribute('aDisp', this.attr.eyeDisp); eg.setAttribute('aLid', this.attr.lid); eg.setAttribute('aLift', this.attr.lift); eg.setIndex(this.eyeIndex);
    const eyes = shader(S.EYE_VS, S.EYE_FS, { ...base, uEye: eye, uIris: globes.flatMap((q) => q.iris), uSclera: globes.map((q) => q.sclera), uCanthi: new THREE.Vector4(0, 1, 0, 1) }, over), skin = skinOf(false);
    // the face is outlined against the background: the photo itself has to give way, or the old outline would show behind the new one
    const pg = new THREE.PlaneGeometry(1, 1, ...GRID), pu = pg.getAttribute('uv') as THREE.BufferAttribute; for (let i = 0; i < pu.count; i++) pu.setY(i, 1 - pu.getY(i)); pg.setAttribute('aDisp', new THREE.BufferAttribute(new Float32Array(pu.count * 3), 3));
    const plane = new THREE.Mesh(pg, shader(S.PLATE_VS, S.PLATE_FS, base, { transparent: true, side: THREE.DoubleSide })), ring: Ring = { mesh: new THREE.Mesh(rg.geometry, skinOf(true)), anchor: rg.anchor, skin: rg.skin }; // treatments spill onto forehead and neck
    const scene = new THREE.Scene(), meshes = [plane, ring.mesh, new THREE.Mesh(g, skin), new THREE.Mesh(eg, eyes)]; meshes.forEach((m, i) => { m.renderOrder = i; m.frustumCulled = false; scene.add(m); }); // all share three's transparent queue, so renderOrder decides
    return (this.plates[k] = { scene, photo, maps, stats, skin, eyes, all: meshes.map((m) => m.material as THREE.ShaderMaterial), plane, ring, size, version: -1, drift: driftOf(face, v, pu.array as Float32Array), halo: shader(S.QUAD_VS, S.HALO_FS, { uPhoto: photo, uBack: this.back, uMap: new THREE.Vector4(1, 1, 0, 0), uLens: 0 }) });
  }

  unload() {
    for (const p of this.plates) if (p) { p.scene.traverse((o) => { if (o instanceof THREE.Mesh) o.geometry.dispose(); }); p.all.forEach((m) => m.dispose()); p.maps.dispose(); p.photo.dispose(); p.halo.dispose(); }
    this.plates = []; this.images = [];
  }

  // ------------------------------------------------------------------------------------------- plan
  /** Pushes a plan to the GPU. O(vertices); no textures are touched. */
  update(plan: Plan) {
    if (!this.plates.length) return;
    const { attr } = this, out = this.model.apply(plan); (attr.eyeDisp.array as Float32Array).set(eyeGrid(out.disp, 3));
    this.fillLids(out.disp, attr.lid.array as Float32Array, attr.lift.array as Float32Array);
    for (const a of Object.values(attr)) a.needsUpdate = true;
    this.crease.set(plan.lidCrease ?? 0, plan.lidShape ?? 0); this.version++; this.invalidate();
  }

  /** The part of an update that differs from photo to photo; done for a plate when it is about to be seen. */
  private refresh(k: number): Plate {
    const p = this.plate(k); if (p.version === this.version) return p; p.version = this.version;
    const { out } = this.model, v = this.face.views[k], R = v.R;
    const a = p.plane.geometry.getAttribute('aDisp') as THREE.BufferAttribute; follow(p.drift, out.around, a.array as Float32Array); a.needsUpdate = true; updateRing(p.ring, out, a.array as Float32Array);
    p.skin.uniforms.uCrease.value.copy(this.crease);
    const t = v.eyes.flatMap((e, i) => { const l = T.lids[i], shift = (id: number) => { const [x, y, z] = [out.disp[id * 3], out.disp[id * 3 + 1], out.disp[id * 3 + 2]]; return ((R[0] * x + R[1] * y + R[2] * z) * e.ex[0] + (R[3] * x + R[4] * y + R[5] * z) * e.ex[1]) / e.len; }; return [shift(l.upper[l.upper.length - 1]), 1 + shift(l.upper[0])]; });
    p.eyes.uniforms.uCanthi.value.fromArray(t); return p;
  }

  private fillLids(disp: Float32Array, lid: Float32Array, lift: Float32Array) {
    const p = this.face.position, cols = T.lids[0].upper.length; let o = 0;
    T.lids.forEach((l, e) => { for (let r = 0; r < EYE_ROWS; r++) for (let c = 0; c < cols; c++) {
      const a = l.upper[c] * 3, b = l.lower[c] * 3; let g0 = 0, g1 = 0;
      for (let k = 0; k < 2; k++) { const d = p[a + k] - p[b + k], q = d + disp[a + k] - disp[b + k]; g0 += d * d; g1 += q * q; }
      lid[o++] = r / (EYE_ROWS - 1); lid[o++] = Math.sqrt(g0); lid[o++] = Math.sqrt(g1); lift[o >> 2] = disp[a + 1]; lid[o++] = e;
    } });
  }

  // ------------------------------------------------------------------------------------------- camera
  get view() { return this.shown; }
  /** Shows another photo. The anchor keeps its place on screen, so the head appears to turn on the spot. */
  set view(k: number) {
    if (k === this.shown || !this.face?.views[k]) return;
    const a = this.onPhoto(this.anchor), b = this.onPhoto(this.anchor, this.face.views[k]); for (const p of [this.pan, this.panGoal]) { p.x += b[0] - a[0]; p.y += b[1] - a[1]; }
    this.shown = k; this.invalidate();
  }
  /** Frames an anatomical region. */
  frame(f: Frame, instant = false) {
    const usableH = this.size.h - this.insets.top - this.insets.bottom, usableW = this.size.w - this.insets.left - this.insets.right; this.anchor = f.at;
    const [x, y] = this.onPhoto(f.at); Object.assign(this.panGoal, { x, y, half: f.half * Math.max(1, (0.8 * usableH) / Math.max(usableW, 1)) });
    if (instant) Object.assign(this.pan, this.panGoal);
    this.invalidate();
  }
  fitView(instant = false) { this.frame({ at: [0, -36, -45], half: 118 }, instant); }
  drag(dx: number, dy: number) { const mm = this.mmPerPx(); this.panGoal.x = this.pan.x -= dx * mm; this.panGoal.y = this.pan.y += dy * mm; this.invalidate(); }
  /** Zoom around a CSS-pixel position. */
  zoom(factor: number, x: number, y: number) {
    const c = this.center(), before = this.mmPerPx(); this.pan.half = clampN(this.pan.half * factor, 10, 260); const d = before - this.mmPerPx();
    this.pan.x += (x - c.x) * d; this.pan.y -= (y - c.y) * d; Object.assign(this.panGoal, this.pan); this.invalidate();
  }
  /** Canonical point → photo plane, via the nasal root. */
  private onPhoto(p: ArrayLike<number>, v = this.face.views[this.shown]): [number, number] {
    const R = v.R, x = (v.uv[168 * 2] * v.width) / v.ppm, y = (-v.uv[168 * 2 + 1] * v.height) / v.ppm;
    return [x + R[0] * p[0] + R[1] * p[1] + R[2] * p[2], y + R[3] * p[0] + R[4] * p[1] + R[5] * p[2]];
  }
  private center() { const i = this.insets, { w, h } = this.size; return { x: (i.left + w - i.right) / 2, y: (i.top + h - i.bottom) / 2 }; }
  private mmPerPx() { return (2 * this.pan.half) / Math.max(80, this.size.h - this.insets.top - this.insets.bottom); }
  private eased = 0;
  private ease() {
    if (this.still) { Object.assign(this.pan, this.panGoal); this.amount = this.amountGoal; return false; }
    const t = performance.now(), dt = Math.min(0.1, (t - this.eased) / 1000), k1 = 1 - Math.exp(-10.5 * dt), k2 = 1 - Math.exp(-21 * dt); let moving = false; this.eased = t; // same pace at any frame rate
    for (const k of ['x', 'y', 'half'] as const) { const d = this.panGoal[k] - this.pan[k]; if (Math.abs(d) > 0.02) { this.pan[k] += d * k1; moving = true; } else this.pan[k] = this.panGoal[k]; }
    const d = this.amountGoal - this.amount; if (Math.abs(d) > 0.01) { this.amount += d * k2; moving = true; } else this.amount = this.amountGoal;
    return moving;
  }
  private setCamera(w: number, h: number) {
    const c = this.center(), mm = this.mmPerPx(), cam = this.cam;
    cam.left = this.pan.x - c.x * mm; cam.right = cam.left + w * mm; cam.top = this.pan.y + c.y * mm; cam.bottom = cam.top - h * mm; cam.position.z = 900; cam.updateProjectionMatrix(); cam.updateMatrixWorld();
  }

  // ------------------------------------------------------------------------------------------- drawing
  invalidate() { if (!this.frameId) this.frameId = requestAnimationFrame(() => { this.frameId = 0; const again = this.ease(); this.draw(); this.onFrame?.(); if (again) this.invalidate(); }); }

  draw(split = this.split, amount = this.amount) {
    if (!this.plates.length) return;
    const { w, h } = this.size, gl = this.gl; this.setCamera(w, h); gl.setRenderTarget(null);
    if (split === null) { gl.setScissorTest(false); this.pass(amount); return; }
    const x = Math.round(w * split); gl.setScissorTest(true);
    gl.setScissor(0, 0, x, h); this.pass(0); gl.setScissor(x, 0, w - x, h); this.pass(amount); gl.setScissorTest(false);
  }

  private pass(amount: number, target: THREE.WebGLRenderTarget | null = null) {
    const { gl, cam } = this, p = this.refresh(this.shown), lens = LENS[this.lens], u = p.halo.uniforms; gl.setRenderTarget(target); gl.clear();
    // the halo keeps the photo's colours around the frame, so glass panels have something real to refract
    u.uLens.value = lens; u.uMap.value.set((cam.right - cam.left) / p.size.x, -(cam.top - cam.bottom) / p.size.y, cam.left / p.size.x, -cam.bottom / p.size.y); drawQuad(gl, p.halo, target);
    for (const m of p.all) { m.uniforms.uAmt.value = amount; m.uniforms.uLens.value = lens; }
    gl.render(p.scene, cam);
  }

  /** Landmark position on screen (CSS px) for overlays. */
  project(i: number, after: boolean): [number, number] {
    const f = this.face.views[this.shown], R = f.R, a = after ? this.amount : 0, [x, y, z] = [0, 1, 2].map((c) => this.model.out.disp[i * 3 + c] * a), { w, h } = this.size;
    const v = new THREE.Vector3((f.uv[i * 2] * f.width) / f.ppm + R[0] * x + R[1] * y + R[2] * z, (-f.uv[i * 2 + 1] * f.height) / f.ppm + R[3] * x + R[4] * y + R[5] * z, 0).project(this.cam);
    return [(v.x * 0.5 + 0.5) * w, (0.5 - v.y * 0.5) * h];
  }

  /** Runs `draw` with a temporary layout and puts everything back. */
  private aside<R>(view: number, lens: Lens, w: number, h: number, pan: (at: (p: ArrayLike<number>) => [number, number], v: View) => { x: number; y: number; half: number }, run: () => R): R {
    const keep = { shown: this.shown, lens: this.lens, size: this.size, insets: this.insets, pan: this.pan }; Object.assign(this, { shown: view, lens, size: { w, h, dpr: 1 }, insets: { left: 0, top: 0, right: 0, bottom: 0 } });
    this.pan = pan((p) => this.onPhoto(p), this.face.views[view]); try { return run(); } finally { Object.assign(this, keep); }
  }

  /** Frontal photo at a fixed physical scale, read back for the skin indices. `at`: pixel positions of the face vertices. */
  sample(amount: number, size = 512, half = 88) {
    const v = this.face.views[0], data = new Uint8Array(size * size * 4), at = new Int32Array(T.count).fill(-1), R = v.R, N = this.face.normal, k = size / (2 * half); let c: [number, number] = [0, 0];
    this.aside(0, 'real', size, size, (on) => { c = on([0, -30, 0]); return { x: c[0], y: c[1], half }; }, () => {
      const rt = new THREE.WebGLRenderTarget(size, size, { depthBuffer: true }); this.setCamera(size, size); this.pass(amount, rt); this.gl.readRenderTargetPixels(rt, 0, 0, size, size, data); this.gl.setRenderTarget(null); rt.dispose();
    });
    for (let i = 0; i < T.count; i++) { if (this.model.skin[i] < 0.8 || R[6] * N[i * 3] + R[7] * N[i * 3 + 1] + R[8] * N[i * 3 + 2] < 0.45) continue; const x = Math.round(((v.uv[i * 2] * v.width) / v.ppm - c[0]) * k + size / 2), y = Math.round(((-v.uv[i * 2 + 1] * v.height) / v.ppm - c[1]) * k + size / 2); if (x > 0 && y > 0 && x < size && y < size) at[i] = y * size + x; }
    return { data, at, size, perMm: k };
  }

  /** Renders one photo off the main layout and returns it as a 2D canvas (for the report). */
  snapshot(width: number, height: number, amount: number, view: number, half = 118): HTMLCanvasElement {
    const out = document.createElement('canvas'); out.width = width; out.height = height; this.gl.setPixelRatio(1); this.gl.setSize(width, height, false);
    this.aside(view, 'real', width, height, (on, v) => { // stay inside the picture, clear of its soft edge
      const c = on([0, -38, -45]), w = v.width / v.ppm - 28, h = v.height / v.ppm - 28, r = width / height, q = Math.min(half, h / 2, w / 2 / r); return { half: q, x: clampN(c[0], 14 + q * r, 14 + w - q * r), y: clampN(c[1], -14 - h + q, -14 - q) };
    }, () => { this.draw(null, amount); out.getContext('2d')!.drawImage(this.canvas, 0, 0); });
    this.gl.setPixelRatio(this.size.dpr); this.gl.setSize(this.size.w, this.size.h, false); this.draw(); return out;
  }
}

const clampN = (x: number, a: number, b: number) => Math.min(b, Math.max(a, x));

/** Interpolates a per-vertex quantity between the two lid margins on a small grid that fills each eye opening. */
function eyeGrid(src: Float32Array, dim: number, bulge = false) {
  const cols = T.lids[0].upper.length, out = new Float32Array(2 * cols * EYE_ROWS * dim); let o = 0;
  for (const l of T.lids) for (let r = 0; r < EYE_ROWS; r++) for (let c = 0; c < cols; c++) {
    const t = r / (EYE_ROWS - 1), u = c / (cols - 1);
    for (let k = 0; k < dim; k++) out[o++] = src[l.upper[c] * dim + k] * (1 - t) + src[l.lower[c] * dim + k] * t + (bulge && k === 2 ? 16 * t * (1 - t) * u * (1 - u) * 1.6 - 0.15 : 0);
  }
  return out;
}
function eyeTriangles() {
  const cols = T.lids[0].upper.length, t: number[] = [];
  for (let e = 0; e < 2; e++) for (let r = 0; r + 1 < EYE_ROWS; r++) for (let c = 0; c + 1 < cols; c++) { const a = (e * EYE_ROWS + r) * cols + c, b = a + cols; t.push(a, b, a + 1, a + 1, b, b + 1); }
  return Uint16Array.from(t);
}
const eyeUniform = (e: EyeModel) => ({ o: new THREE.Vector2(...e.o), ex: new THREE.Vector2(...e.ex), ey: new THREE.Vector2(...e.ey), len: e.len, up: new THREE.Vector4().fromArray(e.upper), lo: new THREE.Vector4().fromArray(e.lower), iris: new THREE.Vector2(...e.iris), r: new THREE.Vector2(e.r * e.narrow, e.r) });

/** Concentric rings around the projected silhouette: they carry skin treatments past the edge of the face mesh, onto forehead and neck. */
function ringGeometry(face: Face, k: number) {
  const v = face.views[k], sx = v.width / v.ppm, sy = v.height / v.ppm, n = T.count, X = (i: number) => v.uv[i * 2] * sx, Y = (i: number) => -v.uv[i * 2 + 1] * sy;
  let cx = 0, cy = 0; for (let i = 0; i < n; i++) { cx += X(i) / n; cy += Y(i) / n; }
  const rad = new Float32Array(SECTORS), anchor = new Int32Array(SECTORS).fill(-1);
  for (let i = 0; i < n; i++) { const x = X(i) - cx, y = Y(i) - cy, r = Math.hypot(x, y), s = Math.round(((Math.atan2(y, x) / (2 * Math.PI)) + 1) * SECTORS) % SECTORS; for (const q of [s, (s + 1) % SECTORS, (s + SECTORS - 1) % SECTORS]) if (r > rad[q]) { rad[q] = r; anchor[q] = i; } }
  for (let s = 0; s < SECTORS; s++) for (let d = 1; anchor[s] < 0 && d < SECTORS; d++) { const q = (s + d) % SECTORS; if (anchor[q] >= 0) { anchor[s] = anchor[q]; rad[s] = rad[q]; } }
  for (let it = 0; it < 2; it++) { const q = rad.slice(); for (let s = 0; s < SECTORS; s++) rad[s] = (q[(s + SECTORS - 1) % SECTORS] + 2 * q[s] + q[(s + 1) % SECTORS]) / 4; }
  const m = RINGS.length * SECTORS, R = v.R, pos = new Float32Array(m * 3), nrm = new Float32Array(m * 3), uv = new Float32Array(m * 2), skin = new Float32Array(m), idx: number[] = [];
  RINGS.forEach((d, r) => { for (let s = 0; s < SECTORS; s++) {
    const a = (s / SECTORS) * 2 * Math.PI, q = rad[s] + d, j = r * SECTORS + s, top = smooth(5, 35, face.position[anchor[s] * 3 + 1]);
    for (let c = 0; c < 3; c++) { pos[j * 3 + c] = -400 * R[6 + c]; nrm[j * 3 + c] = face.normal[anchor[s] * 3 + c]; } // far behind the head
    uv[j * 2] = (cx + Math.cos(a) * q) / sx; uv[j * 2 + 1] = -(cy + Math.sin(a) * q) / sy; skin[j] = 1 - smooth(0, 14 + 38 * top, d);
    if (r + 1 < RINGS.length) { const b = r * SECTORS + ((s + 1) % SECTORS); idx.push(j, b, j + SECTORS, b, b + SECTORS, j + SECTORS); }
  } });
  const geometry = new THREE.BufferGeometry(), put = (n: string, a: Float32Array | Uint8Array, k: number, norm = false) => geometry.setAttribute(n, new THREE.BufferAttribute(a, k, norm));
  put('position', pos, 3); put('normal', nrm, 3); put('aNormal1', nrm, 3); put('uv', uv, 2); put('aSkin', skin, 1); put('aRim', new Float32Array(m), 1); put('aInner', new Float32Array(m), 1); put('aDisp', new Float32Array(m * 3), 3);
  put('aFxA', new Uint8Array(m * 4), 4, true); put('aFxB', new Uint8Array(m * 4), 4, true); geometry.setIndex(idx);
  return { geometry, anchor, skin };
}

/** 0 where the face ends against the background, 1 where an edge (the far side of the nose) lies in front of more face. */
function innerOf(v: View, eyes: Float32Array): Float32Array {
  const cell = 1.5, sx = v.width / v.ppm / cell, sy = v.height / v.ppm / cell, w = Math.ceil(sx) + 3, h = Math.ceil(sy) + 3, d = new Float32Array(w * h), at = (uv: Float32Array, i: number) => clampN(Math.round(uv[i * 2 + 1] * sy) + 1, 1, h - 2) * w + clampN(Math.round(uv[i * 2] * sx) + 1, 1, w - 2);
  for (const uv of [v.uv, eyes]) for (let i = 0; i < uv.length / 2; i++) { const c = at(uv, i); for (let y = -w; y <= w; y += w) for (let x = -1; x <= 1; x++) d[c + y + x] = 1e3; }
  for (let i = w + 1; i < d.length - w; i++) d[i] = Math.min(d[i], d[i - 1] + 1, d[i - w] + 1, d[i - w - 1] + 1.4, d[i - w + 1] + 1.4); // distance to the outside, in cells
  for (let i = d.length - w - 2; i > w; i--) d[i] = Math.min(d[i], d[i + 1] + 1, d[i + w] + 1, d[i + w + 1] + 1.4, d[i + w - 1] + 1.4);
  return Float32Array.from({ length: T.count }, (_, i) => smooth(2.4, 4.8, d[at(v.uv, i)]));
}

const NEAR = 10, CELL = 6, SPREAD = 48, COLS = GRID[0] + 1; // cell and spread in mm
/** Ties the grid points of the photo to the surface vertices seen next to them. The vertices are sorted into cells first, so each point only looks around itself. */
function driftOf(face: Face, v: View, uv: Float32Array): Drift {
  const sx = v.width / v.ppm, sy = v.height / v.ppm, n = uv.length / 2, idx = new Uint16Array(n * NEAR), w = new Float32Array(n * NEAR), N = face.normal, cols = Math.ceil(sx / CELL), rows = Math.ceil(sy / CELL), cells: number[][] = Array.from({ length: cols * rows }, () => []);
  const R = v.R, U = v.uv, seen: number[] = [], add = (x: number, y: number, id: number) => { const c = Math.floor(x / CELL), r = Math.floor(y / CELL); if (c >= 0 && r >= 0 && c < cols && r < rows) { cells[r * cols + c].push(id); seen[id * 2] = x; seen[id * 2 + 1] = y; } }; // mm on the photo
  for (let i = 0; i < T.count; i++) if (R[6] * N[i * 3] + R[7] * N[i * 3 + 1] + R[8] * N[i * 3 + 2] > -0.12) add(U[i * 2] * sx, U[i * 2 + 1] * sy, i);
  BELOW.forEach(({ a, b, t, off: [x, y, z] }, j) => add((U[a * 2] * (1 - t) + U[b * 2] * t) * sx + R[0] * x + R[1] * y + R[2] * z, (U[a * 2 + 1] * (1 - t) + U[b * 2 + 1] * t) * sy - (R[3] * x + R[4] * y + R[5] * z), T.count + j));
  const under: [number, number][] = [], near = new Uint16Array(NEAR), dist = new Float32Array(NEAR);
  for (let p = 0; p < n; p++) {
    const x = uv[p * 2] * sx, y = uv[p * 2 + 1] * sy, c = Math.floor(x / CELL), r = Math.floor(y / CELL); dist.fill(1e9);
    for (let ring = 0; ring * CELL < SPREAD + CELL && dist[NEAR - 1] > ((ring - 1) * CELL) ** 2; ring++) for (let b = Math.max(0, r - ring); b <= Math.min(rows - 1, r + ring); b++) for (let a = c - ring; a <= c + ring; a += Math.abs(b - r) === ring ? 1 : Math.max(1, 2 * ring)) {
      if (a >= 0 && a < cols) for (const i of cells[b * cols + a]) { const d = (seen[i * 2] - x) ** 2 + (seen[i * 2 + 1] - y) ** 2; if (d >= dist[NEAR - 1]) continue; let q = NEAR - 1; for (; q > 0 && dist[q - 1] > d; q--) { dist[q] = dist[q - 1]; near[q] = near[q - 1]; } dist[q] = d; near[q] = i; }
    }
    const fade = 1 - smooth(6, SPREAD, Math.sqrt(dist[0])); if (!fade) continue; let sum = 0; for (let q = 0; q < NEAR; q++) sum += 1 / (dist[q] + 6) ** 2;
    for (let q = 0; q < NEAR; q++) { idx[p * NEAR + q] = near[q]; w[p * NEAR + q] = (fade / (dist[q] + 6) ** 2) / sum; }
    let share = 0; for (let q = 0; q < NEAR; q++) if (near[q] >= T.count) share += 1 / (dist[q] + 6) ** 2 / sum;
    if (share > 0.02 && p > COLS && p < n - COLS - 1) under.push([p, share]);
  }
  return { idx, w, under };
}
function follow({ idx, w, under }: Drift, disp: Float32Array, to: Float32Array) {
  for (let p = 0; p < to.length / 3; p++) { let x = 0, y = 0, z = 0; for (let q = p * NEAR; q < (p + 1) * NEAR; q++) { const i = idx[q] * 3; x += w[q] * disp[i]; y += w[q] * disp[i + 1]; z += w[q] * disp[i + 2]; } to[p * 3] = x; to[p * 3 + 1] = y; to[p * 3 + 2] = z; }
  for (let pass = 0, r = COLS * 3; pass < 8; pass++) for (const [p, k] of under) for (let c = p * 3, e = c + 3; c < e; c++) to[c] += k * ((to[c - 3] + to[c + 3] + to[c - r] + to[c + r]) / 4 - to[c]);
}
function updateRing({ mesh, anchor, skin }: Ring, out: Outcome, grid: Float32Array) {
  const g = mesh.geometry, disp = g.getAttribute('aDisp') as THREE.BufferAttribute, fa = g.getAttribute('aFxA') as THREE.BufferAttribute, fb = g.getAttribute('aFxB') as THREE.BufferAttribute;
  const around = (get: (s: number) => number) => { let v = Float32Array.from({ length: SECTORS }, (_, s) => get(s)); for (let it = 0; it < 3; it++) v = v.map((x, s) => (v[(s + SECTORS - 1) % SECTORS] + 2 * x + v[(s + 1) % SECTORS]) / 4); return v; };
  const uv = g.getAttribute('uv').array; // it moves exactly as the photo below it does
  for (let j = 0; j < skin.length; j++) { const x = clampN(uv[j * 2], 0, 1) * GRID[0], y = clampN(uv[j * 2 + 1], 0, 1) * GRID[1], c = Math.min(GRID[0] - 1, x | 0), r = Math.min(GRID[1] - 1, y | 0), a = x - c, b = y - r, p = (r * COLS + c) * 3, q = p + COLS * 3; for (let k = 0; k < 3; k++) disp.array[j * 3 + k] = (grid[p + k] * (1 - a) + grid[p + 3 + k] * a) * (1 - b) + (grid[q + k] * (1 - a) + grid[q + 3 + k] * a) * b; }
  for (let c = 0; c < 8; c++) { const v = around((s) => out.fx[anchor[s] * 8 + c]), t = c < 4 ? fa : fb; for (let j = 0; j < skin.length; j++) t.array[j * 4 + (c & 3)] = v[j % SECTORS]; }
  disp.needsUpdate = fa.needsUpdate = fb.needsUpdate = true;
}
