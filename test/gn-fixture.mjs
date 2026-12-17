// テスト用の小さな .goodnotes(ZIP + protobuf)を作る。test/goodnotes.test.mjs・test/native-e2e.cjs で使う
export const enc = new TextEncoder();
export const cat = (...parts) => {
  const out = new Uint8Array(parts.reduce((a, p) => a + p.length, 0));
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
};
const vint = (n) => { const b = []; do { let c = n % 128; n = Math.floor(n / 128); if (n) c |= 128; b.push(c); } while (n); return new Uint8Array(b); };
// protobuf のフィールド: 数は varint、文字列・バイト列は長さ付き、[f32, x] は 4バイトの float
export function msg(fields) {
  return cat(...fields.map(([f, v]) => {
    if (typeof v === 'number') return cat(vint(f * 8), vint(v));
    if (Array.isArray(v) && v[0] === 'f32') { const b = new Uint8Array(4); new DataView(b.buffer).setFloat32(0, v[1], true); return cat(vint(f * 8 + 5), b); }
    const b = typeof v === 'string' ? enc.encode(v) : v;
    return cat(vint(f * 8 + 2), vint(b.length), b);
  }));
}
export const recs = (...ms) => cat(...ms.map((m) => cat(vint(m.length), m)));
// 何も圧縮しない ZIP(取り込み側は CRC を見ない)
export function zipOf(entries) {
  const locals = [], centrals = [];
  let off = 0;
  for (const [name, data] of entries) {
    const n = enc.encode(name);
    const lh = new Uint8Array(30), ch = new Uint8Array(46);
    const l = new DataView(lh.buffer), c = new DataView(ch.buffer);
    l.setUint32(0, 0x04034b50, true); l.setUint32(18, data.length, true); l.setUint32(22, data.length, true); l.setUint16(26, n.length, true);
    c.setUint32(0, 0x02014b50, true); c.setUint32(20, data.length, true); c.setUint32(24, data.length, true); c.setUint16(28, n.length, true); c.setUint32(42, off, true);
    locals.push(lh, n, data);
    centrals.push(ch, n);
    off += 30 + n.length + data.length;
  }
  const cd = cat(...centrals);
  const end = new Uint8Array(22), e = new DataView(end.buffer);
  e.setUint32(0, 0x06054b50, true); e.setUint16(8, entries.length, true); e.setUint16(10, entries.length, true); e.setUint32(12, cd.length, true); e.setUint32(16, off, true);
  return cat(...locals, cd, end);
}
// 線を1本引いただけの PDF(白紙ではない)
export const PDF = enc.encode('%PDF-1.3\n1 0 obj << /Length 16 >> stream\n0 0 m 10 10 l S\nendstream endobj\n%%EOF\n');
export const PAGE = '11111111-1111-1111-1111-111111111111', PAPER = '22222222-2222-2222-2222-222222222222';
export const ATT = '33333333-3333-3333-3333-333333333333', FILE = '44444444-4444-4444-4444-444444444444';
// 文書の名前・用紙(添付ID ATT の1ページ目)・ページ1枚の変更記録。extra = ほかのレコード
export function events(extra = []) {
  return recs(
    msg([[1, 'x'], [30, msg([[2, msg([[1, '骨まとめ']])]])]]),
    msg([[1, PAPER], [2, msg([[2, PAPER], [4, ATT], [5, 1], [8, msg([[1, ['f32', 600]], [2, ['f32', 800]]])]])]]),
    msg([[1, PAGE], [54, msg([[2, PAGE], [3, msg([[1, PAPER], [2, msg([[1, 1]])]])], [4, msg([[1, 'a'], [2, msg([[1, 1]])]])]])]]),
    ...extra,
  );
}
