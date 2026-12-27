export type Parts = Record<string, Uint8Array<ArrayBuffer>>;

/** Binary assets travel as JSON ({ name: base64 }, made by tools/assets.mjs): some hosts serve only well-known file types. */
export async function loadParts(path: string, onProgress: (ratio: number) => void = () => {}): Promise<Parts> {
  const r = await fetch(new URL(path, document.baseURI)); if (!r.ok || !r.body) throw new Error(`fetch ${path}: ${r.status}`);
  const total = Number(new URLSearchParams(path.split('?')[1]).get('size')) || 1, reader = r.body.pipeThrough(new TextDecoderStream()).getReader(), text: string[] = []; let n = 0; // the size is in the address: compressed replies carry no usable length
  for (;;) { const { done, value } = await reader.read(); if (done) break; text.push(value); n += value.length; onProgress(Math.min(1, n / total)); }
  return Object.fromEntries(Object.entries(JSON.parse(text.join('')) as Record<string, string>).map(([k, v]) => { const s = atob(v), out = new Uint8Array(s.length); for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i); return [k, out]; }));
}

const TABLE = Uint32Array.from({ length: 256 }, (_, i) => { for (let k = 0; k < 8; k++) i = i & 1 ? (i >>> 1) ^ 0xedb88320 : i >>> 1; return i; });
const crc32 = (d: Uint8Array) => { let c = ~0; for (let i = 0; i < d.length; i++) c = (c >>> 8) ^ TABLE[(c ^ d[i]) & 255]; return ~c >>> 0; };
/** MediaPipe reads its models from one uncompressed ZIP container with 16-byte aligned entries. */
export function taskBundle(parts: Parts): Uint8Array<ArrayBuffer> {
  const names = Object.keys(parts), enc = new TextEncoder(), out = new Uint8Array(names.reduce((s, n) => s + parts[n].length + 2 * n.length + 30 + 46 + 32, 22)), v = new DataView(out.buffer), at: number[] = []; let p = 0;
  const fields = (n: string, extra: number) => { const crc = crc32(parts[n]), size = parts[n].length; for (const [x, w] of [[20, 2], [0, 2], [0, 2], [0, 2], [33, 2], [crc, 4], [size, 4], [size, 4], [n.length, 2], [extra, 2]] as const) { w === 2 ? v.setUint16(p, x, true) : v.setUint32(p, x, true); p += w; } };
  for (const n of names) { at.push(p); v.setUint32(p, 0x04034b50, true); p += 4; const pad = (16 - ((at.at(-1)! + 30 + n.length) % 16)) % 16; fields(n, pad); out.set(enc.encode(n), p); p += n.length + pad; out.set(parts[n], p); p += parts[n].length; }
  const dir = p; names.forEach((n, i) => { v.setUint32(p, 0x02014b50, true); v.setUint16(p + 4, 20, true); p += 6; fields(n, 0); p += 10; v.setUint32(p, at[i], true); p += 4; out.set(enc.encode(n), p); p += n.length; });
  const size = p - dir; v.setUint32(p, 0x06054b50, true); v.setUint16(p + 8, names.length, true); v.setUint16(p + 10, names.length, true); v.setUint32(p + 12, size, true); v.setUint32(p + 16, dir, true);
  return out.subarray(0, p + 22);
}
