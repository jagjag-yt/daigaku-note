// アプリ版(Android)の動きを、ブラウザの中で再現して確かめる(Playwright)。
// 本物のアプリの代わりに window.Capacitor とプラグイン(DavHttp・App・Filesystem・Share)のふりを入れる。
//   DavHttp は Node 側で本当に同期サーバーへ送る(ブラウザからは送らない = CORS を通らない)。
//   かきためノートはログインしないと使えないので、手元で動かした同期サーバー(test/worker-server.mjs)でアカウントを作ってログインする。
//
//   node serve.mjs 8124 &  /  node test/worker-server.mjs 8131 &
//   URL=http://localhost:8124/ API=http://127.0.0.1:8131 node test/native-e2e.cjs
const { chromium } = require('@playwright/test');
const URL = process.env.URL || 'http://localhost:8124/';
const API = process.env.API || 'http://127.0.0.1:8131';
const EMAIL = `native-${Date.now().toString(36)}@example.com`;
const log = (...a) => console.log('✓', ...a);
// テスト用サーバーには前の実行のノートが残っていることがあるので、毎回ちがう名前にする
const TITLE = 'アプリのノート' + Date.now().toString(36);
const fail = (m) => { throw new Error(m); };

// アプリの中身(プラグイン)のふり。約束は DavHttpPlugin.java・SaveFilePlugin.java・@capacitor/filesystem と同じ
const fakeCapacitor = () => {
  window.__native = { back: null, minimized: 0, files: {}, saved: [], saveCancel: false, removed: 0, urlOpen: [], content: {} };
  // ほかのアプリから「このアプリで開く」でファイルが渡されたふり(AppPlugin の appUrlOpen と同じ形)
  window.__native.open = (url, b64) => {
    window.__native.content[url] = new Blob([Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))]);
    window.__native.lastUrl = url;
    for (const cb of window.__native.urlOpen) cb({ url });
  };
  const up = {};
  const join = (parts) => { const bin = parts.map((b) => atob(b)).join(''); return btoa(bin); };
  window.Capacitor = {
    isNativePlatform: () => true,
    getPlatform: () => 'android',
    // ほかのアプリから開かれたファイル(content://)は、__native.content に入れた中身を返す住所に直す
    convertFileSrc: (p) => (window.__native.content[p] ? URL.createObjectURL(window.__native.content[p]) : p),
    Plugins: {
      DavHttp: {
        writeChunk: async ({ id, data, append }) => { up[id] = append ? [...(up[id] || []), data] : [data]; },
        request: async (o) => {
          const body = o.bodyFile ? join(up[o.id] || []) : null;
          delete up[o.id];
          const r = await window.__nativeRequest({ ...o, body });
          const bin = atob(r.body);
          const bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0));
          return { status: r.status, headers: r.headers, file: URL.createObjectURL(new Blob([bytes])), size: bytes.length };
        },
        remove: async () => { window.__native.removed++; },
        cancel: async () => {},
      },
      App: {
        addListener: async (ev, cb) => {
          if (ev === 'backButton') window.__native.back = cb;
          if (ev === 'appUrlOpen') window.__native.urlOpen.push(cb);
          return { remove() {} };
        },
        // Android と同じく、起動したときの住所をずっと返す(ファイルは appUrlOpen でも届くので、ここから読むと二重になる)
        getLaunchUrl: async () => (window.__native.lastUrl ? { url: window.__native.lastUrl } : undefined),
        minimizeApp: async () => { window.__native.minimized++; },
      },
      Filesystem: {
        rmdir: async ({ path }) => { for (const k of Object.keys(window.__native.files)) if (k.startsWith(path + '/')) delete window.__native.files[k]; },
        writeFile: async (o) => { window.__native.files[o.path] = [o.data]; return { uri: 'file:///cache/' + o.path }; },
        appendFile: async (o) => { window.__native.files[o.path].push(o.data); },
      },
      Share: {
        share: async (o) => { window.__native.shared = (window.__native.shared || []).concat([o]); return {}; },
      },
      SaveFile: {
        save: async (o) => {
          if (window.__native.saveCancel) { await new Promise((r) => setTimeout(r, 500)); return { saved: false }; } // 人が閉じるまでの間
          const path = o.path.replace('file:///cache/', '');
          window.__native.saved.push({ ...o, data: join(window.__native.files[path]) });
          return { saved: true };
        },
      },
    },
  };
};

// 広告(AdMob)のふり。js/ads.js が呼ぶものだけ。@capacitor-community/admob と同じく、
// showBanner は広告が届く前に終わり、delay ミリ秒あとに届く(bannerAdLoaded と高さ 60)か、fail なら失敗を知らせてバナーを捨てる。
// reject なら showBanner が断る。届く前の removeBanner は取り消し。resumeBanner は、バナーがなければ何もしない(Android と同じ)
const fakeAdMob = () => {
  localStorage.setItem('kakitame.adsTest', '1'); // Google のテスト広告(ID が空でも出す)
  localStorage.setItem('kakitame.adsRetryMs', '1500');
  const ads = (window.__native.ads = { calls: [], shown: false, banner: false, listeners: {}, delay: 200, fail: false, reject: false, timer: 0 });
  const emit = (ev, data) => (ads.listeners[ev] || []).forEach((cb) => cb(data));
  const size = (h) => emit('bannerAdSizeChanged', { width: h ? 412 : 0, height: h });
  window.Capacitor.Plugins.AdMob = {
    addListener: (ev, cb) => { (ads.listeners[ev] ||= []).push(cb); return Promise.resolve({ remove() {} }); },
    initialize: async (o) => { ads.calls.push(['initialize', o]); },
    showBanner: async (o) => {
      ads.calls.push(['showBanner', o]);
      if (ads.reject) throw new Error('Banner was removed or replaced'); // 前のバナーの片づけが終わっていないときの Android
      clearTimeout(ads.timer);
      ads.timer = setTimeout(() => {
        if (ads.fail) { emit('bannerAdFailedToLoad', { code: 3, message: 'No fill' }); return; }
        ads.banner = true; ads.shown = true; size(60); emit('bannerAdLoaded', {});
      }, ads.delay);
    },
    hideBanner: async () => { ads.calls.push(['hideBanner']); if (ads.banner) { ads.shown = false; size(0); } },
    resumeBanner: async () => { ads.calls.push(['resumeBanner']); if (ads.banner) { ads.shown = true; size(60); } },
    removeBanner: async () => { ads.calls.push(['removeBanner']); clearTimeout(ads.timer); if (ads.banner) size(0); ads.banner = false; ads.shown = false; },
  };
};

async function draw(page, pts) {
  await page.mouse.move(pts[0][0], pts[0][1]);
  await page.mouse.down();
  for (const [x, y] of pts.slice(1)) await page.mouse.move(x, y, { steps: 6 });
  await page.mouse.up();
}

async function device(browser, viewport, errors, name, { ads = false } = {}) {
  const ctx = await browser.newContext({ viewport, hasTouch: false });
  const page = await ctx.newPage();
  page.on('pageerror', (e) => errors.push(`${name}: ${e.message}`));
  if (process.env.DEBUG) page.on('console', (m) => console.log(`  [${name}]`, m.text()));
  // ブラウザから同期サーバーへ直接送ったら失敗(アプリ版では OS の通信だけを使うはず)
  page.on('request', (r) => { if (r.url().startsWith(API)) errors.push(`${name}: ブラウザから直接送った ${r.method()} ${r.url()}`); });
  const sent = [];
  const dev = { code: '' };
  await page.exposeFunction('__nativeRequest', async (o) => {
    sent.push(o.method);
    const res = await fetch(o.url, { method: o.method, headers: o.headers, body: o.body == null ? undefined : Buffer.from(o.body, 'base64') });
    const headers = {};
    res.headers.forEach((v, k) => { headers[k] = v; });
    const body = Buffer.from(await res.arrayBuffer());
    // 番号はメールで送らず、テスト用サーバーの応答(devCode)から読む
    if (o.url.endsWith('/otp/send')) dev.code = JSON.parse(body.toString('utf8')).devCode || '';
    return { status: res.status, headers, body: body.toString('base64') };
  });
  await page.addInitScript(fakeCapacitor);
  if (ads) await page.addInitScript(fakeAdMob);
  await page.addInitScript((api) => localStorage.setItem('daigaku-note.api', api), API);
  await page.goto(URL);
  await page.waitForSelector('#auth:not([hidden])');
  return { ctx, page, sent, dev };
}

// how: 'signup'(アカウント作成)・'login'。番号を送って入れ、本棚が出るまで
async function signIn(d, how) {
  const p = d.page;
  await p.evaluate((h) => { location.hash = `#/${h}`; }, how);
  await p.waitForSelector(`#auth-${how}-form:not([hidden])`);
  await p.fill(`#auth-${how}-email`, EMAIL);
  d.dev.code = '';
  await p.click(`#auth-${how}-form button[type=submit]`);
  await p.waitForSelector('#acct-code-form:not([hidden])');
  if (!d.dev.code) fail('番号を受け取れない');
  await p.fill('#acct-code', d.dev.code);
  await p.waitForSelector('#library:not([hidden])', { timeout: 30000 });
}

// アカウントで今すぐ同期して、結果の文言を返す
async function syncNow(p) {
  await p.click('#sync-btn');
  await p.click('#acct-summary-sync');
  await p.waitForFunction(() => /同期しました|失敗|できません/.test(document.querySelector('#acct-summary .sync-status').textContent), null, { timeout: 30000 });
  const s = await p.textContent('#acct-summary .sync-status');
  await p.click('#sync-close');
  if (!/同期しました/.test(s)) fail('同期できない: ' + s);
  return s;
}

(async () => {
  const browser = await chromium.launch();
  const errors = [];
  try {
    const A = await device(browser, { width: 412, height: 915 }, errors, 'A');
    const page = A.page;
    if (!(await page.evaluate(() => document.documentElement.classList.contains('native-android')))) fail('アプリ版の印(class)が付いていない');
    if ((await page.evaluate(() => navigator.serviceWorker.getRegistrations())).length) fail('アプリ版なのにサービスワーカーを登録した');
    if ((await page.getAttribute('#gn-input', 'accept')) !== '') fail('GoodNotes の取り込みで種類を絞っている');
    if (!(await page.evaluate(() => document.querySelector('#acct-perks-card').hidden))) fail('アプリ版なのに特典(クーポンコードの入力)を出している(ストアの決まりで出せない)');
    log('アプリ版として起動(サービスワーカーなし・取り込みの種類を絞らない・特典の欄なし)');

    // ログインしないと使えない。戻る: アカウント作成のページ → ログインのページ → アプリを裏へ
    await page.evaluate(() => { location.hash = '#/signup'; });
    await page.waitForSelector('#auth-signup-form:not([hidden])');
    await page.evaluate(() => window.__native.back());
    await page.waitForSelector('#auth-login-form:not([hidden])');
    await page.evaluate(() => window.__native.back());
    if ((await page.evaluate(() => window.__native.minimized)) !== 1) fail('ログインのページで戻るを押してもアプリが裏に回らない');
    await page.evaluate(() => { window.__native.minimized = 0; });
    // ログインのページを出しているあいだに .goodnotes が開かれたら、ログインのあとで取り込む
    const { zipOf, events } = await import('./gn-fixture.mjs');
    const gnB64 = Buffer.from(zipOf([['index.events.pb', events()]])).toString('base64');
    await page.evaluate((b64) => window.__native.open('content://com.example.files/document/42', b64), gnB64);
    await page.waitForFunction(() => /ログインしたあとで取り込みます/.test(document.querySelector('#toast-msg').textContent), null, { timeout: 5000 });
    if (!(await page.isHidden('#library')) || !(await page.isHidden('#editor'))) fail('ログインの前に開かれたファイルで本棚・ノートを出した');
    await signIn(A, 'signup');
    log('アカウントを作成してログインした(OS の通信だけで送る)');
    await page.waitForFunction(() => /「骨まとめ」を取り込みました/.test(document.querySelector('#toast-msg').textContent), null, { timeout: 15000 });
    await page.waitForSelector('#editor:not([hidden])');
    log('ログインの前に開かれた .goodnotes を、ログインのあとで取り込んで開いた');
    // ログインしたあとに開かれたファイルはすぐ取り込む。GoodNotes のノートでなければ断る
    await page.evaluate((b64) => window.__native.open('content://com.example.files/document/43', b64), Buffer.from('not a zip').toString('base64'));
    await page.waitForFunction(() => /「受け取ったファイル\.goodnotes」を取り込めませんでした/.test(document.querySelector('#toast-msg').textContent), null, { timeout: 15000 });
    await page.evaluate(() => { location.hash = '#/'; });
    await page.waitForSelector('#library:not([hidden])');
    const copies = await page.locator('#notes .card', { hasText: '骨まとめ' }).count();
    if (copies !== 1) fail(`開かれたファイルを ${copies} 回取り込んだ`);
    log('GoodNotes のノートでないファイルは、取り込めなかったと知らせる(開かれたノートは1冊だけ)');

    // ノートを作って書く
    await page.click('#new-note');
    await page.click('#new-notebook');
    await page.fill('#nn-title', TITLE);
    await page.click('#new-form button[type=submit]');
    await page.waitForSelector('#pages svg');
    const bb = await page.locator('.page').first().boundingBox();
    await draw(page, [[bb.x + 40, bb.y + 120], [bb.x + 200, bb.y + 140], [bb.x + 300, bb.y + 110]]);
    await page.waitForTimeout(300);

    // 戻る: メニュー → ページ一覧(重ねて出ている) → ノートから本棚
    await page.click('#more-btn');
    await page.waitForSelector('.pop');
    await page.evaluate(() => window.__native.back());
    if (await page.locator('.pop').count()) fail('戻るでメニューが閉じない');
    await page.click('#pages-btn');
    await page.waitForSelector('#sidebar:not([hidden])');
    await page.evaluate(() => window.__native.back());
    if (await page.locator('#sidebar').isVisible()) fail('戻るでページ一覧が閉じない');
    if (!(await page.locator('#editor').isVisible())) fail('ページ一覧を閉じたつもりがノートから出てしまった');

    // PDF の書き出し: 端末のキャッシュに書いて、保存先を選ぶ画面へ
    await page.click('#more-btn');
    await page.click('#export-pdf');
    await page.waitForFunction(() => window.__native.saved.length === 1, null, { timeout: 30000 });
    const sv = await page.evaluate(() => window.__native.saved[0]);
    if (sv.name !== `${TITLE}.pdf` || sv.mime !== 'application/pdf' || sv.path !== `file:///cache/export/${TITLE}.pdf`) fail('PDF の書き出し先がおかしい: ' + JSON.stringify({ ...sv, data: undefined }));
    if (!Buffer.from(sv.data, 'base64').subarray(0, 5).equals(Buffer.from('%PDF-'))) fail('書き出した PDF が壊れている');
    await page.waitForFunction(() => /PDFを書き出しました/.test(document.querySelector('#toast-msg').textContent));
    // 選ぶ画面を閉じただけなら、何も出さない
    await page.evaluate(() => { window.__native.saveCancel = true; document.querySelector('#toast').hidden = true; });
    await page.click('#more-btn');
    await page.click('#export-pdf');
    // 「作成しています」は60秒出したままにする表示なので、5秒以内に消えれば「閉じた」の処理で消したもの
    await page.waitForFunction(() => /PDFを作成しています/.test(document.querySelector('#toast-msg').textContent) && !document.querySelector('#toast').hidden);
    await page.waitForFunction(() => document.querySelector('#toast').hidden, null, { timeout: 5000 });
    if (!/PDFを作成しています/.test(await page.textContent('#toast-msg'))) fail('選ぶ画面を閉じたのに、ほかの表示が出た: ' + (await page.textContent('#toast-msg')));
    await page.evaluate(() => { window.__native.saveCancel = false; });
    // 書き出しに失敗したら、エラーを出したままにする
    await page.evaluate(() => { window.__saveOrig = window.Capacitor.Plugins.SaveFile.save; window.Capacitor.Plugins.SaveFile.save = async () => { throw new Error('テストの失敗'); }; });
    await page.click('#more-btn');
    await page.click('#export-pdf');
    await page.waitForFunction(() => /書き出せませんでした/.test(document.querySelector('#toast-msg').textContent), null, { timeout: 30000 });
    await page.waitForTimeout(300);
    if (await page.locator('#toast').isHidden()) fail('書き出しの失敗が表示されない');
    // 保存先を選ぶ画面がない端末では、共有シートで渡す
    await page.evaluate(() => {
      document.querySelector('#toast').hidden = true;
      window.Capacitor.Plugins.SaveFile.save = async () => { throw Object.assign(new Error('保存先を選ぶ画面がありません'), { code: 'NO_PICKER' }); };
    });
    await page.click('#more-btn');
    await page.click('#export-pdf');
    await page.waitForFunction(() => (window.__native.shared || []).length === 1, null, { timeout: 30000 });
    const sh = await page.evaluate(() => window.__native.shared[0]);
    if (sh.files?.[0] !== `file:///cache/export/${TITLE}.pdf`) fail('共有シートに渡したファイルがおかしい: ' + JSON.stringify(sh));
    await page.waitForFunction(() => /PDFを書き出しました/.test(document.querySelector('#toast-msg').textContent) && !document.querySelector('#toast').hidden);
    await page.evaluate(() => { window.Capacitor.Plugins.SaveFile.save = window.__saveOrig; });
    log('PDF を保存先を選ぶ画面で書き出せる(閉じただけなら何も出さない・失敗は知らせる・選ぶ画面がなければ共有シート)');

    await page.evaluate(() => window.__native.back());
    await page.waitForSelector('#library:not([hidden])');
    log('戻る: メニュー → ページ一覧 → 本棚 の順に閉じる');

    // 同期(OS の通信だけで送る)
    log('A:', await syncNow(page));
    for (const m of ['MKCOL', 'PUT', 'PROPFIND']) if (!A.sent.includes(m)) fail(`${m} を送っていない`);

    // 同期ファイルの書き出しも同じく
    await page.click('#sync-btn');
    await page.click('.file-sync summary'); // ファイルで同期の欄はたたんである
    await page.click('#sync-export');
    await page.waitForFunction(() => window.__native.saved.length === 2);
    const sj = await page.evaluate(() => window.__native.saved.at(-1));
    const json = JSON.parse(Buffer.from(sj.data, 'base64').toString('utf8'));
    if (!json.ops?.length) fail('同期ファイルが空');
    if ((await page.evaluate(() => Object.keys(window.__native.files).length)) !== 1) fail('前に書き出したファイルがキャッシュに残っている');
    log('同期ファイルも書き出せる(', json.ops.length, '件)。前に書き出したファイルは消す');
    // 戻る: ダイアログを閉じる → 本棚ではアプリを裏に回す
    await page.evaluate(() => window.__native.back());
    if (await page.locator('#sync-dialog').isVisible()) fail('戻るでダイアログが閉じない');
    await page.fill('#search', 'なにか');
    await page.waitForSelector('#results:not([hidden])');
    await page.evaluate(() => window.__native.back());
    if ((await page.inputValue('#search')) !== '' || (await page.evaluate(() => window.__native.minimized))) fail('戻るで検索が消えない');
    await page.evaluate(() => window.__native.back());
    if ((await page.evaluate(() => window.__native.minimized)) !== 1) fail('本棚で戻るを押してもアプリが裏に回らない');
    log('戻る: ダイアログを閉じ、本棚ではアプリを裏に回す');

    // 別の端末(タブレット)で受け取る
    // 端末 B では広告(テスト広告)も確かめる
    const B = await device(browser, { width: 800, height: 1280 }, errors, 'B', { ads: true });
    const bp = B.page;
    const adShown = () => bp.evaluate(() => window.__native.ads.shown);
    const waitAd = (on) => bp.waitForFunction((v) => window.__native.ads.shown === v && document.documentElement.classList.contains('ad-on') === v, on);
    await bp.waitForTimeout(300);
    if (await adShown()) fail('ログインの画面で広告を出した');
    await signIn(B, 'login');
    await waitAd(true);
    const first = await bp.evaluate(() => window.__native.ads.calls.slice(0, 2));
    if (first[0]?.[0] !== 'initialize' || first[0][1]?.maxAdContentRating !== 'ParentalGuidance') fail('広告の SDK の起動がおかしい: ' + JSON.stringify(first));
    const opt = first[1]?.[1] || {};
    if (first[1]?.[0] !== 'showBanner' || opt.npa !== true || opt.isTesting !== true || opt.position !== 'BOTTOM_CENTER' || !/^ca-app-pub-3940256099942544\//.test(opt.adId)) fail('バナーの頼み方がおかしい: ' + JSON.stringify(first[1]));
    const pad = await bp.evaluate(() => parseFloat(getComputedStyle(document.querySelector('#library')).paddingBottom));
    if (pad < 60) fail('広告の下に本棚が隠れる(余白 ' + pad + 'px)');
    await bp.waitForFunction(() => /広告を表示/.test(document.querySelector('#toast-msg').textContent) && !document.querySelector('#toast').hidden);
    log('B: 本棚の下にテスト広告を出す(好みに合わせない広告・余白を空ける・一度だけ知らせる)');
    log('B:', await syncNow(bp));
    await waitAd(true);
    await bp.click('#sync-btn');
    await waitAd(false);
    await bp.click('#sync-close');
    await waitAd(true);
    await bp.waitForSelector(`.card:has-text("${TITLE}")`);
    await bp.click(`.card:has-text("${TITLE}") .cover`);
    await bp.waitForSelector('.page path, .page svg path');
    log('端末 B にノートと線が届いた');
    await waitAd(false);
    await bp.evaluate(() => window.__native.back());
    await bp.waitForSelector('#library:not([hidden])');
    await waitAd(true);
    // 届く前にノートを開いたら、届いても出さない(iOS では届く前の hideBanner が効かないので取り消す)
    await bp.evaluate(() => { window.__native.ads.delay = 1500; });
    await bp.setViewportSize({ width: 1280, height: 800 }); // 幅が変わったら頼み直す
    await bp.waitForFunction(() => window.__native.ads.calls.filter((c) => c[0] === 'showBanner').length === 2, null, { timeout: 5000 });
    if (await adShown()) fail('幅が変わったのに古いバナーを出したまま');
    await bp.click(`.card:has-text("${TITLE}") .cover`);
    await bp.waitForSelector('#editor:not([hidden])');
    await bp.waitForTimeout(2000);
    if (await adShown()) fail('届く前にノートを開いたのに、ノートの上に広告が出た');
    await bp.evaluate(() => { window.__native.ads.delay = 200; window.__native.ads.fail = true; window.__native.back(); });
    await bp.waitForSelector('#library:not([hidden])');
    log('B: 届く前にノートを開いたら取り消す。画面の幅が変わったら頼み直す');
    // 読み込みに失敗したら、少し待って頼み直す
    await bp.waitForFunction(() => window.__native.ads.calls.filter((c) => c[0] === 'showBanner').length === 3);
    await bp.waitForTimeout(500);
    await bp.evaluate(() => { window.__native.ads.fail = false; });
    if (await bp.evaluate(() => document.documentElement.classList.contains('ad-on'))) fail('失敗したのに余白を空けたまま');
    await waitAd(true);
    // showBanner に断られても、少し待って頼み直す
    await bp.evaluate(() => { window.__native.ads.reject = true; });
    await bp.setViewportSize({ width: 800, height: 1280 });
    await bp.waitForFunction(() => window.__native.ads.calls.filter((c) => c[0] === 'showBanner').length === 5, null, { timeout: 5000 });
    await bp.evaluate(() => { window.__native.ads.reject = false; });
    await waitAd(true);
    log('B: 読み込みに失敗したり断られたりしたら、少し待ってから頼み直す');
    // Pro などで広告なしになったら、バナーを消す
    await bp.evaluate(() => {
      const k = 'daigaku-note.perks';
      const v = JSON.parse(localStorage.getItem(k) || 'null');
      if (!v) throw new Error('特典が端末に覚えられていない');
      localStorage.setItem(k, JSON.stringify({ ...v, adFree: true }));
      window.dispatchEvent(new Event('kakitame:perks'));
    });
    await waitAd(false);
    if ((await bp.evaluate(() => window.__native.ads.calls.at(-1)[0])) !== 'removeBanner') fail('広告なしになってもバナーを消さない');
    const n = await bp.evaluate(() => window.__native.ads.calls.filter((c) => c[0] === 'initialize').length);
    if (n !== 1) fail('広告の SDK を ' + n + ' 回起動した');
    log('B: ダイアログ・ノートの上では広告を隠し、本棚に戻ると出し直す。広告なしになったら消す');

    if (errors.length) fail('エラー:\n' + errors.join('\n'));
    log('アプリ版の通し確認 おわり');
  } finally {
    await browser.close();
  }
})().catch((e) => { console.error('✗', e.message, process.env.DEBUG ? e.stack : ''); process.exit(1); });
