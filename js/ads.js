// 本棚の画面の下に出す広告(アプリ版だけ。Google AdMob のバナー)。
//
// 決めごと(2026-12-01):
// - 出すのはアプリ版(App Store・Google Play)の本棚の画面だけ。ノートを開いている間、ログインの画面、
//   ダイアログ・メニューを開いている間は出さない。全画面の広告は使わない。ブラウザ版(Web・PWA)には出さない
// - 無料のプランとログインしていない人に出す。Pro・Max・広告なしの特典がある人には出さない(js/account.js の adFree)
// - 利用者の好みに合わせない広告(npa)だけを頼む。iPhone・iPad の「トラッキングの許可」は聞かない
// - 広告の SDK は、はじめて広告を出すときに起動する(広告を出さない人では起動しない)
//
// バナーは画面(WebView)の上に OS が重ねて描くので、出ている間は本棚の下にその高さぶんの余白を空ける
// (<html> の class ad-on と --ad-h。style.css)。
//
// 広告ユニットの ID は AdMob の管理画面で作ったもの。空のあいだは広告を出さない。
// 手元や CI で試すときは、localStorage の kakitame.adsTest を '1' にすると Google のテスト広告を出す。
// ID を入れるときは、AdMob のアプリ ID(android/app/src/main/res/values/strings.xml の admob_app_id と
// ios/App/App/Info.plist の GADApplicationIdentifier)も本物にする。scripts/check-ad-ids.mjs が食い違いを止める。

import { isNative, platform } from './native.js';

export const AD_UNITS = { android: '', ios: '' };
// Google が用意しているテスト用の ID(アダプティブ バナー)。押しても収益にならず、規約違反にもならない
export const TEST_UNITS = { android: 'ca-app-pub-3940256099942544/9214589741', ios: 'ca-app-pub-3940256099942544/2435281174' };

const TEST_KEY = 'kakitame.adsTest';
const NOTICE_KEY = 'kakitame.adsNotice';

/**
 * 広告を出してよいか。s は画面の様子:
 * native(アプリ版か)・hasUnit(ID があるか)・adFree・library(本棚が出ているか)・auth(ログインの画面か)・
 * editor(ノートを開いているか)・covered(ダイアログ・メニューが開いているか)
 */
export function shouldShow(s) {
  return !!(s.native && s.hasUnit && !s.adFree && s.library && !s.auth && !s.editor && !s.covered);
}

/** 使う広告ユニットの ID と、テスト広告かどうか。出せなければ null */
export function unitFor(plat, test) {
  if (test) return TEST_UNITS[plat] ? { id: TEST_UNITS[plat], testing: true } : null;
  return AD_UNITS[plat] ? { id: AD_UNITS[plat], testing: false } : null;
}

const store = {
  get(k) { try { return globalThis.localStorage?.getItem(k) ?? null; } catch { return null; } },
  set(k, v) { try { globalThis.localStorage?.setItem(k, v); } catch { /* 覚えられなくても動く */ } },
};

let opts = null;
let state = 'off'; // off(まだ出していない・消した)/ shown / hidden
let started = false; // SDK を起動したか
let queue = Promise.resolve();
let scheduled = false;

const plugin = () => (isNative ? globalThis.Capacitor?.Plugins?.AdMob : undefined);

/**
 * 起動時に一度呼ぶ。o.adFree() は今のアカウントで広告を出さないか、o.toast・o.openDoc は app.js のもの。
 * アプリ版でなければ何もしない
 */
export function init(o) {
  if (!isNative || !plugin()) return;
  opts = o;
  plugin().addListener?.('bannerAdSizeChanged', (size) => setSpace(Number(size?.height) || 0));
  // 本棚・ノート・ログインの画面の切り替えと、ダイアログ・メニューの開け閉めを見張る
  new MutationObserver(schedule).observe(document.body, { subtree: true, attributes: true, attributeFilter: ['hidden', 'open'], childList: true });
  globalThis.addEventListener?.('kakitame:perks', schedule);
  schedule();
}

function setSpace(h) {
  const root = document.documentElement;
  root.style.setProperty('--ad-h', `${Math.max(0, Math.round(h))}px`);
  root.classList.toggle('ad-on', h > 0 && state === 'shown');
}

function schedule() {
  if (scheduled) return;
  scheduled = true;
  requestAnimationFrame(() => {
    scheduled = false;
    queue = queue.then(apply, apply);
  });
}

function screen() {
  const vis = (sel) => { const el = document.querySelector(sel); return !!el && !el.hidden; };
  return {
    native: isNative,
    hasUnit: !!unitFor(platform, store.get(TEST_KEY) === '1'),
    adFree: !!opts?.adFree?.(),
    library: vis('#library'),
    auth: vis('#auth'),
    editor: vis('#editor'),
    covered: !!document.querySelector('dialog[open], .pop'),
  };
}

async function apply() {
  const ad = plugin();
  if (!ad) return;
  const s = screen();
  const want = shouldShow(s);
  if (shouldShow({ ...s, hasUnit: true })) notice(); // 広告の ID を入れる前のバージョンから知らせておく
  try {
    if (want && state !== 'shown') {
      if (state === 'hidden') {
        state = 'shown';
        await ad.resumeBanner().catch(() => show(ad)); // 読み込みに失敗して消えていたら、出し直す
      } else {
        await show(ad);
      }
    } else if (!want && state === 'shown') {
      if (s.adFree || !s.hasUnit) {
        state = 'off';
        await ad.removeBanner();
      } else {
        state = 'hidden';
        await ad.hideBanner();
      }
      setSpace(0);
    } else if (!want && state === 'hidden' && (s.adFree || !s.hasUnit)) {
      state = 'off';
      await ad.removeBanner();
    }
  } catch {
    // 広告が出せなくても、ほかの動きは止めない
  }
}

async function show(ad) {
  const unit = unitFor(platform, store.get(TEST_KEY) === '1');
  if (!unit) return;
  if (!started) {
    // maxAdContentRating: 学生も使うので、保護者の目安があれば見られる程度(PG)までの広告にする
    await ad.initialize({ maxAdContentRating: 'ParentalGuidance' });
    started = true;
  }
  state = 'shown';
  await ad.showBanner({ adId: unit.id, adSize: 'ADAPTIVE_BANNER', position: 'BOTTOM_CENTER', margin: 0, npa: true, isTesting: unit.testing });
}

// 広告を出す対象の人に一度だけ、広告を出すようになることと、プライバシーポリシーの場所を知らせる。
// 規約・ポリシーの「変えるときは事前にアプリ内でお知らせ」のため、広告の ID が空のバージョンでも出す
function notice() {
  if (store.get(NOTICE_KEY)) return;
  store.set(NOTICE_KEY, '1');
  opts?.toast?.('プライバシーポリシーを改定し、無料のプランでは本棚の画面の下に広告を表示するようになります。', 10000, { label: '詳しく', run: () => opts.openDoc?.('privacy.html#ads') });
}
