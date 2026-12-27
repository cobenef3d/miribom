import { render } from 'preact';
import './ui/style.css';
import { cameraAsked, phase, task, toast } from './state';
import { Camera } from './ui/camera';
import { Review } from './ui/review';
import { Start } from './ui/start';
import { Studio } from './ui/studio';

const SCREENS = { start: Start, camera: Camera, review: Review, studio: Studio };
function App() {
  const Screen = SCREENS[phase.value], t = task.value;
  return <><Screen />
    {t && <div class="task" role="status"><div class="glass"><p>{t.label}</p><i><b style={{ width: `${Math.round(t.ratio * 100)}%` }} /></i></div></div>}
    <div class="toasts" role="status" aria-live="polite">{toast.value && <p class={toast.value.bad ? 'bad' : ''}>{toast.value.text}</p>}</div></>;
}
render(<App />, document.getElementById('app')!); cameraAsked.resume();
