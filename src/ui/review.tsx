import { useEffect, useRef } from 'preact/hooks';
import { isProfile } from '../core/reconstruct';
import { dropShot, openStudio, pd, phase, shots, SLOTS, SLOT_NAME } from '../state';
import type { Shot3 } from '../vision/capture';
import { Icon, IconButton } from './bits';
import { openCamera, pickFiles } from './start';

function Thumb({ s }: { s: Shot3 }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => { const c = ref.current!, k = 480 / s.image.width; c.width = 480; c.height = Math.round(s.image.height * k); const g = c.getContext('2d')!; g.imageSmoothingQuality = 'high'; g.drawImage(s.image, 0, 0, c.width, c.height); }, [s]);
  return <canvas ref={ref} />;
}
export function Review() {
  const front = shots.value.front, stop = SLOTS.flatMap((s) => shots.value[s]?.issues.filter((i) => i.block) ?? []), n = SLOTS.filter((s) => shots.value[s]).length;
  return <main class="review">
    <header><IconButton n="back" label="처음으로" onClick={() => (phase.value = 'start')} /><h1>사진 확인</h1></header>
    <div class="slots">{SLOTS.map((slot) => { const s = shots.value[slot], name = s && slot !== 'front' && isProfile(s.found.shot) ? SLOT_NAME[slot].replace('35°', '옆모습') : SLOT_NAME[slot]; return <section key={slot} class={s ? 'has' : 'empty'}>
      <h2>{name}{slot === 'front' ? <em>필수</em> : <em class="opt">선택</em>}</h2>
      {s ? <figure><Thumb s={s} /><IconButton n="close" label={`${name} 사진 빼기`} cls="glass" onClick={() => dropShot(slot)} /></figure> : <button type="button" class="add" onClick={() => pickFiles()}><Icon n="plus" s={26} />{slot === 'front' ? '정면 사진 추가' : '사진 추가'}</button>}
      {s && (s.issues.length ? <ul>{s.issues.map((i) => <li class={i.block ? 'bad' : ''}>{i.text}</li>)}</ul> : <p class="fine"><Icon n="check" s={18} />분석에 알맞은 사진입니다.</p>)}
    </section>; })}</div>
    <div class="ready">
      <p class="acc">{n > 1 ? `사진 ${n}장을 함께 써서 코와 턱의 깊이를 계산합니다.` : '좌우 사선(35°)이나 옆모습 사진을 더하면 코와 턱의 깊이가 정확해집니다.'} <span>검증용 3D 두상 10개에서 표면 오차는 정면 1장 평균 약 1.6 mm, 3장 약 1.0 mm였습니다.</span></p>
      <label class="pd" for="pd"><span>동공간 거리 (PD)<small>안경 처방전에 있는 값입니다. 모르면 비워 두세요.</small></span><span class="num"><input id="pd" type="text" inputMode="decimal" placeholder="예: 63" value={pd.value ?? ''} onChange={(e) => { const x = parseFloat(e.currentTarget.value.replace(',', '.')); pd.value = x >= 50 && x <= 78 ? Math.round(x * 10) / 10 : null; e.currentTarget.value = pd.value ? String(pd.value) : ''; }} />mm</span></label>
      <div class="cta"><button type="button" class="second" onClick={openCamera}><Icon n="camera" />다시 촬영</button><button type="button" class="primary" disabled={!front || stop.length > 0} onClick={() => void openStudio()}>3D 얼굴 만들기</button></div>
    </div>
  </main>;
}
