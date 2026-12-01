// ペン先の種類・破線/点線・鉛筆(js/model.js の widthAt、js/ink.js)
import test from 'node:test';
import assert from 'node:assert/strict';
import { widthAt } from '../js/model.js';
import { variableWidth, dashArray, strokeSvg, geometry, centerline, smoothStrength } from '../js/ink.js';

const base = { tool: 'pen', color: '#000', width: 2, pr: 2, sm: 1, pts: [0, 0, 0.2, 10, 0, 0.5, 20, 0, 0.9] };

test('筆ペンは万年筆より筆圧の差が大きく、鉛筆は小さい', () => {
  const range = (d) => widthAt(d, 1) - widthAt(d, 0);
  const fountain = range(base), brush = range({ ...base, nib: 'brush' }), pencil = range({ ...base, nib: 'pencil' });
  assert.ok(brush > fountain, `${brush} > ${fountain}`);
  assert.ok(pencil < fountain, `${pencil} < ${fountain}`);
});

test('万年筆(nib なし)の太さは今までと同じ', () => {
  assert.equal(widthAt(base, 0.25), 2 * (0.55 + 0.6 * 0.5));
});

test('破線・点線・ボールペンは太さ一定の線(なぞる線)になる', () => {
  assert.ok(variableWidth(base));
  assert.ok(!variableWidth({ ...base, dash: 'dash' }));
  assert.ok(!variableWidth({ ...base, nib: 'ball' }));
  assert.equal(geometry({ ...base, dash: 'dot' }).kind, 'stroke');
});

test('破線は SVG に間隔が付き、実線には付かない。鉛筆は class が付く', () => {
  const d = { ...base, dash: 'dash' };
  assert.match(strokeSvg('a', d, geometry(d)), /stroke-dasharray="6 4\.4"/);
  assert.doesNotMatch(strokeSvg('a', { ...base, pr: false }, geometry({ ...base, pr: false })), /dasharray/);
  assert.deepEqual(dashArray({ dash: 'dot', width: 2 }), [0.001, 4]);
  const p = { ...base, nib: 'pencil' };
  assert.match(strokeSvg('a', p, geometry(p)), /class="pencil"/);
});

test('ふつうの筆圧(0.2)では、筆ペンも万年筆とほぼ同じ太さ', () => {
  const f = widthAt(base, 0.2), b = widthAt({ ...base, nib: 'brush' }, 0.2);
  assert.ok(Math.abs(f - b) / f < 0.05, `${f} ≒ ${b}`);
});

// 細かな字(6pt ほどの Z)を Apple Pencil くらいの間隔の点で書いたとき、角がどれだけ丸まるか
function smallZ() {
  const path = [[0, 0], [6, 0], [0, 6], [6, 6]], pts = [];
  for (let s = 0; s < path.length - 1; s++) {
    const [a, b] = [path[s], path[s + 1]], n = Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / 0.25);
    for (let i = 0; i < n; i++) pts.push(a[0] + (b[0] - a[0]) * i / n, a[1] + (b[1] - a[1]) * i / n, 0.5);
  }
  pts.push(6, 6, 0.5);
  return pts;
}
const cornerGap = (sm) => {
  const line = centerline({ ...base, width: 1.5, sm, pts: smallZ() });
  return Math.max(...[[6, 0], [0, 6]].map(([x, y]) => Math.min(...line.map((q) => Math.hypot(q[0] - x, q[1] - y)))));
};

test('ペンで書いた線は、指やマウスより弱くならし、細かな字の角が丸まりにくい', () => {
  const zoom = 1.3; // iPad の縦向きで A4 を幅に合わせたくらい
  const pen = smoothStrength(zoom, true), other = smoothStrength(zoom, false);
  assert.ok(pen < other, `${pen} < ${other}`);
  assert.equal(other, 1.5); // 指・マウスは今までどおり(2.5px / 拡大率、上限 1.5)
  assert.ok(cornerGap(pen) < 0.4, `ペン: 角のずれ ${cornerGap(pen)}pt`);
  assert.ok(cornerGap(other) > 0.9, `指: 角のずれ ${cornerGap(other)}pt`);
});

test('ならす強さは拡大するほど小さくなり、上限と下限の中に収まる', () => {
  assert.equal(smoothStrength(0.3, true), 1.5);
  assert.equal(smoothStrength(10, true), 0.2);
  assert.equal(smoothStrength(10, false), 0.3);
  assert.ok(smoothStrength(2, true) < smoothStrength(1, true));
});
