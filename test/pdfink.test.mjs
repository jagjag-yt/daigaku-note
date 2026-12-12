import test from 'node:test';
import assert from 'node:assert/strict';
import { extractInk, tokenize } from '../js/pdfink.js';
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
