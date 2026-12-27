import { useSignal } from '@preact/signals';
import { useEffect, useRef } from 'preact/hooks';
import { isProfile } from '../core/reconstruct';
import { cameraAsked, getStage, keepShot, phase, say, shots, SLOTS, SLOT_NAME, warmUp } from '../state';
import { guide, inspect, refine, slotOf, type Guide, type Slot } from '../vision/capture';
import { detectFrame } from '../vision/detector';
import { Icon, IconButton } from './bits';
import { pickFiles } from './start';

const HOLD = 700; // ms of steady, valid pose before the shutter fires
const ORDER: Record<Slot, string> = { front: '정면을 봐 주세요', left: '고개를 왼쪽으로 돌려 주세요', right: '고개를 오른쪽으로 돌려 주세요' };

/** Part of the video frame that is on screen: the picture covers the window, so two sides are cut off. */
const seen = (v: HTMLVideoElement) => { const k = Math.max(v.clientWidth / v.videoWidth, v.clientHeight / v.videoHeight), w = v.clientWidth / k, h = v.clientHeight / k; return { x: (v.videoWidth - w) / 2, y: (v.videoHeight - h) / 2, w, h }; };

export function Camera() {
  const video = useRef<HTMLVideoElement>(null), slot = useSignal<Slot>('front'), tip = useSignal<Guide>({ ok: false, text: '카메라를 켜는 중', tone: 'info' }), hold = useSignal(0), facing = useSignal<'user' | 'environment'>('user'), error = useSignal<string | null>(null), live = useSignal(false), flash = useSignal(0), done = useSignal<Slot[]>([]);
  const shoot = useRef<() => void>(() => {});

  useEffect(() => {
    let stop = false, stream: MediaStream | undefined, busy = false, wanted = false, since = 0, raf = 0, last = 0; error.value = null; live.value = false;
    const v = video.current!;
    let best: { c: HTMLCanvasElement; s: number } | null = null;
    const grab = () => { const c = document.createElement('canvas'); c.width = v.videoWidth; c.height = v.videoHeight; c.getContext('2d')!.drawImage(v, 0, 0); return c; };
    const take = async (c: HTMLCanvasElement) => {
      if (busy) return; busy = true; hold.value = 1; flash.value++;
      try {
        const s = await refine(c, c.width, c.height, getStage().maxPhoto); if (stop) return;
        if (!s) say('얼굴을 찾지 못했습니다. 다시 찍어 주세요.', true);
        else if (isProfile(s.found.shot)) say('고개를 너무 많이 돌렸습니다. 35° 정도만 돌려 주세요.', true);
        else if (s.slot !== slot.value) say(`${SLOT_NAME[slot.value]} 각도가 아닙니다. 다시 찍어 주세요.`, true);
        else { keepShot(s); done.value = [...done.value, s.slot]; const next = SLOTS.find((x) => !done.value.includes(x)); if (next) slot.value = next; else phase.value = 'review'; }
      } catch (e) { say((e as Error).message, true); } finally { busy = false; since = 0; best = null; hold.value = 0; }
    };
    shoot.current = () => { wanted = true; }; // served by the loop, so a tap during recognition is never lost
    const loop = async (t: number) => {
      if (stop) return; raf = requestAnimationFrame(loop);
      if (busy || t - last < 60 || v.readyState < 2) return; last = t; busy = true;
      try {
        if (wanted) { wanted = false; busy = false; await take(grab()); return; }
        const d = await detectFrame(v); if (stop) return;
        const q = d ? inspect(v, d) : null, g = guide(d, slot.value, seen(v), q?.light ?? 128); tip.value = g;
        if (g.ok && slotOf(d!.yaw) === slot.value) {
          since ||= t; const s = q!.sharp; if (!best || s > best.s) best = { c: grab(), s };
          hold.value = Math.min(1, (t - since) / HOLD);
          if (t - since >= HOLD) { const c = best.c; busy = false; await take(c); return; }
        } else { since = 0; best = null; hold.value = 0; }
      } catch (e) { console.error(e); tip.value = { ok: false, text: '인식 중 문제가 생겼습니다. 아래 버튼으로 직접 찍어 주세요', tone: 'move' }; } finally { busy = false; }
    };
    (async () => {
      try {
        stream = await navigator.mediaDevices.getUserMedia({ audio: false, video: { facingMode: facing.value, width: { ideal: 1920 }, height: { ideal: 1440 } } });
        if (stop) { stream.getTracks().forEach((x) => x.stop()); return; }
        stream.getVideoTracks()[0]?.addEventListener('ended', () => { if (!stop) error.value = '카메라 연결이 끊겼습니다.'; });
        v.srcObject = stream; await v.play().catch(() => {}); live.value = true; tip.value = { ok: false, text: '인식 모델을 준비하는 중', tone: 'info' };
        await warmUp().catch(() => { throw new DOMException('', 'ModelError'); }); if (!stop) raf = requestAnimationFrame(loop);
      } catch (e) {
        if (stop) return; const n = (e as DOMException).name; cameraAsked.mark(n === 'NotAllowedError');
        error.value = n === 'NotAllowedError' ? '카메라 권한이 없어 열 수 없습니다.' : n === 'NotFoundError' || n === 'OverconstrainedError' ? '연결된 카메라를 찾지 못했습니다.' : n === 'NotReadableError' ? '다른 앱이 카메라를 사용 중입니다.' : n === 'ModelError' ? '분석 모델을 내려받지 못했습니다. 인터넷 연결을 확인해 주세요.' : '카메라를 열지 못했습니다.';
      }
    })();
    return () => { stop = true; cancelAnimationFrame(raf); stream?.getTracks().forEach((x) => x.stop()); v.srcObject = null; };
  }, [facing.value]);

  const leave = () => { cameraAsked.mark(false); phase.value = shots.value.front ? 'review' : 'start'; }, mirrored = facing.value === 'user';
  return <main class="camera">
    <video ref={video} playsInline muted class={mirrored ? 'mirror' : ''} />
    {error.value ? <div class="blocked glass"><h2>{error.value}</h2><p>휴대폰 카메라 앱으로 찍거나, 이미 있는 사진·영상을 올려도 됩니다.</p>
      <button type="button" class="primary" onClick={() => pickFiles('image/*', 'user')}><Icon n="camera" />카메라 앱으로 찍기</button><button type="button" class="second" onClick={() => pickFiles()}><Icon n="upload" />사진·영상 올리기</button><button type="button" class="link" onClick={leave}>돌아가기</button></div>
    : <>
      <svg class={`oval ${tip.value.tone}`} viewBox="0 0 200 260" aria-hidden="true"><ellipse cx="100" cy="130" rx="84" ry="116" />{hold.value > 0 && <path class="ring" d="M100 14a84 116 0 1 1-.01 0" pathLength={1} style={{ strokeDashoffset: 1 - hold.value }} />}{slot.value !== 'front' && <path class="turn" d={(slot.value === 'left') === mirrored ? 'M40 130h-26m9-9l-9 9 9 9' : 'M160 130h26m-9-9l9 9-9 9'} />}</svg>
      <div class="cam-top"><IconButton n="close" label="촬영 닫기" cls="glass" onClick={leave} /><ol class="glass">{SLOTS.map((s) => <li key={s} aria-current={s === slot.value ? 'step' : undefined} class={done.value.includes(s) ? 'done' : ''}>{done.value.includes(s) && <Icon n="check" s={16} />}{SLOT_NAME[s]}</li>)}</ol><IconButton n="swap" label="전면·후면 카메라 바꾸기" cls="glass" onClick={() => (facing.value = mirrored ? 'environment' : 'user')} /></div>
      <div class="cam-bottom"><p class={`tip glass ${tip.value.tone}`} role="status"><b>{ORDER[slot.value]}</b><span>{tip.value.text}</span></p>
        <div class="shut"><span /><button type="button" class="shutter" aria-label="지금 찍기" disabled={!live.value} onClick={() => shoot.current()} />{done.value.includes('front') ? <button type="button" class="glass skip" onClick={() => (phase.value = 'review')}>정면만 사용</button> : <span />}</div></div>
      {flash.value > 0 && <i key={flash.value} class="flash" aria-hidden="true" />}
    </>}
  </main>;
}
