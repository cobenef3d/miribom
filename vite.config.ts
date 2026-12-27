import preact from '@preact/preset-vite';
import { defineConfig, type Plugin } from 'vite';

/**
 * MediaPipe reports usage metrics (OS, call counts, latency – never pictures) to Google and offers no switch for it.
 * We promise that nothing leaves the device, so its queue is emptied instead of sent. If an update changes that code the
 * build stops here, and test/e2e.mjs fails on any request to another origin.
 */
const noMetrics = (): Plugin => ({
  name: 'no-metrics',
  transform(code, id) {
    if (!id.includes('@mediapipe/tasks-vision')) return;
    const at = 'flush(t,e){if(this.error)', patched = code.replace(at, `flush(t,e){this.j=[];return void t?.();if(this.error)`).replace(/https:\/\/odml\.pa\.googleapis\.com[^"]*/g, 'about:blank');
    if (!code.includes(at) || /odml\.pa\./.test(patched)) this.error('MediaPipe changed its metrics code: check vite.config.ts');
    return { code: patched, map: null };
  },
});

export default defineConfig({
  base: './', // relative URLs: the build runs from any folder or static host
  plugins: [preact(), noMetrics()],
  resolve: { dedupe: ['preact'] },
  optimizeDeps: { exclude: ['@mediapipe/tasks-vision'] },
  build: { target: 'es2022', chunkSizeWarningLimit: 700 },
});
