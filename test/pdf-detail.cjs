// 拡大したときの PDF: 全体のキャンバスが上限で粗くなる拡大率では、見えている所だけを細かく描いたキャンバスが重なるか。
// 幅に合わせた拡大率では、上限で少し粗くなるだけなので重ねない
// 縮めたら外れるか。
//   URL=http://localhost:8124/ node test/pdf-detail.cjs [画像の出力先の接頭辞]
// pdf-lib は vendor の UMD を使う
const { chromium } = require('playwright');
const fs = require('fs'), path = require('path'), os = require('os');

global.self = global; const PDFLib = (0, eval)(fs.readFileSync(path.join(__dirname, '../vendor/pdf-lib.min.js'), 'utf8') + ';self.PDFLib');
(async () => {
  const doc = await PDFLib.PDFDocument.create();
  const p = doc.addPage([595, 842]);
  const font = await doc.embedFont(PDFLib.StandardFonts.Helvetica);
  for (let i = 0; i < 40; i++) p.drawText('Tiny vector text line ' + i + ' abcdefghijklmnopqrstuvwxyz', { x: 40, y: 800 - i * 12, size: 4, font });
  const pdfPath = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'pdfd-')), 'tiny.pdf');
  fs.writeFileSync(pdfPath, await doc.save());
  const b = await chromium.launch();
  const page = await (await b.newContext({ viewport: { width: 900, height: 800 }, deviceScaleFactor: 2 })).newPage();
  const errs = []; page.on('pageerror', (e) => errs.push(e.message));
  await page.goto(process.env.URL);
  await page.locator('#auth .auth-skip:visible').first().click();
  await page.click('#new-note');
  await page.setInputFiles('#pdf-input', pdfPath);
  await page.waitForSelector('#editor:not([hidden]) .page canvas.bg');
  await page.waitForTimeout(1500);
  const info = () => page.evaluate(() => { const d = document.querySelector('.page canvas.detail'); const bg = document.querySelector('.page canvas.bg'); return { bg: bg.width, detail: d ? [d.width, d.height, d.style.left, d.style.top] : null }; });
  const res = {};
  res.fit = await info();
  // 4倍に拡大(トラックパッドのピンチと同じ ctrl+ホイール)
  const box = await page.locator('#scroller').boundingBox();
  await page.mouse.move(box.x + 200, box.y + 200);
  for (let i = 0; i < 8; i++) { await page.keyboard.down('Control'); await page.mouse.wheel(0, -60); await page.keyboard.up('Control'); await page.waitForTimeout(30); }
  await page.waitForTimeout(2000);
  res.zoomed = await info();
  if (process.argv[2]) await page.screenshot({ path: process.argv[2] + '-zoomed.png', clip: { x: box.x + 100, y: box.y + 100, width: 400, height: 250 } });
  // スクロールしたら、そこを描き直す
  await page.evaluate(() => { document.querySelector('#scroller').scrollTop += 600; });
  await page.waitForTimeout(1500);
  res.scrolled = await info();
  // 元の大きさに戻すと外れる
  for (let i = 0; i < 12; i++) { await page.keyboard.down('Control'); await page.mouse.wheel(0, 80); await page.keyboard.up('Control'); await page.waitForTimeout(30); }
  await page.waitForTimeout(1500);
  res.back = await info();
  console.log(JSON.stringify(res), errs);
  const ok = !res.fit.detail && res.zoomed.detail && res.zoomed.detail[0] > 1000 && res.scrolled.detail && res.scrolled.detail[3] !== res.zoomed.detail[3] && !res.back.detail && !errs.length;
  console.log(ok ? 'OK' : 'NG');
  await b.close();
  process.exit(ok ? 0 : 1);
})();
