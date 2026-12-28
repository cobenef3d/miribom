import { METRICS, moved, show } from './core/measure';
import { describe, frames, getStage, plan, readings, say } from './state';

const FONT = "'Pretendard Variable', Pretendard, system-ui, sans-serif", INK = '#191320', MUTED = '#5f5968', MARK = '#4c2a94';

/** Before/after sheet as one PNG: the person's own photos from the front and from both sides, plan and measurements. */
export function drawReport(): HTMLCanvasElement {
  const s = getStage(), W = 1600, M = 64, G = 24, half = (W - 2 * M - G) / 2, ph = Math.round(half * 0.92), small = (W - 2 * M - 3 * G) / 4, sh = Math.round(small * 1.08);
  const c = document.createElement('canvas'), g = c.getContext('2d')!, font = (size: number, weight = 400) => { g.font = `${weight} ${size}px ${FONT}`; };
  const wrap = (parts: string[], width: number) => { const out = ['']; for (const [i, p] of parts.entries()) { const t = p + (i < parts.length - 1 ? ', ' : ''); if (g.measureText(out.at(-1)! + t.trimEnd()).width > width && out.at(-1)) out.push(''); out[out.length - 1] += t; } return out; };
  font(18); const items = describe(plan.value).map((q) => ({ name: q.name, lines: wrap(q.items, half - 10) })), rows = readings.value.map((r) => ({ ...r, m: METRICS.find((x) => x.id === r.id)! })).filter((r) => moved(r.m, r.before, r.after));
  const body = 80 + Math.max(items.reduce((s, q) => s + 40 + q.lines.length * 28, 0) || 60, rows.length * 38 + 10);
  const l = frames.value, turned = [l[0], l[l.length - 1]].filter((f, i, a) => Math.abs(f.angle) >= 20 && (!i || f !== a[0])), H = 150 + ph + 60 + G + (turned.length ? sh + 56 : -G) + body + 110;
  c.width = W; c.height = H; g.fillStyle = '#fff'; g.fillRect(0, 0, W, H);
  const text = (t: string, x: number, y: number, size: number, weight = 400, color = INK, align: CanvasTextAlign = 'left') => { font(size, weight); g.fillStyle = color; g.textAlign = align; g.fillText(t, x, y); };
  const day = new Date(), date = `${day.getFullYear()}. ${day.getMonth() + 1}. ${day.getDate()}.`;
  text('시뮬레이션 결과', M, 96, 44, 700); text('미리봄', W - M, 74, 24, 700, MARK, 'right'); text(date, W - M, 108, 20, 400, MUTED, 'right');

  let y = 150; const caption = (t: string, x: number, yy: number) => text(t, x, yy, 20, 500, MUTED);
  [0, 1].forEach((a) => { const x = M + a * (half + G); g.drawImage(s.snapshot(Math.round(half), ph, a, 0), x, y); caption(a ? '정면 – 시뮬레이션' : '정면 – 현재', x, y + ph + 34); });
  y += ph + 60 + G / 2;
  turned.flatMap((f) => [0, 1].map((a) => ({ f, a }))).forEach(({ f, a }, i) => { const x = M + i * (small + G), side = f.angle > 0 ? '왼쪽' : '오른쪽'; g.drawImage(s.snapshot(Math.round(small), sh, a, f.k, 122), x, y); caption(`${side} ${Math.abs(f.angle) === 90 ? '옆모습' : `${Math.abs(f.angle)}°`} – ${a ? '시뮬레이션' : '현재'}`, x, y + sh + 32); });
  y += (turned.length ? sh + 56 : -G) + 44;

  text('적용한 항목', M, y, 24, 700); text('측정값 변화', M + half + G, y, 24, 700);
  if (!items.length) text('적용한 항목이 없습니다.', M, y + 44, 20, 400, MUTED);
  let yy = y + 44; for (const q of items) { text(q.name, M, yy, 20, 600); q.lines.forEach((t, i) => text(t, M, yy + 28 + i * 28, 18, 400, MUTED)); yy += 40 + q.lines.length * 28; }
  rows.forEach(({ m, before, after }, i) => { const at = y + 44 + i * 38; text(m.label, M + half + G, at, 20); text(`${show(before, m.digits)} → ${show(after, m.digits)}${m.unit === '°' ? '°' : m.unit && ` ${m.unit}`}`, W - M, at, 20, 600, INK, 'right'); });
  if (!rows.length) text('얼굴 형태 변화는 없습니다.', M + half + G, y + 44, 20, 400, MUTED);

  text(`상담용 예측 이미지이며 수술 결과를 보장하지 않습니다. 회복 과정, 피부 두께, 흉터 체질에 따라 결과가 달라집니다. 반드시 전문의와 상의하세요.`, M, H - 84, 18, 400, MUTED);
  text('본인 사진 위에 계산한 예측이며 mm는 피부 표면의 이동량입니다. 사진 축척 오차 약 ±5%.', M, H - 54, 18, 400, MUTED);
  return c;
}

interface Downloads { save(o: { filename: string; data: Blob }): Promise<unknown> }
declare global { interface Window { claude?: { use?(name: string): Promise<unknown> } } }

/** claude.ai hands out its save function only after a few seconds, so it is asked for when the sheet opens, not when the button is pressed. */
let saver: Promise<Downloads | null> | undefined;
export const prepareSave = () => (saver ??= window.claude?.use?.('downloads').then((d) => { if (!d) saver = undefined; return d as Downloads | null; }, () => { saver = undefined; return null; }));

export async function saveReport(c: HTMLCanvasElement) {
  const blob = await new Promise<Blob | null>((r) => c.toBlob(r, 'image/png')); if (!blob) { say('이미지를 만들지 못했습니다. 다시 시도해 주세요.', true); return; }
  const d = new Date(), filename = `miribom-${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}.png`;
  const inClaude = prepareSave();
  if (inClaude) {
    const api = await Promise.race([inClaude, new Promise<null>((r) => setTimeout(() => r(null), 20000))]);
    if (!api) { say('여기서는 파일 저장을 쓸 수 없습니다. 이미지를 길게 누르거나 오른쪽 클릭해 저장하세요.', true); return; }
    try { await api.save({ filename, data: blob }); say('저장했습니다.'); } catch { say('저장하지 않았습니다.'); }
    return;
  }
  const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = filename; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 4000); say('저장했습니다.');
}
