import test from 'node:test';
import assert from 'node:assert/strict';
import { extractInk, tokenize, mayHaveInk } from '../js/pdfink.js';
import { L, gnPdf, INK, S } from './pdfink-fixtures.mjs';

const enc = new TextEncoder();

async function contentOf(data) {
  const doc = await L.PDFDocument.load(data);
  const node = doc.getPages()[0].node;
  const c = doc.context.lookup(node.get(L.PDFName.of('Contents')));
  return new TextDecoder('latin1').decode(L.decodePDFRawStream(c).decode());
}

test('GoodNotes の手書き(q 縮尺 cm 道のり S Q)を線にして、PDF から取り除く', async () => {
  const r = await extractInk(L, await gnPdf(INK));
  assert.ok(r);
  const p = r.pages[0];
  assert.equal(p.w, 455.04);
  assert.equal(p.lines.length, 3);
  const [a, b, m] = p.lines;
  assert.equal(a.color, '#000000');
  assert.equal(a.marker, false);
  assert.ok(Math.abs(a.width - 1.818898 * 72 / 132) < 1e-3);
  // 座標: GoodNotes の (100, 100) → ページ左上から (54.5, 54.5) pt
  assert.ok(Math.abs(a.line[0][0] - 100 * 72 / 132) < 1e-3 && Math.abs(a.line[0][1] - 100 * 72 / 132) < 1e-3);
  const end = a.line[a.line.length - 1];
  assert.ok(Math.abs(end[0] - 130 * 72 / 132) < 1e-3 && Math.abs(end[1] - 120 * 72 / 132) < 1e-3);
  assert.equal(b.line.length, 2);
  assert.equal(m.color, '#00ffff');
  assert.equal(m.marker, true);
  assert.ok(Math.abs(m.width - 24 * 72 / 132) < 1e-3);
  const left = await contentOf(r.data);
  assert.ok(!/ S Q/.test(left.replace(/0 0 m 50 0 l S Q/, '')), '手書きは残さない: ' + left);
  assert.match(left, /100 100 re f/); // 印刷された部分は残す
  assert.match(left, /0 0 m 50 0 l S Q/); // 透明な線(CA 0)は線にしない
});

test('手書きの形に合わないもの(太さの変わる塗り・縮尺の違う線)は背景のまま', async () => {
  const c = `q 1 w 0 0 0 RG q 0.5 0 0 -0.5 0 587 cm 1 1 m 9 9 l S Q
q ${S} 587.52 cm 1 1 m 9 9 l 5 5 10 10 re S Q
q ${S} 587.52 cm 1 1 m 9 9 l f Q Q
0 0 0 rg 10 10 m 20 20 l 15 25 l f`;
  assert.equal(await extractInk(L, await gnPdf(c)), null);
});

test('RG・G の色と、q の外の太さの引き継ぎ', async () => {
  const c = `2 w 1 0 0 RG q ${S} 100 cm 0 0 m 10 0 l S Q 0.5 G q ${S} 100 cm 0 10 m 10 10 l S Q`;
  const r = await extractInk(L, await gnPdf(c, { h: 100 }));
  assert.deepEqual(r.pages[0].lines.map((l) => l.color), ['#ff0000', '#808080']);
  assert.ok(r.pages[0].lines.every((l) => Math.abs(l.width - 2 * 72 / 132) < 1e-6));
});

test('/Ink の注釈を線にして、注釈から取り除く(ほかの注釈は残す)', async () => {
  const r = await extractInk(L, await gnPdf('', {
    h: 500,
    annots: [
      { Type: 'Annot', Subtype: 'Ink', Rect: [0, 0, 100, 100], InkList: [[10, 490, 20, 480, 30, 470]], C: [1, 0, 0], BS: { W: 3 } },
      { Type: 'Annot', Subtype: 'Stamp', Rect: [0, 0, 10, 10] },
    ],
  }));
  const [l] = r.pages[0].lines;
  assert.equal(l.color, '#ff0000');
  assert.equal(l.width, 3);
  assert.deepEqual(l.line, [[10, 10], [20, 20], [30, 30]]);
  const doc = await L.PDFDocument.load(r.data);
  const annots = doc.context.lookup(doc.getPages()[0].node.get(L.PDFName.of('Annots')));
  assert.equal(annots.size(), 1);
});

test('回したページは扱わない', async () => {
  assert.equal(await extractInk(L, await gnPdf(INK, { rotate: 90 })), null);
});

test('字句: 文字列・16進・埋め込み画像の中は演算子にしない', () => {
  const T = tokenize(enc.encode('(a S) (b\\) q Q) <4142> BI /W 1 ID \x00q S Q EI q'));
  assert.deepEqual(T.filter((t) => t.k === 'o').map((t) => t.v), ['BI', 'ID', 'EI', 'q']);
});

const ink1 = (m = `${S} 587.52`) => `q ${m} cm 100 100 m 120 100 l S Q`;

test('投げ縄で動かした線(行列に移動が入る)も手書きにする', async () => {
  const r = await extractInk(L, await gnPdf(`1 w 0 0 0 RG ${ink1('0.5454546 0 0 -0.5454546 6.023 569.451')}`));
  const [l] = r.pages[0].lines;
  assert.ok(Math.abs(l.line[0][0] - (6.023 + 100 * 72 / 132)) < 1e-3);
  assert.ok(Math.abs(l.line[0][1] - (587.52 - 569.451 + 100 * 72 / 132)) < 1e-3);
});

test('外側の cm の中にある手書き: 座標と太さに外側の倍率も掛ける', async () => {
  const r = await extractInk(L, await gnPdf(`q 2 0 0 2 0 -587.52 cm 1 w 0 0 0 RG ${ink1()} Q`));
  const [l] = r.pages[0].lines;
  assert.ok(Math.abs(l.width - 2 * 72 / 132) < 1e-3);
  // (100,100) → cm で (54.5, 533) → 外側で (109, 478.6) → 上から 587.52-478.6
  assert.ok(Math.abs(l.line[0][0] - 2 * 100 * 72 / 132) < 1e-3);
  assert.ok(Math.abs(l.line[0][1] - (587.52 - (2 * (587.52 - 100 * 72 / 132) - 587.52))) < 1e-3);
});

test('切り抜きの中・破線・柔らかいマスクの線は背景に残す。ページ全体の切り抜きはかまわない', async () => {
  assert.equal(await extractInk(L, await gnPdf(`q 0 0 10 10 re W n 0 0 0 RG ${ink1()} Q`)), null);
  assert.equal(await extractInk(L, await gnPdf(`q [3 3] 0 d 0 0 0 RG ${ink1()} Q`)), null);
  assert.ok(await extractInk(L, await gnPdf(`q 0 0 455.04 587.52 re W n 0 0 0 RG ${ink1()} Q`)));
  assert.ok(await extractInk(L, await gnPdf(`q [] 0 d 0 0 0 RG ${ink1()} Q`)));
});

test('あとから不透明な塗りが重なる手書きは残す(重ならないもの・半透明の塗りはかまわない)', async () => {
  const over = `0 0 0 RG ${ink1()} 1 1 1 rg 40 510 40 40 re f`; // (54.5, 587.52-54.5) の近く
  assert.equal(await extractInk(L, await gnPdf(over)), null);
  assert.ok(await extractInk(L, await gnPdf(`0 0 0 RG ${ink1()} 1 1 1 rg 300 10 20 20 re f`)));
  assert.ok(await extractInk(L, await gnPdf(`0 0 0 RG ${ink1()} /Gs1 gs 1 1 1 rg 40 510 40 40 re f`.replace('/Gs1', '/Gs4'), { extra: { Gs4: { ca: 0.3 } } })));
});

test('CMYK・パターン・gs の LW', async () => {
  let r = await extractInk(L, await gnPdf(`0 0 0 1 K ${ink1()}`));
  assert.equal(r.pages[0].lines[0].color, '#000000');
  assert.equal(await extractInk(L, await gnPdf(`/Pattern CS /P1 SCN ${ink1()}`)), null);
  r = await extractInk(L, await gnPdf(`/Gs5 gs 0 0 0 RG ${ink1()}`, { extra: { Gs5: { LW: 11 } } }));
  assert.ok(Math.abs(r.pages[0].lines[0].width - 6) < 1e-3);
});

test('手書きを除いた PDF に、元の内容ストリーム(手書きのデータ)を残さない', async () => {
  const many = Array.from({ length: 300 }, (_, i) => `q ${S} 587.52 cm ${i} 10 m ${i + 3} 20 l S Q`).join('\n');
  const src = await gnPdf(`q 0.9 g 0 0 10 10 re f Q 0 0 0 RG ${many}`);
  const r = await extractInk(L, src);
  assert.equal(r.pages[0].lines.length, 300);
  assert.ok(r.data.length < src.length, `${r.data.length} < ${src.length}`);
  const doc = await L.PDFDocument.load(r.data);
  for (const [, obj] of doc.context.enumerateIndirectObjects()) {
    if (obj instanceof L.PDFRawStream) assert.ok(!/ S Q/.test(new TextDecoder('latin1').decode(L.decodePDFRawStream(obj).decode())));
  }
});

test('Contents が配列・Resources を親から受け継ぐ・CropBox の原点が 0 でない', async () => {
  const doc = await L.PDFDocument.create();
  const page = doc.addPage([500, 700]);
  const ctx = doc.context;
  page.setCropBox(50, 100, 400, 500);
  page.node.delete(L.PDFName.of('Resources'));
  ctx.lookup(page.node.get(L.PDFName.of('Parent'))).set(L.PDFName.of('Resources'), ctx.obj({ ExtGState: { M: { BM: L.PDFName.of('Multiply') } } }));
  const a = ctx.register(ctx.flateStream(enc.encode('1 0 0 RG /M gs')));
  const b = ctx.register(ctx.flateStream(enc.encode(`q ${S} 700 cm 200 200 m 210 200 l S Q`)));
  page.node.set(L.PDFName.of('Contents'), ctx.obj([a, b]));
  const r = await extractInk(L, await doc.save());
  const p = r.pages[0];
  assert.equal(p.w, 400);
  const [l] = p.lines;
  assert.equal(l.marker, true);
  assert.equal(l.color, '#ff0000');
  // PDF の (109.1, 590.9) → 見える範囲(x 50〜450, y 100〜600)の左上から (59.1, 9.1)
  assert.ok(Math.abs(l.line[0][0] - (200 * 72 / 132 - 50)) < 1e-3);
  assert.ok(Math.abs(l.line[0][1] - (600 - (700 - 200 * 72 / 132))) < 1e-3);
});

test('埋め込み画像やコメントの中の「S Q」は手書きと間違えない', async () => {
  const c = `% q ${S} 587.52 cm 1 1 m 2 2 l S Q\nBI /W 1 /H 1 /BPC 8 /CS /G ID \x01 q S Q EI\n0 0 0 RG ${ink1()}`;
  const r = await extractInk(L, await gnPdf(c));
  assert.equal(r.pages[0].lines.length, 1);
});

test('手書きのない PDF は pdf-lib で読まずに終える', async () => {
  assert.equal(await mayHaveInk(await gnPdf('0 0 m 10 10 l S')), false);
  assert.equal(await mayHaveInk(await gnPdf(ink1())), true);
});

test('手書きのあとの筆の線(手書きの行列の中の塗り)や小さな点は、手書きを覆うものとみなさない', async () => {
  const brush = `0 0 0 RG ${ink1()} 0 0 0 rg q ${S} 587.52 cm 90 90 m 140 90 l 140 130 l 90 130 l f Q`;
  assert.equal((await extractInk(L, await gnPdf(brush))).pages[0].lines.length, 1);
  const dot = `0 0 0 RG ${ink1()} 0 0 0 rg 55 530 3 3 re f`;
  assert.equal((await extractInk(L, await gnPdf(dot))).pages[0].lines.length, 1);
});

test('穴のある切り抜きは、ページ全体の切り抜きとみなさない', async () => {
  assert.equal(await extractInk(L, await gnPdf(`q 0 0 455.04 587.52 re 50 520 40 40 re W* n 0 0 0 RG ${ink1()} Q`)), null);
});

test('見える範囲の外の線は取り出さない', async () => {
  assert.equal(await extractInk(L, await gnPdf(`0 0 0 RG q ${S} 587.52 cm 2000 100 m 2010 100 l S Q`)), null);
});

test('フォーム(Do)は /BBox の範囲だけを覆うものとみなす', async () => {
  const doc = await L.PDFDocument.create();
  const page = doc.addPage([455.04, 587.52]);
  const ctx = doc.context;
  const form = (bbox) => ctx.register(ctx.flateStream(enc.encode('0 0 0 rg 0 0 10 10 re f'), { Type: 'XObject', Subtype: 'Form', BBox: bbox }));
  page.node.set(L.PDFName.of('Resources'), ctx.obj({ XObject: { Far: form([0, 0, 10, 10]), Near: form([0, 0, 100, 100]) } }));
  const run = async (name, at) => {
    page.node.set(L.PDFName.of('Contents'), ctx.register(ctx.flateStream(enc.encode(`0 0 0 RG ${ink1()} q 1 0 0 1 ${at} cm /${name} Do Q`))));
    return extractInk(L, await doc.save());
  };
  assert.ok(await run('Far', '300 10')); // 離れた所のフォーム
  assert.equal(await run('Near', '0 480'), null); // 手書きに重なるフォーム
});

test('下見: 圧縮したデータの最後のバイトが改行でも、手書きのない PDF は「なし」と答える', async () => {
  const zlib = await import('node:zlib');
  let body, k = 0;
  do { body = zlib.deflateSync(Buffer.from(`0 0 m ${k++} 10 l S`)); } while (body[body.length - 1] !== 0x0a);
  const head = Buffer.from('%PDF-1.4\n4 0 obj\n<< /Filter /FlateDecode /Length 5 0 R >>\nstream\n');
  const pdf = new Uint8Array(Buffer.concat([head, body, Buffer.from('\nendstream\nendobj\n5 0 obj ' + body.length + ' endobj\n%%EOF\n')]));
  assert.equal(await mayHaveInk(pdf), false);
});

test('手書きの行列の中でも、塗りつぶした四角(答えを隠す帯など)は手書きを覆うものとみなす', async () => {
  const hide = `0 0 0 RG ${ink1()} 1 0 0 rg q ${S} 587.52 cm 80 80 m 200 80 l 200 160 l 80 160 l h f Q`;
  assert.equal(await extractInk(L, await gnPdf(hide)), null);
});

test('下見: 長さが参照(/Length 15 0 R)でも読み違えない', async () => {
  const zlib = await import('node:zlib');
  const body = zlib.deflateSync(Buffer.from('0 0 m 10 10 l S'));
  const head = Buffer.from('%PDF-1.4\n4 0 obj\n<< /Filter /FlateDecode /Length 15 0 R >>\nstream\n');
  const pdf = new Uint8Array(Buffer.concat([head, body, Buffer.from('\nendstream\nendobj\n15 0 obj ' + body.length + ' endobj\n%%EOF\n')]));
  assert.equal(await mayHaveInk(pdf), false);
});

test('手書きの行列の中の、四角をいくつも並べた塗りも覆うものとみなす', async () => {
  const rects = [0, 1, 2, 3].map((k) => `${80 + k * 130} 80 110 110 re`).join(' ');
  assert.equal(await extractInk(L, await gnPdf(`0 0 0 RG ${ink1()} 1 0 0 rg q ${S} 587.52 cm ${rects} f Q`)), null);
});

test('下見: /Filter が参照で読めないときは、念のため「あり」と答える', async () => {
  const zlib = await import('node:zlib');
  const body = zlib.deflateSync(Buffer.from('0 0 m 10 10 l S'));
  const pdf = new Uint8Array(Buffer.concat([Buffer.from('%PDF-1.4\n4 0 obj\n<< /Filter 7 0 R /Length ' + body.length + ' >>\nstream\n'), body, Buffer.from('\nendstream\nendobj\n%%EOF\n')]));
  assert.equal(await mayHaveInk(pdf), true);
});
