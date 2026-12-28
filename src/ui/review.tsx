import { useSignal } from '@preact/signals';
import { useEffect, useRef } from 'preact/hooks';
import { dropShots, front, openStudio, pd, phase, rest, shots } from '../state';
import type { Shot3 } from '../vision/capture';
import { Icon, IconButton } from './bits';
import { openCamera, pickFiles } from './start';

function Thumb({ s }: { s: Shot3 }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => { const c = ref.current!, k = 480 / s.image.width; c.width = 480; c.height = Math.round(s.image.height * k); const g = c.getContext('2d')!; g.imageSmoothingQuality = 'high'; g.drawImage(s.image, 0, 0, c.width, c.height); }, [s]);
  return <canvas ref={ref} />;
}
/** The turning head in small: sliding across it shows every frame that was kept. */
function Reel({ angles }: { angles: number[] }) {
  const i = useSignal(0), at = Math.min(i.value, angles.length - 1), a = angles[at];
  return <><Thumb s={shots.value[a]} />{angles.length > 1 && <input type="range" min={0} max={angles.length - 1} value={at} aria-label="돌린 장면 넘겨 보기" onInput={(e) => (i.value = +e.currentTarget.value)} />}<b class="glass">{Math.abs(a)}°</b></>;
}
export function Review() {
  const f = front.value, { turned, sides } = rest.value, stop = f?.issues.some((i) => i.block), left = Math.max(0, ...turned), right = -Math.min(0, ...turned), film = turned.length > 0;
  const notes = (s: Shot3) => (s.issues.length ? <ul>{s.issues.map((i) => <li class={i.block ? 'bad' : ''}>{i.text}</li>)}</ul> : <p class="fine"><Icon n="check" s={18} />분석에 알맞은 사진입니다.</p>);
  return <main class="review">
    <header><IconButton n="back" label="처음으로" onClick={() => (phase.value = 'start')} /><h1>촬영 확인</h1></header>
    <div class="slots">
      <section class={f ? 'has' : 'empty'}><h2>정면<em>필수</em></h2>
        {f ? <><figure><Thumb s={f} /><IconButton n="close" label="정면 사진 빼기" cls="glass" onClick={() => dropShots([f.angle])} /></figure>{notes(f)}</> : <button type="button" class="add" onClick={() => pickFiles()}><Icon n="plus" s={26} />정면 사진 추가</button>}</section>
      <section class={film ? 'has' : 'empty'}><h2>돌린 모습<em class="opt">권장</em></h2>
        {film ? <><figure class="reel"><Reel angles={turned} /><IconButton n="close" label="돌린 모습 빼기" cls="glass" onClick={() => dropShots(turned)} /></figure><p class="muted">{[left && `왼쪽 ${left}°`, right && `오른쪽 ${right}°`].filter(Boolean).join(', ')}까지 {turned.length}장면</p></>
          : <button type="button" class="add" onClick={openCamera}><Icon n="camera" s={26} />고개 돌려 찍기</button>}</section>
      <section class={sides.length ? 'has' : 'empty'}><h2>완전한 옆모습<em class="opt">선택</em></h2>
        {sides.length ? <><figure class={sides.length > 1 ? 'pair' : ''}>{sides.map((a) => <Thumb key={a} s={shots.value[a]} />)}<IconButton n="close" label="옆모습 사진 빼기" cls="glass" onClick={() => dropShots(sides)} /></figure>{notes(shots.value[sides[0]])}</>
          : <button type="button" class="add" onClick={() => pickFiles()}><Icon n="plus" s={26} />90° 사진 추가</button>}</section>
    </div>
    <div class="ready">
      <p class="acc">{film || sides.length ? '찍은 장면 하나하나에 결과를 그대로 적용해, 손가락으로 돌려 보며 확인합니다.' : '정면 결과만 볼 수 있습니다. 콧대·코끝·턱끝처럼 앞뒤로 달라지는 부분은 고개를 돌려 찍어야 보입니다.'}<span>찍지 않은 각도는 만들어 내지 않습니다.</span></p>
      <label class="pd" for="pd"><span>동공간 거리 (PD)<small>안경 처방전에 있는 값입니다. 모르면 비워 두세요.</small></span><span class="num"><input id="pd" type="text" inputMode="decimal" placeholder="예: 63" value={pd.value ?? ''} onChange={(e) => { const x = parseFloat(e.currentTarget.value.replace(',', '.')); pd.value = x >= 50 && x <= 78 ? Math.round(x * 10) / 10 : null; e.currentTarget.value = pd.value ? String(pd.value) : ''; }} />mm</span></label>
      <div class="cta"><button type="button" class="second" onClick={openCamera}><Icon n="camera" />다시 촬영</button><button type="button" class="primary" disabled={!f || stop} onClick={() => void openStudio()}>시뮬레이션 시작</button></div>
    </div>
  </main>;
}
