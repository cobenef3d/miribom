import { useSignal } from '@preact/signals';
import { useEffect, useRef } from 'preact/hooks';
import { cameraAsked, front, getStage, keepSweep, phase, say, warmUp } from '../state';
import { guide, inspect, STEP, Sweep, type Guide } from '../vision/capture';
import { detectFrame } from '../vision/detector';
import { Icon, IconButton } from './bits';
import { pickFiles } from './start';

const HOLD = 700; // ms of steady, valid pose before the head may start to turn
const GOAL = 40, LIMIT = 50, FAST = 70; // degrees that make a complete turn, degrees on the dial, degrees per second that blur the picture
const DIAL = Array.from({ length: (2 * LIMIT) / STEP + 1 }, (_, i) => i * STEP - LIMIT);
/** Enough of one side: it reaches far enough and has no large holes. */
const complete = (got: number[], dir: 1 | -1) => got.some((a) => a * dir >= GOAL) && got.filter((a) => a * dir >= 10 && a * dir <= GOAL).length >= 5;

/** Part of the video frame that is on screen: the picture covers the window, so two sides are cut off. */
const seen = (v: HTMLVideoElement) => { const k = Math.max(v.clientWidth / v.videoWidth, v.clientHeight / v.videoHeight), w = v.clientWidth / k, h = v.clientHeight / k; return { x: (v.videoWidth - w) / 2, y: (v.videoHeight - h) / 2, w, h }; };

/** One recording: look straight ahead, then turn slowly to both sides. The best frame of every direction is kept. */
export function Camera() {
  const video = useRef<HTMLVideoElement>(null), tip = useSignal<Guide>({ ok: false, text: '카메라를 켜는 중', tone: 'info' }), turning = useSignal(false), hold = useSignal(0), yaw = useSignal(0), got = useSignal<number[]>([]), facing = useSignal<'user' | 'environment'>('user'), error = useSignal<string | null>(null), live = useSignal(false), take = useSignal(0);
  const press = useRef<() => void>(() => {});

  useEffect(() => {
    let stop = false, stream: MediaStream | undefined, busy = false, wanted = false, since = 0, raf = 0, last = 0, speed = 0; error.value = null; live.value = false; turning.value = false; got.value = []; hold.value = 0;
    const v = video.current!, sweep = new Sweep(getStage().maxPhoto);
    press.current = () => { wanted = true; }; // served by the loop, so a tap during recognition is never lost
    const finish = async () => { stop = true; cancelAnimationFrame(raf); if (!(await keepSweep(sweep))) take.value++; };
    const loop = async (t: number) => {
      if (stop) return; raf = requestAnimationFrame(loop);
      if (busy || t - last < 50 || v.readyState < 2) return; const dt = t - last; last = t; busy = true;
      try {
        if (wanted && turning.value) { await finish(); return; }
        const d = await detectFrame(v); if (stop) return;
        const q = d ? inspect(v, d) : null, g = guide(d, turning.value, seen(v), q?.light ?? 128), use = () => sweep.offer(v, v.videoWidth, v.videoHeight, d!, q!);
        if (!turning.value) {
          tip.value = g; const forced = wanted && d && Math.abs(d.yaw) < 10; if (wanted && !forced) say('정면을 보고 다시 눌러 주세요.', true, 3000); wanted = false;
          if (g.ok || forced) { since ||= t; use(); hold.value = Math.min(1, (t - since) / HOLD); if (hold.value === 1 || forced) turning.value = true; } else { since = 0; hold.value = 0; }
          if (d) yaw.value = d.yaw; return;
        }
        if (d) { speed += (Math.abs(d.yaw - yaw.value) / (dt / 1000) - speed) * 0.4; yaw.value = d.yaw; }
        tip.value = g.ok && speed > FAST ? { ok: false, text: '조금 더 천천히 돌려 주세요', tone: 'move' } : g;
        if (g.ok) { use(); if (sweep.angles.length !== got.value.length) got.value = sweep.angles; if (complete(got.value, 1) && complete(got.value, -1)) await finish(); }
      } catch (e) { console.error(e); tip.value = { ok: false, text: '인식 중 문제가 생겼습니다. 잠시 그대로 있어 주세요', tone: 'move' }; } finally { busy = false; }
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
  }, [facing.value, take.value]);

  const leave = () => { cameraAsked.mark(false); phase.value = front.value ? 'review' : 'start'; }, mirrored = facing.value === 'user';
  const left = complete(got.value, 1), right = complete(got.value, -1), next = left || (!right && yaw.value < -12) ? 'right' : 'left', order = !turning.value ? '정면을 봐 주세요' : next === 'left' ? '왼쪽으로 천천히 돌려 주세요' : left ? '이제 오른쪽으로 천천히 돌려 주세요' : '오른쪽으로 천천히 돌려 주세요';
  /** Place on the ring around the face for a direction, as the person sees it on screen. */
  const spot = (deg: number, r: number) => { const f = ((deg * (mirrored ? -1 : 1)) / LIMIT) * 1.75; return [100 + (84 + r) * Math.sin(f), 130 - (116 + r) * Math.cos(f)]; }, [px, py] = spot(Math.max(-LIMIT, Math.min(LIMIT, yaw.value)), 14);
  return <main class="camera">
    <video ref={video} playsInline muted class={mirrored ? 'mirror' : ''} />
    {error.value ? <div class="blocked glass"><h2>{error.value}</h2><p>휴대폰 카메라 앱으로 찍거나, 이미 있는 사진·영상을 올려도 됩니다.</p>
      <button type="button" class="primary" onClick={() => pickFiles('video/*', 'user')}><Icon n="camera" />카메라 앱으로 영상 찍기</button><button type="button" class="second" onClick={() => pickFiles()}><Icon n="upload" />사진·영상 올리기</button><button type="button" class="link" onClick={leave}>돌아가기</button></div>
    : <>
      <svg class={`oval ${tip.value.tone}`} viewBox="0 0 200 260" aria-hidden="true"><ellipse cx="100" cy="130" rx="84" ry="116" />
        {hold.value > 0 && !turning.value && <path class="ring" d="M100 14a84 116 0 1 1-.01 0" pathLength={1} style={{ strokeDashoffset: 1 - hold.value }} />}
        {turning.value && <>{DIAL.map((a) => { const [x1, y1] = spot(a, 9), [x2, y2] = spot(a, 19); return <line key={a} x1={x1} y1={y1} x2={x2} y2={y2} class={got.value.some((g) => Math.abs(g - a) <= STEP / 2 || (Math.abs(a) === LIMIT && g * Math.sign(a) > LIMIT)) ? 'on' : ''} />; })}<circle cx={px} cy={py} r="6" />
          <path class="turn" d={(next === 'left') === mirrored ? 'M40 130h-26m9-9l-9 9 9 9' : 'M160 130h26m-9-9l9 9-9 9'} /></>}</svg>
      <div class="cam-top"><IconButton n="close" label="촬영 닫기" cls="glass" onClick={leave} /><IconButton n="swap" label="전면·후면 카메라 바꾸기" cls="glass" onClick={() => (facing.value = mirrored ? 'environment' : 'user')} /></div>
      <div class="cam-bottom"><p class={`tip glass ${tip.value.tone}`} role="status"><b>{order}</b><span>{tip.value.text}</span></p>
        {turning.value ? <button type="button" class="glass skip" onClick={() => press.current()}>{got.value.some((a) => Math.abs(a) > 12) ? '여기까지만 쓰기' : '정면만 쓰기'}</button> : <button type="button" class="shutter" aria-label="지금 찍기" disabled={!live.value} onClick={() => press.current()} />}</div>
      {turning.value && <i class="flash" aria-hidden="true" />}
    </>}
  </main>;
}
