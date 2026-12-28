// End-to-end tests of the production build. `npm run build && npm run test:e2e [-- scenario …]`; needs Playwright and, for the camera test, ffmpeg.
import { createRequire } from 'node:module'; import { createServer } from 'node:http'; import { readFile, readdir, mkdtemp, writeFile, rm } from 'node:fs/promises'; import { execFileSync } from 'node:child_process'; import { tmpdir } from 'node:os'; import { extname, join, normalize } from 'node:path'; import assert from 'node:assert/strict';
const { chromium } = createRequire(import.meta.url)('playwright');
const root = new URL('../dist/', import.meta.url).pathname, fix = new URL('./fixtures/', import.meta.url).pathname, tmp = await mkdtemp(join(tmpdir(), 'miribom-'));
const TYPE = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.wasm': 'application/wasm', '.jpg': 'image/jpeg', '.woff2': 'font/woff2' };
// served below a sub-path on purpose: every address in the build has to be relative
const server = createServer(async (q, r) => { try { const p = normalize(decodeURIComponent(new URL(q.url, 'http://x').pathname)).replace(/^\/app\//, ''), d = await readFile(join(root, p || 'index.html')); r.writeHead(200, { 'content-type': TYPE[extname(p || 'index.html')] ?? 'application/octet-stream' }).end(d); } catch { r.writeHead(404).end(); } });
await new Promise((ok) => server.listen(0, '127.0.0.1', ok)); const url = `http://127.0.0.1:${server.address().port}/app/`;
const GL = ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'];

const open = async (browser, size = { width: 1080, height: 680 }, more = {}) => {
  const c = await browser.newContext({ viewport: size, acceptDownloads: true, ...more }), p = await c.newPage(); p.problems = [];
  p.on('pageerror', (e) => p.problems.push(`pageerror ${e.message}`)); p.on('console', (m) => { if (['error', 'warning'].includes(m.type()) && !/XNNPACK|ReadPixels|GPU stall|OpenGL error checking|Feedback manager/.test(m.text())) p.problems.push(`${m.type()} ${m.text().slice(0, 300)}`); });
  p.on('request', (q) => { if (!q.url().startsWith(url) && !/^(blob|data):/.test(q.url())) p.problems.push(`left the device: ${q.url()}`); });
  await p.goto(url); await p.waitForSelector('h1'); return p;
};
const upload = async (p, files, name = '사진·영상 올리기') => { const f = p.waitForEvent('filechooser'); await p.getByRole('button', { name }).first().click(); await (await f).setFiles(files); };
const idle = (p) => p.waitForFunction(() => !document.querySelector('.task'), undefined, { timeout: 60000 });
const button = (p, name, exact = true) => p.getByRole('button', { name, exact }).first();
/** Pixels of the canvas area that no panel covers, downsized. */
const look = async (p) => { let a, b = await sample(p); for (let i = 0; i < 12; i++) { a = b; await p.waitForTimeout(160); b = await sample(p); if (diff(a, b) < 0.02) break; } return b; }; // waits until nothing moves any more
const sample = async (p) => {
  const clip = await p.evaluate(() => { const r = (q) => document.querySelector(q)?.getBoundingClientRect(), wide = innerWidth >= 960, l = wide ? r('.rail').right + 8 : 8, x = wide ? r('.adjust').left - 8 : innerWidth - 8, t = r('.top').bottom + 40, b = r('.dock').top - 8; return { x: l, y: t, width: x - l, height: b - t }; }), b = await p.screenshot({ type: 'jpeg', quality: 92, scale: 'css', clip });
  return p.evaluate(async (s) => { const i = await createImageBitmap(await (await fetch(`data:image/jpeg;base64,${s}`)).blob()), c = document.createElement('canvas'); c.width = 160; c.height = 100; const g = c.getContext('2d'); g.drawImage(i, 0, 0, 160, 100); return [...g.getImageData(0, 0, 160, 100).data]; }, b.toString('base64'));
};
const same = (a, b, what, limit = 0.1) => { const d = diff(a, b); assert.ok(d < limit, `${what}: ${d.toFixed(3)}`); };
const diff = (a, b) => a.reduce((s, v, i) => s + Math.abs(v - b[i]), 0) / a.length;
/** Mean of the most changed 1 %: small, local changes such as wrinkles count too. */
const peak = (a, b) => { const d = a.map((v, i) => Math.abs(v - b[i])).sort((x, y) => y - x), n = d.length / 100; return d.slice(0, n).reduce((s, v) => s + v, 0) / n; };
const slots = (p) => p.locator('.slots section.has').count();
const start = async (p) => { await button(p, '시뮬레이션 시작').click(); await studio(p); };
const dial = (p) => p.locator('.turner input'), facing = async (p) => +(await dial(p).inputValue()), marks = (p) => p.locator('.turner i').count();
const turn = async (p, deg) => { if (await dial(p).count()) await dial(p).fill(String(deg)); };

const WOMAN = '20대 여성', MAN = '20대 남성';
const studio = async (p) => { await p.waitForSelector('.studio', { timeout: 60000 }); await idle(p); await p.waitForFunction(() => !document.querySelector('.toasts')?.textContent); }, demo = async (p, who) => { await button(p, who, false).click(); await studio(p); };
const put = async (p, id, v) => { const f = p.locator(`#p-${id}-n`); await f.fill(String(v)); await f.press('Enter'); return f.inputValue(); };
const held = async (p) => { const h = await button(p, '누르면 현재').boundingBox(); await p.mouse.move(h.x + 20, h.y + 15); await p.mouse.down(); const now = await look(p); await p.mouse.up(); return now; };

/** Moves every slider of a group to 60 % of its range, where a person would notice it, and compares with the untouched face. */
const sliders = async (p, tab, from, to, count) => {
  await button(p, tab).click(); assert.equal(await p.locator('.rail li button').count(), 5); let seen = 0;
  for (let i = from; i < to; i++) {
    await turn(p, 0); await p.locator('.rail li button').nth(i).click(); if (await dial(p).count() && await p.locator('.hint').count()) await p.locator('.hint').click();
    const base = await look(p), name = await p.locator('.adjust h2').innerText(), strength = [], ids = await p.locator('.track input').evaluateAll((l) => l.map((e) => [e.id.slice(2), +e.max * 0.6]));
    for (const [id, v] of ids) { assert.ok(parseFloat(await put(p, id, v)) > 0); const on = await look(p), d = peak(on, await held(p)); strength.push(`${id} ${d.toFixed(1)}`); assert.ok(d > 1.5, `${name} ${id} is visible: ${d.toFixed(2)}`); seen++; await put(p, id, 0); if (id === 'lidShape') { assert.equal(await p.inputValue('#p-lidCrease-n'), '1.5', 'a crease comes with its shape'); await put(p, 'lidCrease', 0); } }
    if (process.env.SHOTS) console.log(`     ${name}: ${strength.join(' · ')}`);
    await put(p, ids[0][0], ids[0][1]); await button(p, i % 2 ? '초기화' : '전체 초기화').click(); same(base, await look(p), `${name} resets`, 0.3);
  }
  assert.equal(seen, count); return p;
};

const tests = {
  async photos(b) {
    const p = await open(b); await upload(p, ['front.jpg', 'left.jpg', 'right.jpg'].map((f) => fix + f)); await p.waitForSelector('.review', { timeout: 60000 }); await idle(p); assert.equal(await slots(p), 2); assert.match(await p.locator('.slots').innerText(), /왼쪽 \d+°, 오른쪽 \d+°까지 2장면/);
    await p.fill('#pd', '64,5'); await p.locator('#pd').blur(); assert.equal(await p.inputValue('#pd'), '64.5'); await p.fill('#pd', '200'); await p.locator('#pd').blur(); assert.equal(await p.inputValue('#pd'), '');
    await start(p); assert.equal(await marks(p), 3); assert.equal(await facing(p), 0); const base = await look(p), box = await p.locator('.viewport canvas').boundingBox(), x = box.x + box.width / 2, y = box.y + box.height / 2;
    // a finger or the mouse turns the head: to the right on screen shows the person's left cheek
    for (const way of [1, -1]) { await p.mouse.move(x, y); await p.mouse.down(); for (let i = 1; i < 12; i++) await p.mouse.move(x + way * i * 14, y); await p.mouse.up(); assert.ok(Math.abs((await facing(p)) - 36 * way) <= 5, `dragged to ${await facing(p)}°`); assert.ok(diff(base, await look(p)) > 3); await dial(p).focus(); await p.keyboard.press(way > 0 ? 'ArrowLeft' : 'ArrowRight'); assert.equal(await facing(p), 0); }
    await p.mouse.move(x, y + 200); same(base, await look(p), 'front photo comes back', 0.6);
    await button(p, '사진 바꾸기').click(); await p.waitForSelector('.review'); await button(p, '돌린 모습 빼기').click(); assert.equal(await slots(p), 1);
    // a frontal photo alone: nothing that would have to be guessed is offered
    await start(p); assert.equal(await dial(p).count(), 0); await button(p, '측정').click(); assert.ok(await p.locator('.metric').count() > 5); assert.equal(await button(p, '비순각', false).count(), 0); await button(p, '수술').click(); await p.locator('.rail li button').nth(1).click(); assert.match(await p.locator('.hint').innerText(), /돌려 찍기/); await p.locator('.hint').click(); await p.waitForSelector('.camera'); return p;
  },
  // the slider scenarios come in parts so that they can run side by side
  ...Object.fromEntries([[0, 1, 6], [1, 2, 8], [2, 3, 6], [3, 5, 9]].map(([from, to, n], i) => [`surgery${i + 1}`, async (b) => { const p = await open(b, undefined, { reducedMotion: 'reduce' }); await demo(p, WOMAN); return sliders(p, '수술', from, to, n); }])),
  ...Object.fromEntries([[0, 2, 7], [2, 5, 10]].map(([from, to, n], i) => [`skin${i + 1}`, async (b) => { const p = await open(b, undefined, { reducedMotion: 'reduce' }); await upload(p, [fix + 'older.jpg']); await p.waitForSelector('.review', { timeout: 60000 }); await idle(p); await start(p); return sliders(p, '피부', from, to, n); }])), // a face that has wrinkles, spots and pores to treat
  async editing(b) {
    const p = await open(b); await demo(p, WOMAN); await p.locator('.rail li button').nth(1).click(); const base = await look(p), value = p.locator('#p-dorsum-n'), range = p.locator('#p-dorsum');
    await range.focus(); for (let i = 0; i < 12; i++) await p.keyboard.press('ArrowRight'); assert.equal(await value.inputValue(), '1.2'); await value.fill('99'); await value.press('Enter'); assert.equal(await value.inputValue(), '7.0'); await value.fill('abc'); await value.press('Enter'); assert.equal(await value.inputValue(), '7.0'); await value.fill('3,4'); await value.press('Enter'); assert.equal(await value.inputValue(), '3.4');
    const box = await range.boundingBox(); await p.mouse.move(box.x + box.width * 0.5, box.y + box.height / 2); await p.mouse.down(); for (let i = 0; i < 25; i++) await p.mouse.move(box.x + box.width * (0.5 + i * 0.015), box.y + box.height / 2); await p.mouse.up(); assert.ok(parseFloat(await value.inputValue()) > 4); await p.mouse.move(540, 340);
    const on = await look(p); assert.ok(diff(base, on) > 0.2, 'nose changed');
    const hold = button(p, '누르면 현재'), h = await hold.boundingBox(); await p.mouse.move(h.x + 20, h.y + 15); await p.mouse.down(); same(base, await look(p), 'hold shows the original', 0.1); await p.mouse.up(); same(on, await look(p), 'release shows the plan', 0.1);
    await button(p, '되돌리기').click(); assert.equal(await value.inputValue(), '3.4'); await p.keyboard.press('Control+z'); assert.equal(await value.inputValue(), '7.0'); await p.keyboard.press('Control+Shift+Z'); assert.equal(await value.inputValue(), '3.4');
    return p;
  },
  async compare(b) {
    const p = await open(b); await demo(p, WOMAN); await p.locator('.rail li button').nth(1).click(); const base = await look(p); await put(p, 'dorsum', 3.4); await p.locator('.rail li button').nth(2).click(); await put(p, 'angle', 5); assert.equal(await p.locator('.count').count(), 2);
    await button(p, '나눠 보기').click(); assert.equal(await p.locator('.wiper').count(), 1); await p.locator('.wiper').focus(); await p.keyboard.press('ArrowRight'); await button(p, '나눠 보기').click(); assert.equal(await p.locator('.wiper').count(), 0);
    await button(p, '전체 초기화').click(); assert.equal(await p.locator('.count').count(), 0); await p.locator('.rail li button').nth(1).click(); same(base, await look(p), 'reset brings back the original', 0.3); await button(p, '되돌리기').click(); assert.equal(await p.locator('.count').count(), 2); assert.equal(await p.inputValue('#p-dorsum-n'), '3.4');
    return p;
  },
  async analysis(b) {
    const p = await open(b); await demo(p, WOMAN); await p.locator('.rail li button').nth(1).click(); await put(p, 'dorsum', 2.8); await put(p, 'tipProjection', 3.6); await put(p, 'tipRotation', 9);
    await button(p, '측정').click(); await p.waitForSelector('.bar-row em'); const on = await look(p); for (const l of ['변화량', '색소', '홍조']) { await button(p, l).click(); assert.ok(diff(on, await look(p)) > 2, `${l} lens`); } await button(p, '실제').click(); await button(p, '비순각', false).click(); await p.waitForTimeout(900); assert.equal(await p.locator('.ruler circle').count(), 3); assert.match(await p.locator('.ruler text').textContent(), /\d+°/);
    await button(p, '피부').click(); await put(p, 'btxForehead', 16); await button(p, '결과 이미지 저장').click(); await p.waitForSelector('.paper canvas'); const d = p.waitForEvent('download'); await button(p, 'PNG로 저장').click(); const file = await (await d).path(), png = await readFile(file); assert.equal(png.readUInt32BE(16), 1600); assert.ok(png.length > 3e5); if (process.env.SHOTS) await writeFile(join(process.env.SHOTS, 'report.png'), png); await p.keyboard.press('Escape'); assert.equal(await p.locator('.modal').count(), 0);
    // the graphics context can be taken away at any time (sleep, driver reset, too many tabs)
    await button(p, '수술').click(); await turn(p, 0); await p.locator('.rail li button').nth(1).click(); const kept = await look(p); await p.evaluate(() => { const x = document.querySelector('.viewport canvas').getContext('webgl2').getExtension('WEBGL_lose_context'); x.loseContext(); setTimeout(() => x.restoreContext(), 300); }); await p.waitForTimeout(1500); same(kept, await look(p), 'picture survives a lost context', 0.3); p.problems = p.problems.filter((x) => !/context/i.test(x)); return p;
  },
  async video(b) {
    const p = await open(b); await upload(p, [fix + 'turn.webm']); await p.waitForSelector('.review', { timeout: 80000 }); await idle(p); assert.equal(await slots(p), 2); await p.locator('.reel input').fill('3'); await start(p); const n = await marks(p); assert.ok(n >= 17, `${n} frames kept`);
    await p.locator('.rail li button').nth(1).click(); await put(p, 'dorsum', 4); await put(p, 'tipProjection', 3); await dial(p).press('Home'); let last = await facing(p), shown = await look(p); assert.ok(last <= -45, `reaches ${last}°`);
    for (let i = 1; i < n; i++) { await dial(p).focus(); await p.keyboard.press('ArrowRight'); const now = await facing(p); assert.ok(now > last && now - last <= 11, `from ${last}° to ${now}°`); last = now; if (i % 4 === 0) { const next = await look(p); assert.ok(diff(shown, next) > 1, `${now}° looks different`); shown = next; } } assert.ok(last >= 45, `reaches ${last}°`);
    await turn(p, 40); const on = await look(p); assert.ok(peak(on, await held(p)) > 4, 'the plan shows on a turned frame'); return p;
  },
  async camera() {
    const feed = join(tmp, 'feed.mjpeg'); execFileSync('ffmpeg', ['-y', '-v', 'error', '-i', `${fix}turn.webm`, '-vf', 'fps=30,scale=-2:760,pad=1280:960:(ow-iw)/2:60:0x9AA3A8,format=yuvj420p', '-q:v', '4', '-f', 'mjpeg', feed]);
    const b = await chromium.launch({ args: [...GL, '--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', `--use-file-for-fake-video-capture=${feed}`] });
    const p = await open(b, { width: 390, height: 844 }, { hasTouch: true, permissions: ['camera'] }); await button(p, '카메라로 촬영').click(); await p.waitForSelector('.shutter:enabled'); await p.waitForSelector('.oval .turn', { timeout: 40000 }); assert.equal(await p.locator('.task').count(), 0, 'no leftover progress window'); if (process.env.SHOTS) for (let i = 0; i < 4; i++) setTimeout(() => p.screenshot({ path: join(process.env.SHOTS, `camera-${i}.png`) }).catch(() => {}), 300 + 1500 * i);
    await p.waitForSelector('.review', { timeout: 70000 }); await idle(p); assert.equal(await slots(p), 2); await start(p); assert.ok(await marks(p) >= 13, `${await marks(p)} frames`); p.owner = b; return p;
  },
  async failures(b) {
    const p = await open(b), toast = (re) => p.waitForFunction((s) => new RegExp(s).test(document.querySelector('.toasts')?.textContent ?? ''), re, { timeout: 40000 }), bad = join(tmp, 'broken.jpg'), blank = join(tmp, 'blank.png'), clip = join(tmp, 'broken.mp4'); await writeFile(bad, 'not a picture'); await writeFile(clip, 'not a video'); await writeFile(blank, Buffer.from((await p.evaluate(() => { const c = document.createElement('canvas'); c.width = c.height = 800; const g = c.getContext('2d'); g.fillStyle = '#bca'; g.fillRect(0, 0, 800, 800); return c.toDataURL(); })).split(',')[1], 'base64'));
    await upload(p, [bad]); await toast('형식은 브라우저에서 열 수 없습니다'); await idle(p); await upload(p, [blank]); await toast('얼굴을 찾지 못했습니다'); await idle(p); await upload(p, [clip]); await toast('영상 형식은|영상을 읽는 데'); await idle(p);
    await upload(p, [fix + 'left.jpg']); await p.waitForSelector('.review'); await toast('정면 사진이 한 장 더'); assert.ok(await button(p, '시뮬레이션 시작').isDisabled()); await upload(p, [fix + 'front.jpg', bad], '정면 사진 추가'); await idle(p); assert.equal(await slots(p), 2); assert.ok(await button(p, '시뮬레이션 시작').isEnabled());
    await button(p, '다시 촬영').click(); await p.waitForSelector('.blocked'); assert.match(await p.locator('.blocked h2').innerText(), /카메라/); await button(p, '돌아가기').click(); await p.waitForSelector('.review');  
    const q = await open(b); await q.route('**/face.json*', (r) => r.fulfill({ status: 503 })); await upload(q, [fix + 'front.jpg']); await q.waitForFunction(() => /내려받지 못했습니다/.test(document.querySelector('.toasts')?.textContent ?? '')); await idle(q); await q.unroute('**/face.json*'); await upload(q, [fix + 'front.jpg']); await q.waitForSelector('.review', { timeout: 60000 }); assert.equal(await slots(q), 1, 'recovers after the network returns'); return p;
  },
  async phone(b) {
    const p = await open(b, { width: 390, height: 844 }, { hasTouch: true, isMobile: true, deviceScaleFactor: 2 }), inside = (sel) => p.evaluate((s) => [...document.querySelectorAll(s)].filter((e) => e.getClientRects().length).every((e) => { const r = e.getBoundingClientRect(); return r.left >= -1 && r.right <= innerWidth + 1; }), sel);
    assert.ok(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'start page has no sideways scroll'); await demo(p, WOMAN); assert.ok(await inside('.top > *, .rail, .adjust')); assert.ok(await p.evaluate(() => { const [a, b, c] = [...document.querySelectorAll('.top > *')].map((e) => e.getBoundingClientRect()); return a.right <= b.left && b.right <= c.left; }), 'top bar does not overlap');
    const small = await p.evaluate(() => [...document.querySelectorAll('.studio button')].filter((e) => e.getClientRects().length && (e.getBoundingClientRect().height < 32 || e.getBoundingClientRect().width < 32)).map((e) => `${e.textContent || e.ariaLabel} ${Math.round(e.getBoundingClientRect().width)}x${Math.round(e.getBoundingClientRect().height)}`)); assert.deepEqual(small, [], 'touch targets');
    const base = await look(p); await p.locator('#p-lidCrease').tap(); assert.equal(await p.inputValue('#p-lidCrease-n'), '3.0'); assert.ok(diff(base, await look(p)) > 0.1); await button(p, '조정 패널 접기').tap(); await p.waitForTimeout(500); assert.ok(await p.evaluate(() => document.querySelector('.panels').getBoundingClientRect().height < innerHeight * 0.4)); await button(p, '조정 패널 펼치기').tap();
    await p.setViewportSize({ width: 844, height: 390 }); await p.waitForTimeout(700); assert.ok(await p.evaluate(() => { const r = (q) => document.querySelector(q).getBoundingClientRect(); return r('.dock').right <= r('.panels').left + 1 && r('.top').right <= r('.panels').left + 1; }), 'sideways: nothing lies under the panel'); if (process.env.SHOTS) await p.screenshot({ path: join(process.env.SHOTS, 'sideways.png') }); await p.setViewportSize({ width: 390, height: 844 }); await p.waitForTimeout(500);
    await button(p, '사진 바꾸기').tap(); await p.waitForSelector('.start'); await button(p, MAN, false).tap(); await p.waitForSelector('.studio', { timeout: 60000 }); await idle(p); assert.ok(diff(base, await look(p)) > 5, 'second face replaces the first'); return p;
  },
};

for (const f of (await readdir(join(root, 'assets'))).filter((x) => x.endsWith('.js'))) assert.doesNotMatch(await readFile(join(root, 'assets', f), 'utf8'), /odml\.pa|https?:\/\/[^`"' ]*(googleapis|google-analytics)/, `${f} contacts a server`);
const wanted = process.argv.slice(2), names = Object.keys(tests).filter((n) => !wanted.length || wanted.includes(n)); let failed = 0;
const browser = await chromium.launch({ args: GL });
for (const n of names) { const t0 = Date.now(); try { const p = await tests[n](browser); assert.deepEqual(p.problems, []); if (process.env.SHOTS) await p.screenshot({ path: join(process.env.SHOTS, `${n}.png`) }); await (p.owner ?? p.context()).close(); console.log(`ok   ${n} ${((Date.now() - t0) / 1000).toFixed(1)} s`); } catch (e) { failed++; console.log(`FAIL ${n} ${((Date.now() - t0) / 1000).toFixed(1)} s\n     ${String(e.stack).split('\n').slice(0, 9).join('\n     ')}`); if (process.env.SHOTS) for (const c of browser.contexts()) for (const q of c.pages()) await q.screenshot({ path: join(process.env.SHOTS, `${n}-fail.png`) }).catch(() => {}); } }
await browser.close(); server.close(); await rm(tmp, { recursive: true, force: true }); process.exit(failed ? 1 : 0);
