// 本棚の広告(js/ads.js)を出す条件と、AdMob の ID のそろい(scripts/check-ad-ids.mjs)
import test from 'node:test';
import assert from 'node:assert/strict';
import { shouldShow, unitFor, AD_UNITS, TEST_UNITS } from '../js/ads.js';
import { problems } from '../scripts/check-ad-ids.mjs';

const base = { native: true, hasUnit: true, adFree: false, library: true, auth: false, editor: false, covered: false };

test('アプリ版の本棚で、無料のプランなら広告を出す', () => {
  assert.equal(shouldShow(base), true);
});

test('ブラウザ版・広告なし・ID がないときは出さない', () => {
  assert.equal(shouldShow({ ...base, native: false }), false);
  assert.equal(shouldShow({ ...base, adFree: true }), false);
  assert.equal(shouldShow({ ...base, hasUnit: false }), false);
});

test('本棚のほかの画面と、ダイアログ・メニューの上には出さない', () => {
  assert.equal(shouldShow({ ...base, library: false }), false);
  assert.equal(shouldShow({ ...base, editor: true }), false);
  assert.equal(shouldShow({ ...base, auth: true }), false);
  assert.equal(shouldShow({ ...base, covered: true }), false);
});

test('テストのときは Google のテスト用の ID を使い、本物の ID が空なら出さない', () => {
  assert.deepEqual(unitFor('android', true), { id: TEST_UNITS.android, testing: true });
  assert.deepEqual(unitFor('ios', true), { id: TEST_UNITS.ios, testing: true });
  assert.equal(unitFor('web', true), null);
  for (const p of ['android', 'ios']) {
    assert.deepEqual(unitFor(p, false), AD_UNITS[p] ? { id: AD_UNITS[p], testing: false } : null);
  }
});

test('AdMob のアプリ ID と広告ユニットの ID がそろっている', () => {
  assert.deepEqual(problems(), []);
});
