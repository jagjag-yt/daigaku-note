// 手元の .goodnotes を取り込んで、PDF から抜き出した手書きの数を確かめる(npm test には入れない。手で動かす)。
//   node scripts/gn-real-check.mjs <.goodnotes があるフォルダ> [書き出し先フォルダ]
// 書き出し先を付けると、ノートごとに 背景の PDF(手書きを除いたもの)と、ページの線(JSON)を書き出す
import { register } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';
register('../test/webdav-hooks.mjs', import.meta.url);
globalThis.self = globalThis;
(0, eval)(fs.readFileSync(new URL('../vendor/pdf-lib.min.js', import.meta.url), 'utf8'));
const { importGoodnotes } = await import('../js/goodnotes.js?dev=real');
const fake = await import('../test/fake-db.mjs?dev=real');
const { Recorder } = await import('../js/model.js');

const [dir, out] = process.argv.slice(2);
const files = fs.readdirSync(dir).filter((f) => f.normalize('NFC').endsWith('.goodnotes'));
if (out) fs.mkdirSync(out, { recursive: true });
for (const f of files) {
  const buf = fs.readFileSync(path.join(dir, f));
  const t0 = Date.now();
  try {
    const r = await importGoodnotes({ name: f, arrayBuffer: async () => buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.length) }, new Recorder('real' + Math.random().toString(36).slice(2, 6)));
    const ops = (await fake.allOps()).filter((o) => o.n === r.noteId);
    const pages = ops.filter((o) => o.t === 'page.add').map((o) => o.p.page);
    const strokes = ops.filter((o) => o.t === 'stroke.add').map((o) => o.p.s);
    console.log(JSON.stringify({ file: f, ms: Date.now() - t0, pages: r.pages, strokes: r.strokes, pen: strokes.filter((s) => s.tool === 'pen').length, marker: strokes.filter((s) => s.tool === 'marker').length, tape: strokes.filter((s) => s.tool === 'tape').length, pts: strokes.reduce((a, s) => a + s.pts.length / 3, 0) }));
    if (out) {
      const base = path.join(out, f.replace(/\.goodnotes$/, ''));
      fs.mkdirSync(base, { recursive: true });
      const saved = new Set();
      for (const p of pages) {
        if (p.bg.type === 'pdf' && !saved.has(p.bg.hash)) {
          saved.add(p.bg.hash);
          const file = await fake.getFile(p.bg.hash);
          fs.writeFileSync(path.join(base, p.bg.hash.slice(0, 12) + '.pdf'), Buffer.from(await file.data.arrayBuffer()));
        }
      }
      fs.writeFileSync(path.join(base, 'pages.json'), JSON.stringify(pages.map((p) => ({
        id: p.id, w: p.w, h: p.h, bg: p.bg.type === 'pdf' ? { pdf: p.bg.hash.slice(0, 12) + '.pdf', page: p.bg.page } : null,
        strokes: strokes.filter((s) => s.pageId === p.id).map((s) => ({ tool: s.tool, color: s.color, width: s.width, pts: s.pts })),
      }))));
    }
  } catch (e) {
    console.log(JSON.stringify({ file: f, error: String(e && e.stack || e) }));
  }
}
