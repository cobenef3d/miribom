import { isProfile, pixelsPerMm, PROFILE } from '../core/reconstruct';
import { toCanvas, type Capture } from '../engine';
import { detectImage, type Detection } from './detector';

export type Slot = 'front' | 'left' | 'right';
export interface Issue { block: boolean; text: string }
export interface Shot3 extends Capture { slot: Slot; ppm: number; sharp: number; issues: Issue[] }
export class CaptureError extends Error {}

/** The subject turning to their own left moves the nose to the right of an unmirrored photo (positive yaw). */
export const slotOf = (yaw: number): Slot | null => (Math.abs(yaw) <= 13 ? 'front' : yaw >= 18 ? 'left' : yaw <= -18 ? 'right' : null);
export const TARGET: Record<Slot, number> = { front: 0, left: 35, right: -35 };

const box = (d: Detection) => { const l = d.shot.lm; let x0 = 1e9, x1 = -1e9, y0 = 1e9, y1 = -1e9; for (let i = 0; i < 468; i++) { x0 = Math.min(x0, l[i * 3]); x1 = Math.max(x1, l[i * 3]); y0 = Math.min(y0, l[i * 3 + 1]); y1 = Math.max(y1, l[i * 3 + 1]); } return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 }; };

const probe = document.createElement('canvas'); probe.width = probe.height = 192;
/** Focus and exposure of the face area. `sharp` is Laplacian energy relative to contrast: < 0.1 when blurred, > 0.2 when crisp. */
export function inspect(src: CanvasImageSource, d: Detection) {
  const b = box(d), g = probe.getContext('2d', { willReadFrequently: true })!, n = 192; g.drawImage(src, b.x + b.w * 0.1, b.y + b.h * 0.12, b.w * 0.8, b.h * 0.76, 0, 0, n, n);
  const px = g.getImageData(0, 0, n, n).data, y = new Float32Array(n * n); let m = 0;
  for (let i = 0; i < y.length; i++) m += y[i] = 0.3 * px[i * 4] + 0.59 * px[i * 4 + 1] + 0.11 * px[i * 4 + 2]; m /= y.length;
  let lap = 0, v = 0, left = 0, right = 0;
  for (let r = 1; r < n - 1; r++) for (let c = 1; c < n - 1; c++) { const i = r * n + c, q = y[i] - m; lap += (4 * y[i] - y[i - 1] - y[i + 1] - y[i - n] - y[i + n]) ** 2; v += q * q; if (c < n / 2) left += y[i]; else right += y[i]; }
  return { sharp: Math.sqrt(lap / (v + 1e3)), light: m, balance: Math.min(left, right) / Math.max(left, right, 1) };
}

function judge(d: Detection, q: ReturnType<typeof inspect>, ppm: number, slot: Slot): Issue[] {
  const out: Issue[] = [], add = (bad: boolean, text: string, block = false) => { if (bad) out.push({ block, text }); }, side = isProfile(d.shot);
  add(side, '완전한 옆모습(약 90°)으로 보고 윤곽선을 그대로 잽니다. 비스듬히 찍은 사진이라면 35° 사진으로 바꿔 주세요.');
  add(ppm < 1.6, '얼굴이 너무 작게 찍혔습니다. 더 가까이에서 찍은 사진이 필요합니다.', true);
  add(ppm >= 1.6 && ppm < 3.5, '해상도가 낮아 모공·잔주름 변화는 실제보다 흐리게 보입니다.');
  add(q.sharp < 0.1, '초점이 흐립니다. 피부 분석 정확도가 떨어집니다.');
  add(q.light < 55, '사진이 어둡습니다. 밝은 곳에서 다시 찍으면 피부 분석이 정확해집니다.');
  add(q.light > 225, '사진이 너무 밝아 피부 정보가 사라졌습니다.');
  add(slot === 'front' && q.balance < 0.62, '한쪽에만 빛이 들어 색소·홍조 비교가 부정확할 수 있습니다.');
  if (side) return out; // expression and tilt cannot be judged from the side
  add(d.blink > 0.55, '눈을 감았거나 가늘게 뜬 상태입니다. 눈 수술 결과가 부정확합니다.');
  add(d.smile > 0.55 || d.mouth > 0.3, '표정이 있습니다. 팔자·입가 주름이 실제보다 깊게 보입니다.');
  add(Math.abs(d.pitch) > 22, '고개가 위나 아래로 기울었습니다.');
  add(d.faces > 1, '여러 얼굴 중 가장 큰 얼굴을 사용했습니다.');
  return out;
}

/** Crops around the face so that the GPU texture budget is spent on skin, then re-detects at full accuracy. */
export async function refine(src: CanvasImageSource, w: number, h: number, max: number): Promise<Shot3 | null> {
  const small = toCanvas(src, w, h, 1280), a = await detectImage(small);
  if (!a) return null;
  const k = w / small.width, b = box(a), cx = (b.x + b.w / 2) * k, cy = (b.y + b.h * 0.47) * k, half = Math.max(b.w, b.h) * k * 1.12;
  const x0 = Math.max(0, cx - half), y0 = Math.max(0, cy - half), x1 = Math.min(w, cx + half), y1 = Math.min(h, cy + half);
  let image = small, found = a;
  if (k > 1 || (x1 - x0) * (y1 - y0) < 0.7 * w * h) {
    const s = Math.min(1, max / Math.max(x1 - x0, y1 - y0)), c = document.createElement('canvas'); c.width = Math.round((x1 - x0) * s); c.height = Math.round((y1 - y0) * s);
    const g = c.getContext('2d')!; g.imageSmoothingQuality = 'high'; g.drawImage(src, x0, y0, x1 - x0, y1 - y0, 0, 0, c.width, c.height);
    const f = await detectImage(c); if (f) { image = c; found = f; }
  }
  const slot = slotOf(found.yaw), q = inspect(image, found), ppm = pixelsPerMm(found.shot);
  found.faces = a.faces;
  if (!slot) throw new CaptureError('정면도 사선도 아닌 각도입니다. 정면을 보거나 35° 정도 더 돌린 사진을 사용해 주세요.');
  return { image, found, slot, ppm, sharp: q.sharp, issues: judge(found, q, ppm, slot) };
}

/** Photos and videos, in any order. Returns the best shot for every direction found. */
export async function fromFiles(files: File[], max: number, onProgress: (ratio: number, label: string) => void): Promise<Partial<Record<Slot, Shot3>>> {
  const out: Partial<Record<Slot, Shot3>> = {}; let last: Error | undefined;
  const keep = (s: Shot3 | null, name: string) => {
    if (!s) { last = new CaptureError(`${name}에서 얼굴을 찾지 못했습니다. 얼굴 전체가 보이는 사진을 사용해 주세요.`); return; }
    const old = out[s.slot]; if (!old || score(s) > score(old)) out[s.slot] = s;
  };
  for (const [i, f] of files.entries()) {
    const step = (r: number) => onProgress((i + r) / files.length, f.type.startsWith('video/') ? '영상에서 좋은 장면을 고르는 중' : '얼굴을 찾는 중'); step(0);
    try {
      if (f.type.startsWith('video/') || /\.(mp4|mov|webm|m4v)$/i.test(f.name)) for (const s of await fromVideo(f, max, step)) keep(s, '영상');
      else {
        const b = await createImageBitmap(f, { imageOrientation: 'from-image' }).catch(() => { throw new CaptureError('이 사진 형식은 브라우저에서 열 수 없습니다. HEIC 사진은 JPG로 바꿔서 올려 주세요.'); });
        try { keep(await refine(b, b.width, b.height, max), '사진'); } finally { b.close(); }
      }
    } catch (e) { last = e as Error; }
  }
  if (!Object.keys(out).length) throw last ?? new CaptureError('사용할 수 있는 사진이 없습니다.');
  return out;
}

export const score = (s: Shot3) => Math.min(s.sharp, 0.5) * 3 - Math.abs(s.found.yaw - TARGET[s.slot]) / 30 - s.found.blink - s.found.smile * 0.6 - s.found.mouth - Math.abs(s.found.pitch) / 60 + Math.min(s.ppm, 6) / 6;

async function fromVideo(file: File, max: number, onProgress: (r: number) => void): Promise<(Shot3 | null)[]> {
  const v = document.createElement('video'), url = URL.createObjectURL(file); v.muted = true; v.playsInline = true; v.preload = 'auto';
  const wait = (ev: string, ms = 8000) => new Promise<void>((ok, no) => { const t = setTimeout(() => done(new CaptureError('영상을 읽는 데 실패했습니다. MP4 형식인지 확인해 주세요.')), ms), done = (e?: Error) => { clearTimeout(t); v.removeEventListener(ev, good); v.removeEventListener('error', bad); e ? no(e) : ok(); }, good = () => done(), bad = () => done(new CaptureError('이 영상 형식은 브라우저에서 재생할 수 없습니다. MP4로 바꿔서 올려 주세요.')); v.addEventListener(ev, good, { once: true }); v.addEventListener('error', bad, { once: true }); });
  try {
    const meta = wait('loadeddata', 15000); v.src = url; v.load(); await meta;
    let len = v.duration;
    if (!Number.isFinite(len)) { const s = wait('seeked'); v.currentTime = 1e7; await s; len = v.currentTime; } // MediaRecorder files carry no duration
    if (!(len > 0)) throw new CaptureError('영상 길이를 확인할 수 없습니다.');
    const seek = async (t: number) => { if (Math.abs(v.currentTime - t) < 1e-3) return; const s = wait('seeked'); v.currentTime = t; await s; };
    const w = v.videoWidth, h = v.videoHeight, n = Math.max(6, Math.min(48, Math.round(Math.min(len, 20) * 5))), best = new Map<Slot, { t: number; s: number }>(); let any = false;
    for (let i = 0; i < n; i++) {
      await seek(((i + 0.5) / n) * len); onProgress((i / n) * 0.85);
      const c = toCanvas(v, w, h, 720), d = await detectImage(c), slot = d && Math.abs(d.yaw) < PROFILE ? slotOf(d.yaw) : null; // in a turning video nobody knows which frame is the exact side view
       any ||= !!d; if (!d || !slot) continue;
      const q = inspect(c, d), s = score({ found: d, image: c, slot, sharp: q.sharp, ppm: pixelsPerMm(d.shot), issues: [] }), b = best.get(slot);
      if (!b || s > b.s) best.set(slot, { t: v.currentTime, s });
    }
    if (!best.size) throw new CaptureError(any ? '영상에 정면이나 사선 얼굴이 없습니다. 정면에서 시작해 좌우로 천천히 돌려 주세요.' : '영상에서 얼굴을 찾지 못했습니다.');
    const out: (Shot3 | null)[] = []; for (const [, b] of best) { await seek(b.t); out.push(await refine(v, w, h, max).catch(() => null)); }
    return out.filter(Boolean);
  } finally { v.removeAttribute('src'); v.load(); URL.revokeObjectURL(url); }
}

export interface Guide { ok: boolean; text: string; tone: 'info' | 'move' | 'good' }
/** Live coaching for one camera frame. `area` is the visible part of it, in pixels. */
export function guide(d: Detection | null, slot: Slot, area: { x: number; y: number; w: number; h: number }, light: number): Guide {
  const move = (text: string): Guide => ({ ok: false, text, tone: 'move' });
  if (!d) return { ok: false, text: '얼굴을 화면 안에 맞춰 주세요', tone: 'info' };
  if (d.faces > 1) return move('한 사람만 화면에 나오게 해 주세요');
  const b = box(d), size = b.h / Math.min(area.h, area.w * 1.35), cx = (b.x + b.w / 2 - area.x) / area.w, cy = (b.y + b.h / 2 - area.y) / area.h;
  if (size < 0.42) return move('조금 더 가까이 와 주세요');
  if (size > 0.72) return move('조금 더 멀리 떨어져 주세요'); // closer than about 35 cm the nose is enlarged by perspective
  if (cx < 0.3 || cx > 0.7 || cy < 0.28 || cy > 0.74) return move('얼굴을 가운데로 맞춰 주세요');
  if (light < 50) return move('너무 어둡습니다. 밝은 쪽을 봐 주세요');
  if (Math.abs(d.pitch) > 19) return move(d.pitch > 0 ? '턱을 살짝 들어 주세요' : '턱을 살짝 당겨 주세요');
  if (Math.abs(d.roll) > 9) return move('고개를 똑바로 세워 주세요');
  if (slot === 'front') { if (Math.abs(d.yaw) > 7) return move(`고개를 ${d.yaw > 0 ? '오른쪽' : '왼쪽'}으로 조금만 돌려 주세요`); }
  else {
    const y = slot === 'left' ? d.yaw : -d.yaw, side = slot === 'left' ? '왼쪽' : '오른쪽';
    if (y < 25) return move(`고개를 ${side}으로 ${y < 8 ? '' : '조금 더 '}돌려 주세요`); if (y > 46) return move('조금만 덜 돌려 주세요');
  }
  if (d.blink > 0.5 && slot === 'front') return move('눈을 편하게 떠 주세요');
  if (d.smile > 0.5 || d.mouth > 0.2) return move('입을 다물고 표정을 풀어 주세요');
  return { ok: true, text: '좋습니다. 그대로 멈춰 주세요', tone: 'good' };
}
