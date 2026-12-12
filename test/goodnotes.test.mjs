import test from 'node:test';
import assert from 'node:assert/strict';
import { _test } from '../js/goodnotes.js';
import { widthAt } from '../js/model.js';
import { register } from 'node:module';
const { strokeLine, fillStroke, bv41 } = _test;
const real = (b64) => bv41(new Uint8Array(Buffer.from(b64, 'base64')));
// 実物(GoodNotes で書いた見本 sample2.goodnotes から、圧縮されたままの線のデータ)
const REAL_PENCIL = 'YnY0MTUFAACvAwAA8AR0cGwANQUAAHZ1QSh2KUEoUyh1AQAWKQsAAgIABBEAAAgABCgAAAwAAjAAAAoAsHUpAAEAH4/HPxsAAQAfAQIAIvIVAAAdV5JCJsUuQ4mwDD/JZ/4+AACAPxoAAABni6zleCeQQlyDHABATmIAPxwAYrMEkEJFfxQAIkx8FACiHNMu/DXsj0JkfBgAIkqWGABTnkSQQpBAACKllxQAonpH5e8InZBCu4osACL/mBgAYqWhlEIl3hQAIr+oFACxH7tOpkKmmEKPMS+gACJ/uBgAYvXjnkJKkhQAE6YUAKKjMVWsqCGlQgTzGAATzhgAcejBrUI+CzBAABPSFACiufmCJyditkJ4IxgAE9YYAGKOcMBCTsdAAAQUAKLeBHs99H7KQiRrGAAT1ywAarAg1EL/LhQAoqv+t3Ftwt1C2vLIAAQsAGrSZ+dC1uwUAKr+kS2TNg3xQtLmGABqujX7Qn7tFACqmho6jh+vAkMq9BgAYjLRB0NiA4QAMVxjAqABooQAnw9F8wxDmxIYADHjDQQYAGJCJRJDIBQUADENjwYUAKIzHTmOPlcXQ6YVGAAxNxAJGABiaLYcQ2zxbAAxItcLFACi0WCyopIVIkMzzRgAMQ+eDhgAYoSAJ0MGuxQAMbQjERQAojEYjqd16yxD2agYADFYqRMYAGKo/C9DCKcUADFqEBUUAKLAqa803A0zQzalGAAxencWGABT4WU6Q4QcATGEthkUAKJtnlHg5r1BQ9EnsAAxlPUcGABixn5MQzyxFAAxZrAgFACxA++v56Y/V0OoOjDcAjExayQYAGL8kmFD+H4UADHxHycUAKJKWmEzUuZrQ0jDGAAxsNQpGABx+Hp1Qxs5MUAAMYD3KxQAouNUTSueD39D7q4YADFPGi4YAHF29oFDbiIyLAAxyVkvFACi+MlcXR5lhEPtlRgAMUKZMBgAcRzYhUPkFTMsADH2NTEUAKI2HdktGkuHQ9uVGAAiqtIYAHGQ7YhDyg80LAAxmlAyLACikPDTwweQikO4iRgAIorOGABijNGLQ9jIFAAx6D4zLACxIIF/YxATjUP4BzVEACJFrxgAYlj3jUOYZRQAMU8jNCwAom494sOg245DN8MYACJZlxgAcb+Gj0NOXjZAADEyGzUsAKKzz9vp3jGQQ2T5GAAiC58YAHH4P5BDhR43LAAiM90UAKIFE5GVslOQQ3ZSGAAxWxs2RABi1tyPQwFFFACAV102P83MDD/MBAcCAFAAAAAAAGJ2NCQ=';
const REAL_EMPTY = 'YnY0MT4AAAAzAAAA8wZ0cGwAPgAAAHZ1QSh2KUEoUyh1dSkIAAAKANd2QShmKQACAB+Pxz8AAQBgAQAAAAAAYnY0JA==';


// tpl 形式の線のデータを作る。parts = [['v', 2], ['u', 1.5], ['A(v)', [0, 1]], ['A(u)', [...]], ...]
function tpl(parts) {
  const sig = parts.map((p) => p[0]).join('');
  const body = [];
  const u16 = (n) => { const b = new Uint8Array(2); new DataView(b.buffer).setUint16(0, n, true); body.push(...b); };
  const u32 = (n) => { const b = new Uint8Array(4); new DataView(b.buffer).setUint32(0, n, true); body.push(...b); };
  const f32 = (n) => { const b = new Uint8Array(4); new DataView(b.buffer).setFloat32(0, n, true); body.push(...b); };
  for (const [t, v] of parts) {
    if (t === 'v') u16(v);
    else if (t === 'u') f32(v);
    else {
      const inner = t.replace(/^A\(|\)$/g, '').replace(/^S\(|\)$/g, '');
      const per = inner === 'v' ? 1 : inner.length;
      u32(v.length / per);
      for (const x of v) (inner === 'v' ? u16 : f32)(x);
    }
  }
  const head = [...'tpl'].map((c) => c.charCodeAt(0));
  const out = new Uint8Array(8 + sig.length + 1 + body.length);
  out.set(head, 0);
  out.set([...sig].map((c) => c.charCodeAt(0)), 8);
  out.set(body, 8 + sig.length + 1);
  return out;
}

const pen = (prefix) => tpl([...prefix, ['A(v)', [0, 1]], ['A(u)', [10, 20, 0.5]], ['A(u)', [15, 20, 0.6, 20, 20, 0.7]], ['A(v)', []], ['A(v)', []], ['A(u)', []], ['A(u)', []], ['A(u)', []], ['A(u)', []], ['A(v)', []]]);

test('ふつうのペン: 半径の2倍を太さにする', () => {
  const r = strokeLine(pen([['v', 2]]));
  assert.equal(r.width, 0);
  assert.deepEqual(r.line[0].map((x) => +x.toFixed(3)), [10, 20, 1]);
  const last = r.line[r.line.length - 1];
  assert.deepEqual(last.map((x) => +x.toFixed(3)), [20, 20, 1.4]);
});

test('先頭に値が1つ多いペン(ペン種別4)も読める(並び順はどちらでも)', () => {
  for (const prefix of [[['u', -1], ['v', 2]], [['v', 2], ['u', -1]]]) {
    const r = strokeLine(pen(prefix));
    assert.ok(r && r.line.length > 1);
    assert.deepEqual(r.line[0].map((x) => +x.toFixed(3)), [10, 20, 1]);
  }
  // 先頭の値が3つ以上、または先頭に並びが来る形は知らない形として扱う
  assert.equal(strokeLine(pen([['v', 2], ['u', -1], ['u', 0]])), null);
  assert.equal(strokeLine(pen([['A(v)', [1]], ['v', 2]])), null);
});

test('実物の鉛筆: 基本の太さで書き、書き終わりで筆圧が下がると細くなる。かきためノートの線にしても太さが戻る', () => {
  const got = strokeLine(real(REAL_PENCIL));
  assert.ok(got.line.length > 100);
  const ws = got.line.map((q) => q[2]);
  assert.equal(+Math.max(...ws).toFixed(3), 1.559);
  assert.ok(ws[ws.length - 1] < 1.2); // 最後の点は筆圧 0.55
  const s = fillStroke({ tool: 'pen', width: 1.6, pr: false, pts: [] }, got);
  assert.equal(s.pr, true);
  for (let i = 0; i < got.line.length; i++) {
    assert.ok(Math.abs(widthAt(s, s.pts[i * 3 + 2]) - got.line[i][2]) < 0.02, `点 ${i} の太さ`);
  }
});

test('鉛筆: 筆圧が 1 を超える値で入っていても、線の中のいちばん強いところを基本の太さにする', () => {
  const raw = tpl([['v', 1], ['u', 2], ['A(v)', [0, 1]], ['A(S(uuuuu))', [0, 0, 3, 1, 4]], ['A(S(uuuuuuuuuuu))', [7, 5, 0, 3, 1, 2, 10, 0, 3, 1, 0]], ['A(S(uu))', []], ['A(v)', []], ['A(S(uu))', []], ['A(S(uuuu))', []], ['A(u)', []]]);
  const ws = strokeLine(raw).line.map((q) => q[2]);
  assert.equal(ws[0], 2);
  assert.ok(ws[Math.floor(ws.length / 2)] < 2 && ws[Math.floor(ws.length / 2)] > 0.6);
});

test('一定の太さの線は筆圧なしのまま', () => {
  const s = fillStroke({ tool: 'pen', width: 1.6, pr: false, pts: [] }, { line: [[0, 0, 1], [5, 5, 1]], width: 0 });
  assert.equal(s.pr, false);
  assert.equal(s.width, 1);
});

test('鉛筆: 太さは基本の太さ、筆圧で細くなる(方位角を太さと読まない)', () => {
  // 点 = (x, y, 方位角, 傾き, 筆圧)、区間 = (ID, 制御点5個, 終点5個)
  const raw = tpl([['v', 1], ['u', 2], ['A(v)', [0, 1]], ['A(S(uuuuu))', [0, 0, 3, 1, 1]], ['A(S(uuuuuuuuuuu))', [7, 5, 0, 3, 1, 1, 10, 0, 3, 1, 0]], ['A(S(uu))', []], ['A(v)', []], ['A(S(uu))', []], ['A(S(uuuu))', []], ['A(u)', []]]);
  const r = strokeLine(raw);
  assert.equal(r.line[0][2], 2); // 筆圧1 → 基本の太さ
  const last = r.line[r.line.length - 1];
  assert.equal(+last[0].toFixed(3), 10);
  assert.equal(+last[2].toFixed(3), 0.6); // 筆圧0 → 0.3倍
});

test('蛍光ペンなど: 太さは線全体で一定', () => {
  const raw = tpl([['v', 2], ['u', 24], ['A(v)', [0, 1]], ['A(S(uu))', [0, 0]], ['A(S(uuuu))', [5, 0, 10, 0]], ['v', 1], ['A(f)', []]]);
  const r = strokeLine(raw);
  assert.equal(r.width, 24);
  assert.ok(r.line.every((q) => q[2] === 24));
});

test('点のない線は「空」として返す(座標らしい値を探しに行かない)', () => {
  assert.deepEqual(strokeLine(real(REAL_EMPTY)), { empty: true });
  assert.deepEqual(strokeLine(tpl([['v', 2], ['A(v)', []], ['A(u)', []], ['A(u)', []], ['A(v)', []]])), { empty: true });
  assert.deepEqual(strokeLine(tpl([['v', 2], ['u', 1.5], ['A(v)', []], ['A(S(uu))', []], ['A(S(uuuu))', []], ['v', 1], ['A(f)', []]])), { empty: true });
});

test('形は分かったのに読めない線は bad(輪郭だけある線など)', () => {
  assert.deepEqual(strokeLine(tpl([['v', 2], ['A(v)', []], ['A(u)', []], ['A(u)', []], ['A(v)', [1]]])), { bad: true });
  assert.deepEqual(strokeLine(tpl([['v', 2], ['A(v)', [0, 1]], ['A(u)', [1, 2, 3]], ['A(u)', [1, 2]]])), { bad: true });
});

test('知らない形は null', () => {
  assert.equal(strokeLine(tpl([['v', 2], ['A(u)', [1, 2]]])), null);
});

// ---------- ファイル全体の取り込み(用紙の PDF の場所) ----------
// js/db.js(IndexedDB)を test/fake-db.mjs に差し替えて、importGoodnotes を Node で動かす
register('./webdav-hooks.mjs', import.meta.url);
const gn = () => import('../js/goodnotes.js?dev=gn');
const fakeDb = () => import('./fake-db.mjs?dev=gn');

const enc = new TextEncoder();
const cat = (...parts) => {
  const out = new Uint8Array(parts.reduce((a, p) => a + p.length, 0));
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
};
const vint = (n) => { const b = []; do { let c = n % 128; n = Math.floor(n / 128); if (n) c |= 128; b.push(c); } while (n); return new Uint8Array(b); };
// protobuf のフィールド: 数は varint、文字列・バイト列は長さ付き、[f32, x] は 4バイトの float
function msg(fields) {
  return cat(...fields.map(([f, v]) => {
    if (typeof v === 'number') return cat(vint(f * 8), vint(v));
    if (Array.isArray(v) && v[0] === 'f32') { const b = new Uint8Array(4); new DataView(b.buffer).setFloat32(0, v[1], true); return cat(vint(f * 8 + 5), b); }
    const b = typeof v === 'string' ? enc.encode(v) : v;
    return cat(vint(f * 8 + 2), vint(b.length), b);
  }));
}
const recs = (...ms) => cat(...ms.map((m) => cat(vint(m.length), m)));
// 何も圧縮しない ZIP(取り込み側は CRC を見ない)
function zipOf(entries) {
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
const PDF = enc.encode('%PDF-1.3\n1 0 obj << /Length 16 >> stream\n0 0 m 10 10 l S\nendstream endobj\n%%EOF\n');
const PAGE = '11111111-1111-1111-1111-111111111111', PAPER = '22222222-2222-2222-2222-222222222222';
const ATT = '33333333-3333-3333-3333-333333333333', FILE = '44444444-4444-4444-4444-444444444444';
// 文書の名前・用紙(添付ID ATT の1ページ目)・ページ1枚の変更記録。extra = ほかのレコード
function events(extra = []) {
  return recs(
    msg([[1, 'x'], [30, msg([[2, msg([[1, '骨まとめ']])]])]]),
    msg([[1, PAPER], [2, msg([[2, PAPER], [4, ATT], [5, 1], [8, msg([[1, ['f32', 600]], [2, ['f32', 800]]])]])]]),
    msg([[1, PAGE], [54, msg([[2, PAGE], [3, msg([[1, PAPER], [2, msg([[1, 1]])]])], [4, msg([[1, 'a'], [2, msg([[1, 1]])]])]])]]),
    ...extra,
  );
}
async function importZip(entries, name = '骨まとめ.goodnotes') {
  const { importGoodnotes } = await gn();
  const { allOps, hasFile } = await fakeDb();
  const { Recorder } = await import('../js/model.js');
  const buf = zipOf(entries);
  const r = await importGoodnotes({ name, arrayBuffer: async () => buf.buffer }, new Recorder('devgn' + Math.random().toString(36).slice(2, 6)));
  const page = (await allOps()).find((o) => o.n === r.noteId && o.t === 'page.add').p.page;
  return { r, page, hasFile };
}

test('取り込み: 添付のファイル名が添付IDと違っても、index.attachments.pb から用紙の PDF を見つける', async () => {
  const { r, page, hasFile } = await importZip([
    ['index.events.pb', events()],
    ['index.attachments.pb', recs(msg([[1, ATT], [2, 'attachments/' + FILE]]))],
    ['attachments/' + FILE, PDF],
  ]);
  assert.equal(r.title, '骨まとめ');
  assert.equal(page.bg.type, 'pdf');
  assert.equal(page.bg.page, 1);
  assert.ok(await hasFile(page.bg.hash));
  assert.equal(r.lostPages, 0);
});

test('取り込み: index.attachments.pb がなくても、変更記録の添付レコード(フィールド6)から見つける', async () => {
  const { page, r } = await importZip([
    ['index.events.pb', events([msg([[1, ATT], [6, msg([[1, ATT], [2, FILE], [5, PDF.length]])]])])],
    ['attachments/' + FILE, PDF],
  ]);
  assert.equal(page.bg.type, 'pdf');
  assert.equal(r.lostPages, 0);
});

test('取り込み: 添付のファイル名が添付IDと同じ古い形も読める', async () => {
  const { page } = await importZip([['index.events.pb', events()], ['attachments/' + ATT, PDF]]);
  assert.equal(page.bg.type, 'pdf');
});

test('取り込み: ZIP し直して中身が1段深くなったものも読める(__MACOSX は見ない)', async () => {
  const { page, r } = await importZip([
    ['__MACOSX/index.events.pb', enc.encode('ゴミ')], // 同じ深さで先に並んでいても使わない
    ['骨まとめ/index.events.pb', events()],
    ['骨まとめ/index.attachments.pb', recs(msg([[1, ATT], [2, 'attachments/' + FILE]]))],
    ['骨まとめ/attachments/' + FILE, PDF],
  ]);
  assert.equal(r.title, '骨まとめ');
  assert.equal(page.bg.type, 'pdf');
});

test('取り込み: 用紙の PDF が見つからないページは白紙にして、その数を返す', async () => {
  const { page, r } = await importZip([['index.events.pb', events()]]);
  assert.equal(page.bg.type, 'blank');
  assert.equal(r.lostPages, 1);
});

test('取り込み: index.attachments.pb の場所に無ければ、変更記録の添付レコードの名前で探す', async () => {
  const { page, r } = await importZip([
    ['index.events.pb', events([msg([[1, ATT], [6, msg([[1, ATT], [2, FILE]])]])])],
    ['index.attachments.pb', recs(msg([[1, ATT], [2, 'attachments/ないファイル']]))],
    ['attachments/' + FILE, PDF],
  ]);
  assert.equal(page.bg.type, 'pdf');
  assert.equal(r.lostPages, 0);
});

test('取り込み: 用紙の PDF が見つからないページの数は、ページごとに数える', async () => {
  const PAGE2 = '55555555-5555-5555-5555-555555555555';
  const { r } = await importZip([['index.events.pb', events([
    msg([[1, PAGE2], [54, msg([[2, PAGE2], [3, msg([[1, PAPER], [2, msg([[1, 1]])]])], [4, msg([[1, 'b'], [2, msg([[1, 1]])]])]])]]),
  ])]]);
  assert.equal(r.pages, 2);
  assert.equal(r.lostPages, 2);
});

// ---------- 用紙の PDF に焼き付いた手書き(js/pdfink.js) ----------
test('取り込み: 用紙の PDF に焼き付いた手書きを線にして、背景の PDF からは取り除く', async () => {
  const { gnPdf, INK } = await import('./pdfink-fixtures.mjs');
  const pdf = await gnPdf(INK);
  const { r, page } = await importZip([['index.events.pb', events()], ['attachments/' + ATT, pdf]]);
  assert.equal(r.strokes, 3);
  assert.equal(page.bg.type, 'pdf');
  const { allOps } = await fakeDb();
  const ss = (await allOps()).filter((o) => o.n === r.noteId && o.t === 'stroke.add').map((o) => o.p.s);
  assert.deepEqual(ss.map((s) => s.tool), ['pen', 'pen', 'marker']);
  const k = 600 / 455.04; // ページの幅(用紙 600)÷ PDF の幅
  assert.ok(Math.abs(ss[0].pts[0] - 100 * 72 / 132 * k) < 0.01);
  assert.ok(Math.abs(ss[0].width - 1.818898 * 72 / 132 * k) < 0.01);
  assert.equal(ss[2].color, '#00ffff');
});

test('PDF の手書きと同じ線が notes/ にもあれば、二重に足さない', () => {
  const { addPdfInk } = _test;
  const ops = [];
  const ink = { w: 100, lines: [
    { line: [[10, 10], [20, 20]], color: '#000000', width: 1, marker: false },
    { line: [[50, 50], [60, 60]], color: '#000000', width: 1, marker: false },
  ] };
  const note = { color: '#000000', pts: [10.5, 10.5, 0.5, 19.5, 20.5, 0.5] };
  assert.equal(addPdfInk(ops, 'n', 'p', ink, 100, [note]), 1);
  assert.equal(ops[0].p.s.pts[0], 50);
});

test('PDF の手書きを、画像などより下(z = -1)に置ける', () => {
  const ops = [];
  _test.addPdfInk(ops, 'n', 'p', { w: 100, lines: [{ line: [[1, 1], [5, 5]], color: '#000000', width: 1, marker: true }] }, 200, [], -1);
  assert.equal(ops[0].p.s.z, -1);
  assert.equal(ops[0].p.s.tool, 'marker');
  assert.equal(ops[0].p.s.pts[0], 2); // ページの幅 200 ÷ PDF の幅 100
});

test('取り込み: 手書きらしい PDF が壊れていても、元の PDF を背景にして取り込む', async () => {
  const bad = enc.encode('%PDF-1.3\n1 0 obj << /Length 60 >> stream\nq 0.5454546 0 0 -0.5454546 0 100 cm 1 1 m 2 2 l S Q\nendstream endobj\n%%EOF\n');
  const { page, r } = await importZip([['index.events.pb', events()], ['attachments/' + ATT, bad]]);
  assert.equal(page.bg.type, 'pdf');
  assert.equal(r.strokes, 0);
});

test('取り込み: テープ(フィールド20 に {1:{}})はマスキングテープにする。フィールド9 が空で入っていてもよい', async () => {
  const blob = new Uint8Array(Buffer.from(REAL_PENCIL, 'base64'));
  const red = msg([[1, ['f32', 1]], [2, ['f32', 0.37]], [3, ['f32', 0.4]], [4, ['f32', 1]]]);
  const stroke = (id, extra) => msg([[7, msg([[1, id], [2, blob], [4, red], [9, ''], ...extra])]]);
  const notes = recs(stroke('t1', [[20, msg([[1, '']])]]), stroke('p1', [[20, '']]));
  // 図形の線(フィールド9 に中身がある)は、フィールド20 があってもテープにしない
  const shape = msg([[7, msg([[1, 's1'], [4, red], [9, msg([[3, msg([[1, msg([[1, ['f32', 50]], [2, ['f32', 50]]])], [2, msg([[1, ['f32', 20]], [2, ['f32', 10]]])]])], [15, ['f32', 2]]])], [20, msg([[1, '']])]])]]);
  const { r } = await importZip([['index.events.pb', events()], ['notes/11111111-1111-1111-1111-111111111112', cat(notes, recs(shape))]]);
  const { allOps } = await fakeDb();
  const tools = (await allOps()).filter((o) => o.n === r.noteId && o.t === 'stroke.add').map((o) => o.p.s.tool);
  assert.deepEqual(tools, ['tape', 'pen', 'pen']);
});
