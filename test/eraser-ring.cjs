// 消しゴムの丸い印: 消している間はペン先の位置に消す範囲の円が出て、離すと消える。
// マウスやホバーできるペンを近づけただけでも出る。
//   URL=http://localhost:8124/ node test/eraser-ring.cjs [画像の出力先]
const { chromium } = require('playwright');
(async () => {
  const b = await chromium.launch();
  const page = await (await b.newContext({ viewport: { width: 800, height: 700 }, hasTouch: true })).newPage();
  const errs = []; page.on('pageerror', (e) => errs.push(e.message));
  await page.goto(process.env.URL);
  await page.locator('#auth .auth-skip:visible').first().click();
  await page.click('#new-note'); await page.click('#new-notebook'); await page.fill('#nn-title', 't'); await page.click('#new-form button[type=submit]');
  await page.waitForSelector('#editor:not([hidden]) .page'); await page.waitForTimeout(300);
  const box = await page.locator('.page').first().boundingBox();
  const x = box.x + 150, y = box.y + 200;
  const fire = (type, kind, dx, dy, buttons) => page.evaluate(({ type, kind, X, Y, buttons }) => {
    document.querySelector('.page .ink').dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, pointerId: 5, pointerType: kind, clientX: X, clientY: Y, pressure: buttons ? 0.5 : 0, buttons }));
  }, { type, kind, X: x + dx, Y: y + dy, buttons });
  const ring = () => page.evaluate(() => { const r = document.querySelector('.eraser-ring'); if (!r || r.hidden) return null; const b = r.getBoundingClientRect(); return { cx: Math.round(b.x + b.width / 2), cy: Math.round(b.y + b.height / 2), d: Math.round(b.width) }; });
  // 線を1本書いておく
  await fire('pointerdown', 'pen', 0, 0, 1);
  for (let i = 1; i <= 10; i++) await fire('pointermove', 'pen', i * 10, 0, 1);
  await fire('pointerup', 'pen', 100, 0, 0);
  await page.waitForTimeout(500);
  const res = {};
  res.penTool = await ring();
  await page.click('#tool-eraser');
  // ペンで消す: 押している間は印が出て、動かすとついてくる
  await fire('pointerdown', 'pen', 20, 0, 1);
  res.down = await ring();
  await fire('pointermove', 'pen', 60, 0, 1);
  res.move = await ring();
  await fire('pointerup', 'pen', 60, 0, 0);
  res.up = await ring();
  // ホバー(ボタンを押さずに近づける)
  await fire('pointermove', 'pen', 30, 40, 0);
  res.hover = await ring();
  await page.mouse.move(x + 200, y + 100);
  res.mouse = await ring();
  if (process.argv[2]) await page.screenshot({ path: process.argv[2], clip: { x: x - 40, y: y - 60, width: 360, height: 200 } });
  await page.mouse.move(5, 5);
  res.leave = await ring();
  console.log(JSON.stringify(res), errs);
  const ok = !res.penTool && res.down && res.down.cx === x + 20 && res.down.d === 20 && res.move.cx === x + 60 && !res.up && res.hover && res.mouse && res.mouse.cx === x + 200 && !res.leave && !errs.length;
  console.log(ok ? 'OK' : 'NG');
  await b.close();
  process.exit(ok ? 0 : 1);
})();
