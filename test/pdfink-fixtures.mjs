// js/pdfink.js のテスト用の PDF(test/pdfink.test.mjs・test/goodnotes.test.mjs で使う)
import fs from 'node:fs';

// pdf-lib は vendor の UMD を使う
globalThis.self = globalThis;
if (!globalThis.PDFLib) (0, eval)(fs.readFileSync(new URL('../vendor/pdf-lib.min.js', import.meta.url), 'utf8'));
export const L = globalThis.PDFLib;
const enc = new TextEncoder();

// iPad の GoodNotes が書き出す形の PDF を作る(実物の内容ストリームと同じ並び)
export async function gnPdf(content, { w = 455.04, h = 587.52, annots = null, rotate = 0, extra = {} } = {}) {
  const doc = await L.PDFDocument.create();
  const page = doc.addPage([w, h]);
  const ctx = doc.context;
  const icc = ctx.register(ctx.flateStream(new Uint8Array(16), { N: 3 }));
  page.node.set(L.PDFName.of('Resources'), ctx.obj({
    ColorSpace: { Cs1: [L.PDFName.of('ICCBased'), icc] },
    ExtGState: { Gs1: { CA: 0.5 }, Gs2: { BM: L.PDFName.of('Multiply') }, Gs3: { CA: 0 }, ...extra },
  }));
  page.node.set(L.PDFName.of('Contents'), ctx.register(ctx.flateStream(enc.encode(content))));
  if (annots) page.node.set(L.PDFName.of('Annots'), ctx.obj(annots.map((a) => ctx.register(ctx.obj(a)))));
  if (rotate) page.setRotation(L.degrees(rotate));
  return doc.save();
}
export const S = '0.5454546 0 0 -0.5454546 0';
// 印刷された部分(背景)+ 黒いペン2本 + 水色の蛍光ペン1本 + 透明な四角(手書きではない)
export const INK = `q 0 0 455.04 587.52 re W n 0.9 0.9 0.9 rg 10 10 100 100 re f Q
q 1.818898 w 1 J 1 j /Cs1 CS 0 0 0 SC
q ${S} 587.52 cm 100 100 m 110 100 120 110 130 120 c S Q
q ${S} 587.52 cm 200 200 m 210 210 l S Q
Q
24 w /Cs1 CS 0 1 1 SC /Gs1 gs /Gs2 gs q ${S} 587.52 cm 300 300 m 320 300 340 300 360 300 c S Q
/Gs3 gs q ${S} 587.52 cm 0 0 m 50 0 l S Q
`;

