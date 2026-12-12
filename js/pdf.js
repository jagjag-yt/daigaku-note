// PDF の読み込み(pdf.js)と書き出し(pdf-lib)。どちらも使うときだけ読み込む。
import * as db from './db.js';
import { pagesOf, strokesOf, styleOf, bgOf, paintOrder } from './model.js';
import { centerline, outline, smoothClosedPath, linePath, variableWidth, dashArray, PENCIL_ALPHA } from './ink.js';
import { templatePrims, paperColor } from './templates.js';
import { isItem, itemRect, textPng } from './items.js';

let pdfjsP = null;
function pdfjs() {
  if (!pdfjsP) {
    pdfjsP = import('../vendor/pdf.min.mjs').then((lib) => {
      lib.GlobalWorkerOptions.workerSrc = new URL('../vendor/pdf.worker.min.mjs', import.meta.url).href;
      return lib;
    });
  }
  return pdfjsP;
}

let pdfLibP = null;
export function pdfLib() {
  if (!pdfLibP) {
    pdfLibP = new Promise((resolve, reject) => {
      if (globalThis.PDFLib) return resolve(globalThis.PDFLib);
      const s = document.createElement('script');
      s.src = new URL('../vendor/pdf-lib.min.js', import.meta.url).href;
      s.onload = () => resolve(window.PDFLib);
      s.onerror = reject;
      document.head.appendChild(s);
    }).catch((e) => { pdfLibP = null; throw e; }); // 読み込めなかったときは、次に呼んだときにやり直す
  }
  return pdfLibP;
}

export async function sha256(buf) {
  if (crypto.subtle) {
    const h = await crypto.subtle.digest('SHA-256', buf);
    return [...new Uint8Array(h)].map((b) => b.toString(16).padStart(2, '0')).join('');
  }
  return 'x' + Date.now().toString(36) + Math.random().toString(36).slice(2);
}

// 画像を1ページの PDF にする(自作テンプレート用)。長い辺を A4 の長い辺(842pt)に合わせる
export async function imageToPdf(file) {
  const L = await pdfLib();
  // 写真の向き(EXIF)に合わせ、長い辺を 2400px までに縮めてから入れる(容量とメモリを抑える)
  const bmp = await createImageBitmap(file, { imageOrientation: 'from-image' });
  const k0 = Math.min(1, 2400 / Math.max(bmp.width, bmp.height));
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(bmp.width * k0));
  c.height = Math.max(1, Math.round(bmp.height * k0));
  const ctx = c.getContext('2d');
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, c.width, c.height);
  ctx.drawImage(bmp, 0, 0, c.width, c.height);
  bmp.close?.();
  const png = file.type === 'image/png';
  const out = await new Promise((r) => c.toBlob(r, png ? 'image/png' : 'image/jpeg', 0.9));
  const doc = await L.PDFDocument.create();
  const bytes = new Uint8Array(await out.arrayBuffer());
  const img = png ? await doc.embedPng(bytes) : await doc.embedJpg(bytes);
  const k = 842 / Math.max(img.width, img.height);
  const w = img.width * k, h = img.height * k;
  doc.addPage([w, h]).drawImage(img, { x: 0, y: 0, width: w, height: h });
  return new File([await doc.save()], file.name.replace(/\.[^.]+$/, '') + '.pdf', { type: 'application/pdf' });
}

// PDF ファイルを保存し、ページの大きさの一覧を返す
export async function importPdf(file) {
  const buf = await file.arrayBuffer();
  const hash = await sha256(buf);
  if (!(await db.hasFile(hash))) {
    await db.putFile({ hash, name: file.name, type: 'application/pdf', data: new Blob([buf], { type: 'application/pdf' }) });
  }
  const lib = await pdfjs();
  const doc = await lib.getDocument({ data: new Uint8Array(buf.slice(0)), isEvalSupported: false }).promise;
  const sizes = [];
  for (let i = 1; i <= doc.numPages; i++) {
    const page = await doc.getPage(i);
    const vp = page.getViewport({ scale: 1 });
    sizes.push({ w: vp.width, h: vp.height });
  }
  docCache.set(hash, Promise.resolve(doc));
  return { hash, sizes };
}

const docCache = new Map();
async function loadDoc(hash) {
  if (!docCache.has(hash)) {
    docCache.set(hash, (async () => {
      const f = await db.getFile(hash);
      if (!f) throw new Error('PDFが見つかりません。同期ファイルに含まれていなかった可能性があります');
      const buf = await f.data.arrayBuffer();
      const lib = await pdfjs();
      return lib.getDocument({ data: new Uint8Array(buf), isEvalSupported: false }).promise;
    })());
  }
  return docCache.get(hash);
}

// renderPdfPage を取りやめる。PDF を読み込んでいる途中(描き始める前)でも効く
export function cancelPdfRender(holder) {
  if (!holder) return;
  holder.cancelled = true;
  holder.task?.cancel?.();
}

// 背景用キャンバスに PDF のページを描く。task.cancel() で中断できる。描き終えたら true、中断したら false。
// rot: ページを回したときの、元の PDF の向きに足す角度(90 の倍数)
// part: ページの一部だけを描くとき、その範囲(ページの幅・高さに対する割合 { x0, y0, x1, y1 })。
//   拡大したときに、見えている所だけを細かく描くのに使う
export async function renderPdfPage(canvas, hash, pageNo, holder, rot = 0, part = null) {
  const doc = await loadDoc(hash);
  const page = await doc.getPage(pageNo);
  if (holder?.cancelled) return false; // 描き始める前に取りやめた(cancelPdfRender)
  const rotation = (((page.rotate || 0) + rot) % 360 + 360) % 360;
  const vp1 = page.getViewport({ scale: 1, rotation });
  const fw = part ? part.x1 - part.x0 : 1;
  const vp = page.getViewport({ scale: canvas.width / (vp1.width * fw), rotation });
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  const opts = { canvasContext: ctx, viewport: vp };
  if (part) opts.transform = [1, 0, 0, 1, -part.x0 * vp.width, -part.y0 * vp.height];
  const task = page.render(opts);
  if (holder) holder.task = task;
  try {
    await task.promise;
    return true;
  } catch (e) {
    if (e && e.name === 'RenderingCancelledException') return false;
    throw e;
  }
}

function hexToRgb(hex) {
  const v = parseInt(hex.slice(1), 16);
  return [((v >> 16) & 255) / 255, ((v >> 8) & 255) / 255, (v & 255) / 255];
}

// PDF のページの文字(検索用)
export async function pdfPageText(hash, pageNo) {
  const doc = await loadDoc(hash);
  const page = await doc.getPage(pageNo);
  const tc = await page.getTextContent();
  return tc.items.map((i) => i.str).join(' ');
}

// ノートを PDF にする。PDF 由来のページは元の PDF をそのまま使い、その上に手書きをベクターで重ねる。
// pageIds: 書き出すページ(省略すると全部)
export async function exportPdf(note, pageIds = null) {
  const L = await pdfLib();
  const out = await L.PDFDocument.create();
  const srcDocs = new Map();
  const rgb = (hex) => L.rgb(...hexToRgb(hex));
  const images = new Map(); // 同じ画像は一度だけ埋め込む
  for (const pg of pagesOf(note).filter((p) => !pageIds || pageIds.includes(p.id))) {
    const bg = bgOf(pg);
    let page;
    if (bg && bg.type === 'pdf') { // 画面と同じく、変更後の背景(bgOf)で決める
      let src = srcDocs.get(bg.hash);
      if (!src) {
        const f = await db.getFile(bg.hash);
        src = await L.PDFDocument.load(await f.data.arrayBuffer(), { ignoreEncryption: true });
        srcDocs.set(bg.hash, src);
      }
      [page] = await out.copyPages(src, [bg.page - 1]);
      if (bg.rot) page.setRotation(L.degrees((((page.getRotation().angle || 0) + bg.rot) % 360 + 360) % 360)); // 回したページ
      out.addPage(page);
    } else {
      page = out.addPage([pg.w, pg.h]);
      const paper = paperColor(bg);
      if (paper !== '#ffffff') page.drawRectangle({ x: 0, y: 0, width: pg.w, height: pg.h, color: rgb(paper) });
      const prim = templatePrims(bg, pg.w, pg.h);
      for (const [x0, y0, x1, y1, t, c] of prim.lines) {
        page.drawLine({ start: { x: x0, y: pg.h - y0 }, end: { x: x1, y: pg.h - y1 }, thickness: t, color: rgb(c) });
      }
      for (const [x, y, r, c] of prim.dots) page.drawCircle({ x, y: pg.h - y, size: r, color: rgb(c) });
    }
    const toPdf = viewToPdf(page, pg);
    const k = toPdf.k;
    const rot = (((page.getRotation().angle || 0) % 360) + 360) % 360;
    // 画面と同じ順番で重ねる(ふだんは画像・テキストボックスが手書きの下。最前面・最背面にしたものはその位置)
    const all = paintOrder(strokesOf(note, pg.id));
    // 線のつなぎ目を丸くする(画面と同じ。尖ったつなぎ目だと、急に折り返す太い線から角が飛び出す)
    const roundJoin = L.setLineJoin && L.LineJoinStyle;
    let joined = false; // 丸いつなぎ目の設定を積んでいるか(部品を描く前に戻す)
    for (const e of all) {
      if (isItem(e.data)) {
        if (joined) { page.pushOperators(L.popGraphicsState()); joined = false; }
        const d = styleOf(e);
        let img, r = itemRect(d, e.off), w = r.w, h = r.h;
        try {
          if (d.tool === 'image') {
            const f = await db.getFile(d.hash);
            if (!f) continue;
            img = await embedImage(out, f, images);
          } else {
            const t = await textPng(d);
            img = await out.embedPng(t.bytes);
            w = t.w;
            h = t.h;
          }
        } catch (err) {
          console.warn('PDF に入れられない部品を飛ばしました', err);
          continue;
        }
        if (!img) continue;
        // 部品の左下の角を基準に置き、ページの回転の分だけ逆に回す
        const [X, Y] = toPdf(r.x, r.y + h);
        page.drawImage(img, { x: X, y: Y, width: w * toPdf.kx, height: h * toPdf.ky, rotate: L.degrees(rot) });
        continue;
      }
      if (roundJoin && !joined) { page.pushOperators(L.pushGraphicsState(), L.setLineJoin(L.LineJoinStyle.Round)); joined = true; }
      const d = styleOf(e);
      const [ox, oy] = e.off;
      // SVG のパスは y が下向きなので、PDF の座標 (X, Y) を (X, -Y) にして原点に置く
      const map = (x, y) => { const [X, Y] = toPdf(x + ox, y + oy); return [X, -Y]; };
      const marker = d.tool === 'marker';
      const extra = marker ? { opacity: 0.38, borderOpacity: 0.38, blendMode: L.BlendMode.Multiply }
        : d.nib === 'pencil' ? { opacity: PENCIL_ALPHA, borderOpacity: PENCIL_ALPHA } : {};
      const da = dashArray(d, d.width * k);
      const line = centerline(d);
      if (variableWidth(d)) {
        page.drawSvgPath(smoothClosedPath(outline(d, line), map), { x: 0, y: 0, color: rgb(d.color), ...extra });
      } else if (line.length === 1) {
        const [X, Y] = toPdf(line[0][0] + ox, line[0][1] + oy);
        page.drawCircle({ x: X, y: Y, size: (d.width / 2) * k, color: rgb(d.color), ...extra });
      } else {
        page.drawSvgPath(linePath(line, map), {
          x: 0, y: 0, borderColor: rgb(d.color), borderWidth: d.width * k,
          borderLineCap: L.LineCapStyle.Round, ...(da ? { borderDashArray: da } : {}), ...extra,
        });
      }
    }
    if (joined) page.pushOperators(L.popGraphicsState());
  }
  return out.save();
}

// 画像を PDF に埋め込む(PNG と JPEG はそのまま、それ以外はキャンバスで PNG にする)
async function embedImage(out, f, cache) {
  if (cache.has(f.hash)) return cache.get(f.hash);
  const bytes = new Uint8Array(await f.data.arrayBuffer());
  let img;
  if (bytes[0] === 0x89 && bytes[1] === 0x50) img = await out.embedPng(bytes);
  else if (bytes[0] === 0xff && bytes[1] === 0xd8) img = await out.embedJpg(bytes);
  else {
    const bmp = await createImageBitmap(f.data);
    const c = document.createElement('canvas');
    [c.width, c.height] = [bmp.width, bmp.height];
    c.getContext('2d').drawImage(bmp, 0, 0);
    const blob = await new Promise((res) => c.toBlob(res, 'image/png'));
    img = await out.embedPng(new Uint8Array(await blob.arrayBuffer()));
  }
  cache.set(f.hash, img);
  return img;
}

// 画面上の座標(左上原点・回転後)→ PDF の座標(左下原点・回転前)
// ページの大きさが PDF と違うとき(GoodNotes の用紙は PDF を拡大して表示している)は、その分だけ縮める。
// 縮める倍率は toPdf.k(線の太さ・画像の大きさに掛ける)
function viewToPdf(page, pg) {
  const box = page.getCropBox();
  const cx = box.x, cy = box.y, cw = box.width, ch = box.height;
  const rot = (((page.getRotation().angle || 0) % 360) + 360) % 360;
  const [dw, dh] = rot % 180 ? [ch, cw] : [cw, ch];
  const kx = pg && pg.w > 0 ? dw / pg.w : 1, ky = pg && pg.h > 0 ? dh / pg.h : 1;
  let f;
  switch (rot) {
    case 90: f = (x, y) => [cx + y, cy + x]; break;
    case 180: f = (x, y) => [cx + cw - x, cy + y]; break;
    case 270: f = (x, y) => [cx + cw - y, cy + ch - x]; break;
    default: f = (x, y) => [cx + x, cy + ch - y];
  }
  const map = (x, y) => f(x * kx, y * ky);
  map.k = Math.sqrt(kx * ky);
  map.kx = kx;
  map.ky = ky;
  return map;
}
