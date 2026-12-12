// ペンでごしごし往復して消す: 線の上をごしごしすると、その線が消えて、ごしごしの線も残らない。
// 何もない所でごしごししたら、ふつうの線として残る。設定で切ると消さない。
//   URL=http://localhost:8123/ node test/scribble.cjs
const { chromium } = require('playwright');
(async () => {
  const b = await chromium.launch();
  const page = await (await b.newContext({ viewport: { width: 900, height: 800 } })).newPage();
  const errs = []; page.on('pageerror', (e) => errs.push(e.message));
  await page.goto(process.env.URL);
  await page.locator('#auth .auth-skip:visible').first().click();
  await page.click('#new-note'); await page.click('#new-notebook'); await page.fill('#nn-title', 't'); await page.click('#new-form button[type=submit]');
  await page.waitForSelector('#editor:not([hidden]) .page'); await page.waitForTimeout(300);
  const box = await page.locator('.page').first().boundingBox();
  const ox = box.x + 100, oy = box.y + 150;
  // ペンの入力を、点の間を少し待ちながら送る(dt: 点の間のミリ秒)
  const stroke = (pts, dt = 8, end = 'pointerup') => page.evaluate(async ({ pts, ox, oy, dt, end }) => {
    const el = document.querySelector('.page .ink');
    const f = (type, [x, y], buttons) => el.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, pointerId: 7, pointerType: 'pen', isPrimary: true, clientX: ox + x, clientY: oy + y, pressure: buttons ? 0.5 : 0, buttons }));
    f('pointerdown', pts[0], 1);
    for (const p of pts.slice(1)) { await new Promise((r) => setTimeout(r, dt)); f('pointermove', p, 1); }
    f(end, pts[pts.length - 1], 0);
  }, { pts, ox, oy, dt, end });
  // 今ある線(足した・消した・戻したの記録をたどる)
  const alive = () => page.evaluate(() => new Promise((res) => { const r = indexedDB.open('daigaku-note'); r.onsuccess = () => { const q = r.result.transaction('ops').objectStore('ops').getAll(); q.onsuccess = () => {
    const s = new Map(), on = new Set();
    for (const o of q.result) {
      if (o.t === 'stroke.add') { s.set(o.p.s.id, o.p.s); on.add(o.p.s.id); }
      if (o.t === 'stroke.del') for (const id of o.p.ids) on.delete(id);
      if (o.t === 'stroke.undel') for (const id of o.p.ids) on.add(id);
    }
    res([...on].map((id) => s.get(id)).map((d) => ({ n: d.pts.length / 3, x0: Math.min(...d.pts.filter((_, i) => i % 3 === 0)) })));
  }; }; }));
  const line = (x0, x1, y) => { const p = []; for (let x = x0; x <= x1; x += 5) p.push([x, y]); return p; };
  // ごしごし: 左右に往復しながら、行きは下へ・帰りは上へ斜めに(下の線を往復の真ん中で横切る)
  const scrub = (x0, w, y0, n) => { const p = []; for (let i = 0; i <= n; i++) { const xa = i % 2 ? x0 + w : x0; const xb = i % 2 ? x0 : x0 + w; const ya = i % 2 ? y0 + 11 : y0, yb = i % 2 ? y0 : y0 + 11; for (let k = 0; k <= 6; k++) p.push([xa + ((xb - xa) * k) / 6, ya + ((yb - ya) * k) / 6 + i * 0.4]); } return p; };
  const res = {};
  // 1. 短い線(字の画くらい)を書いて、その上をごしごし: 線は消え、ごしごしも残らない
  await stroke(line(0, 40, 10)); await page.waitForTimeout(200);
  await stroke(line(200, 400, 10)); await page.waitForTimeout(200); // 離れた所の線(消えない)
  res.before = (await alive()).length;
  await stroke(scrub(-5, 50, 4, 8), 6); await page.waitForTimeout(400);
  const a1 = await alive();
  res.after = a1.length;
  res.kept = a1.map((s) => Math.round(s.x0));
  res.toast = await page.evaluate(() => !document.querySelector('#toast').hidden && document.querySelector('#toast-msg').textContent);
  // 2. 元に戻す: 消えた線が戻る
  await page.click('#toast-act'); await page.waitForTimeout(300);
  res.undone = (await alive()).length;
  // 3. 何もない所でごしごし: ふつうの線として残る
  const n0 = (await alive()).length;
  await stroke(scrub(0, 50, 200, 8), 6); await page.waitForTimeout(400);
  res.emptyKept = (await alive()).length - n0;
  // 4. ゆっくり往復: 消さない
  await stroke(line(0, 40, 300)); await page.waitForTimeout(200);
  const n1 = (await alive()).length;
  await stroke(scrub(-5, 50, 294, 8), 80); await page.waitForTimeout(400);
  res.slowAdded = (await alive()).length - n1;
  // 6. 蛍光ペンの帯の上でごしごし: ペンの線に当たっていないので消さない(ふつうの線として残る)
  await page.keyboard.press('h');
  await stroke(line(0, 80, 500)); await page.waitForTimeout(200);
  await page.keyboard.press('p');
  const n3 = (await alive()).length;
  await stroke(scrub(10, 50, 494, 8), 6); await page.waitForTimeout(400);
  res.onMarker = (await alive()).length - n3;
  // 8. 丸の中を塗りつぶす(往復の端が丸の線に触れるだけ): 丸は消さない
  const circ = []; for (let t = 0; t <= 2 * Math.PI + 0.01; t += 0.2) circ.push([300 + 14 * Math.cos(t), 500 + 14 * Math.sin(t)]);
  await stroke(circ); await page.waitForTimeout(200);
  const n5 = (await alive()).length;
  const fill = []; for (let i = 0; i <= 8; i++) { const y = 489 + i * 2.7, h = Math.sqrt(Math.max(0, 14 * 14 - (y - 500) ** 2)); const xa = i % 2 ? 300 + h : 300 - h, xb = i % 2 ? 300 - h : 300 + h; for (let k = 0; k <= 6; k++) fill.push([xa + ((xb - xa) * k) / 6, y]); }
  await stroke(fill, 6); await page.waitForTimeout(400);
  res.fill = (await alive()).length - n5;
  // 9. 線に沿ってこする(往復が線と交わらない)・点「・」をこする: 消える
  await stroke(line(0, 60, 700)); await page.waitForTimeout(200);
  const n6 = (await alive()).length;
  const along = []; for (let i = 0; i <= 8; i++) { const xa = i % 2 ? 65 : -5, xb = i % 2 ? -5 : 65; for (let k = 0; k <= 8; k++) along.push([xa + ((xb - xa) * k) / 8, 700 + (i % 3) * 0.6 - 0.6]); }
  await stroke(along, 6); await page.waitForTimeout(400);
  res.along = (await alive()).length - n6;
  await stroke([[300, 700], [301, 700]]); await page.waitForTimeout(200);
  const n7 = (await alive()).length;
  await stroke(scrub(285, 30, 694, 8), 6); await page.waitForTimeout(400);
  res.dot = (await alive()).length - n7;
  // 7. 入力が取り消された(pointercancel)直後に「元に戻す」: その線が戻る(前の線ではなく)
  const n4 = (await alive()).length;
  await stroke(line(0, 60, 600), 8, 'pointercancel');
  await page.click('#undo'); await page.waitForTimeout(300);
  res.cancelUndo = (await alive()).length - n4;
  // 5. 設定で切る: 線の上でごしごししても消さない(ごしごしの線が足される)
  await page.click('#more-btn'); await page.click('#open-settings');
  res.setting = await page.getAttribute('#set-scribble', 'aria-checked');
  await page.click('#set-scribble');
  res.settingOff = await page.getAttribute('#set-scribble', 'aria-checked');
  await page.keyboard.press('Escape'); await page.waitForTimeout(200);
  await stroke(line(0, 40, 400)); await page.waitForTimeout(200);
  const n2 = (await alive()).length;
  await stroke(scrub(-5, 50, 394, 8), 6); await page.waitForTimeout(400);
  res.offAdded = (await alive()).length - n2;
  console.log(JSON.stringify(res), errs);
  const ok = res.before === 2 && res.after === 1 && res.undone === 2 && res.kept[0] > 150 && /消しました/.test(res.toast || '') && res.emptyKept === 1 && res.slowAdded === 1 && res.setting === 'true' && res.settingOff === 'false' && res.offAdded === 1 && res.onMarker === 1 && res.cancelUndo === 0 && res.fill === 1 && res.along === -1 && res.dot === -1 && !errs.length;
  await b.close();
  if (!ok) { console.error('NG'); process.exit(1); }
  console.log('OK');
})();
