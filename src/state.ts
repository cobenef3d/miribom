import { batch, computed, signal } from '@preact/signals';
import { METRICS } from './core/measure';
import { PARAMS, PROCEDURES, sanitize, type Focus, type Plan } from './core/procedures';
import { skinIndex, type SkinIndex } from './core/skinindex';
import { buildSubject, mount, type Subject } from './engine';
import { Stage, type Frame, type Lens } from './render/stage';
import { CaptureError, fromFiles, score, type Shot3, type Slot } from './vision/capture';
import { loadDetector } from './vision/detector';

export type Phase = 'start' | 'camera' | 'review' | 'studio';
export const SLOTS: Slot[] = ['front', 'left', 'right'], SLOT_NAME: Record<Slot, string> = { front: '정면', left: '왼쪽 35°', right: '오른쪽 35°' };
export const phase = signal<Phase>('start');
export const shots = signal<Partial<Record<Slot, Shot3>>>({});
export const pd = signal<number | null>(null);
export const task = signal<{ label: string; ratio: number } | null>(null);
export const toast = signal<{ text: string; bad?: boolean } | null>(null);
/** On claude.ai, allowing the camera reloads the page: this note tells the fresh page what the person was about to do. */
export const cameraAsked = {
  mark(on: boolean) { try { on ? sessionStorage.setItem('camera', String(Date.now())) : sessionStorage.removeItem('camera'); } catch { /* storage can be blocked */ } },
  resume() { try { const t = Number(sessionStorage.getItem('camera')); cameraAsked.mark(false); if (Date.now() - t < 60000) say('카메라를 허용했다면 ‘카메라로 촬영’을 한 번 더 눌러 주세요.', false, 7000); } catch { /* storage can be blocked */ } },
};
export const demo = signal(false); // working with a bundled synthetic face

let toastTimer = 0;
export function say(text: string, bad = false, ms = bad ? 7000 : 2600) { clearTimeout(toastTimer); toast.value = { text, bad }; toastTimer = window.setTimeout(() => (toast.value = null), ms); }
const paint = () => new Promise<void>((r) => requestAnimationFrame(() => setTimeout(r)));

// ---------------------------------------------------------------------------------------------- engine
export const canvas = document.createElement('canvas');
let stage: Stage | undefined, subject: Subject | undefined;
export const getStage = () => (stage ??= new Stage(canvas, () => { if (subject) { mount(stage!, subject); stage!.update(plan.value); } }));
export const getSubject = () => subject;

async function guard<T>(label: string, run: () => Promise<T>): Promise<T | undefined> {
  if (task.value) return;
  task.value = { label, ratio: 0 };
  try { await paint(); return await run(); } catch (e) {
    if (!(e instanceof CaptureError)) console.error(e);
    say(e instanceof CaptureError ? e.message : /float render|WebGL/i.test(String(e)) ? '이 브라우저에서는 3D 그래픽(WebGL2)을 쓸 수 없습니다. 최신 Chrome·Safari·Edge에서 열어 주세요.' : /fetch|network|\b[45]\d\d\b/i.test(String(e)) ? '분석 모델을 내려받지 못했습니다. 인터넷 연결을 확인하고 다시 시도해 주세요.' : '처리하지 못했습니다. 다른 사진으로 다시 시도해 주세요.', true);
  } finally { task.value = null; }
}
const progress = (label: string, from: number, to: number) => (r: number) => { task.value = { label, ratio: from + (to - from) * r }; };

export const warmUp = () => loadDetector(progress('얼굴 인식 모델을 준비하는 중', 0, 1)).finally(() => (task.value = null));
/** Runs detection on photos or videos and merges the best shot of every direction. */
export const addFiles = (files: File[]) => guard('얼굴 인식 모델을 준비하는 중', async () => {
  if (!files.length) return;
  await loadDetector(progress('얼굴 인식 모델을 준비하는 중', 0, 0.45));
  const found = await fromFiles(files, getStage().maxPhoto, (r, label) => { task.value = { label, ratio: 0.45 + r * 0.55 }; });
  const base = demo.value ? {} : shots.value;
  batch(() => { shots.value = { ...base, ...found }; demo.value = false; phase.value = 'review'; });
  if (!shots.value.front) say('정면 사진이 한 장 더 필요합니다.');
});
export function keepShot(s: Shot3) { const old = shots.value[s.slot]; if (!old || demo.value || score(s) >= score(old) - 5) shots.value = { ...(demo.value ? {} : shots.value), [s.slot]: s }; demo.value = false; }
export function dropShot(slot: Slot) { const q = { ...shots.value }; delete q[slot]; shots.value = q; }

export const openDemo = (name: string) => guard('예시 얼굴을 여는 중', async () => {
  await loadDetector(progress('얼굴 인식 모델을 준비하는 중', 0, 0.6));
  const files = await Promise.all(['', '-left', '-right'].map(async (v) => { const r = await fetch(new URL(`samples/${name}${v}.jpg`, document.baseURI)); if (!r.ok) throw new Error(`sample ${r.status}`); return new File([await r.blob()], 'sample.jpg', { type: 'image/jpeg' }); }));
  shots.value = await fromFiles(files, getStage().maxPhoto, (r) => { task.value = { label: '예시 얼굴을 여는 중', ratio: 0.6 + r * 0.05 }; });
  demo.value = true; await build();
});
export const openStudio = () => guard('3D 얼굴을 만드는 중', build);

async function build() {
  const list = SLOTS.map((s) => shots.value[s]).filter((s): s is Shot3 => !!s);
  if (!shots.value.front) throw new CaptureError('정면 사진이 필요합니다.');
  task.value = { label: '3D 얼굴을 만드는 중', ratio: 0.65 }; await paint();
  subject = await buildSubject(list, pd.value ?? undefined);
  task.value = { label: '피부를 분석하는 중', ratio: 0.85 }; await paint();
  const s = getStage(); mount(s, subject); skinBase = undefined;
  batch(() => { plan.value = {}; undoStack.value = []; redoStack.value = []; view.value = 'photo'; photo.value = 'front'; aim = PROCEDURES.find((x) => x.id === current.value)!.focus; lens.value = 'real'; split.value = null; metric.value = null; yaw.value = 0; phase.value = 'studio'; });
  shown = {}; measure(); s.fitView(true);
}

// ---------------------------------------------------------------------------------------------- plan
export const plan = signal<Plan>({});
const undoStack = signal<Plan[]>([]), redoStack = signal<Plan[]>([]);
export const canUndo = computed(() => undoStack.value.length > 0), canRedo = computed(() => redoStack.value.length > 0);
let pending: Plan | null = null;

/** Live edit (every slider event). `commit` closes the gesture and makes it one undo step. */
export function edit(patch: Plan, animate = false) { pending ??= plan.value; 
  const next = { ...plan.value, ...patch }; for (const k in patch) { const need = PARAMS[k].needs; if (need && patch[k] && !next[need]) next[need] = PARAMS[need].usual[0]; }
  plan.value = sanitize(next); (animate ? glide : show)(plan.value); follow(patch); }
export function commit() {
  const idle = Object.keys(plan.value).filter((k) => PARAMS[k].needs && !plan.value[PARAMS[k].needs!]); if (idle.length) plan.value = Object.fromEntries(Object.entries(plan.value).filter(([k]) => !idle.includes(k)));
  if (pending && JSON.stringify(pending) !== JSON.stringify(plan.value)) { undoStack.value = [...undoStack.value.slice(-99), pending]; redoStack.value = []; } pending = null; }
export function undo() { commit(); const p = undoStack.value.at(-1); if (!p) return; redoStack.value = [...redoStack.value, plan.value]; undoStack.value = undoStack.value.slice(0, -1); glide(plan.value = p); }
export function redo() { const p = redoStack.value.at(-1); if (!p) return; undoStack.value = [...undoStack.value, plan.value]; redoStack.value = redoStack.value.slice(0, -1); glide(plan.value = p); }
export function clear(id: string) { edit(Object.fromEntries(PROCEDURES.find((x) => x.id === id)!.params.map((x) => [x.id, 0])), true); commit(); }
export function clearAll() { pending = plan.value; glide(plan.value = {}); commit(); follow({}); }
export const countOf = (id: string, p = plan.value) => PROCEDURES.find((q) => q.id === id)!.params.filter((x) => p[x.id]).length;

let shown: Plan = {}, gliding = 0, dirty = false;
/** Coalesces slider events to one GPU update per frame. */
function show(p: Plan) { cancelAnimationFrame(gliding); shown = p; if (dirty) return; dirty = true; requestAnimationFrame(() => { dirty = false; stage?.update(shown); measure(); }); }
function glide(to: Plan) {
  cancelAnimationFrame(gliding); const from = shown, keys = [...new Set([...Object.keys(from), ...Object.keys(to)])], t0 = performance.now(), ms = calm() ? 0 : 260;
  const step = () => { const t = ms ? Math.min(1, (performance.now() - t0) / ms) : 1, e = 1 - (1 - t) ** 3; shown = t < 1 ? Object.fromEntries(keys.map((k) => [k, (from[k] ?? 0) + ((to[k] ?? 0) - (from[k] ?? 0)) * e])) : to; stage?.update(shown); if (t < 1) gliding = requestAnimationFrame(step); else measure(); };
  step();
}
export const calm = () => matchMedia('(prefers-reduced-motion: reduce)').matches;

// ---------------------------------------------------------------------------------------------- view
export const view = signal<'photo' | 'bust'>('photo'), photo = signal<Slot>('front'), lens = signal<Lens>('real'), split = signal<number | null>(null), peek = signal(false), yaw = signal(0);
export const current = signal('eye'), tab = signal<'surgery' | 'skin' | 'numbers'>('surgery'), metric = signal<string | null>(null), frameTick = signal(0);
export const slotsLoaded = computed(() => SLOTS.filter((s) => shots.value[s]));
const FOCUS: Record<Focus, Frame> = { face: { at: [0, -36, 0], half: 118 }, eyes: { at: [0, 2, 0], half: 60 }, nose: { at: [0, -26, 0], half: 58 }, jaw: { at: [0, -68, 0], half: 84 }, cheek: { at: [0, -30, 0], half: 74 }, forehead: { at: [0, 18, 0], half: 72 } };

export function syncView() { // pushes view signals to the renderer
  const s = stage; if (!s || !subject) return;
  const next = view.value === 'bust' ? 'bust' : Math.max(0, slotsLoaded.value.indexOf(photo.value));
  const changed = s.view !== next; s.still = calm(); s.view = next; s.lens = lens.value; s.split = split.value; s.amountGoal = peek.value ? 0 : 1; if (changed) refocus(true); s.invalidate();
}
export function refocus(instant = false) {
  const s = stage; if (!s || !subject) return;
  if (aim === 'face' || tab.value === 'numbers') { s.fitView(instant); return; }
  const f = FOCUS[aim]; s.frame(view.value === 'bust' ? { at: [0, f.at[1], -45], half: Math.max(f.half * 1.25, 80) } : f, instant);
}
export function look(deg: number) { batch(() => { view.value = 'bust'; yaw.value = deg; }); syncView(); stage?.turn(deg); }
let aim: Focus = 'eyes';
/** Keeps the edited region in sight, but leaves the user's own zoom alone while they stay in one region. */
function follow(patch: Plan) {
  const own = PROCEDURES.find((x) => x.id === current.value)!.focus, all = new Set(Object.keys(patch).filter((k) => patch[k] || Object.keys(patch).length === 1).map((k) => PARAMS[k].focus ?? own)), next = all.size > 1 ? 'face' : ([...all][0] ?? own);
  if (next !== aim) { aim = next; refocus(); }
}
export function choose(id: string) { current.value = id; const q = PROCEDURES.find((x) => x.id === id)!; tab.value = q.group; aim = q.focus; metric.value = null; refocus(); }

// ---------------------------------------------------------------------------------------------- numbers
export interface Reading { id: string; before: number; after: number }
export const readings = signal<Reading[]>([]), skinReadings = signal<{ before: SkinIndex; after: SkinIndex } | null>(null);
let skinBase: SkinIndex | undefined, skinTimer = 0;
function measure() {
  if (!subject) return; const a = subject.face.points, b = subject.model.landmarksAfter();
  readings.value = METRICS.map((m) => ({ id: m.id, before: m.get(a), after: m.get(b) }));
  clearTimeout(skinTimer); if (tab.value === 'numbers') skinTimer = window.setTimeout(measureSkin, 260);
}
export function measureSkin() {
  if (!stage || !subject) return; const { position, area } = subject.face;
  skinBase ??= skinIndex(stage.sample(0), position, area); skinReadings.value = { before: skinBase, after: skinIndex(stage.sample(1), position, area, skinBase.base) };
}
export const describe = (p: Plan) => PROCEDURES.map((q) => ({ name: q.name, items: q.params.filter((x) => p[x.id]).map((x) => `${x.label} ${p[x.id] > 0 && x.min < 0 ? '+' : ''}${p[x.id]}${x.unit === '°' ? '' : ' '}${x.unit}`) })).filter((q) => q.items.length);
