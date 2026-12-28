import { useSignal } from '@preact/signals';
import { useRef } from 'preact/hooks';
import { addFiles, front, openDemo, phase, say } from '../state';
import { Icon } from './bits';

const FILES = 'image/*,video/*,.heic,.heif';
export function pickFiles(accept = FILES, capture?: 'user') {
  const i = document.createElement('input'); i.type = 'file'; i.accept = accept; i.multiple = !capture; if (capture) i.setAttribute('capture', capture);
  i.onchange = () => { if (i.files?.length) void addFiles([...i.files]); }; i.click();
}
export const openCamera = () => { if ('mediaDevices' in navigator) phase.value = 'camera'; else pickFiles('video/*', 'user'); };

const NOTES = [{ x: 50.5, y: 41, t: '콧대 +2.6 mm' }, { x: 66, y: 57, t: '모공 4회' }, { x: 61, y: 83, t: '사각턱 −5 mm' }] as const; // in per cent of the picture

export function Start() {
  const at = useSignal(44), box = useRef<HTMLDivElement>(null), over = useSignal(false);
  const drag = (e: PointerEvent) => { const r = box.current!.getBoundingClientRect(); at.value = Math.min(96, Math.max(4, ((e.clientX - r.left) / r.width) * 100)); };
  return <main class={`start ${over.value ? 'over' : ''}`} onDragOver={(e) => { e.preventDefault(); over.value = true; }} onDragLeave={(e) => { if (e.target === e.currentTarget) over.value = false; }} onDrop={(e) => { e.preventDefault(); over.value = false; const f = [...(e.dataTransfer?.files ?? [])].filter((x) => /^(image|video)\//.test(x.type) || /\.hei[cf]$/i.test(x.name)); f.length ? void addFiles(f) : say('사진이나 영상 파일을 놓아 주세요.', true); }}>
    <section class="intro">
      <p class="brand"><b>미리봄</b><claude-share class="share" /></p>
      <h1>수술 전에,<br />내 얼굴로 먼저 봅니다</h1>
      <p class="lead">고개를 천천히 돌리는 영상을 찍으면, 그 실제 장면을 손가락으로 돌려 보며 눈·코·윤곽과 피부 시술을 0.1&nbsp;mm, 1회&nbsp;단위로 조정합니다.</p>
      <div class="cta">
        <button type="button" class="primary" onClick={openCamera}><Icon n="camera" />카메라로 촬영</button>
        <button type="button" class="second" onClick={() => pickFiles()}><Icon n="upload" />사진·영상 올리기</button>
      </div>
      <div class="demos"><span>사진 없이 둘러보기</span>
        <button type="button" onClick={() => void openDemo('woman')}><img src="samples/woman-s.jpg" alt="" width="44" height="44" />20대 여성</button>
        <button type="button" onClick={() => void openDemo('man')}><img src="samples/man-s.jpg" alt="" width="44" height="44" />20대 남성</button>
      </div>
      <ul class="facts">
        <li>사진과 영상은 기기 안에서만 처리하고, 전송하거나 보관하지 않습니다.</li>
        <li>본인 또는 동의를 받은 만 19세 이상의 사진만 사용해 주세요.</li>
        <li>상담 전 참고용 예측입니다. 실제 결과와 수술 여부는 전문의와 상의하세요.</li>
      </ul>
      {front.value && <button type="button" class="link" onClick={() => (phase.value = 'review')}>찍어 둔 장면으로 계속하기</button>}
    </section>
    <div class="hero" ref={box} style={{ '--at': `${at.value}%` }} onPointerDown={(e) => { e.currentTarget.setPointerCapture(e.pointerId); drag(e); }} onPointerMove={(e) => { if (e.buttons) drag(e); }}>
      <div class="face"><img src="hero-after.jpg" alt="시뮬레이션 후 얼굴" draggable={false} />{NOTES.map((n) => <span class="note" style={{ left: `${n.x}%`, top: `${n.y}%` }}>{n.t}</span>)}</div>
      <div class="before"><div class="face"><img src="hero-before.jpg" alt="현재 얼굴" draggable={false} /></div></div>
      <i class="tag l">현재</i><i class="tag r">시뮬레이션</i>
      <input class="wipe" type="range" min="4" max="96" aria-label="전후 비교 위치" value={at.value} onInput={(e) => (at.value = +e.currentTarget.value)} /><i class="bar" aria-hidden="true"><Icon n="split" /></i>
      <small>AI로 만든 가상 인물입니다</small>
    </div>
  </main>;
}
declare module 'preact' { namespace JSX { interface IntrinsicElements { 'claude-share': { class?: string } } } }
