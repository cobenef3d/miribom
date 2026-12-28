// usage: node tools/lab/accuracy.mjs [ids] [distance mm] [picture.png] ; geometric accuracy of the reconstruction against known heads
import { createRequire } from 'node:module'; import { writeFileSync } from 'node:fs';
const { chromium } = createRequire(import.meta.url)('playwright');
const b = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] }), p = await b.newPage();
p.on('pageerror', (e) => console.log('[pageerror]', e.message)); p.on('console', (m) => { if (m.type() === 'error' && !/XNNPACK/.test(m.text())) console.log(m.text().slice(0, 800)); });
await p.goto('http://localhost:5173/lab.html'); await p.waitForFunction(() => window.ok);
const ids = (process.argv[2] ?? '0,1,2').split(',').map(Number), dist = Number(process.argv[3] ?? 700);
if (process.argv[4]) for (const y of [0, 35]) writeFileSync(process.argv[4].replace('.png', y + '.png'), Buffer.from((await p.evaluate(([i, y, d]) => window.truth.picture(i, y, d).then((c) => c.toDataURL()), [ids[0], y, dist])).split(',')[1], 'base64'));
console.table(await p.evaluate(([i, d]) => window.truth.accuracy(i, [[0], [0, 35, -35], [0, ...Array.from({ length: 10 }, (_, k) => [5 * k + 5, -5 * k - 5]).flat()]], d), [ids, dist])); await b.close();
