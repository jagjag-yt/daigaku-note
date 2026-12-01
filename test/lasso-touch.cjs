// 投げ縄で選んだもの: ペンを使ったあと(指はスクロールになる)でも、枠の中を指でなぞると動かせるか。
// 枠の外の指はスクロールのままか。「切り取り」などのボタンは、ペン(iPad の stylus の touchstart)で押しても
// touchstart が止められず、押せるか。
//   URL=http://localhost:8124/ node test/lasso-touch.cjs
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
  const run = (steps) => page.evaluate(async ({ steps, x, y }) => {
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    for (const [type, id, kind, dx, dy, wait] of steps) {
      const X = x + dx, Y = y + dy;
      const t = document.elementFromPoint(X, Y) || document.querySelector('.page .ink');
      t.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, pointerId: id, pointerType: kind, clientX: X, clientY: Y, pressure: 0.5, buttons: type === 'pointerup' ? 0 : 1 }));
      if (wait) await sleep(wait);
    }
  }, { steps, x, y });
  const line = (id, pts) => [['pointerdown', id, 'pen', ...pts[0], 10], ...pts.slice(1).map((p) => ['pointermove', id, 'pen', ...p, 10]), ['pointerup', id, 'pen', ...pts.at(-1), 300]];
  // ペンで線を1本書く
  await run(line(1, Array.from({ length: 11 }, (_, i) => [i * 10, 0])));
  // 投げ縄で囲む
  await page.click('#tool-lasso');
  await run(line(2, [[-30, -30], [130, -30], [130, 30], [-30, 30], [-30, -30]]));
  await page.waitForTimeout(800); // 手のひらとみなす時間を過ぎてから指で触る
  const res = {};
  res.selected = await page.locator('.sel-box').count();
  const pos = () => page.evaluate(() => { const b = document.querySelector('.sel-box'); if (!b) return null; const r = b.getBoundingClientRect(); return [Math.round(r.left), Math.round(r.top)]; });
  const top = () => page.evaluate(() => document.querySelector('#scroller').scrollTop);
  const p0 = await pos(), s0 = await top();
  // 枠の中を指でなぞる: 動く(スクロールしない)
  await run([['pointerdown', 3, 'touch', 50, 0, 20], ...Array.from({ length: 8 }, (_, i) => ['pointermove', 3, 'touch', 50 + (i + 1) * 5, (i + 1) * 5, 15]), ['pointerup', 3, 'touch', 90, 40, 400]]);
  const p1 = await pos();
  res.moved = p1 && [p1[0] - p0[0], p1[1] - p0[1]];
  res.scrollWhileMove = (await top()) - s0;
  // 枠の外の指: スクロール
  const s1 = await top();
  await run([['pointerdown', 4, 'touch', 300, 300, 20], ...Array.from({ length: 8 }, (_, i) => ['pointermove', 4, 'touch', 300, 300 - (i + 1) * 10, 15]), ['pointerup', 4, 'touch', 300, 220, 300]]);
  res.scrollOutside = (await top()) - s1;
  res.stillSelected = await page.locator('.sel-box').count();
  // ボタンをペンで: touchstart(stylus)が止められないか
  res.penTouchPrevented = await page.evaluate(() => {
    if (!('touchType' in Touch.prototype)) Object.defineProperty(Touch.prototype, 'touchType', { get: () => 'stylus' });
    const btn = document.querySelector('.sel-bar [data-a=cut]');
    const r = btn.getBoundingClientRect();
    const touch = new Touch({ identifier: 9, target: btn, clientX: r.x + 5, clientY: r.y + 5 });
    const ev = new TouchEvent('touchstart', { bubbles: true, cancelable: true, touches: [touch], targetTouches: [touch], changedTouches: [touch] });
    btn.dispatchEvent(ev);
    return ev.defaultPrevented;
  });
  await page.locator('.sel-bar [data-a=cut]').tap();
  await page.waitForTimeout(300);
  res.afterCut = await page.locator('.sel-box').count();
  console.log(JSON.stringify(res), errs);
  const ok = res.selected === 1 && res.moved && res.moved[0] === 40 && res.moved[1] === 40 && res.scrollWhileMove === 0 && res.scrollOutside > 50 && res.stillSelected === 1 && res.penTouchPrevented === false && res.afterCut === 0 && !errs.length;
  console.log(ok ? 'OK' : 'NG');
  await b.close();
  process.exit(ok ? 0 : 1);
})();
