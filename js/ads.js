// 本棚の画面の下に出す広告(アプリ版だけ。Google AdMob のバナー)。
//
// 決めごと(2026-12-01):
// - 出すのはアプリ版(App Store・Google Play)の本棚の画面だけ。ノートを開いている間、ログインの画面、
//   ダイアログ・メニューを開いている間は出さない。全画面の広告は使わない。ブラウザ版(Web・PWA)には出さない
// - 無料のプランとログインしていない人に出す。Pro・Max・広告なしの特典がある人には出さない(js/account.js の adFree)。
//   ログインしたばかりで特典をまだ受け取っていない端末では、受け取るまで出さない(Pro の人に一瞬出さないように)
// - 利用者の好みに合わせない広告(npa)だけを頼む。iPhone・iPad の「トラッキングの許可」は聞かない
// - 広告を頼むのは、広告を出す人だけ(SDK の initialize も、はじめて広告を出すときに呼ぶ)
//
// バナーは画面(WebView)の上に OS が重ねて描くので、出ている間は本棚の下にその高さぶんの余白を空ける
// (<html> の class ad-on と --ad-h。style.css)。バナーは OS がホームバーなどの上に置く。
//
// プラグイン(@capacitor-community/admob)のくせ:
// - showBanner は広告が届く前に終わり、届いてから(bannerAdLoaded)バナーが画面に出る。
//   iOS では、届く前に hideBanner を呼んでも効かない → 届く前に隠すときは removeBanner で取り消す
// - 読み込みに失敗するとバナーは捨てられ、Android の resumeBanner は何もせずに終わる
//   → 失敗したら「出していない」に戻し、少し待ってから頼み直す
// - バナーの幅は頼んだときの画面の幅で決まる → 画面の幅が変わったら(回転・iPad の分割表示)頼み直す
//
// 広告ユニットの ID は AdMob の管理画面で作ったもの(アプリ「かきためノート」の広告ユニット「本棚の下」)。空にすると広告を出さない。
// 手元や CI で試すときは、localStorage の kakitame.adsTest を '1' にすると Google のテスト広告を出す。
// ID を入れるときは、AdMob のアプリ ID(android/app/src/main/res/values/strings.xml の admob_app_id と
// ios/App/App/Info.plist の GADApplicationIdentifier)も本物にする。scripts/check-ad-ids.mjs が食い違いを止める。

import { isNative, platform } from './native.js';

export const AD_UNITS = { android: 'ca-app-pub-6422017157291772/4211305108', ios: 'ca-app-pub-6422017157291772/7749873672' };
// Google が用意しているテスト用の ID(アダプティブ バナー)。押しても収益にならず、規約違反にもならない
export const TEST_UNITS = { android: 'ca-app-pub-3940256099942544/9214589741', ios: 'ca-app-pub-3940256099942544/2435281174' };

const TEST_KEY = 'kakitame.adsTest';
const NOTICE_KEY = 'kakitame.adsNotice';
const RETRY_MS = 60_000; // 読み込みに失敗したあと、頼み直すまでの時間(テストでは localStorage の kakitame.adsRetryMs で縮める)
// 規約・プライバシーポリシーの改定(広告)を施行する日時(日本時間 2026-12-08 0時)
export const ADS_POLICY_DATE = Date.UTC(2026, 11, 7, 15);

/**
 * 広告を出してよいか。s は画面の様子:
 * native(アプリ版か)・hasUnit(ID があるか)・adFree・unknown(特典をまだ受け取っていないか)・
 * library(本棚が出ているか)・auth(ログインの画面か)・editor(ノートを開いているか)・covered(ダイアログ・メニューが開いているか)
 */
export function shouldShow(s) {
  return !!(s.native && s.hasUnit && !s.adFree && !s.unknown && s.library && !s.auth && !s.editor && !s.covered);
}

/** 使う広告ユニットの ID と、テスト広告かどうか。出せなければ null */
export function unitFor(plat, test) {
  if (test) return TEST_UNITS[plat] ? { id: TEST_UNITS[plat], testing: true } : null;
  return AD_UNITS[plat] ? { id: AD_UNITS[plat], testing: false } : null;
}

/** 改定のお知らせの文。施行の前と後で言い方を変える */
export function noticeText(now = Date.now()) {
  return now < ADS_POLICY_DATE
    ? '12月8日から利用規約とプライバシーポリシーを改定し、無料のプランの場合と、ログインしていない場合は、本棚の画面の下に広告を表示します。'
    : '12月8日に利用規約とプライバシーポリシーを改定し、無料のプランの場合と、ログインしていない場合は、本棚の画面の下に広告を表示するようになりました。';
}

const store = {
  get(k) { try { return globalThis.localStorage?.getItem(k) ?? null; } catch { return null; } },
  set(k, v) { try { globalThis.localStorage?.setItem(k, v); } catch { /* 覚えられなくても動く */ } },
};

let opts = null;
// off: バナーなし / loading: 頼んで届くのを待っている / shown: 出している / hidden: 届いたバナーを隠している
let state = 'off';
let started = false; // SDK を起動したか
let failedAt = 0; // 最後に読み込みに失敗した時刻
let width = 0; // バナーを頼んだときの画面の幅
let retryTimer = 0;
let queue = Promise.resolve();
let scheduled = false;
let noticeTimer = 0;
let noticeTried = false; // この起動でお知らせを出したか(上書きされたら、次に起動したときにもう一度)
let wantSince = 0; // 広告を出してよい様子になった時刻
const SETTLE_MS = 800; // 本棚に戻ってから広告を頼むまで待つ時間(本棚とノートを行き来するたびに頼まないように)

const plugin = () => (isNative ? globalThis.Capacitor?.Plugins?.AdMob : undefined);

/**
 * 起動時に一度呼ぶ。o.adFree() は今のアカウントで広告を出さないか、o.unknown() は特典をまだ受け取っていないか、
 * o.toast・o.openDoc は app.js のもの。アプリ版でなければ何もしない
 */
export function init(o) {
  const ad = plugin();
  if (!isNative || !ad) return;
  opts = o;
  ad.addListener?.('bannerAdSizeChanged', (size) => setSpace(Number(size?.height) || 0));
  ad.addListener?.('bannerAdLoaded', () => run(loaded));
  ad.addListener?.('bannerAdFailedToLoad', () => run(failed));
  // 本棚・ノート・ログインの画面の切り替えと、ダイアログの開け閉め、メニュー(body の直下に足す .pop)を見張る。
  // ノートの中の変化(線・ページ)は見ない(書いている間に余計な仕事をしないように)
  const mo = new MutationObserver(schedule);
  for (const id of ['library', 'auth', 'editor', 'toast']) { // toast: ほかの知らせが消えたら、改定のお知らせを出す
    const el = document.getElementById(id);
    if (el) mo.observe(el, { attributes: true, attributeFilter: ['hidden'] });
  }
  for (const d of document.querySelectorAll('dialog')) mo.observe(d, { attributes: true, attributeFilter: ['open'] });
  mo.observe(document.body, { childList: true });
  globalThis.addEventListener?.('kakitame:perks', schedule);
  globalThis.addEventListener?.('online', schedule);
  let resizeTimer = 0;
  globalThis.addEventListener?.('resize', () => { clearTimeout(resizeTimer); resizeTimer = setTimeout(() => run(resized), 400); });
  schedule();
}

function setSpace(h) {
  const root = document.documentElement;
  root.style.setProperty('--ad-h', `${Math.max(0, Math.round(h))}px`);
  root.classList.toggle('ad-on', h > 0 && state === 'shown');
}

// 順番に一つずつ動かす(プラグインを呼んでいる途中に次の判断をしない)
function run(fn) {
  queue = queue.then(fn, fn).catch(() => {}); // 広告が出せなくても、ほかの動きは止めない
  return queue;
}

function schedule() {
  if (scheduled) return;
  scheduled = true;
  requestAnimationFrame(() => {
    scheduled = false;
    run(apply);
  });
}

function screen() {
  const vis = (id) => { const el = document.getElementById(id); return !!el && !el.hidden; };
  return {
    native: isNative,
    hasUnit: !!unitFor(platform, store.get(TEST_KEY) === '1'),
    adFree: !!opts?.adFree?.(),
    unknown: !!opts?.unknown?.(),
    library: vis('library'),
    auth: vis('auth'),
    editor: vis('editor'),
    covered: !!document.querySelector('dialog[open], body > .pop'),
  };
}

async function apply() {
  const ad = plugin();
  if (!ad) return;
  const s = screen();
  const want = shouldShow(s);
  if (shouldShow({ ...s, hasUnit: true })) notice(); // 広告の ID を入れる前のバージョンから知らせておく
  const gone = s.adFree || !s.hasUnit; // もう出さない(バナーを捨てる)
  if (!want) wantSince = 0;
  else if (!wantSince) wantSince = Date.now();
  if (want) {
    if (state === 'hidden') {
      state = 'shown';
      // iOS では、自動の読み直しに失敗して消えたバナーは戻せない(断られる)。そのときは頼み直す
      await ad.resumeBanner().catch(async () => { await remove(ad); await show(ad); });
    } else if (state === 'off') {
      const wait = failedAt + (Number(store.get('kakitame.adsRetryMs')) || RETRY_MS) - Date.now();
      const settle = wantSince + SETTLE_MS - Date.now();
      if (wait > 0 || settle > 0) { clearTimeout(retryTimer); retryTimer = setTimeout(schedule, Math.max(wait, settle)); return; }
      await show(ad);
    }
  } else if (state === 'loading' || (gone && state !== 'off')) {
    await remove(ad); // 届く前は hideBanner が効かないので取り消す
  } else if (state === 'shown') {
    state = 'hidden';
    setSpace(0);
    await ad.hideBanner();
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
  state = 'loading';
  width = innerWidth;
  try {
    // 返事がないまま止まると、ほかの判断も進まなくなるので、15秒で失敗として扱う
    const call = ad.showBanner({ adId: unit.id, adSize: 'ADAPTIVE_BANNER', position: 'BOTTOM_CENTER', margin: 0, npa: true, isTesting: unit.testing });
    await Promise.race([call, new Promise((_, reject) => setTimeout(() => reject(new Error('timeout')), 15_000))]);
  } catch (err) {
    // 断られた(前のバナーの片づけが終わっていないなど)。届く・失敗の知らせは来ないので、失敗として頼み直す
    if (state === 'loading') await failed();
    throw err;
  }
}

async function remove(ad) {
  state = 'off';
  setSpace(0);
  await ad.removeBanner();
}

// 広告が届いて画面に出た
async function loaded() {
  if (state === 'off') { await plugin().removeBanner(); return; } // 取り消したはずのバナーが届いた(念のため片づける)
  if (state !== 'loading') return;
  failedAt = 0;
  state = 'shown';
  setSpace(Number(getComputedStyle(document.documentElement).getPropertyValue('--ad-h').replace('px', '')) || 0);
  if (!shouldShow(screen())) { state = 'hidden'; setSpace(0); await plugin().hideBanner(); }
}

// 読み込みに失敗した(オフライン・出す広告がないなど)。プラグインはバナーを捨てている
async function failed() {
  if (state === 'off') return;
  state = 'off';
  failedAt = Date.now();
  setSpace(0);
  schedule(); // 本棚にいれば、RETRY_MS あとに頼み直す
}

// 画面の幅が変わった。バナーの幅は頼んだときに決まるので、頼み直す
async function resized() {
  if (state === 'off' || innerWidth === width) return;
  await remove(plugin());
  schedule();
}

// 広告を出す対象の人に一度だけ、広告を出すようになることと、規約・プライバシーポリシーの改定を知らせる。
// 規約・ポリシーの「変えるときは事前にアプリ内でお知らせ」のため、広告の ID が空のバージョンでも出す。
// トーストは次の表示で上書きされるので、しばらく出たまま(か「詳しく」を押した)ときだけ「知らせた」と覚える。
// 上書きされたら、次に起動したときにもう一度出す
function notice() {
  if (store.get(NOTICE_KEY) || noticeTried) return;
  const t = document.getElementById('toast');
  if (t && !t.hidden) return; // ほかの知らせ(元に戻すなど)を消さない。次に画面が変わったときに出す
  noticeTried = true;
  const text = noticeText();
  const done = () => { clearTimeout(noticeTimer); store.set(NOTICE_KEY, '1'); };
  opts?.toast?.(text, 12000, { label: '詳しく', run: () => { done(); opts.openDoc?.('privacy.html#ads'); } });
  noticeTimer = setTimeout(() => {
    const t = document.getElementById('toast');
    if (t && !t.hidden && document.getElementById('toast-msg')?.textContent === text) done();
  }, 6000);
}
