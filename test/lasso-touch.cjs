// 投げ縄で選んだもの(「指でも囲む」がオフのとき): ペンを使ったあと(指はスクロールになる)でも、枠の中を指でなぞると動かせるか。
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
  // このテストは「指でも囲む」をオフにしたとき(枠の外の指はスクロール)を確かめる。オンのときは test/objects.cjs
  await page.click('#tool-lasso');
  await page.click('[data-opt=finger]');
  await page.keyboard.press('Escape');
  await run(line(2, [[-30, -30], [130, -30], [130, 30], [-30, 30], [-30, -30]]));
  await page.waitForTimeout(800); // 手のひらとみなす時間を過ぎてから指で触る
  await page.evaluate(() => { document.querySelector('#toast').hidden = true; }); // 初めてペンを使ったときの案内が指の位置に重ならないように
  const res = {};
  res.selected = await page.locator('.sel-box').count();
  // 枠のページの中での位置(スクロールの慣性に左右されない)
  const pos = () => page.evaluate(() => { const b = document.querySelector('.sel-box'); if (!b) return null; return [Math.round(parseFloat(b.style.left)), Math.round(parseFloat(b.style.top))]; });
  const top = () => page.evaluate(() => document.querySelector('#scroller').scrollTop);
  // 枠の真ん中(run に渡すずれ)
  const mid = () => page.evaluate(({ x, y }) => { const r = document.querySelector('.sel-box').getBoundingClientRect(); return [Math.round(r.left + r.width / 2 - x), Math.round(r.top + r.height / 2 - y)]; }, { x, y });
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
  await page.waitForTimeout(800); // スクロールの慣性が止まるまで待つ
  res.stillSelected = await page.locator('.sel-box').count();
  // 指で軽く押しただけ(少し揺れても)では動かない
  const pt = await pos();
  let [mx, my] = await mid();
  await run([['pointerdown', 5, 'touch', mx, my, 30], ['pointermove', 5, 'touch', mx + 2, my + 1, 30], ['pointerup', 5, 'touch', mx + 2, my + 1, 400]]);
  const pt2 = await pos();
  res.tapMoved = [pt2[0] - pt[0], pt2[1] - pt[1]];
  // 手のひらが先に枠の中に触れてから、ペンで動かす: ペンが勝ち、手のひらの揺れでは動かない
  const pp = await pos();
  [mx, my] = await mid();
  await run([['pointerdown', 6, 'touch', mx - 20, my + 4, 30], ['pointermove', 6, 'touch', mx - 17, my + 8, 30],
    ['pointerdown', 7, 'pen', mx, my, 20], ...Array.from({ length: 6 }, (_, i) => ['pointermove', 7, 'pen', mx + (i + 1) * 5, my, 15]), ['pointerup', 7, 'pen', mx + 30, my, 30],
    ['pointercancel', 6, 'touch', mx - 17, my + 8, 400]]);
  const pp2 = await pos();
  res.palmThenPen = [pp2[0] - pp[0], pp2[1] - pp[1]];
  await page.waitForTimeout(700);
  // 2本指の拡大を、1本目の指を枠の中に置いて始める: 選んだものは動かず、拡大になる
  [mx, my] = await mid();
  const zoomed = await page.evaluate(async ({ x, y }) => {
    const t = document.querySelector('.page .ink');
    const fire = (type, id, X, Y) => (document.elementFromPoint(X, Y) || t).dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, pointerId: id, pointerType: 'touch', clientX: X, clientY: Y, pressure: 0.5, buttons: type === 'pointerup' ? 0 : 1 }));
    const frame = () => new Promise((r) => requestAnimationFrame(() => r()));
    const w0 = parseFloat(document.querySelector('.page').style.width);
    fire('pointerdown', 11, x + 100, y + 40); await frame(); fire('pointerdown', 12, x + 200, y + 40);
    for (let i = 1; i <= 6; i++) { fire('pointermove', 11, x + 100 - i * 5, y + 40); fire('pointermove', 12, x + 200 + i * 5, y + 40); await frame(); }
    fire('pointerup', 11, x + 70, y + 40); fire('pointerup', 12, x + 230, y + 40); await frame();
    return parseFloat(document.querySelector('.page').style.width) / w0;
  }, { x: x + mx - 100, y: y + my - 40 });
  res.pinchZoom = +zoomed.toFixed(2);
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
  const ok = res.selected === 1 && res.moved && res.moved[0] === 40 && res.moved[1] === 40 && res.scrollWhileMove === 0 && res.scrollOutside > 50 && res.stillSelected === 1 && res.tapMoved[0] === 0 && res.tapMoved[1] === 0 && res.palmThenPen[0] === 30 && res.palmThenPen[1] === 0 && res.pinchZoom === 1.6 && res.penTouchPrevented === false && res.afterCut === 0 && !errs.length;
  console.log(ok ? 'OK' : 'NG');
  await b.close();
  process.exit(ok ? 0 : 1);
})();
