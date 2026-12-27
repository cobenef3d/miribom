// Renders one synthetic head turning left and right: stills for upload tests, a WebM clip, and (via ffmpeg) a fake camera feed.
import { createRequire } from 'node:module'; import { execFileSync } from 'node:child_process'; import { mkdirSync, mkdtempSync, writeFileSync, copyFileSync, rmSync } from 'node:fs'; import { tmpdir } from 'node:os'; import { join } from 'node:path';
const { chromium } = createRequire(import.meta.url)('playwright'), out = new URL('../../test/fixtures/', import.meta.url).pathname, tmp = mkdtempSync(join(tmpdir(), 'turn-')); mkdirSync(out, { recursive: true });
const b = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] }), p = await b.newPage();
await p.goto('http://localhost:5173/lab.html'); await p.waitForFunction(() => window.ok);
const yaws = []; for (let y = 0; y <= 35; y += 5) yaws.push(y); for (let y = 30; y >= -35; y -= 5) yaws.push(y);
const seen = new Map(); for (const y of new Set(yaws)) seen.set(y, Buffer.from((await p.evaluate((y) => window.truth.picture(4, y, 700).then((c) => c.toDataURL('image/jpeg', 0.92)), y)).split(',')[1], 'base64'));
await b.close(); for (const [y, d] of seen) writeFileSync(join(tmp, `y${y}.jpg`), d);
for (const [n, y] of [['front', 0], ['left', 35], ['right', -35]]) copyFileSync(join(tmp, `y${y}.jpg`), out + n + '.jpg');
const list = (hold) => yaws.map((y) => `file 'y${y}.jpg'\nduration ${y === 0 && hold ? 1 : Math.abs(y) === 35 ? (hold ? 3 : 0.6) : 0.15}`).join('\n') + `\nfile 'y-35.jpg'\n`;
writeFileSync(join(tmp, 'clip.txt'), list(false)); execFileSync('ffmpeg', ['-y', '-v', 'error', '-f', 'concat', '-i', join(tmp, 'clip.txt'), '-vf', 'fps=20,scale=720:-2,format=yuv420p', '-c:v', 'libvpx', '-b:v', '3M', out + 'turn.webm']);
rmSync(tmp, { recursive: true });
