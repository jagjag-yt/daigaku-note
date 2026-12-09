// 付箋・テキストボックス・画像(部品)の操作: じかに動かす・辺のつまみで幅を変える・重ね順・指で投げ縄。
//   URL=http://localhost:8124/ node test/objects.cjs
const { chromium } = require('playwright');
(async () => {
  const b = await chromium.launch();
  const page = await (await b.newContext({ viewport: { width: 900, height: 800 }, hasTouch: true })).newPage();
  const errs = []; page.on('pageerror', (e) => errs.push(e.message));
  await page.goto(process.env.URL);
  await page.locator('#auth .auth-skip:visible').first().click();
  await page.click('#new-note'); await page.click('#new-notebook'); await page.fill('#nn-title', 't'); await page.click('#new-form button[type=submit]');
  await page.waitForSelector('#editor:not([hidden]) .page'); await page.waitForTimeout(300);
  const box = await page.locator('.page').first().boundingBox();
  const X = box.x, Y = box.y;
  // ページの左上からの画面の位置 (dx, dy) に、ペン・指の入力を送る
  const run = (steps) => page.evaluate(async ({ steps, X, Y }) => {
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    for (const [type, id, kind, dx, dy, wait] of steps) {
      const cx = X + dx, cy = Y + dy;
      const t = document.elementFromPoint(cx, cy) || document.querySelector('.page .ink');
      t.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, pointerId: id, pointerType: kind, clientX: cx, clientY: cy, pressure: 0.5, buttons: type === 'pointerup' ? 0 : 1 }));
      if (wait) await sleep(wait);
    }
  }, { steps, X, Y });
  let pid = 1;
  const drag = (kind, pts, end = 'pointerup') => { const id = pid++; return run([['pointerdown', id, kind, ...pts[0], 10], ...pts.slice(1).map((p) => ['pointermove', id, kind, ...p, 10]), [end, id, kind, ...pts.at(-1), 300]]); };
  const tap = (kind, x, y) => drag(kind, [[x, y]]);
  // ページの中の部品の四角(ページの座標)と、描く順番
  const items = () => page.evaluate(() => [...document.querySelectorAll('.page .strokes > g.item')].map((g) => { const r = g.getBBox(); const t = g.getAttribute('transform'); const m = t && t.match(/translate\(([-\d.]+) ([-\d.]+)\)/); return { x: Math.round(r.x + (m ? +m[1] : 0)), y: Math.round(r.y + (m ? +m[2] : 0)), w: Math.round(r.width), h: Math.round(r.height), font: g.querySelector('text')?.getAttribute('font-size') }; }));
  const order = () => page.evaluate(() => [...document.querySelectorAll('.page .strokes > *')].map((g) => (g.classList.contains('item') ? 'item' : 'ink')));
  const z = await page.evaluate(() => parseFloat(document.querySelector('.page').style.width) / 595.28);
  const res = {};

  // 付箋を貼って書く
  await page.click('#tool-sticky');
  await tap('pen', 200, 200);
  await page.keyboard.type('メモ');
  await page.keyboard.press('Escape');
  await page.waitForTimeout(200);
  const s0 = (await items())[0];
  res.placed = !!s0;
  // 付箋の道具のまま、付箋の上からペンで動かす: 動く・書く欄は開かない・選択は残らない
  await drag('pen', [[200, 200], [220, 210], [240, 220], [260, 230]]);
  await page.waitForTimeout(200);
  const s1 = (await items())[0];
  res.moved = [Math.round((s1.x - s0.x) * z), Math.round((s1.y - s0.y) * z)];
  res.editorAfterMove = await page.locator('.text-editor').count();
  res.selAfterMove = await page.locator('.sel-box').count();
  // 軽く押すと書き直し(今までどおり)
  await tap('pen', 260, 230);
  res.editorOnTap = await page.locator('.text-editor').count();
  await page.keyboard.press('Escape');

  // 付箋の上に手書きの線
  await page.click('#tool-pen');
  await drag('pen', Array.from({ length: 8 }, (_, i) => [230 + i * 10, 240]));
  await page.waitForTimeout(200);
  res.orderBefore = (await order()).join(',');

  // 投げ縄の道具で付箋を軽く押す: その付箋だけを選ぶ。辺のつまみが出る・回転のつまみは出ない
  await page.click('#tool-lasso');
  await tap('pen', s1.x * z + 10, s1.y * z + 10);
  res.tapSelect = await page.locator('.sel-box').count();
  res.edges = await page.locator('.sel-box .sel-edge').count();
  res.rot = await page.locator('.sel-box .sel-rot').count();
  // 右の辺のつまみで幅を広げる: 幅だけ変わり、文字の大きさは変わらない
  const e = await page.locator('.sel-box .sel-e').boundingBox();
  const ex = e.x + e.width / 2 - X, ey = e.y + e.height / 2 - Y;
  await drag('pen', [[ex, ey], [ex + 20, ey], [ex + 40, ey], [ex + 60, ey]]);
  await page.waitForTimeout(200);
  const s2 = (await items())[0];
  res.widened = Math.round((s2.w - s1.w) * z);
  res.fontSame = s2.font === s1.font;
  res.stillSel = await page.locator('.sel-box').count();

  // 最前面へ: 付箋が手書きの上に来る
  await page.click('.sel-bar [data-a=order]');
  await page.click('[data-order=front]');
  await page.waitForTimeout(200);
  res.orderFront = (await order()).join(',');
  // 最背面へ
  await page.click('.sel-bar [data-a=order]');
  await page.click('[data-order=back]');
  await page.waitForTimeout(200);
  res.orderBack = (await order()).join(',');
  // 元に戻す: 前面のまま(1つ前)に戻る
  await page.click('#undo');
  await page.waitForTimeout(200);
  res.orderUndo = (await order()).join(',');
  await page.click('.sel-bar [data-a=off]');

  // 指で投げ縄: 1本の指で囲める
  await page.waitForTimeout(700);
  await drag('touch', [[100, 100], [650, 100], [650, 560], [100, 560], [100, 102]]);
  await page.waitForTimeout(200);
  res.fingerLasso = await page.locator('.sel-box').count();
  res.fingerLabel = await page.locator('.sel-label').textContent();
  // ページの外の余白では、1本の指でスクロールできる
  await page.click('.sel-bar [data-a=off]');
  await page.waitForTimeout(700);
  const top0 = await page.evaluate(() => document.querySelector('#scroller').scrollTop);
  await drag('touch', Array.from({ length: 8 }, (_, i) => [-Math.min(20, X / 2), 500 - i * 20]));
  await page.waitForTimeout(800);
  res.marginScroll = (await page.evaluate(() => document.querySelector('#scroller').scrollTop)) - top0;
  // 「指でも囲む」をオフにすると、1本の指はスクロールになる
  await page.click('#tool-lasso');
  await page.click('[data-opt=finger]');
  await page.keyboard.press('Escape');
  await page.waitForTimeout(700);
  await drag('touch', [[100, 100], [650, 100], [650, 560], [100, 560], [100, 102]]);
  await page.waitForTimeout(300);
  res.fingerOff = await page.locator('.sel-box').count();

  console.log(JSON.stringify(res), errs);
  const ok = res.placed && Math.abs(res.moved[0] - 60) <= 1 && Math.abs(res.moved[1] - 30) <= 1 && res.editorAfterMove === 0 && res.selAfterMove === 0 && res.editorOnTap === 1
    && res.orderBefore === 'item,ink' && res.tapSelect === 1 && res.edges === 4 && res.rot === 0 && res.widened === 60 && res.fontSame && res.stillSel === 1
    && res.orderFront === 'ink,item' && res.orderBack === 'item,ink' && res.orderUndo === 'ink,item' && res.fingerLasso === 1 && res.fingerLabel.includes('1本の線と1個') && res.fingerOff === 0 && res.marginScroll > 50 && !errs.length;
  console.log(ok ? 'OK' : 'NG');
  await b.close();
  process.exit(ok ? 0 : 1);
})();
