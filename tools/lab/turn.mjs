// Renders one synthetic head that looks ahead, turns to both sides and comes back: stills for upload tests and a WebM clip, which also feeds the fake camera.
import { createRequire } from 'node:module'; import { execFileSync } from 'node:child_process'; import { mkdirSync, mkdtempSync, writeFileSync, copyFileSync, rmSync } from 'node:fs'; import { tmpdir } from 'node:os'; import { join } from 'node:path';
const { chromium } = createRequire(import.meta.url)('playwright'), out = new URL('../../test/fixtures/', import.meta.url).pathname, tmp = mkdtempSync(join(tmpdir(), 'turn-')); mkdirSync(out, { recursive: true });
const b = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] }), p = await b.newPage();
await p.goto('http://localhost:5173/lab.html'); await p.waitForFunction(() => window.ok);
const yaws = [], step = 2.5, far = 50; for (let y = 0; y <= far; y += step) yaws.push(y); for (let y = far - step; y >= -far; y -= step) yaws.push(y); for (let y = step - far; y <= 0; y += step) yaws.push(y);
const seen = new Map(); for (const y of new Set(yaws)) seen.set(y, Buffer.from((await p.evaluate((y) => window.truth.picture(4, y, 700).then((c) => c.toDataURL('image/jpeg', 0.92)), y)).split(',')[1], 'base64'));
await b.close(); for (const [y, d] of seen) writeFileSync(join(tmp, `y${y}.jpg`), d);
for (const [n, y] of [['front', 0], ['left', 35], ['right', -35]]) copyFileSync(join(tmp, `y${y}.jpg`), out + n + '.jpg');
writeFileSync(join(tmp, 'clip.txt'), yaws.map((y, i) => `file 'y${y}.jpg'\nduration ${i ? 0.08 : 1.2}`).join('\n') + `\nfile 'y0.jpg'\n`);
execFileSync('ffmpeg', ['-y', '-v', 'error', '-f', 'concat', '-i', join(tmp, 'clip.txt'), '-vf', 'fps=25,scale=720:-2,format=yuv420p', '-c:v', 'libvpx', '-b:v', '3M', out + 'turn.webm']);
rmSync(tmp, { recursive: true });
