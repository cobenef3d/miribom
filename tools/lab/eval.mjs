// usage: node tools/lab/eval.mjs "<photo url,...>" "<js expression using stage, subject>"
import { createRequire } from 'node:module';
const { chromium } = createRequire(import.meta.url)('playwright');
const b = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] }), p = await b.newPage({ viewport: { width: 900, height: 900 } });
p.on('console', (m) => { if (m.type() === 'error' && !/XNNPACK/.test(m.text())) console.log(m.text().slice(0, 1500)); }); p.on('pageerror', (e) => console.log('[pageerror]', e.message));
await p.goto('http://localhost:5173/lab.html'); await p.waitForFunction(() => window.ok); await p.evaluate((u) => window.openShot(u), process.argv[2].split(','));
console.log(JSON.stringify(await p.evaluate(process.argv[3]), null, 1)); await b.close();
