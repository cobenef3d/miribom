import * as THREE from 'three';
import type { Head } from '../core/head';
import { headNormals, weld } from '../core/head';
import type { Outcome, SurgeryModel } from '../core/anatomy';
import { smooth } from '../core/math';
import type { Plan } from '../core/procedures';
import { PROFILE, type EyeModel, type Face, type View } from '../core/reconstruct';
import { topology as T } from '../core/topology';
import { dehair, GUIDE } from './dehair';
import { globeColour } from './iris';
import * as S from './shaders';
import { analyse, drawQuad, shader, skinMaps, type SkinMaps, type Statistics } from './skinmaps';

export type Lens = 'real' | 'change' | 'melanin' | 'blood';
const LENS: Record<Lens, number> = { real: 0, change: 1, melanin: 2, blood: 3 };
export interface Insets { left: number; top: number; right: number; bottom: number }
/** What the camera should frame: canonical centre and half-height in mm. */
export interface Frame { at: [number, number, number]; half: number }

const EYE_ROWS = 9, RINGS = [-7, 0, 9, 18, 28, 40, 54], SECTORS = 120, ATLAS = 2048, HAIR = 512;
const FOV = 5; // nearly parallel: the photo already contains its own perspective, a second one would narrow the jaw

interface Surface { photo: THREE.Texture; maps: SkinMaps; skin: THREE.Mesh; eyes: { mesh: THREE.Mesh; view: number }[] }
interface Plate extends Surface { drift?: Drift; plane: THREE.Mesh; scene: THREE.Scene; ring: Ring; size: THREE.Vector2; halo: THREE.ShaderMaterial }

/** The 3D head. `side` wears the oblique photos and fades in as the head turns towards their angle, so every direction shows the photo taken from there. */
interface Bust { scene: THREE.Scene; front: Surface; side?: Surface; turn: number; atlases: THREE.WebGLRenderTarget[] }

interface Ring { mesh: THREE.Mesh; anchor: Int32Array; skin: Float32Array; drift?: Drift }
/** Every point follows a fixed blend of its nearest landmarks, less so the farther away it is. */
interface Drift { idx: Uint16Array; w: Float32Array }

/** Owns the WebGL2 context. All heavy work happens in `load`; `update` + `draw` are cheap enough for slider drags. */
export class Stage {
  readonly gl: THREE.WebGLRenderer;
  readonly ortho = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.1, 2000);
  readonly persp = new THREE.PerspectiveCamera(FOV, 1, 300, 9000);
  private face!: Face; private head!: Head; private model!: SurgeryModel;
  private plates: Plate[] = []; private bust?: Bust; private tone = new THREE.Vector4(); private toSide = new THREE.Vector2(1, 0);
  private attr!: { disp: THREE.BufferAttribute; normal1: THREE.BufferAttribute; fx: THREE.InterleavedBuffer; headDisp: THREE.BufferAttribute; headNormal: THREE.BufferAttribute; eyeDisp: THREE.BufferAttribute; lid: THREE.BufferAttribute; lift: THREE.BufferAttribute };
  private headPos = new Float32Array(0);
  private studio = shader(S.QUAD_VS, S.STUDIO_FS, { uBack: new THREE.Color(), uAspect: 1 });
  private frameId = 0; private size = { w: 1, h: 1, dpr: 1 };
  statistics?: Statistics;

  view: number | 'bust' = 0;
  lens: Lens = 'real';
  split: number | null = null; // 0..1 of canvas width: left of it shows "before"
  amount = 1; amountGoal = 1;  // 0 = before, 1 = after
  still = false;               // reduced motion: jump instead of easing
  back = new THREE.Color(0.62, 0.67, 0.7);
  insets: Insets = { left: 0, top: 0, right: 0, bottom: 0 };
  // photo camera
  pan = { x: 0, y: 0, half: 100 }; private panGoal = { x: 0, y: 0, half: 100 };
  // bust camera
  orbit = { yaw: 0, pitch: 0, half: 130, x: 0, y: -40, z: -45 }; private orbitGoal = { ...this.orbit };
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
  load(face: Face, head: Head, model: SurgeryModel, images: HTMLCanvasElement[]) {
    this.unload();
    this.face = face; this.head = head; this.model = model; this.headPos = head.position.slice();
    const f32 = (a: Float32Array, n: number, dynamic = false) => { const b = new THREE.BufferAttribute(a, n); if (dynamic) b.setUsage(THREE.DynamicDrawUsage); return b; };
    const eyeCount = 2 * T.lids[0].upper.length * EYE_ROWS;
    this.attr = {
      disp: f32(model.out.disp, 3, true), normal1: f32(model.out.normal, 3, true), fx: new THREE.InterleavedBuffer(model.out.fx, 8).setUsage(THREE.DynamicDrawUsage),
      headDisp: f32(model.out.headDisp, 3, true), headNormal: f32(head.normal.slice(), 3, true), eyeDisp: f32(new Float32Array(eyeCount * 3), 3, true), lid: f32(new Float32Array(eyeCount * 4), 4, true), lift: f32(new Float32Array(eyeCount), 1, true),
    };
    const shared: Record<string, THREE.BufferAttribute | THREE.InterleavedBufferAttribute> = {
      position: f32(face.position, 3), normal: f32(face.normal, 3), aSkin: f32(model.skin, 1), aRim: f32(T.rim, 1), aDisp: this.attr.disp, aNormal1: this.attr.normal1,
      aFxA: new THREE.InterleavedBufferAttribute(this.attr.fx, 4, 0, true), aFxB: new THREE.InterleavedBufferAttribute(this.attr.fx, 4, 4, true),
    };
    const index = new THREE.BufferAttribute(T.tris, 1), eyeIndex = new THREE.BufferAttribute(eyeTriangles(), 1);
    const skinGeometry = (uv: Float32Array, eyeUv: Float32Array) => { const g = new THREE.BufferGeometry(); for (const k in shared) g.setAttribute(k, shared[k]); g.setAttribute('uv', f32(uv, 2)); g.setAttribute('aEye', f32(eyeUv, 2)); g.setIndex(index); return g; };
    const eyeRest = f32(eyeGrid(face.position, 3, true), 3);
    const eyeGeometry = (uv: Float32Array) => { const g = new THREE.BufferGeometry(); g.setAttribute('position', eyeRest); g.setAttribute('uv', f32(eyeGrid(uv, 2), 2)); g.setAttribute('aDisp', this.attr.eyeDisp); g.setAttribute('aLid', this.attr.lid); g.setAttribute('aLift', this.attr.lift); g.setIndex(eyeIndex); return g; };

    const stats = images.map((im, k) => analyse(im, face, k, model.skin)); this.statistics = stats[0];
    const textures = images.map((im) => { const t = new THREE.CanvasTexture(im); t.flipY = false; t.colorSpace = THREE.NoColorSpace; t.generateMipmaps = true; t.minFilter = THREE.LinearMipmapLinearFilter; t.magFilter = THREE.LinearFilter; t.anisotropy = Math.min(4, this.gl.capabilities.getMaxAnisotropy()); return t; });
    const globes = images.map((im, k) => face.views[k].eyes.map((e) => globeColour(im, face.views[k], e)));
    const mat3 = (R: number[]) => new THREE.Matrix3().set(...(R as Parameters<THREE.Matrix3['set']>));
    const mm = (k: number) => new THREE.Vector2(face.views[k].width / face.views[k].ppm, face.views[k].height / face.views[k].ppm);
    const make = (photo: THREE.Texture, maps: SkinMaps, k: number, uv: Float32Array, flat: boolean): Surface => {
      const v = face.views[k], st = stats[k], R = mat3(v.R), eyes = v.eyes.map(eyeUniform), base = { uFlat: flat, uProfile: flat && Math.abs(v.yaw) > PROFILE, uMix: 1, uDir: this.toSide, uTone: this.tone, uR: R, uSize: mm(k), uAmt: 1, uLens: 0, uEye: eyes, uPhoto: photo, uSh: st.sh };
      const skin = new THREE.Mesh(skinGeometry(uv, v.uv), shader(S.SKIN_VS, S.SKIN_FS, { ...base, uEyeSize: mm(k), uEyeMm: mm(k), uRing: false, uL0: maps.levels[0].texture, uL1: maps.levels[1].texture, uL2: maps.levels[2].texture, uL3: maps.levels[3].texture, uRef: st.ref, uSkinRgb: st.skin, uLeak: st.leak, uSpread: st.spread, uCrease: new THREE.Vector2() }, { depthTest: true, depthWrite: true, side: THREE.DoubleSide, transparent: flat }));
      skin.frustumCulled = false; return { photo, maps, skin, eyes: flat ? [eyePair(k, true, [0, 1])] : [] };
    };
    const eyePair = (k: number, flat: boolean, which: number[]) => {
      const v = face.views[k], g = eyeGeometry(v.uv), per = eyeIndex.count / 2, mesh = new THREE.Mesh(g, shader(S.EYE_VS, S.EYE_FS, { uFlat: flat, uR: mat3(v.R), uSize: mm(k), uAmt: 1, uLens: 0, uMix: 1, uDir: this.toSide, uEye: v.eyes.map(eyeUniform), uPhoto: textures[k], uIris: globes[k].flatMap((q) => q.iris), uSclera: globes[k].map((q) => q.sclera), uCanthi: new THREE.Vector4(0, 1, 0, 1) }, { depthTest: true, depthWrite: true, side: THREE.DoubleSide, transparent: flat }));
      if (which.length === 1) g.setDrawRange(which[0] * per, per); mesh.frustumCulled = false; return { mesh, view: k };
    };

    this.plates = images.map((_, k) => {
      const v = face.views[k], size = mm(k), maskG = skinGeometry(v.uv, v.uv), rg = ringGeometry(face, k);
      const s = make(textures[k], skinMaps(this.gl, textures[k], [v.width, v.height], v.ppm, [rg.geometry, maskG], stats[k].ref), k, v.uv, true), scene = new THREE.Scene();
      const same = Object.fromEntries(Object.entries((s.skin.material as THREE.ShaderMaterial).uniforms).map(([n, u]) => [n, u.value]));
      const rm = shader(S.SKIN_VS, S.SKIN_FS, { ...same, uRing: true, uCrease: new THREE.Vector2() }, { depthTest: true, depthWrite: true, side: THREE.DoubleSide, transparent: true }); // treatments spill onto forehead and neck
      // in a side view the face is outlined against the background: the photo itself has to give way, or the old profile would show behind the new one
      const profile = Math.abs(v.yaw) > PROFILE, pg = new THREE.PlaneGeometry(1, 1, ...(profile ? [70, 88] : [1, 1])), pu = pg.getAttribute('uv') as THREE.BufferAttribute; for (let i = 0; i < pu.count; i++) pu.setY(i, 1 - pu.getY(i)); pg.setAttribute('aDisp', new THREE.BufferAttribute(new Float32Array(pu.count * 3), 3));
      const plane = new THREE.Mesh(pg, shader(S.PLATE_VS, S.PLATE_FS, { uPhoto: textures[k], uLens: 0, uSize: size, uAmt: 1, uR: mat3(v.R) }, { transparent: true, side: THREE.DoubleSide })), ring: Ring = { mesh: new THREE.Mesh(rg.geometry, rm), anchor: rg.anchor, skin: rg.skin, drift: profile ? driftOf(face, v, rg.geometry.getAttribute('uv').array as Float32Array) : undefined };
      // the blended plate shares three's transparent queue with the face, so renderOrder decides
      [plane, ring.mesh, s.skin, ...s.eyes.map((e) => e.mesh)].forEach((m, i) => { m.renderOrder = i; m.frustumCulled = false; scene.add(m); });
      return { ...s, scene, ring, plane, drift: profile ? driftOf(face, v, pu.array as Float32Array) : undefined, size, halo: shader(S.QUAD_VS, S.HALO_FS, { uPhoto: textures[k], uBack: this.back, uMap: new THREE.Vector4(1, 1, 0, 0), uLens: 0 }) };
    });
    this.buildBust(textures, stats, shared, index, make, eyePair);
    this.update({}); // keeps the framing: a restored context must not move the picture
  }

  private buildBust(textures: THREE.Texture[], stats: Statistics[], shared: Record<string, THREE.BufferAttribute | THREE.InterleavedBufferAttribute>, index: THREE.BufferAttribute, make: (p: THREE.Texture, m: SkinMaps, k: number, uv: Float32Array, flat: boolean) => Surface, eyePair: (k: number, flat: boolean, which: number[]) => Surface['eyes'][number]) {
    const { face, head } = this, n = face.views.length, res = Math.min(ATLAS, this.gl.capabilities.maxTextureSize), v = face.views;
    const g = new THREE.BufferGeometry(); g.setAttribute('position', shared.position); g.setAttribute('normal', shared.normal); g.setAttribute('uv', new THREE.BufferAttribute(T.uv, 2));
    ['uvA', 'uvB', 'uvC'].forEach((k, i) => g.setAttribute(k, new THREE.BufferAttribute(v[Math.min(i, n - 1)].uv, 2)));
    g.setAttribute('aSkin', shared.aSkin); g.setIndex([...index.array, ...T.lids.flatMap((l) => l.upper.slice(1).flatMap((_, i) => [l.upper[i], l.lower[i], l.upper[i + 1], l.lower[i], l.lower[i + 1], l.upper[i + 1]]))]);
    const m3 = (k: number) => new THREE.Matrix3().set(...(v[Math.min(k, n - 1)].R as unknown as Parameters<THREE.Matrix3['set']>)), gain = (k: number) => stats[0].skin.clone().divide(stats[Math.min(k, n - 1)].skin);
    const fuse = shader(S.FUSE_VS, S.FUSE_FS, { uA: textures[0], uB: textures[Math.min(1, n - 1)], uC: textures[Math.min(2, n - 1)], uRA: m3(0), uRB: m3(1), uRC: m3(2), uGainB: gain(1), uGainC: gain(2), uCount: Math.min(n, 3), uSh: stats[0].sh, uSkin: stats[0].skin, uTurn: false }, { side: THREE.DoubleSide });
    const target = (n: number, mips: boolean) => new THREE.WebGLRenderTarget(n, n, { depthBuffer: false, generateMipmaps: mips, minFilter: mips ? THREE.LinearMipmapLinearFilter : THREE.LinearFilter, magFilter: THREE.LinearFilter, anisotropy: mips ? 4 : 1 }), raw = target(res, true), small = target(HAIR, false), s = new THREE.Scene(), mesh = new THREE.Mesh(g, fuse); mesh.frustumCulled = false; s.add(mesh);
    const sk = stats[0].skin, enc = (x: number) => (x <= 0.0031308 ? x * 12.92 : 1.055 * x ** (1 / 2.4) - 0.055), mm = 1 / atlasScale(face, 1);
    const maskG = new THREE.BufferGeometry(); maskG.setAttribute('position', shared.position); maskG.setAttribute('aSkin', shared.aSkin); maskG.setAttribute('uv', new THREE.BufferAttribute(T.uv, 2)); maskG.setIndex(index);
    const wear = (turn: boolean) => {
    mesh.material = fuse; fuse.uniforms.uTurn.value = turn; this.gl.setRenderTarget(raw); this.gl.setClearColor(new THREE.Color(enc(sk.x), enc(sk.y), enc(sk.z)), 1); this.gl.clear(); this.gl.render(s, this.ortho); this.gl.setClearColor(0x000000, 0);
    // hair removal works on a small copy; only its result is laid over the full-resolution texture
    const read = (draw: () => void) => { const d = new Uint8Array(HAIR * HAIR * 4); this.gl.setRenderTarget(small); this.gl.clear(); draw(); this.gl.readRenderTargetPixels(small, 0, 0, HAIR, HAIR, d); return d; };
    const copy = shader(S.QUAD_VS, S.COPY_FS, { uTex: raw.texture }), look = shader(S.GUIDE_VS, S.GUIDE_FS, { uSh: stats[0].sh, uR: m3(0), uMap: new THREE.Vector3(GUIDE.y0, GUIDE.yh, GUIDE.xh) }, { side: THREE.DoubleSide });
    const colour = read(() => drawQuad(this.gl, copy, small)), guide = read(() => { mesh.material = look; this.gl.render(s, this.ortho); });
    const clean = dehair({ size: HAIR, colour, guide, skin: sk.toArray(), ref: stats[0].ref.toArray(), mm: HAIR / mm, turned: turn, alone: n < 2, lids: T.lids.flatMap((l) => [...l.upper, ...l.lower].map((q): [number, number] => [T.uv[q * 2] * HAIR, T.uv[q * 2 + 1] * HAIR])) }), [fill, tone] = [clean.fill, clean.gain].map((d) => { const t = new THREE.DataTexture(d, HAIR, HAIR); t.minFilter = t.magFilter = THREE.LinearFilter; t.needsUpdate = true; return t; });
    const bald = shader(S.QUAD_VS, S.BALD_FS, { uTex: raw.texture, uFill: fill, uGain: tone, uMm: mm });
    if (turn) this.tone.set(clean.tone[0], clean.tone[1], clean.tone[2], 0);
    const atlas = target(res, true); drawQuad(this.gl, bald, atlas); this.gl.setRenderTarget(null); [copy, look, bald, fill, tone].forEach((x) => x.dispose());
    return { atlas, surface: make(atlas.texture, skinMaps(this.gl, atlas.texture, [res, res], 1 / mm * res, [maskG], stats[0].ref), 0, T.uv, false) };
    };
    const a = wear(false), b = n > 1 ? wear(true) : undefined; [fuse, g, raw, small].forEach((x) => x.dispose());

    // each eye comes from the photo that sees it: the front one, or the one turned towards it
    a.surface.eyes.push(eyePair(0, false, [0, 1])); if (b) for (const e of [0, 1]) b.surface.eyes.push(eyePair(Math.max(0, v.findIndex((q, k) => k > 0 && k < 3 && q.yaw * (e ? -1 : 1) > 0)), false, [e]));
    const scene = new THREE.Scene(), hg = new THREE.BufferGeometry();
    hg.setAttribute('position', new THREE.BufferAttribute(head.position, 3)); hg.setAttribute('normal', new THREE.BufferAttribute(head.normal, 3)); hg.setAttribute('aFar', new THREE.BufferAttribute(head.far, 1)); hg.setAttribute('aDisp', this.attr.headDisp); hg.setAttribute('aNormal1', this.attr.headNormal); hg.setIndex(new THREE.BufferAttribute(head.tris, 1));
    const hm = new THREE.Mesh(hg, shader(S.HEAD_VS, S.HEAD_FS, { uR: m3(0), uAmt: 1, uSh: stats[0].sh, uSkinRgb: stats[0].skin, uTone: this.tone, uLens: 0 }, { depthTest: true, depthWrite: true, side: THREE.DoubleSide }));
    hm.frustumCulled = false; scene.add(hm, a.surface.skin, ...a.surface.eyes.map((e) => e.mesh));
    if (b) [b.surface.skin, ...b.surface.eyes.map((e) => e.mesh)].forEach((m, i) => { (m.material as THREE.Material).transparent = true; m.renderOrder = 1 + i; scene.add(m); });
    const turned = v.slice(1, 3).map((q) => Math.abs(q.yaw)), turn = turned.reduce((x, y) => x + y, 0) / (turned.length || 1); this.toSide.set(Math.sin((turn * Math.PI) / 180), Math.cos((turn * Math.PI) / 180));
    this.bust = { scene, front: a.surface, side: b?.surface, turn, atlases: [a.atlas, ...(b ? [b.atlas] : [])] };
  }

  unload() {
    const kill = (s: THREE.Scene) => s.traverse((o) => { if (o instanceof THREE.Mesh) { o.geometry.dispose(); (o.material as THREE.Material).dispose(); } });
    for (const p of this.plates) { kill(p.scene); p.maps.dispose(); p.photo.dispose(); p.halo.dispose(); }
    if (this.bust) { kill(this.bust.scene); this.bust.front.maps.dispose(); this.bust.side?.maps.dispose(); this.bust.atlases.forEach((a) => a.dispose()); }
    this.plates = []; this.bust = undefined;
  }

  // ------------------------------------------------------------------------------------------- plan
  /** Pushes a plan to the GPU. O(vertices); no textures are touched. */
  update(plan: Plan) {
    if (!this.plates.length) return;
    const { model, attr, head, face } = this, out: Outcome = model.apply(plan);
    const eye = eyeGrid(out.disp, 3); (attr.eyeDisp.array as Float32Array).set(eye);
    this.fillLids(out.disp, attr.lid.array as Float32Array, attr.lift.array as Float32Array);
    for (let i = 0; i < out.headDisp.length; i++) this.headPos[i] = head.position[i] + out.headDisp[i];
    T.oval.forEach((v, k) => { for (let c = 0; c < 3; c++) out.headDisp[(head.own + k) * 3 + c] = out.disp[v * 3 + c]; });
    const moved = face.position.slice(); for (let i = 0; i < moved.length; i++) moved[i] += out.disp[i];
    weld(this.headPos, head.own, moved); headNormals(this.headPos, head, out.normal, attr.headNormal.array as Float32Array);
    for (const a of [attr.disp, attr.normal1, attr.fx, attr.headDisp, attr.headNormal, attr.eyeDisp, attr.lid, attr.lift]) a.needsUpdate = true;

    for (const p of this.plates) { updateRing(p.ring, out); if (p.drift) { const a = p.plane.geometry.getAttribute('aDisp') as THREE.BufferAttribute; follow(p.drift, out.disp, a.array as Float32Array); a.needsUpdate = true; } }
    const crease = new THREE.Vector2(plan.lidCrease ?? 0, plan.lidShape ?? 0);
    for (const f of [...this.plates, this.bust!.front, ...(this.bust!.side ? [this.bust!.side] : [])]) {
      (f.skin.material as THREE.ShaderMaterial).uniforms.uCrease.value.copy(crease);
      for (const { mesh, view } of f.eyes) {
        const v = face.views[view], R = v.R, t = v.eyes.map((e, i) => { const l = T.lids[i], shift = (id: number) => { const [x, y, z] = [out.disp[id * 3], out.disp[id * 3 + 1], out.disp[id * 3 + 2]]; return ((R[0] * x + R[1] * y + R[2] * z) * e.ex[0] + (R[3] * x + R[4] * y + R[5] * z) * e.ex[1]) / e.len; }; return [shift(l.upper[l.upper.length - 1]), 1 + shift(l.upper[0])]; });
        (mesh.material as THREE.ShaderMaterial).uniforms.uCanthi.value.set(t[0][0], t[0][1], t[1][0], t[1][1]);
      }
    }
    this.invalidate();
  }

  private fillLids(disp: Float32Array, lid: Float32Array, lift: Float32Array) {
    const p = this.face.position, cols = T.lids[0].upper.length; let o = 0;
    T.lids.forEach((l, e) => { for (let r = 0; r < EYE_ROWS; r++) for (let c = 0; c < cols; c++) {
      const a = l.upper[c] * 3, b = l.lower[c] * 3; let g0 = 0, g1 = 0;
      for (let k = 0; k < 2; k++) { const d = p[a + k] - p[b + k], q = d + disp[a + k] - disp[b + k]; g0 += d * d; g1 += q * q; }
      lid[o++] = r / (EYE_ROWS - 1); lid[o++] = Math.sqrt(g0); lid[o++] = Math.sqrt(g1); lift[o >> 2] = disp[a + 1]; lid[o++] = e;
    } });
  }

  // ------------------------------------------------------------------------------------------- cameras
  /** Moves the camera of the active view to frame an anatomical region. */
  frame(f: Frame, instant = false) {
    const usableH = this.size.h - this.insets.top - this.insets.bottom, usableW = this.size.w - this.insets.left - this.insets.right, half = f.half * Math.max(1, (0.8 * usableH) / Math.max(usableW, 1));
    if (this.view === 'bust') Object.assign(this.orbitGoal, { x: f.at[0], y: f.at[1], z: f.at[2], half });
    else { const v = this.face.views[this.view], c = this.onPhoto(f.at, v); Object.assign(this.panGoal, { x: c[0], y: c[1], half }); }
    if (instant) this.settle();
    this.invalidate();
  }
  fitView(instant = false) { this.frame({ at: [0, -36, this.view === 'bust' ? -50 : 0], half: this.view === 'bust' ? 150 : 118 }, instant); }
  turn(yaw: number, pitch = 0) { this.orbitGoal.yaw = yaw; this.orbitGoal.pitch = pitch; this.invalidate(); }
  drag(dx: number, dy: number) {
    const mm = this.mmPerPx();
    if (this.view === 'bust') { this.orbitGoal.yaw = this.orbit.yaw = clampN(this.orbit.yaw - dx * 0.35, -100, 100); this.orbitGoal.pitch = this.orbit.pitch = clampN(this.orbit.pitch + dy * 0.3, -35, 35); }
    else { this.panGoal.x = this.pan.x -= dx * mm; this.panGoal.y = this.pan.y += dy * mm; }
    this.invalidate();
  }
  /** Zoom around a CSS-pixel position. */
  zoom(factor: number, x: number, y: number) {
    if (this.view === 'bust') { this.orbitGoal.half = this.orbit.half = clampN(this.orbit.half * factor, 28, 230); }
    else {
      const c = this.center(), before = this.mmPerPx(); this.pan.half = clampN(this.pan.half * factor, 10, 260); const d = before - this.mmPerPx();
      this.pan.x += (x - c.x) * d; this.pan.y -= (y - c.y) * d; Object.assign(this.panGoal, this.pan);
    }
    this.invalidate();
  }
  private onPhoto(p: ArrayLike<number>, v = this.face.views[0]): [number, number] { // canonical point -> photo plane, via the nasal root
    const o = v.uv, R = v.R, q = [p[0], p[1], p[2]], root = [(o[168 * 2] * v.width) / v.ppm, (-o[168 * 2 + 1] * v.height) / v.ppm];
    return [root[0] + R[0] * q[0] + R[1] * q[1] + R[2] * q[2], root[1] + R[3] * q[0] + R[4] * q[1] + R[5] * q[2]];
  }
  private center() { const i = this.insets, { w, h } = this.size; return { x: (i.left + w - i.right) / 2, y: (i.top + h - i.bottom) / 2 }; }
  private mmPerPx() { const u = Math.max(80, this.size.h - this.insets.top - this.insets.bottom); return (2 * (this.view === 'bust' ? this.orbit.half : this.pan.half)) / u; }
  private settle() { Object.assign(this.pan, this.panGoal); Object.assign(this.orbit, this.orbitGoal); }
  private eased = 0;
  private ease() {
    if (this.still) { this.settle(); this.amount = this.amountGoal; return false; }
    const t = performance.now(), dt = Math.min(0.1, (t - this.eased) / 1000), k1 = 1 - Math.exp(-10.5 * dt), k2 = 1 - Math.exp(-21 * dt); let moving = false; this.eased = t; // same pace at any frame rate
    for (const [a, b] of [[this.pan, this.panGoal], [this.orbit, this.orbitGoal]] as [Record<string, number>, Record<string, number>][])
      for (const k in a) { const d = b[k] - a[k]; if (Math.abs(d) > 0.02) { a[k] += d * k1; moving = true; } else a[k] = b[k]; }
    const d = this.amountGoal - this.amount; if (Math.abs(d) > 0.01) { this.amount += d * k2; moving = true; } else this.amount = this.amountGoal;
    return moving;
  }

  private setCameras(w: number, h: number) {
    const c = this.center(), mm = this.mmPerPx();
    if (this.view === 'bust') {
      const o = this.orbit, dist = ((h * mm) / 2) / Math.tan((FOV * Math.PI) / 360), y = (o.yaw * Math.PI) / 180, p = (o.pitch * Math.PI) / 180, cam = this.persp;
      cam.aspect = w / h; cam.setViewOffset(w, h, w / 2 - c.x, h / 2 - c.y, w, h);
      cam.position.set(o.x + dist * Math.sin(y) * Math.cos(p), o.y + dist * Math.sin(p), o.z + dist * Math.cos(y) * Math.cos(p)); cam.lookAt(o.x, o.y, o.z); cam.updateProjectionMatrix(); cam.updateMatrixWorld();
    } else {
      const cam = this.ortho; cam.left = this.pan.x - c.x * mm; cam.right = cam.left + w * mm; cam.top = this.pan.y + c.y * mm; cam.bottom = cam.top - h * mm; cam.position.z = 900; cam.updateProjectionMatrix(); cam.updateMatrixWorld();
    }
  }

  // ------------------------------------------------------------------------------------------- drawing
  invalidate() { if (!this.frameId) this.frameId = requestAnimationFrame(() => { this.frameId = 0; const again = this.ease(); this.draw(); this.onFrame?.(); if (again) this.invalidate(); }); }

  draw(split = this.split, amount = this.amount) {
    if (!this.plates.length) return;
    const { w, h } = this.size, gl = this.gl; this.setCameras(w, h); gl.setRenderTarget(null);
    if (split === null) { gl.setScissorTest(false); this.pass(amount); return; }
    const x = Math.round(w * split); gl.setScissorTest(true);
    gl.setScissor(0, 0, x, h); this.pass(0); gl.setScissor(x, 0, w - x, h); this.pass(amount); gl.setScissorTest(false);
  }

  private pass(amount: number, target: THREE.WebGLRenderTarget | null = null) {
    const gl = this.gl, { w, h } = this.size, lens = LENS[this.lens], bust = this.view === 'bust', scene = bust ? this.bust!.scene : this.plates[this.view as number].scene;
    gl.clear();
    if (bust) {
      const b = this.bust!, mix = b.side ? smooth(0.12 * b.turn, 0.88 * b.turn, Math.abs(this.orbit.yaw)) : 0, wear = (f: Surface, v: number) => [f.skin, ...f.eyes.map((e) => e.mesh)].forEach((m) => { m.visible = v > 0; (m.material as THREE.ShaderMaterial).uniforms.uMix.value = v; });
      this.tone.w = mix; wear(b.front, 1); if (b.side) wear(b.side, mix);
      this.studio.uniforms.uBack.value.copy(this.back); this.studio.uniforms.uAspect.value = w / h; drawQuad(gl, this.studio, target);
    }
    else {
      const p = this.plates[this.view as number], cam = this.ortho, u = p.halo.uniforms; u.uLens.value = lens;
      // the halo keeps the photo's colours around the frame, so glass panels have something real to refract
      u.uMap.value.set((cam.right - cam.left) / p.size.x, -(cam.top - cam.bottom) / p.size.y, cam.left / p.size.x, -cam.bottom / p.size.y); drawQuad(gl, p.halo, target);
    }
    scene.traverse((o) => { if (o instanceof THREE.Mesh) { const u = (o.material as THREE.ShaderMaterial).uniforms; if (u.uAmt) u.uAmt.value = amount; if (u.uLens) u.uLens.value = lens; } });
    gl.render(scene, bust ? this.persp : this.ortho);
  }

  /** Landmark position on screen (CSS px) for overlays. */
  project(i: number, after: boolean): [number, number] {
    const p = this.face.position, d = this.model.out.disp, a = after ? this.amount : 0, v = new THREE.Vector3(p[i * 3] + d[i * 3] * a, p[i * 3 + 1] + d[i * 3 + 1] * a, p[i * 3 + 2] + d[i * 3 + 2] * a), { w, h } = this.size;
    let cam: THREE.Camera = this.persp;
    if (this.view !== 'bust') {
      const f = this.face.views[this.view], R = f.R, q = [d[i * 3] * a, d[i * 3 + 1] * a, d[i * 3 + 2] * a]; cam = this.ortho;
      v.set((f.uv[i * 2] * f.width) / f.ppm + R[0] * q[0] + R[1] * q[1] + R[2] * q[2], (-f.uv[i * 2 + 1] * f.height) / f.ppm + R[3] * q[0] + R[4] * q[1] + R[5] * q[2], 0);
    }
    v.project(cam); return [(v.x * 0.5 + 0.5) * w, (0.5 - v.y * 0.5) * h];
  }

  /** Frontal photo at a fixed physical scale, read back for the skin indices. `at`: pixel positions of the face vertices. */
  sample(amount: number, size = 512, half = 88) {
    const rt = new THREE.WebGLRenderTarget(size, size, { depthBuffer: true }), keep = { view: this.view, lens: this.lens, size: this.size, insets: this.insets, pan: { ...this.pan } }, v = this.face.views[0], c = this.onPhoto([0, -30, 0], v), data = new Uint8Array(size * size * 4);
    this.view = 0; this.lens = 'real'; this.size = { w: size, h: size, dpr: 1 }; this.insets = { left: 0, top: 0, right: 0, bottom: 0 }; Object.assign(this.pan, { x: c[0], y: c[1], half });
    this.setCameras(size, size); this.gl.setRenderTarget(rt); this.pass(amount, rt); this.gl.readRenderTargetPixels(rt, 0, 0, size, size, data); this.gl.setRenderTarget(null); rt.dispose();
    Object.assign(this, { view: keep.view, lens: keep.lens, size: keep.size, insets: keep.insets }); Object.assign(this.pan, keep.pan);
    const at = new Int32Array(T.count).fill(-1), R = v.R, N = this.face.normal, k = size / (2 * half);
    for (let i = 0; i < T.count; i++) { if (this.model.skin[i] < 0.8 || R[6] * N[i * 3] + R[7] * N[i * 3 + 1] + R[8] * N[i * 3 + 2] < 0.45) continue; const x = Math.round(((v.uv[i * 2] * v.width) / v.ppm - c[0]) * k + size / 2), y = Math.round(((-v.uv[i * 2 + 1] * v.height) / v.ppm - c[1]) * k + size / 2); if (x > 0 && y > 0 && x < size && y < size) at[i] = y * size + x; }
    return { data, at, size, perMm: k };
  }

  /** Renders one state off the main layout and returns it as a 2D canvas (for the report). */
  snapshot(width: number, height: number, amount: number, opt: { view?: number | 'bust'; yaw?: number; lens?: Lens; half?: number; y?: number } = {}): HTMLCanvasElement {
    const keep = { size: this.size, insets: this.insets, view: this.view, lens: this.lens, pan: { ...this.pan }, orbit: { ...this.orbit } };
    this.insets = { left: 0, top: 0, right: 0, bottom: 0 }; this.view = opt.view ?? this.view; this.lens = opt.lens ?? 'real';
    this.size = { w: width, h: height, dpr: 1 }; this.gl.setPixelRatio(1); this.gl.setSize(width, height, false);
    if (this.view === 'bust') Object.assign(this.orbit, { yaw: opt.yaw ?? 0, pitch: 0, half: opt.half ?? 125, x: 0, y: opt.y ?? -40, z: -78 });
    else { const c = this.onPhoto([0, opt.y ?? -38, 0], this.face.views[this.view]); // stay inside the picture, clear of its soft edge
      const v = this.face.views[this.view], w = v.width / v.ppm - 28, h = v.height / v.ppm - 28, r = width / height, half = Math.min(opt.half ?? 110, h / 2, w / 2 / r); Object.assign(this.pan, { half, x: clampN(c[0], 14 + half * r, 14 + w - half * r), y: clampN(c[1], -14 - h + half, -14 - half) }); }
    this.draw(null, amount);
    const c = document.createElement('canvas'); c.width = width; c.height = height; c.getContext('2d')!.drawImage(this.canvas, 0, 0);
    this.size = keep.size; this.insets = keep.insets; this.view = keep.view; this.lens = keep.lens; Object.assign(this.pan, keep.pan); Object.assign(this.orbit, keep.orbit);
    this.gl.setPixelRatio(this.size.dpr); this.gl.setSize(this.size.w, this.size.h, false); this.draw();
    return c;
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
const eyeUniform = (e: EyeModel) => ({ o: new THREE.Vector2(...e.o), ex: new THREE.Vector2(...e.ex), ey: new THREE.Vector2(...e.ey), len: e.len, up: new THREE.Vector3(...(e.upper as [number, number, number])), lo: new THREE.Vector3(...(e.lower as [number, number, number])), iris: new THREE.Vector2(...e.iris), r: e.r });

/**
 * Concentric rings around the projected silhouette. They repeat the contour's displacement and fade it out over ~5 cm,
 * so the jaw line can move without tearing or smearing the hair, neck and background.
 */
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
  put('position', pos, 3); put('normal', nrm, 3); put('aNormal1', nrm, 3); put('uv', uv, 2); put('aEye', uv, 2); put('aSkin', skin, 1); put('aRim', new Float32Array(m).fill(1), 1); put('aDisp', new Float32Array(m * 3), 3);
  put('aFxA', new Uint8Array(m * 4), 4, true); put('aFxB', new Uint8Array(m * 4), 4, true); geometry.setIndex(idx);
  return { geometry, anchor, skin };
}

const NEAR = 10;
function driftOf(face: Face, v: View, uv: Float32Array): Drift {
  const sx = v.width / v.ppm, sy = v.height / v.ppm, n = uv.length / 2, idx = new Uint16Array(n * NEAR), w = new Float32Array(n * NEAR), seen = Array.from({ length: 468 }, (_, i) => i).filter((i) => v.R[6] * face.normal[i * 3] + v.R[7] * face.normal[i * 3 + 1] + v.R[8] * face.normal[i * 3 + 2] > -0.12);
  for (let p = 0; p < n; p++) {
    const best = seen.map((i): [number, number] => [((v.uv[i * 2] - uv[p * 2]) * sx) ** 2 + ((v.uv[i * 2 + 1] - uv[p * 2 + 1]) * sy) ** 2, i]).sort((a, b) => a[0] - b[0]).slice(0, NEAR), fade = 1 - smooth(6, 48, Math.sqrt(best[0][0])), k = best.map(([d]) => 1 / (d + 6) ** 2), sum = k.reduce((a, b) => a + b, 0);
    best.forEach(([, i], q) => { idx[p * NEAR + q] = i; w[p * NEAR + q] = (k[q] / sum) * fade; });
  }
  return { idx, w };
}
function follow({ idx, w }: Drift, disp: Float32Array, to: Float32Array) {
  for (let p = 0; p < to.length / 3; p++) { let x = 0, y = 0, z = 0; for (let q = p * NEAR; q < (p + 1) * NEAR; q++) { const i = idx[q] * 3; x += w[q] * disp[i]; y += w[q] * disp[i + 1]; z += w[q] * disp[i + 2]; } to[p * 3] = x; to[p * 3 + 1] = y; to[p * 3 + 2] = z; }
}
function updateRing({ mesh, anchor, skin, drift }: Ring, out: Outcome) {
  const g = mesh.geometry, disp = g.getAttribute('aDisp') as THREE.BufferAttribute, fa = g.getAttribute('aFxA') as THREE.BufferAttribute, fb = g.getAttribute('aFxB') as THREE.BufferAttribute;
  const around = (get: (s: number) => number) => { let v = Float32Array.from({ length: SECTORS }, (_, s) => get(s)); for (let it = 0; it < 3; it++) v = v.map((x, s) => (v[(s + SECTORS - 1) % SECTORS] + 2 * x + v[(s + 1) % SECTORS]) / 4); return v; };
  const last = RINGS[RINGS.length - 1];
  if (drift) follow(drift, out.disp, disp.array as Float32Array);
  else for (let c = 0; c < 3; c++) { const v = around((s) => out.disp[anchor[s] * 3 + c]); RINGS.forEach((d, r) => { const f = 1 - smooth(6, last, d), exact = d > 0 ? 0 : 1; for (let s = 0; s < SECTORS; s++) disp.array[(r * SECTORS + s) * 3 + c] = (exact ? out.disp[anchor[s] * 3 + c] : v[s]) * f; }); }
  for (let c = 0; c < 8; c++) { const v = around((s) => out.fx[anchor[s] * 8 + c]), t = c < 4 ? fa : fb; for (let j = 0; j < skin.length; j++) t.array[j * 4 + (c & 3)] = v[j % SECTORS]; }
  disp.needsUpdate = fa.needsUpdate = fb.needsUpdate = true;
}

/** Median atlas resolution in px/mm, so the same physical filter bank applies in atlas space. */
function atlasScale(face: Face, res: number) {
  const p = face.position, q = T.uv, s: number[] = [];
  for (let i = 0; i < T.tris.length; i += 3 * 7) { const a = T.tris[i], b = T.tris[i + 1], mm = Math.hypot(p[a * 3] - p[b * 3], p[a * 3 + 1] - p[b * 3 + 1], p[a * 3 + 2] - p[b * 3 + 2]); if (mm > 0.2) s.push((Math.hypot(q[a * 2] - q[b * 2], q[a * 2 + 1] - q[b * 2 + 1]) * res) / mm); }
  return s.sort((x, y) => x - y)[s.length >> 1];
}
