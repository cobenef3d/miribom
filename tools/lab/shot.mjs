// usage: node tools/lab/shot.mjs <script.json|-> ; renders a list of states for visual inspection
import { createRequire } from 'node:module';
const { chromium } = createRequire(import.meta.url)('playwright');
import { readFileSync } from 'node:fs';
const job = JSON.parse(readFileSync(process.argv[2], 'utf8'));
const b = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
const p = await b.newPage({ viewport: { width: job.w ?? 900, height: job.h ?? 900 } });
p.on('console', (m) => { if (['error', 'warning'].includes(m.type())) console.log('[' + m.type() + ']', m.text().slice(0, 1500)); }); p.on('pageerror', (e) => console.log('[pageerror]', e.message));
await p.goto(job.url ?? 'http://localhost:5173/lab.html'); await p.waitForFunction(() => window.ok, null, { timeout: 30000 });
console.log(JSON.stringify(await p.evaluate((u) => window.openShot(u), job.photos)));
for (const s of job.shots) {
  const url = await p.evaluate((s) => { const { stage } = window; Object.assign(stage, s.set ?? {}); if (s.orbit) Object.assign(stage.orbit, s.orbit); stage.resize(s.w ?? 900, s.h ?? 900, 1);
    stage.update(s.plan ?? {}); if (s.frame) stage.frame(s.frame, true); else if (s.fit) stage.fitView(true); if (s.orbit) { Object.assign(stage.orbit, s.orbit); stage.orbitGoal = { ...stage.orbit }; } stage.draw(); return stage.canvas.toDataURL('image/png'); }, s);
  const { writeFileSync } = await import('node:fs'); writeFileSync(s.out, Buffer.from(url.split(',')[1], 'base64'));
}
await b.close();
