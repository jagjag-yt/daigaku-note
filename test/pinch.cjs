// 2本の指で拡大: 指の動きは別々のイベントで届くが、拡大の途中の見た目は両方の指の最新の位置で決まり
// (片方だけ動いた位置で揺れない)、離したときの拡大率は指の間の距離の比になるか。
// 離したときに画面が跳ねず、指の間の真ん中にあったページの点が同じ位置に残るか。
//   URL=http://localhost:8124/ node test/pinch.cjs
const { chromium } = require('playwright');
(async () => {
  const b = await chromium.launch();
  const page = await (await b.newContext({ viewport: { width: 800, height: 700 }, hasTouch: true })).newPage();
  const errs = []; page.on('pageerror', (e) => errs.push(e.message));
  await page.goto(process.env.URL);
  await page.locator('#auth .auth-skip:visible').first().click();
  await page.click('#new-note'); await page.click('#new-notebook'); await page.fill('#nn-title', 't'); await page.click('#new-form button[type=submit]');
  await page.waitForSelector('#editor:not([hidden]) .page'); await page.waitForTimeout(300);
  // ペンを使ったことにして、指はスクロール・拡大にする
  const box = await page.locator('.page').first().boundingBox();
  const res = await page.evaluate(async ({ x, y }) => {
    const t = document.querySelector('.page .ink');
    const fire = (type, id, X, Y, pt = 'touch') => t.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, pointerId: id, pointerType: pt, clientX: X, clientY: Y, pressure: 0.5, buttons: type === 'pointerup' ? 0 : 1 }));
    const frame = () => new Promise((r) => requestAnimationFrame(() => r()));
    fire('pointerdown', 9, x, y, 'pen'); fire('pointerup', 9, x, y, 'pen');
    await new Promise((r) => setTimeout(r, 700));
    const pages = document.querySelector('#pages');
    const z0 = parseFloat(document.querySelector('.page').style.width);
    fire('pointerdown', 1, x - 50, y); fire('pointerdown', 2, x + 50, y);
    const scales = [];
    for (let i = 1; i <= 20; i++) {
      // 1フレームの間に、片方ずつ届く
      fire('pointermove', 1, x - 50 - i * 5, y);
      fire('pointermove', 2, x + 50 + i * 5, y);
      await frame();
      const m = /scale\(([\d.]+)\)/.exec(pages.style.transform);
      scales.push(m ? +m[1] : 1);
    }
    // 最後の動きを反映する前に離す
    fire('pointermove', 1, x - 160, y);
    fire('pointerup', 1, x - 160, y); fire('pointerup', 2, x + 150, y);
    await frame();
    const z1 = parseFloat(document.querySelector('.page').style.width);
    return { scales, ratio: z1 / z0, transform: pages.style.transform };
  }, { x: box.x + 300, y: box.y + 300 });
  // 離したときに跳ねないか(広げる・縮める、ページの左上寄り・右下寄り)
  const jumps = [];
  for (const [d0, d1, cx, cy] of [[100, 300, 300, 300], [300, 100, 300, 300], [100, 250, 150, 200], [100, 250, 600, 400]]) {
    jumps.push(await page.evaluate(async ({ x, y, d0, d1 }) => {
      const t = document.querySelector('.page .ink');
      const fire = (type, id, X, Y) => t.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, pointerId: id, pointerType: 'touch', clientX: X, clientY: Y, pressure: 0.5, buttons: type === 'pointerup' ? 0 : 1 }));
      const frame = () => new Promise((r) => requestAnimationFrame(() => r()));
      const pg = document.querySelector('.page');
      fire('pointerdown', 1, x - d0 / 2, y); fire('pointerdown', 2, x + d0 / 2, y);
      for (let i = 1; i <= 10; i++) { const d = d0 + (d1 - d0) * i / 10; fire('pointermove', 1, x - d / 2, y); fire('pointermove', 2, x + d / 2, y); await frame(); }
      const r1 = pg.getBoundingClientRect();
      const u = (x - r1.left) / r1.width, v = (y - r1.top) / r1.height;
      fire('pointerup', 1, x - d1 / 2, y); fire('pointerup', 2, x + d1 / 2, y);
      await frame();
      const r2 = pg.getBoundingClientRect();
      return Math.round(Math.hypot(r2.left + u * r2.width - x, r2.top + v * r2.height - y) * 10) / 10;
    }, { x: box.x + cx, y: box.y + cy, d0, d1 }));
  }
  // 期待: 各フレームの拡大率は (100 + 10i) / 100、離したときは (160 + 150) / 100
  const bad = res.scales.filter((s, i) => Math.abs(s - (100 + 10 * (i + 1)) / 100) > 0.005);
  console.log(JSON.stringify({ ratio: res.ratio.toFixed(3), bad, transform: res.transform, jumps }), errs);
  const ok = !bad.length && Math.abs(res.ratio - 3.1) < 0.01 && !res.transform && jumps.every((j) => j < 1) && !errs.length;
  console.log(ok ? 'OK' : 'NG');
  await b.close();
  process.exit(ok ? 0 : 1);
})();
