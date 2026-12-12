// ペンでごしごし往復して消す(js/scribble.js)の判定と、消す範囲の計算
import test from 'node:test';
import assert from 'node:assert/strict';
import { isScribble, scribbleInfo, hull, nearHull, scribbleCut, turnPoints, winding, crosses } from '../js/scribble.js';
import { densify } from '../js/erase.js';

// 折れ線の頂点を細かい点の並びにする(手の揺れを少し足す)
function path(verts, step = 2, jitter = 0.4) {
  const out = [];
  let seed = 1;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647 - 0.5) * 2 * jitter;
  for (let i = 1; i < verts.length; i++) {
    const [x0, y0] = verts[i - 1], [x1, y1] = verts[i];
    const n = Math.max(1, Math.ceil(Math.hypot(x1 - x0, y1 - y0) / step));
    for (let k = 0; k < n; k++) out.push(x0 + ((x1 - x0) * k) / n + rnd(), y0 + ((y1 - y0) * k) / n + rnd(), 0.5);
  }
  const l = verts[verts.length - 1];
  out.push(l[0], l[1], 0.5);
  return out;
}
const fn = (f, t0, t1, n) => { const v = []; for (let i = 0; i <= n; i++) v.push(f(t0 + ((t1 - t0) * i) / n)); return path(v, 2, 0); };

// その場で左右にごしごし(少しずつ下へずれる)
const inPlace = (sweeps = 7, w = 40, x = 100, y = 100) => {
  const v = [];
  for (let i = 0; i <= sweeps; i++) v.push([x + (i % 2 ? w : 0), y + i * 2]);
  return path(v);
};

test('その場で左右に往復した線はごしごし', () => {
  assert.equal(isScribble(inPlace(), 1, 700), true);
  // 角を少し丸めた往復(手で速く書くとこうなる)
  const v = [];
  for (let t = 0; t <= 7 * Math.PI; t += 0.15) v.push([100 + 25 * Math.cos(t), 100 + t * 1.2 + 3 * Math.sin(t * 2)]);
  assert.equal(isScribble(path(v), 1, 700), true);
});

test('字の上を横へ進みながら縦に往復した線もごしごし', () => {
  const v = [];
  for (let i = 0; i <= 14; i++) v.push([100 + i * 8, i % 2 ? 130 : 100]);
  assert.equal(isScribble(path(v), 1, 1200), true);
  // 斜めでも
  const d = [];
  for (let i = 0; i <= 8; i++) d.push(i % 2 ? [140 + i * 3, 140 + i * 3] : [100 + i * 3, 110 + i * 3]);
  assert.equal(isScribble(path(d), 1, 900), true);
});

test('ふつうの線・字はごしごしではない', () => {
  // まっすぐな線
  assert.equal(isScribble(path([[0, 0], [200, 0]]), 1, 300), false);
  // 波線(〜〜〜)
  assert.equal(isScribble(fn((x) => [x, 10 * Math.sin(x / 12)], 0, 300, 150), 1, 800), false);
  // W・M(折り返しが3回)。縦長でも
  assert.equal(isScribble(path([[0, 0], [10, 60], [20, 10], [30, 60], [40, 0]]), 1, 400), false);
  assert.equal(isScribble(path([[0, 60], [8, 0], [16, 50], [24, 0], [32, 60]]), 1, 400), false);
  // 「そ」・続け字の「三」(折り返し4回)
  assert.equal(isScribble(path([[0, 0], [30, 0], [2, 14], [32, 14], [4, 28], [34, 28]]), 1, 500), false);
  assert.equal(isScribble(path([[10, 0], [35, 0], [0, 22], [40, 18], [8, 30], [26, 40]]), 1, 500), false);
  // Z・「己」のような折れ(折り返し2回)
  assert.equal(isScribble(path([[0, 0], [40, 0], [0, 40], [40, 40]]), 1, 400), false);
  assert.equal(isScribble(path([[0, 0], [40, 0], [40, 20], [0, 20], [0, 45], [45, 45], [45, 35]]), 1, 600), false);
  // 小さい往復(字の点々・「ミ」くらい): 画面上で 14px に届かない
  assert.equal(isScribble(inPlace(7, 8), 1, 400), false);
  // 拡大して書けば、同じページ上の大きさでも画面上では大きいので当たる
  assert.equal(isScribble(inPlace(7, 8), 3, 400), true);
});

test('何重にも丸で囲んだ線・くるくる回る線はごしごしではない', () => {
  const circ = (turns, a, b) => fn((t) => [200 + a * Math.cos(t), 100 + b * Math.sin(t)], 0, turns * 2 * Math.PI, turns * 60);
  assert.equal(isScribble(circ(2, 60, 20), 1, 800), false);
  assert.equal(isScribble(circ(3, 60, 20), 1, 1000), false);
  assert.equal(isScribble(circ(3, 40, 40), 1, 1000), false);
  assert.equal(isScribble(circ(4, 50, 8), 1, 1000), false);
  // ℓℓℓℓ(輪を書きながら横へ進む)
  const coil = fn((t) => [100 + t * 4 + 20 * Math.cos(t), 100 + 20 * Math.sin(t)], 0, 5 * 2 * Math.PI, 300);
  assert.equal(isScribble(coil, 1, 1000), false);
  assert.ok(winding(coil, 3) > 4);
});

test('ゆっくり書いた往復(網かけ)はごしごしではない', () => {
  assert.equal(isScribble(inPlace(), 1, 700), true);
  assert.equal(isScribble(inPlace(), 1, 4000), false);
});

test('折り返しの位置: 小さな戻りは数えない', () => {
  const e = turnPoints([0, 5, 10, 9, 10, 20, 0, 20], 3);
  assert.deepEqual([...e], [0, 20, 0, 20]);
  assert.deepEqual(e.idx, [0, 5, 6, 7]);
});

test('ごしごしの範囲に入った所を切る・半分以上消えたら丸ごと消す', () => {
  const H = hull(inPlace(7, 40, 100, 100)); // x 100〜140, y 100〜114
  assert.equal(nearHull(H, 120, 105, 0), true);
  assert.equal(nearHull(H, 120, 130, 2), false);
  assert.equal(nearHull(H, 120, 116, 3), true);
  // 範囲の中の短い線: 丸ごと消える
  assert.deepEqual(scribbleCut(densify([110, 105, 0.5, 130, 108, 0.5], 1), H, 1), []);
  // 範囲に入らない線: null
  assert.equal(scribbleCut(densify([0, 0, 0.5, 50, 0, 0.5], 1), H, 1), null);
  // 長い線の一部だけ: そこだけ切って2つに分かれる
  const r = scribbleCut(densify([0, 107, 0.5, 300, 107, 0.5], 1), H, 1);
  assert.equal(r.length, 2);
  assert.ok(r[0][r[0].length - 3] < 100 && r[1][0] > 140);
});

test('往復の真ん中の点と、線の交わり', () => {
  const P = inPlace(7, 40, 100, 100);
  const mids = scribbleInfo(P, 1, 700);
  assert.equal(mids.length, 7);
  // 真ん中あたり(x 106〜134)だけ。帯の境目まで線がつながっている
  for (const parts of mids) {
    assert.equal(parts.length, 1);
    const xs = parts[0].filter((_, i) => i % 3 === 0);
    assert.ok(Math.min(...xs) > 105 && Math.max(...xs) < 135);
    assert.ok(Math.max(...xs) - Math.min(...xs) > 26);
  }
  // 点がまばらでも(1往復に3点)、帯の中の線が取れる
  const sparse = [];
  for (let i = 0; i <= 7; i++) for (let k = 0; k < 3; k++) sparse.push(100 + (i % 2 ? 40 - k * 20 : k * 20), 100 + i * 2, 0.5);
  sparse.push(100, 116, 0.5);
  const sm = scribbleInfo(sparse, 1, 500);
  assert.ok(sm && sm.slice(1, -1).every((parts) => parts.length >= 1));
  // 交わる・かすめるだけ
  assert.equal(crosses([0, 0, 0.5, 10, 10, 0.5], [0, 10, 0.5, 10, 0, 0.5], 0, 0), true);
  assert.equal(crosses([0, 0, 0.5, 10, 0, 0.5], [0, 1, 0.5, 10, 1, 0.5], 0, 0), false);
  assert.equal(crosses([0, 0, 0.5, 10, 0, 0.5], [5, 5, 0.5, 5, 3, 0.5], 0, -4), true);
});
