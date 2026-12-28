import { useSignal, useSignalEffect } from '@preact/signals';
import { useEffect, useRef } from 'preact/hooks';
import { METRICS, moved, show as num, type Metric } from '../core/measure';
import { PROCEDURES, type Param, type Procedure } from '../core/procedures';
import type { Lens } from '../render/stage';
import { drawReport, saveReport, prepareSave } from '../report';
import * as S from '../state';
import { Icon, IconButton, Segment } from './bits';

const LENSES: { v: Lens; name: string }[] = [{ v: 'real', name: '실제' }, { v: 'change', name: '변화량' }, { v: 'melanin', name: '색소' }, { v: 'blood', name: '홍조' }];

// ------------------------------------------------------------------------------------------ canvas
function Viewport() {
  const host = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = host.current!, s = S.getStage(), c = S.canvas; el.prepend(c);
    const fit = () => {
      const r = el.getBoundingClientRect(), edge = (q: string) => document.querySelector(q)?.getBoundingClientRect(), wide = innerWidth >= 960, l = edge('.rail'), a = edge(wide ? '.adjust' : '.panels'), beside = wide || (a && a.left > 1), t = edge('.top'), d = edge('.dock'); // the panel sits beside the picture on desktops and on phones held sideways
      s.insets = { left: wide && l ? l.right : 0, right: beside && a ? r.width - a.left : 0, top: t ? t.bottom : 0, bottom: d ? r.height - d.top : 0 };
      s.setBack(getComputedStyle(el.parentElement!).backgroundColor); s.resize(r.width, r.height); s.invalidate();
    };
    fit(); S.syncView(); S.refocus(true); s.onFrame = () => { if (S.metric.peek()) S.frameTick.value++; };
    const ro = new ResizeObserver(() => { fit(); S.refocus(true); }); ro.observe(el); const sheet = document.querySelector('.panels'); if (sheet) ro.observe(sheet);
    const mo = new MutationObserver(fit); mo.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] }); const mq = matchMedia('(prefers-color-scheme: dark)'); mq.addEventListener('change', fit);
    // one finger or mouse: sideways turns the head, up and down moves the picture · two fingers: pinch and move · wheel: zoom
    let way: 'turn' | 'move' | null = null, from = { x: 0, y: 0 };
    const at = new Map<number, { x: number; y: number }>(), mid = () => { const [a, b] = [...at.values()]; return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, d: Math.hypot(a.x - b.x, a.y - b.y) }; };
    const down = (e: PointerEvent) => { c.setPointerCapture(e.pointerId); at.set(e.pointerId, { x: e.clientX, y: e.clientY }); from = { x: e.clientX, y: e.clientY }; way = S.frames.peek().length < 2 || e.shiftKey || at.size > 1 ? 'move' : null; };
    const move = (e: PointerEvent) => {
      const p = at.get(e.pointerId); if (!p) return;
      if (at.size === 2) { const a = mid(); p.x = e.clientX; p.y = e.clientY; const b = mid(), r = c.getBoundingClientRect(); if (a.d > 0 && b.d > 0) s.zoom(a.d / b.d, b.x - r.left, b.y - r.top); s.drag(b.x - a.x, b.y - a.y); return; }
      const dx = e.clientX - from.x, dy = e.clientY - from.y; if (!way && Math.hypot(dx, dy) > 5) way = Math.abs(dx) > Math.abs(dy) ? 'turn' : 'move';
      if (way === 'move') s.drag(e.clientX - p.x, e.clientY - p.y); else if (way === 'turn') S.turnTo(S.angle.peek() + (e.clientX - p.x) * 0.3); p.x = e.clientX; p.y = e.clientY;
    };
    const up = (e: PointerEvent) => { at.delete(e.pointerId); if (way === 'turn') S.turnTo(S.frame.peek().angle); };
    const wheel = (e: WheelEvent) => { e.preventDefault(); const r = c.getBoundingClientRect(); s.zoom(Math.exp(Math.max(-60, Math.min(60, e.deltaY)) * (e.ctrlKey ? 0.012 : 0.0025)), e.clientX - r.left, e.clientY - r.top); };
    const key = (e: KeyboardEvent) => { const step = 24, k = e.key, many = S.frames.peek().length > 1; if (k === 'ArrowLeft') many ? S.step(-1) : s.drag(step, 0); else if (k === 'ArrowRight') many ? S.step(1) : s.drag(-step, 0); else if (k === 'ArrowUp') s.drag(0, step); else if (k === 'ArrowDown') s.drag(0, -step); else if (k === '+' || k === '=') s.zoom(0.85, r0().x, r0().y); else if (k === '-') s.zoom(1.18, r0().x, r0().y); else return; e.preventDefault(); }, r0 = () => ({ x: c.clientWidth / 2, y: c.clientHeight / 2 });
    const dbl = () => s.fitView(); c.tabIndex = 0; c.setAttribute('role', 'img'); c.setAttribute('aria-label', '시뮬레이션 화면. 좌우 화살표로 얼굴을 돌리고 더하기, 빼기로 확대합니다.');
    const on: [string, EventListener][] = [['pointerdown', down as EventListener], ['pointermove', move as EventListener], ['pointerup', up as EventListener], ['pointercancel', up as EventListener], ['dblclick', dbl], ['keydown', key as EventListener]];
    on.forEach(([n, f]) => c.addEventListener(n, f)); c.addEventListener('wheel', wheel, { passive: false });
    return () => { ro.disconnect(); mo.disconnect(); mq.removeEventListener('change', fit); on.forEach(([n, f]) => c.removeEventListener(n, f)); c.removeEventListener('wheel', wheel); c.remove(); s.onFrame = undefined; };
  }, []);
  useSignalEffect(() => { void [S.frame.value.k, S.lens.value, S.split.value, S.peek.value]; S.syncView(); });
  return <div class="viewport" ref={host}><Ruler /><Wipe /></div>;
}

/** Which way the head faces. Every mark is a photo that exists; the thumb rests on nothing else. */
function Turner() {
  const l = S.frames.value, r = S.reach.value, a = S.frame.value.angle; if (l.length < 2) return null;
  return <div class="turner glass"><span aria-hidden="true">{l.map((f) => <i key={f.k} class={f.angle ? '' : 'mid'} style={{ left: `${50 + (f.angle / r) * 50}%` }} />)}</span>
    <input type="range" min={-r} max={r} step={1} value={a} aria-label="얼굴 방향" aria-valuetext={a ? `${a > 0 ? '왼쪽' : '오른쪽'} ${Math.abs(a)}°` : '정면'} onInput={(e) => { S.turnTo(+e.currentTarget.value); e.currentTarget.value = String(S.frame.value.angle); }} onKeyDown={(e) => { const d = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0; if (d) { e.preventDefault(); S.step(d); } }} />
    <b aria-hidden="true">{!a ? '정면' : Math.abs(a) === 90 ? '옆모습' : `${Math.abs(a)}°`}</b></div>;
}

/** Draggable before/after divider. */
function Wipe() {
  const at = S.split.value; if (at === null) return null;
  const move = (e: PointerEvent) => { if (e.buttons) { const r = (e.currentTarget as HTMLElement).parentElement!.getBoundingClientRect(); S.split.value = Math.min(0.97, Math.max(0.03, (e.clientX - r.left) / r.width)); } };
  return <div class="wiper" style={{ left: `${at * 100}%` }} role="slider" tabIndex={0} aria-label="전후 비교 위치" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(at * 100)}
    onPointerDown={(e) => { e.currentTarget.setPointerCapture(e.pointerId); }} onPointerMove={move} onKeyDown={(e) => { const d = e.key === 'ArrowLeft' ? -0.02 : e.key === 'ArrowRight' ? 0.02 : 0; if (d) { S.split.value = Math.min(0.97, Math.max(0.03, at + d)); e.preventDefault(); } }}><span class="glass"><Icon n="split" /></span><b class="glass l">현재</b><b class="glass r">시뮬레이션</b></div>;
}

/** Caliper lines of the selected measurement, before (dashed) and after. */
function Ruler() {
  void S.frameTick.value; const m = METRICS.find((x) => x.id === S.metric.value), r = S.readings.value.find((x) => x.id === S.metric.value), s = S.getStage();
  if (!m?.line || !r || !S.getSubject()) return null;
  const pts = (after: boolean) => m.line!.map((i) => s.project(i, after)), a = pts(false), b = pts(true), [x, y] = b.reduce((p, q) => [p[0] + q[0] / b.length, p[1] + q[1] / b.length], [0, 0]);
  const path = (p: number[][]) => p.map((q, i) => `${i ? 'L' : 'M'}${q[0].toFixed(1)} ${q[1].toFixed(1)}`).join(''), text = `${num(r.after, m.digits)}${m.unit === '°' ? '°' : m.unit && ` ${m.unit}`}`;
  return <svg class="ruler" aria-hidden="true"><path class="old" d={path(a)} /><path class="halo" d={path(b)} /><path d={path(b)} />{b.map((q) => <circle cx={q[0]} cy={q[1]} r="3.5" />)}<g transform={`translate(${x},${y - 18})`}><rect x={-text.length * 4.6 - 9} y="-14" width={text.length * 9.2 + 18} height="26" rx="13" /><text text-anchor="middle" y="4">{text}</text></g></svg>;
}

// ------------------------------------------------------------------------------------------ controls
function Slider({ q }: { q: Param }) {
  const v = S.plan.value[q.id] ?? 0, span = q.max - q.min, pos = (x: number) => ((x - q.min) / span) * 100, zero = pos(Math.min(q.max, Math.max(q.min, 0))), digits = q.step < 1 ? 1 : 0, id = `p-${q.id}`;
  const set = (x: number, done = true) => { S.edit({ [q.id]: Math.min(q.max, Math.max(q.min, x)) }); if (done) S.commit(); };
  return <div class={`slider ${v ? 'on' : ''}`}>
    <label for={id}>{q.label}{q.note && <small>{q.note}</small>}</label>
    <div class="value"><button type="button" aria-label={`${q.label} 줄이기`} disabled={v <= q.min} onClick={() => set(v - q.step)}><Icon n="minus" s={16} /></button>
      <input id={`${id}-n`} type="text" inputMode="decimal" aria-label={`${q.label} 값 (${q.unit})`} value={num(v, digits)} onFocus={(e) => e.currentTarget.select()} onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur(); }} onChange={(e) => { const x = parseFloat(e.currentTarget.value.replace('−', '-').replace(',', '.')); if (Number.isFinite(x)) set(x); e.currentTarget.value = num(S.plan.value[q.id] ?? 0, digits); }} /><span>{q.unit}</span>
      <button type="button" aria-label={`${q.label} 늘리기`} disabled={v >= q.max} onClick={() => set(v + q.step)}><Icon n="plus" s={16} /></button></div>
    <div class="track" onDblClick={() => set(0)}><span><i class="usual" style={{ left: `${pos(q.usual[0])}%`, right: `${100 - pos(q.usual[1])}%` }} /><i class="fill" style={{ left: `${Math.min(zero, pos(v))}%`, right: `${100 - Math.max(zero, pos(v))}%` }} />{q.min < 0 && <i class="zero" style={{ left: `${zero}%` }} />}</span>
      <input id={id} type="range" min={q.min} max={q.max} step={q.step} value={v} aria-valuetext={`${num(v, digits)} ${q.unit}`} onInput={(e) => S.edit({ [q.id]: +e.currentTarget.value })} onChange={() => S.commit()} /></div>
    {q.ends && <p class="ends" aria-hidden="true"><span>{q.ends[0]}</span><span>{q.ends[1]}</span></p>}
  </div>;
}

function Adjust({ q }: { q: Procedure }) {
  const used = S.countOf(q.id), side = q.angle === 'side', best = side ? 90 : 40, turned = Math.abs(S.frame.value.angle), hint = q.angle && q.angle !== 'front' && turned < Math.min(best, S.reach.value) * 0.6 + (S.deep.value ? 0 : 1);
  return <>
    <header><div><h2>{q.name}</h2><p>{q.desc}</p></div><button type="button" class="mini" disabled={!used} onClick={() => S.clear(q.id)}><Icon n="reset" s={17} />초기화</button></header>
    {hint && <button type="button" class="hint" onClick={() => (S.deep.value ? S.turnAside(best) : (S.phase.value = 'camera'))}><Icon n="person" s={18} />{side ? '높이 변화는 옆에서 잘 보입니다' : '입체 변화는 비스듬히 잘 보입니다'}<b>{S.deep.value ? '돌려 보기' : '돌려 찍기'}</b></button>}
    <div class="sliders">{q.params.map((x) => <Slider key={x.id} q={x} />)}</div>
    <p class="foot"><i class="usual" />연한 띠는 흔히 계획하는 범위입니다. {q.id === 'graft' ? '주입량의 60%가 남는다고 보고 부피를 계산합니다.' : q.group === 'surgery' ? 'mm는 뼈가 아닌 피부 표면의 이동량입니다.' : '횟수가 늘수록 효과가 완만해지는 반응을 반영했습니다.'}</p>
  </>;
}

const SKIN = [{ k: 'texture', name: '모공·피부결 거칠기' }, { k: 'lines', name: '이마·눈가 주름' }, { k: 'pigment', name: '색소 침착' }, { k: 'redness', name: '홍조' }] as const;
function Numbers() {
  useEffect(() => { S.measureSkin(); return () => { S.metric.value = null; S.lens.value = 'real'; }; }, []);
  const pick = (m: Metric) => { if (!m.line) return; S.metric.value = S.metric.value === m.id ? null : m.id; if (S.metric.value) { if (m.view === 'side') S.turnAside(90); else S.turnTo(0); S.syncView(); S.getStage().fitView(); } };
  const skin = S.skinReadings.value;
  return <div class="numbers">
    <section><h2>분석 화면</h2><Segment label="분석 화면" value={S.lens.value} onPick={(v) => (S.lens.value = v)} items={LENSES} /></section>
    <section><h2>피부 지표 변화</h2>{skin ? <>{SKIN.map(({ k, name }) => { const d = (skin.after[k] / (skin.before[k] || 1) - 1) * 100, w = Math.min(100, Math.max(0, 100 + d)); return <div class="bar-row" key={k}><span>{name}</span><i><b style={{ width: `${w}%` }} /></i><em class={d < -0.5 ? 'good' : ''}>{Math.abs(d) < 0.5 ? '0%' : `${d > 0 ? '+' : '−'}${Math.abs(d).toFixed(0)}%`}</em></div>; })}
      <div class="bar-row plain"><span>평균 밝기 (L*)</span><em>{num(skin.before.light, 1)} → {num(skin.after.light, 1)}</em></div></> : <p class="muted">계산하는 중입니다.</p>}</section>
    {(['얼굴', '코', '눈'] as const).map((g) => <section key={g}><h2>{g}</h2>{METRICS.filter((m) => m.group === g).map((m) => { const r = S.readings.value.find((x) => x.id === m.id); if (!r) return null; const u = m.unit === '°' ? '°' : m.unit && ` ${m.unit}`;
      return <button key={m.id} type="button" class="metric" aria-pressed={S.metric.value === m.id} disabled={!m.line} onClick={() => pick(m)}><span>{m.label}{m.ref && <small>참고 {m.ref}{u}</small>}</span><em>{num(r.before, m.digits)}{moved(m, r.before, r.after) && <> → <b>{num(r.after, m.digits)}</b></>}{u}</em></button>; })}</section>)}
    <p class="foot">항목을 누르면 화면에 측정선이 나타납니다. 사진 축척 오차는 약 ±5%이며 PD를 입력하면 줄어듭니다. 피부 지표는 현재 사진 대비 비율로, 병원 장비 수치와 다릅니다.{!S.deep.value && ' E라인·비순각처럼 옆에서 재는 값은 고개를 돌려 찍은 장면이 있어야 나옵니다.'}</p>
  </div>;
}

function Panels() {
  const open = useSignal(true), q = PROCEDURES.find((x) => x.id === S.current.value)!, tab = S.tab.value, list = PROCEDURES.filter((x) => x.group === tab);
  const go = (t: 'surgery' | 'skin' | 'numbers') => { open.value = true; if (t === 'numbers') { S.tab.value = t; S.refocus(); } else if (q.group === t) { S.tab.value = t; S.metric.value = null; S.refocus(); } else S.choose(PROCEDURES.find((x) => x.group === t)!.id); };
  const scroll = useRef<HTMLDivElement>(null); useEffect(() => { scroll.current?.scrollTo(0, 0); }, [q.id, tab]);
  return <div class={`panels ${open.value ? '' : 'shut'}`}>
    <nav class="rail glass" aria-label="시술 선택">
      <button type="button" class="grip" aria-label={open.value ? '조정 패널 접기' : '조정 패널 펼치기'} aria-expanded={open.value} onClick={() => (open.value = !open.value)}><i /></button>
      <Segment label="분류" value={tab} onPick={go} items={[{ v: 'surgery', name: '수술' }, { v: 'skin', name: '피부' }, { v: 'numbers', name: '측정' }]} />
      {tab !== 'numbers' && <ul>{list.map((x) => { const n = S.countOf(x.id); return <li key={x.id}><button type="button" aria-pressed={x.id === q.id} onClick={() => S.choose(x.id)}><b>{x.name}</b><b class="short">{x.short}</b><small>{x.desc}</small>{n > 0 && <span class="count" aria-label={`${n}개 조정됨`}>{n}</span>}</button></li>; })}</ul>}
      {tab === 'numbers' && <p class="rail-note">현재 얼굴과 시뮬레이션의 차이를 수치와 색으로 확인합니다.</p>}
    </nav>
    <section class="adjust glass" ref={scroll} aria-label="조정">{tab === 'numbers' ? <Numbers /> : <Adjust key={q.id} q={q} />}</section>
  </div>;
}

function Dock() {
  const lens = S.lens.value, release = () => (S.peek.value = false);
  return <div class="dock">
    {lens !== 'real' && <p class={`legend glass ${lens}`}>{lens === 'change' ? <><span>−6 mm</span><i /><span>+6 mm</span></> : <><span>적음</span><i /><span>많음</span></>}</p>}
    <div class="dock-row">
      <div class="compare glass"><button type="button" aria-pressed={S.split.value !== null} onClick={() => { const i = S.getStage().insets, w = S.canvas.clientWidth || 1; S.split.value = S.split.value === null ? (i.left + w - i.right) / 2 / w : null; }}><Icon n="split" />나눠 보기</button>
        <button type="button" class="hold" aria-pressed={S.peek.value} onPointerDown={(e) => { e.currentTarget.setPointerCapture(e.pointerId); S.peek.value = true; }} onPointerUp={release} onPointerCancel={release} onKeyDown={(e) => { if (e.key === ' ' || e.key === 'Enter') { e.preventDefault(); S.peek.value = true; } }} onKeyUp={release} onBlur={release} onContextMenu={(e) => e.preventDefault()}><Icon n="eye" />누르면 현재</button></div>
    </div>
  </div>;
}

function Report({ close }: { close: () => void }) {
  const box = useRef<HTMLDivElement>(null), sheet = useRef<HTMLCanvasElement | null>(null), busy = useSignal(true), saving = useSignal(false);
  const save = async () => { if (!sheet.current) return; saving.value = true; try { await saveReport(sheet.current); } finally { saving.value = false; } };
  useEffect(() => { prepareSave(); const t = setTimeout(async () => { await document.fonts?.ready; const c = drawReport(); sheet.current = c; box.current?.replaceChildren(c); busy.value = false; }, 30), esc = (e: KeyboardEvent) => { if (e.key === 'Escape') close(); }; addEventListener('keydown', esc); return () => { clearTimeout(t); removeEventListener('keydown', esc); }; }, []);
  return <div class="modal" role="dialog" aria-modal="true" aria-label="결과 이미지" onClick={(e) => { if (e.target === e.currentTarget) close(); }}><div class="sheet"><header><h2>상담용 결과 이미지</h2><IconButton n="close" label="닫기" onClick={close} /></header><div class="paper" ref={box} aria-busy={busy.value}><p class="muted">이미지를 만드는 중입니다.</p></div><footer><button type="button" class="primary" disabled={busy.value || saving.value} onClick={() => void save()}><Icon n="save" />{saving.value ? '저장하는 중' : 'PNG로 저장'}</button></footer></div></div>;
}

export function Studio() {
  const report = useSignal(false), any = Object.keys(S.plan.value).length > 0;
  useEffect(() => { if (S.frames.value.length > 1) S.say('얼굴을 좌우로 밀면 돌아갑니다.', false, 4000); }, []);
  useEffect(() => { const key = (e: KeyboardEvent) => { if (!(e.ctrlKey || e.metaKey) || e.key.toLowerCase() !== 'z' || (e.target as HTMLElement).matches?.('input[type=text]')) return; e.preventDefault(); e.shiftKey ? S.redo() : S.undo(); }; addEventListener('keydown', key); return () => removeEventListener('keydown', key); }, []);
  return <main class="studio">
    <Viewport />
    <div class="top"><div class="glass pill"><IconButton n="back" label="사진 바꾸기" onClick={() => (S.phase.value = S.demo.value ? 'start' : 'review')} /><span class="mark">미리봄</span></div>
      <Turner />
      <div class="glass pill"><IconButton n="undo" label="되돌리기" disabled={!S.canUndo.value} onClick={S.undo} /><IconButton n="redo" label="다시 실행" disabled={!S.canRedo.value} onClick={S.redo} /><IconButton n="reset" label="전체 초기화" cls="wide-only" disabled={!any} onClick={S.clearAll} /><IconButton n="save" label="결과 이미지 저장" onClick={() => (report.value = true)} /></div></div>
    <Dock /><Panels />
    {report.value && <Report close={() => (report.value = false)} />}
  </main>;
}
