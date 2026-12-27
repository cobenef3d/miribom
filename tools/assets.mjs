// Self-hosts everything that would otherwise come from a CDN, so the app works offline and no request leaves the origin.
import { cp, mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import subsetFont from 'subset-font';
const root = new URL('../', import.meta.url), out = (p) => new URL(`public/${p}`, root), pkg = (p) => new URL(`node_modules/${p}`, root);

await mkdir(out('wasm/'), { recursive: true });
for (const f of ['vision_wasm_internal.js', 'vision_wasm_internal.wasm']) await cp(pkg(`@mediapipe/tasks-vision/wasm/${f}`), out(`wasm/${f}`));

// Models become JSON ({ name: base64 }). MediaPipe's .task file is an uncompressed ZIP: its parts are stored by name and put together again in src/binary.ts.
const task = await readFile(new URL('data/face_landmarker.task', root)), parts = {}, end = task.lastIndexOf(Buffer.from('PK\x05\x06', 'latin1')); let p = task.readUInt32LE(end + 16);
for (let i = task.readUInt16LE(end + 10); i > 0; i--) { const size = task.readUInt32LE(p + 24), n = task.readUInt16LE(p + 28), at = task.readUInt32LE(p + 42), name = task.toString('utf8', p + 46, p + 46 + n), from = at + 30 + task.readUInt16LE(at + 26) + task.readUInt16LE(at + 28); if (task.readUInt16LE(p + 10)) throw new Error(`${name} is compressed`); parts[name] = task.subarray(from, from + size).toString('base64'); p += 46 + n + task.readUInt16LE(p + 30) + task.readUInt16LE(p + 32); }
const json = { FACE_MODEL: ['models/face.json', parts], HEAD_MODEL: ['models/head.json', { head: (await readFile(new URL('data/head.bin', root))).toString('base64') }] };
await mkdir(out('models/'), { recursive: true }); let list = '// Made by tools/assets.mjs. `size` drives the progress bar.\n';
for (const [k, [path, value]] of Object.entries(json)) { const s = JSON.stringify(value); await writeFile(out(path), s); list += `export const ${k} = '${path}?size=${s.length}';\n`; }
await writeFile(new URL('src/data/assets.ts', root), list);

// All text on screen comes from our own sources, so the font only needs those characters: 2 MB → one small file.
let text = String.fromCharCode(...Array.from({ length: 95 }, (_, i) => i + 32)) + '·–−±×→°²“”‘’…';
for (const f of await readdir(new URL('src/', root), { recursive: true })) if (/\.tsx?$/.test(f)) text += await readFile(new URL(`src/${f}`, root), 'utf8');
await writeFile(out('pretendard.woff2'), await subsetFont(await readFile(pkg('pretendard/dist/web/variable/woff2/PretendardVariable.woff2')), [...new Set(text)].join(''), { targetFormat: 'woff2' }));
