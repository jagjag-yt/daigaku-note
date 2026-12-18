import * as db from './db.js';
import {
  Recorder, emptyNote, applyOp, customTemplates, foldersOf, folderOfNote, folderTree, pagesOf, strokesOf, buildLibrary, newId, strokeHit, styleOf, bgOf, PAGE_A4, addType,
  paintOrder, layerOf,
} from './model.js';
import { isColor } from './validate.js';
import { drawStroke, recognizeShape, strokeInLasso, geometry, strokeSvg, pointInPolygon, smoothStrength } from './ink.js';
import { isItem, itemSvg, drawItem, itemInLasso, onImageReady, releaseImages, imageElement, itemRect, cornerPts, textHeight, fontFamily, fontOf, LINE_HEIGHT } from './items.js';
import { TEMPLATES, SIZES, PAPERS, templatePrims, sizeById, paperColor } from './templates.js';
import { importPdf, renderPdfPage, cancelPdfRender, exportPdf, sha256, imageToPdf } from './pdf.js';
import { buildSyncFile, importSyncFile } from './sync.js';
import * as search from './search.js';
import * as dav from './webdav.js';
import * as accountUI from './account-ui.js';
import { adFree, cachedPerks } from './account.js';
import * as ads from './ads.js';
import { icon, fillIcons, openPopover, closePopover, menu, retargetPopover, popoverOpen, safeRect } from './ui.js';
import * as native from './native.js';
import * as TF from './transform.js';
import * as ER from './erase.js';
import * as SC from './scribble.js';
import { SHAPES, shapePts, tooSmall } from './shapes.js';

const $ = (s) => document.querySelector(s);
// 色と太さは道具ごとに3つずつ「よく使うもの」として並べる。選んでいるものをもう一度押すと入れ替えられる
const PEN_COLORS = ['#1f2937', '#2563eb', '#dc2626'];
const MARKER_COLORS = ['#fde047', '#86efac', '#f9a8d4'];
const PEN_WIDTHS = [1.2, 2.2, 4];
const MARKER_WIDTHS = [8, 14, 22];
const PEN_PALETTE = [
  '#000000', '#1f2937', '#4b5563', '#9ca3af', '#ffffff',
  '#1e3a8a', '#2563eb', '#0ea5e9', '#0d9488', '#16a34a',
  '#65a30d', '#ca8a04', '#f59e0b', '#ea580c', '#dc2626',
  '#be185d', '#db2777', '#9333ea', '#6d28d9', '#78350f',
];
const MARKER_PALETTE = [
  '#fde047', '#fef08a', '#fdba74', '#fca5a5', '#f9a8d4',
  '#d8b4fe', '#a5b4fc', '#93c5fd', '#67e8f9', '#86efac',
  '#bef264', '#d1d5db',
];
// マスキングテープ(暗記用): 下の文字を隠す太い帯。押すとめくれて(薄くなって)下が見える
const TAPE_COLORS = ['#ef4444', '#f97316', '#22c55e'];
const TAPE_WIDTHS = [10, 16, 24];
const TAPE_PALETTE = ['#ef4444', '#f97316', '#eab308', '#22c55e', '#0ea5e9', '#6366f1', '#a855f7', '#ec4899', '#ffffff', '#9ca3af', '#374151'];
const WIDTH_RANGE = { pen: [0.5, 8, 0.1], marker: [4, 32, 1], tape: [6, 40, 1] };
const COVERS = ['#2f5d9e', '#b33a3a', '#2f7d5b', '#7a4fa0', '#c27c1a', '#3a6f7a', '#4b5563', '#a8556f'];
const COVER_NAMES = ['紺', '赤', '緑', '紫', '黄土', '青緑', '灰', '桃'];
const MAX_CANVAS_PX = 4_000_000; // iPad Safari のキャンバス上限を避ける
// ペンの種類と設定(ペンの道具をもう一度押すと出る)。nib はペン先、sens は筆圧感度、stab は手ぶれ補正(0〜100)、dash は線の種類
const PEN_NIBS = {
  fountain: { label: '万年筆', note: '筆圧で太さが変わる、ふつうのペン' },
  ball: { label: 'ボールペン', note: '筆圧に関係なく、いつも同じ太さ' },
  brush: { label: '筆ペン', note: '筆圧で太さが大きく変わる' },
  pencil: { label: '鉛筆', note: '少し薄く、太さの変化は小さめ' },
};
const PEN_DEFAULTS = { nib: 'fountain', sens: 50, stab: 0, dash: '', shape: '' }; // shape: ドラッグで描く図形(空ならふつうに書く)

const APP_VERSION = 'v68'; // sw.js の VERSION と合わせる
const MAX_TABS = 12; // 開いておけるタブの数
const DEFAULT_HIDDEN = ['laser']; // 最初は隠しておく道具(設定やその他のメニューから使う)

const S = {
  rec: null,
  note: null,
  zoom: 1,
  tool: 'pen', // pen | marker | eraser | lasso
  pen: { color: PEN_COLORS[0], width: PEN_WIDTHS[1] },
  marker: { color: MARKER_COLORS[0], width: MARKER_WIDTHS[1] },
  tape: { color: TAPE_COLORS[0], width: TAPE_WIDTHS[1] },
  markerMode: 'marker', // 蛍光ペンの道具で描くもの: marker(蛍光ペン)/ tape(マスキングテープ)
  straight: false, // 蛍光ペン・テープを直線で描く
  revealed: new Set(), // めくったテープ(このノートを開いている間だけ)
  slots: {
    pen: { colors: [...PEN_COLORS], widths: [...PEN_WIDTHS] },
    marker: { colors: [...MARKER_COLORS], widths: [...MARKER_WIDTHS] },
    tape: { colors: [...TAPE_COLORS], widths: [...TAPE_WIDTHS] },
  },
  sidebar: false,
  // 消しゴム: mode = stroke(線ごと)/ normal(なぞった所だけ)/ precise(なぞった所だけ・細かく)。
  // pick = 消すものの種類。back = 消し終わったら前の道具に戻す
  eraser: { si: 1, mode: 'stroke', pick: { pen: true, marker: true, tape: true }, back: false },
  prevTool: 'pen', // 消しゴムに切り替える前の道具
  fit: true, // 幅に合わせた拡大率のままか(手で拡大したら false)
  // 指で書くか: auto(ペンを使うまでは指で書き、ペンを使ったらペンだけで書く)/ on / off
  finger: 'auto',
  penSeen: false, // この端末でペンを使ったことがあるか(auto のとき使う)
  shapes: false, // 図形補正(既定はオフ)
  pressure: true, // ペンの筆圧で線の太さを変える
  scribble: true, // ペンでごしごし往復すると、その下の線を消す
  undo: [],
  redo: [],
  views: new Map(), // pageId -> view
  io: null,
  sel: null, // 投げ縄で選んだ線 { pageId, ids:Set, box }
  // 投げ縄の囲み方(free: 自由な形 / rect: 長方形)と、選ぶものの種類
  lasso: { mode: 'free', pick: { pen: true, marker: true, tape: true, image: true, text: true }, finger: true }, // finger: 指でも囲む
  // テキストの道具で新しく置く文字の設定(書いている途中のテキストボックスは S.edit の中に持つ)
  text: { color: '#1f2937', size: 16, font: '', bold: false, italic: false, underline: false, strike: false, align: '', bg: 'none' },
  sticky: { color: '#fef08a' }, // 次に貼る付箋の色
  edit: null, // 書いている途中のテキストボックス { v, id(書き直しのとき), d, ta }
  palettes: { pen: [...PEN_PALETTE], marker: [...MARKER_PALETTE], tape: [...TAPE_PALETTE] }, // 色のプリセット(編集できる)
  colorHist: { pen: [], marker: [], tape: [] }, // 最近使った色
  // ツールバー: 道具の並び・隠す道具・置く場所(top / bottom)
  tb: { order: ['pen', 'marker', 'eraser', 'lasso', 'text', 'sticky', 'image', 'laser', 'shapes'], hidden: ['laser'], pos: 'top' },
  hs: false, // ページを横に 1 枚ずつ送る(設定)
  ro: new Set(), // 閲覧専用にしているノートの id(端末ごと)
  unlocked: new Set(), // この端末でパスコードを入れて開いたロック中のノート(本棚に戻ると閉じる)
  lockHash: null, // ロック用のパスコード { salt, hash }(この端末だけ)
  present: null, // 発表モード { tool, sidebar, zoom, fit }(戻すための元の状態)。null は普段の表示
  zw: null, // 拡大ウインドウ { pageId, x, y, w }(ページの座標の枠)。null は閉じている
  ruler: null, // 定規 { x, y, a }(画面上の中心と角度)。null はしまっている
  tabs: [], // 開いているノートのタブ: [{ id, title, page }](page は最後に見ていたページ)
  theme: 'system', // 画面の色: system(端末に合わせる)/ light / dark
  ctpl: [], // 自作テンプレート(本棚・ダイアログを開くときに読み直す)
  nn: { tpl: 'lines-b', size: 'a4', paper: 'white' }, // 新しいノートの用紙(前に選んだものを次も使う)
  sbView: 'pages', // ページ一覧の種類: pages / marks(しおり)/ outline(目次)
  lib: { filter: 'all', sort: 'updated', view: 'grid', folder: null }, // 本棚: 表示するノート・並べ替え・並べ方
  clip: null, // コピーしたもの { items: [線・部品のデータ], pageId, cx, cy, n: 同じ場所に貼った回数 }
};
const CLIP_KEY = 'daigaku-note-clip';

// ---------- 起動 ----------
async function init() {
  let device = await db.getMeta('device');
  if (!device) {
    device = newId(8);
    await db.setMeta('device', device);
  }
  const clock = (await db.getMeta('clock')) || { c: 0, l: 0 };
  S.rec = new Recorder(device, clock.c, clock.l);
  const prefs = (await db.getMeta('prefs')) || {};
  if (['auto', 'on', 'off'].includes(prefs.finger)) S.finger = prefs.finger;
  else if (prefs.fingerDraw) S.finger = 'on'; // 以前のバージョンで「指で書く」をオンにしていた
  if (prefs.penSeen) S.penSeen = true;
  // 図形補正は v19 から既定オフ。以前の版は既定オンのまま prefs.shapes を保存していたので、
  // その値は読まず、v19 以降に自分でオンにしたとき(shapeSnap)だけオンにする
  if (prefs.shapeSnap === true) S.shapes = true;
  if (prefs.pressure === false) S.pressure = false;
  if (prefs.scribble === false) S.scribble = false;
  if (prefs.pen) S.pen = prefs.pen;
  S.pen = { ...PEN_DEFAULTS, ...S.pen };
  if (!PEN_NIBS[S.pen.nib]) S.pen.nib = 'fountain';
  for (const k of ['sens', 'stab']) { const v = Number(S.pen[k]); S.pen[k] = Number.isFinite(v) ? Math.max(0, Math.min(100, v)) : PEN_DEFAULTS[k]; }
  if (!['', 'dash', 'dot'].includes(S.pen.dash)) S.pen.dash = '';
  if (S.pen.shape && !SHAPES[S.pen.shape]) S.pen.shape = '';
  if (prefs.marker) S.marker = prefs.marker;
  if (prefs.tape && isHex(prefs.tape.color) && Number(prefs.tape.width) >= WIDTH_RANGE.tape[0] && Number(prefs.tape.width) <= WIDTH_RANGE.tape[1]) S.tape = prefs.tape;
  if (prefs.markerMode === 'tape') S.markerMode = 'tape';
  if (prefs.straight === true) S.straight = true;
  if (prefs.sidebar) S.sidebar = true;
  for (const k of ['pen', 'marker', 'tape']) {
    const sl = prefs.slots?.[k];
    if (sl && sl.colors?.length === 3 && sl.widths?.length === 3) S.slots[k] = sl;
    // 前の版で選んでいた色・太さが並びになければ、先頭に入れておく
    if (!S.slots[k].colors.includes(S[k].color)) S.slots[k].colors[0] = S[k].color;
    if (!S.slots[k].widths.includes(S[k].width)) S.slots[k].widths[0] = S[k].width;
    // 選んでいるのは何番目の枠か(同じ色が2つの枠に入っていても区別できるように)
    if (!(S[k].ci >= 0 && S.slots[k].colors[S[k].ci] === S[k].color)) S[k].ci = S.slots[k].colors.indexOf(S[k].color);
    if (!(S[k].wi >= 0 && S.slots[k].widths[S[k].wi] === S[k].width)) S[k].wi = S.slots[k].widths.indexOf(S[k].width);
  }
  if (prefs.eraser) {
    const pe = prefs.eraser;
    S.eraser = { ...S.eraser, ...pe, pick: { ...S.eraser.pick, ...(pe.pick || {}) } };
    // 以前の「蛍光ペンだけ消す」は、消すものの種類(ペンをオフ)に読み替える
    if (pe.markerOnly && !pe.pick) S.eraser.pick.pen = false;
    delete S.eraser.markerOnly;
    if (!ERASER_MODES[S.eraser.mode]) S.eraser.mode = 'stroke';
    if (!S.eraser.pick.pen && !S.eraser.pick.marker) S.eraser.pick = { pen: true, marker: true }; // 何も消せない設定にはしない
  }
  for (const k of ['pen', 'marker', 'tape']) {
    const pl = prefs.palettes?.[k], hs = prefs.colorHist?.[k];
    const clean = (a) => [...new Set(a.filter((c) => typeof c === 'string' && isHex(c)).map((c) => c.toLowerCase()))];
    if (Array.isArray(pl) && clean(pl).length) S.palettes[k] = clean(pl).slice(0, PALETTE_MAX);
    if (Array.isArray(hs)) S.colorHist[k] = clean(hs).slice(0, HIST_MAX);
  }
  if (['system', 'light', 'dark'].includes(prefs.theme)) S.theme = prefs.theme;
  S.hs = prefs.hs === true;
  if (Array.isArray(prefs.ro)) S.ro = new Set(prefs.ro.filter((x) => typeof x === 'string' && /^\w+$/.test(x)).slice(0, 500));
  if (prefs.lockHash && typeof prefs.lockHash.salt === 'string' && typeof prefs.lockHash.hash === 'string') S.lockHash = prefs.lockHash;
  if (Array.isArray(prefs.tabs)) {
    const seen = new Set();
    S.tabs = prefs.tabs.filter((t) => t && typeof t.id === 'string' && /^\w+$/.test(t.id) && !seen.has(t.id) && seen.add(t.id))
      .slice(0, MAX_TABS).map((t) => ({ id: t.id, title: String(t.title || '').slice(0, 200), page: typeof t.page === 'string' ? t.page : null }));
  }
  if (prefs.tb) {
    const all = S.tb.order;
    const added = Array.isArray(prefs.tb.order) ? all.filter((k) => !prefs.tb.order.includes(k)) : [];
    if (Array.isArray(prefs.tb.order)) S.tb.order = [...new Set(prefs.tb.order.filter((k) => all.includes(k)))].concat(added); // 新しく増えた道具は最後に
    if (Array.isArray(prefs.tb.hidden)) S.tb.hidden = [...new Set(prefs.tb.hidden.filter((k) => all.includes(k) && k !== 'pen').concat(added.filter((k) => DEFAULT_HIDDEN.includes(k))))]; // 新しい道具は、既定で隠すものなら隠す(スマホでツールバーがはみ出さないように)
    if (['top', 'bottom'].includes(prefs.tb.pos)) S.tb.pos = prefs.tb.pos;
  }
  applyTheme();
  if (prefs.nn) {
    if (TEMPLATES.some((t) => t.id === prefs.nn.tpl) || /^c:\w+$/.test(prefs.nn.tpl || '')) S.nn.tpl = prefs.nn.tpl; // c:<id> は自作(無くなっていたら開くときに B罫へ)
    if (SIZES.some((t) => t.id === prefs.nn.size)) S.nn.size = prefs.nn.size;
    if (PAPERS.some((t) => t.id === prefs.nn.paper)) S.nn.paper = prefs.nn.paper;
  }
  if (prefs.lib) {
    if (['updated', 'created', 'name'].includes(prefs.lib.sort)) S.lib.sort = prefs.lib.sort;
    if (['grid', 'list'].includes(prefs.lib.view)) S.lib.view = prefs.lib.view;
  }
  if (prefs.lasso) {
    if (prefs.lasso.mode === 'rect' || prefs.lasso.mode === 'free') S.lasso.mode = prefs.lasso.mode;
    if (prefs.lasso.pick) S.lasso.pick = { ...S.lasso.pick, ...prefs.lasso.pick };
    if (typeof prefs.lasso.finger === 'boolean') S.lasso.finger = prefs.lasso.finger;
  }
  try { const c = JSON.parse(localStorage.getItem(CLIP_KEY) || 'null'); if (c && Array.isArray(c.items) && c.items.length) S.clip = c; } catch {}
  if (['pen', 'marker', 'eraser', 'lasso', 'text', 'sticky'].includes(prefs.tool)) S.tool = prefs.tool; // レーザーは覚えない(開いたらペン)
  if (prefs.sticky && STICKY_COLORS.includes(prefs.sticky.color)) S.sticky = { color: prefs.sticky.color };
  if (prefs.text && typeof prefs.text === 'object') {
    const t = { ...S.text, ...prefs.text };
    t.size = Math.max(6, Math.min(96, Number(t.size) || 16));
    if (!isHex(t.color)) t.color = '#1f2937';
    if (!TEXT_BGS[t.bg]) t.bg = 'none';
    S.text = t;
  }

  navigator.storage?.persist?.().catch(() => {});
  // アプリ版は中身がアプリに入っているので、オフライン用のキャッシュ(サービスワーカー)は使わない。
  // 使うと、アプリを更新しても前の版の画面がキャッシュから出てしまう
  if (native.isNative) document.documentElement.classList.add('native', 'native-' + native.platform);
  if (!native.isNative && 'serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost')) {
    navigator.serviceWorker.register('sw.js', { updateViaCache: 'none' }).catch(() => {});
    // 新しい版が入ったら、書いている最中でなければ読み込み直して切り替える(書いた線は保存済み)
    const hadController = !!navigator.serviceWorker.controller;
    navigator.serviceWorker.addEventListener('controllerchange', () => {
      if (!hadController) return;
      const tryReload = () => (active || penPending ? setTimeout(tryReload, 500) : location.reload());
      tryReload();
    });
  }
  fillIcons();
  bindDialogs();
  bindDocLinks();
  fillSelects();
  bindLibrary();
  bindHomeTip();
  bindLibBar();
  $('#settings-btn').onclick = openSettings;
  applyToolbarLayout();
  buildToolbar();
  bindEditor();
  bindNative();
  onImageReady(onImageLoaded);
  await dav.init({ recorder: S.rec, onRemoteChange: onRemoteChange, onStatus: setSyncStatus });
  accountUI.refresh();
  search.init({ onProgress: (msg) => { const el = $('#search-status'); if (el) el.textContent = msg; } });
  window.addEventListener('hashchange', route);
  route();
  bindOpenedFiles();
}

function savePrefs() {
  db.setMeta('prefs', { finger: S.finger, penSeen: S.penSeen, shapeSnap: S.shapes, pressure: S.pressure, scribble: S.scribble, pen: S.pen, marker: S.marker, slots: S.slots, sidebar: S.sidebar, eraser: S.eraser, tool: S.tool, lib: { sort: S.lib.sort, view: S.lib.view }, nn: S.nn, theme: S.theme, hs: S.hs, tb: S.tb, tabs: S.tabs, ro: [...S.ro], lockHash: S.lockHash, tape: S.tape, markerMode: S.markerMode, straight: S.straight, lasso: S.lasso, palettes: S.palettes, colorHist: S.colorHist, text: S.text, sticky: S.sticky });
}

function route() {
  updateHomeTip();
  flushPen();
  dav.flush(); // アカウントで同期しているとき、ノートを閉じたら待っている変更をすぐ送る
  closePopover();
  if (!$('#toast-act').hidden) $('#toast').hidden = true; // 「元に戻す」付きのトーストだけ、画面が変わったら消す
  for (const d of document.querySelectorAll('dialog[open]')) d.close();
  // Apple・Google から戻ってきた住所(# だけ変わったとき): 引換券を住所から外し、始めたページの住所にする
  if (/^#\/oauth\?/.test(location.hash)) accountUI.acceptOAuth(location.href);
  // ログインしていない(この端末だけで使うとも決めていない)なら、本棚・ノートの代わりにログイン・アカウント作成のページを出す。
  // この端末だけで使っているときも、ログイン・アカウント作成の住所を開いたら、そのページを出す
  if (!accountUI.canUse() || (!accountUI.loggedIn() && /^#\/(login|signup)\b/.test(location.hash))) {
    closeEditor();
    $('#library').hidden = true;
    $('#editor').hidden = true;
    accountUI.showAuth(location.hash);
    return;
  }
  accountUI.hideAuth();
  setTimeout(importOpenedFiles); // ログインのページを出していたあいだに開かれたファイルを取り込む
  // ログイン済みなら本棚へ(履歴に足さずに置き換える。足すと、戻るでログインのページの住所に戻り、また本棚へ…と抜けられないため)
  if (/^#\/(login|signup)\b/.test(location.hash)) history.replaceState(null, '', '#/');
  const m = location.hash.match(/^#\/note\/(\w+)(?:\/p\/(\w+))?/);
  if (m) return openNote(m[1], m[2]);
  // 本棚: #/f/<id> はフォルダの中
  const fm = location.hash.match(/^#\/f\/(\w+)/);
  S.lib.folder = fm ? fm[1] : null;
  if (fm) S.lib.filter = 'all';
  showLibrary();
}

// GoodNotes のノート(.goodnotes)を取り込む。ファイル選択・ほかのアプリから開かれたとき(receiveOpenedFiles)の両方から使う
async function importGoodnotesFiles(files) {
  for (const file of files) {
    try {
      toast(`「${file.name}」を読み込んでいます…`, 120000);
      const { importGoodnotes } = await import('./goodnotes.js');
      const into = curFolder();
      const r = await importGoodnotes(file, S.rec);
      if (into) await db.putOps([S.rec.make(r.noteId, 'note.move', { folder: into })], S.rec.clock); // 開いていたフォルダに入れる
      dav.schedule();
      for (const pid of r.pageIds) search.markDirty(r.noteId, pid);
      const parts = [`${r.pages}ページ`, `手書き${r.strokes}本`];
      if (r.images) parts.push(`画像${r.images}枚`);
      if (r.texts) parts.push(`テキスト${r.texts}個`);
      let skipped = r.skippedImages ? `。表示できない形式の画像${r.skippedImages}枚は取り込んでいません` : '';
      if (r.lostPages) skipped += `。${r.lostPages}ページは背景のPDFがファイルの中に見つからなかったため、白紙で取り込みました`;
      toast(`「${r.title}」を取り込みました(${parts.join('、')})${skipped}`, skipped ? 8000 : 5000);
      if (files.length === 1) location.hash = '#/note/' + r.noteId;
      else if (location.hash.startsWith('#/note/')) location.hash = '#/'; // ノートを開いていたら本棚へ
      else showLibrary();
    } catch (err) {
      console.error(err);
      toast(`「${file.name}」を取り込めませんでした: ${err.message}`, 8000);
    }
  }
}

// ほかのアプリ(ファイルアプリ・Google ドライブ・LINE など)から「このアプリで開く」で渡された .goodnotes。
// ログインのページを出しているあいだは取り込まず、本棚・ノートを開けるようになってから取り込む(route() が呼ぶ)
const openedFiles = [];
let importingOpened = false;
function receiveOpenedFiles(files) {
  openedFiles.push(...files);
  if (!accountUI.canUse()) toast(`「${files.map((f) => f.name).join('」「')}」は、ログインしたあとで取り込みます`, 6000);
  importOpenedFiles();
}
async function importOpenedFiles() {
  if (importingOpened || !openedFiles.length || !accountUI.canUse()) return;
  importingOpened = true;
  try {
    while (openedFiles.length && accountUI.canUse()) await importGoodnotesFiles(openedFiles.splice(0));
  } finally {
    importingOpened = false;
  }
}
function bindOpenedFiles() {
  native.onOpenFile((file) => receiveOpenedFiles([file]), (err) => toast(`「${err.fileName || 'ファイル'}」を取り込めませんでした: ${err.message}`, 8000));
  // ブラウザ版: パソコンの Chrome・Edge にインストールしたとき、.goodnotes を開くアプリに出る(manifest.webmanifest の file_handlers)
  if (!native.isNative && 'launchQueue' in window) {
    window.launchQueue.setConsumer(async (params) => {
      const files = await Promise.all((params.files || []).map((h) => h.getFile().catch(() => null)));
      const gn = files.filter((f) => f && /\.goodnotes$/i.test(f.name));
      if (gn.length) receiveOpenedFiles(gn);
    });
  }
}

// この端末にあるノートの数(ログインのページで、ノートが消えないことを知らせるため)
async function countNotes() {
  const lib = buildLibrary(await db.noteLevelOps());
  return [...lib.values()].filter((n) => !n.deleted && !n.purged && n.titleS).length;
}

// action: { label, run } を渡すと「元に戻す」などのボタンを付ける
function toast(msg, ms = 2500, action) {
  const t = $('#toast');
  $('#toast-msg').textContent = msg;
  const b = $('#toast-act');
  b.hidden = !action;
  if (action) {
    b.textContent = action.label;
    b.onclick = () => { t.hidden = true; action.run(); };
    ms = Math.max(ms, 5000);
  }
  t.hidden = false;
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => (t.hidden = true), ms);
}

const coarse = () => matchMedia('(pointer: coarse)').matches;
// ダイアログを開く。iPad などでは勝手にキーボードを出さない
function showDialog(d, focusEl) {
  d.showModal();
  if (coarse()) { d.focus(); } else if (focusEl) { focusEl.focus(); focusEl.select?.(); }
}
// 利用規約・プライバシーポリシーのページ(a[data-doc])。ブラウザ版は新しいタブで開く(書いている途中の画面を離れないように)。
// アプリ版は、公開している Web 版の同じページを OS のブラウザの画面で開く(アプリの画面の中で移ると戻れないため)
const PUBLIC_WEB = 'https://jagjag-yt.github.io/daigaku-note/';
function openDoc(href) {
  if (!navigator.onLine) { toast('インターネットにつながっていないため、開けません。'); return; }
  native.openPage(new URL(href, PUBLIC_WEB).href).catch(() => toast('ページを開けませんでした。'));
}
function bindDocLinks() {
  document.addEventListener('click', (e) => {
    const a = e.target.closest?.('a[data-doc]');
    if (!a || !native.isNative) return;
    e.preventDefault();
    openDoc(a.getAttribute('href'));
  });
}

// どのダイアログにも右上の × と、背景を押したら閉じる動きを付ける
function bindDialogs() {
  for (const d of document.querySelectorAll('dialog')) {
    d.tabIndex = -1;
    const x = document.createElement('button');
    x.type = 'button';
    x.className = 'dlg-close icon-btn small';
    x.setAttribute('aria-label', '閉じる');
    x.innerHTML = icon('close', 18);
    x.onclick = () => d.close();
    d.prepend(x);
    d.addEventListener('pointerdown', (e) => { d._downOnBackdrop = e.target === d; });
    d.addEventListener('click', (e) => {
      if (e.target !== d || !d._downOnBackdrop || d.classList.contains('busy')) return; // 通信の途中は閉じない
      const r = d.getBoundingClientRect();
      if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) d.close();
    });
  }
}

// 確かめる(ブラウザ標準の confirm の代わり)。押したのが ok なら true
// alt: { label } を渡すと3つめのボタン(取り返せない操作)を左に出し、押されたら 'alt' を返す
function askConfirm({ heading, message, ok, danger = false, alt = null }) {
  return new Promise((resolve) => {
    const d = $('#confirm-dialog');
    $('#confirm-heading').textContent = heading;
    $('#confirm-msg').textContent = message;
    const b = $('#confirm-ok');
    b.textContent = ok;
    b.className = danger ? 'primary danger-fill' : 'primary';
    const a = $('#confirm-alt');
    a.hidden = $('#confirm-spacer').hidden = !alt;
    a.textContent = alt ? alt.label : '';
    let result = false;
    a.onclick = () => { result = 'alt'; d.close(); };
    $('#confirm-form').onsubmit = (e) => { e.preventDefault(); result = true; d.close(); };
    $('#confirm-cancel').onclick = () => d.close();
    d.addEventListener('close', () => resolve(result), { once: true });
    d.showModal();
    $('#confirm-cancel').focus(); // 消すなどの取り返せない操作なので、うっかり Enter で進まないように
  });
}

// 名前を入力してもらう(ブラウザ標準の prompt の代わり)
function askName(heading, value, { secret = false } = {}) {
  return new Promise((resolve) => {
    const d = $('#rename-dialog'), inp = $('#rename-input');
    $('#rename-heading').textContent = heading;
    // パスコードを聞くときは伏せ字・数字のキーボード
    inp.type = secret ? 'password' : 'text';
    inp.inputMode = secret ? 'numeric' : '';
    inp.autocomplete = secret ? 'off' : 'off';
    d.addEventListener('close', () => { inp.type = 'text'; inp.inputMode = ''; }, { once: true });
    inp.value = value || '';
    let result = null;
    $('#rename-form').onsubmit = (e) => { e.preventDefault(); result = inp.value.trim(); d.close(); };
    $('#rename-cancel').onclick = () => d.close();
    d.addEventListener('close', () => resolve(result), { once: true });
    d.showModal();
    inp.focus();
    inp.select();
  });
}

// アプリ版だけの設定
function bindNative() {
  if (!native.isNative) return;
  // Android のファイル選択は拡張子(.goodnotes)を種類に直せず、選べなくなるので絞らない(中身で確かめる)。
  // iOS は絞らないと「写真を撮る」が出てしまう(カメラの許可を用意していないので落ちる)ので、そのまま
  if (native.platform === 'android') $('#gn-input').accept = '';
  // Android のアプリ版は、画面の端の幅(--safe-area-inset-*)を読み込みのあとや画面を回したときに入れてくる。
  // 入ったら、幅に合わせた表示などを合わせ直す
  // (値が変わったときだけ。書いている最中なら、書き終わるまで待つ)
  let saTimer = 0, saLast = '';
  const saNow = () => { const r = safeRect(); return [r.top, r.left, innerWidth - r.right, innerHeight - r.bottom].map(Math.round).join(','); };
  const saCheck = () => {
    if (active || penPending) { saTimer = setTimeout(saCheck, 300); return; }
    const now = saNow();
    if (now !== saLast) { saLast = now; window.dispatchEvent(new Event('resize')); }
  };
  saLast = saNow();
  new MutationObserver(() => {
    clearTimeout(saTimer);
    saTimer = setTimeout(saCheck, 50);
  }).observe(document.documentElement, { attributes: true, attributeFilter: ['style'] });
  // Android の「戻る」: 開いているものを内側から閉じる → ノートから本棚へ → 何もなければアプリを裏へ
  native.onBackButton(() => {
    if (popoverOpen()) { closePopover(); return true; }
    const d = [...document.querySelectorAll('dialog[open]')].pop();
    if (d) { if (d.requestClose) d.requestClose(); else d.close(); return true; }
    // ページ一覧は、画面に重なって出ているとき(狭い画面)だけ閉じる。横に並んでいるときはそのまま
    if (!$('#sidebar').hidden && $('#sb-scrim').getClientRects().length) { $('#pages-close').click(); return true; }
    if (!$('#auth').hidden) {
      // アカウント作成のページからはログインのページへ。番号の画面からはメールアドレスの画面へ
      if (!$('#acct-code-form').hidden) { $('#acct-back').click(); return true; }
      // この端末だけで使っている人が、本棚からログイン・アカウント作成のページに来ていたなら本棚へ戻す
      if (accountUI.localOnly()) { location.replace('#/'); return true; }
      if (/^#\/signup\b/.test(location.hash)) { location.replace('#/login'); return true; }
      return false;
    }
    if (/^#\/note\//.test(location.hash)) {
      if (S.sel) { clearSelection(); return true; } // 投げ縄で選んでいるなら、まず選択を外す
      location.hash = '#/';
      return true;
    }
    if ($('#search').value) { $('#search').value = ''; runSearch(); return true; } // 検索の結果を出しているなら消す
    return false;
  });
}

// ブラウザではダウンロード、アプリでは保存先を選ぶ画面(Android)・共有シート(iOS)で渡す。
// 戻り値: 'saved' / 'cancelled'(選ぶ画面を閉じた) / 'failed'(エラーはここで知らせる)
async function download(data, name, type) {
  const blob = data instanceof Blob ? data : new Blob([data], { type });
  try {
    return await native.saveFile(blob, name, blob.type || type);
  } catch (e) {
    toast('書き出せませんでした: ' + e.message, 6000);
    return 'failed';
  }
}

const stamp = () => new Date().toISOString().slice(0, 16).replace(/[-:T]/g, '');
// ファイル名に使えない文字を置き換え、長すぎる名前は切る(多くの端末でファイル名は 255 バイトまで。日本語は1文字3バイト)
const safeName = (s) => [...(s || 'ノート').replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_')].slice(0, 60).join('').trim() || 'ノート';
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

function fillSelects() {
  for (const sel of document.querySelectorAll('select.tpl-select')) {
    sel.innerHTML = TEMPLATES.map((t) => `<option value="${t.id}">${t.label}</option>`).join('');
    sel.value = 'lines-b';
  }
  for (const sel of document.querySelectorAll('select.size-select')) {
    sel.innerHTML = SIZES.map((s) => `<option value="${s.id}">${s.label}</option>`).join('');
  }
  $('#pp-size').insertAdjacentHTML('afterbegin', '<option value="">今のページと同じ</option>');
  $('#pp-size').value = '';
  tplPicker($('#nn-tpl'), 'lines-b');
  tplPicker($('#pp-tpl'), 'lines-b');
  paperPicker($('#nn-paper'), 'white', $('#nn-tpl'));
  paperPicker($('#pp-paper'), 'white', $('#pp-tpl'));
  let tplTarget = null;
  for (const b of document.querySelectorAll('.tpl-add')) b.onclick = () => { tplTarget = $('#' + b.dataset.for); $('#tpl-input').click(); };
  $('#tpl-input').onchange = (e) => {
    const f = e.target.files[0];
    e.target.value = '';
    if (f) addCustomTpl(f, tplTarget);
  };
  $('#nn-size').onchange = () => tplPicker($('#nn-tpl'), $('#nn-tpl').dataset.value, sizeById($('#nn-size').value));
  $('#pp-size').onchange = () => tplPicker($('#pp-tpl'), $('#pp-tpl').dataset.value, $('#pp-size').value ? sizeById($('#pp-size').value) : addRef || PAGE_A4);
  coverPicker($('#nn-cover'), COVERS[0]);
}

// 用紙(テンプレート)を見本の絵で選ぶ。選んだ値は el.dataset.value
// size: { w, h } 見本の縦横比(選んだ用紙サイズに合わせる)
function tplPicker(el, value, size = PAGE_A4) {
  el.innerHTML = '';
  const { w, h } = size;
  // 見本は小さいので、罫線を画面で 1px 以上の太さにして見分けられるようにする
  const minW = (w / 100) * 0.8;
  for (const t of TEMPLATES) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'tpl-opt';
    b.dataset.tpl = t.id;
    b.setAttribute('role', 'radio');
    b.innerHTML = `<svg viewBox="0 0 ${w} ${h}" style="--ar:${w} / ${h}" preserveAspectRatio="none" aria-hidden="true">${templateSvg({ type: 'blank', ruling: t.id }, w, h, minW)}</svg><span></span>`;
    b.querySelector('span').textContent = t.label;
    b.onclick = () => { setPick(el, t.id); syncSizeSel(el); };
    el.appendChild(b);
  }
  // 自作テンプレート(PDF のページ)。長押し・右クリックで削除
  for (const t of S.ctpl) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'tpl-opt custom';
    b.dataset.tpl = 'c:' + t.id;
    b.setAttribute('role', 'radio');
    b.innerHTML = `<img alt="" style="--ar:${Number(t.w) || 1} / ${Number(t.h) || 1}" aria-hidden="true"><span></span>`;
    b.querySelector('span').textContent = t.name;
    b.title = `${t.name}(長押し・右クリック・Delete キーで削除)`;
    tplThumb(t).then((url) => { if (url) b.querySelector('img').src = url; });
    b.onclick = () => { setPick(el, b.dataset.tpl); syncSizeSel(el); };
    const del = () => deleteCustomTpl(t, el);
    longPress(b, del);
    b.addEventListener('contextmenu', (e) => { e.preventDefault(); del(); });
    b.addEventListener('keydown', (e) => { if (e.key === 'Delete' || e.key === 'Backspace') { e.preventDefault(); del(); } });
    el.appendChild(b);
  }
  if (!el.querySelector(`[data-tpl="${CSS.escape(value)}"]`)) value = 'lines-b'; // 消えた自作テンプレートなど
  setPick(el, value);
  syncSizeSel(el);
}
// 自作テンプレートの見本(一度描いたら覚えておく)
const tplThumbs = new Map();
function tplThumb(t) {
  const k = `${t.hash}/${t.page}`;
  if (!tplThumbs.has(k)) {
    tplThumbs.set(k, (async () => {
      const c = document.createElement('canvas');
      c.width = 160;
      c.height = Math.round((160 * t.h) / t.w);
      await renderPdfPage(c, t.hash, t.page);
      return c.toDataURL('image/png');
    })().catch(() => { tplThumbs.delete(k); return null; }));
  }
  return tplThumbs.get(k);
}
// 自作テンプレートは大きさと見た目が決まっているので、サイズと紙の色の選択を止める
function syncSizeSel(el) {
  const sel = el.id === 'nn-tpl' ? $('#nn-size') : el.id === 'pp-tpl' ? $('#pp-size') : null;
  if (!sel) return;
  const custom = (el.dataset.value || '').startsWith('c:');
  sel.disabled = custom;
  sel.title = custom ? 'ページは自作テンプレートと同じ大きさで作ります' : '';
  for (const b of $(el.id === 'nn-tpl' ? '#nn-paper' : '#pp-paper').children) b.disabled = custom;
}
const customTpl = (v) => (v && v.startsWith('c:') ? S.ctpl.find((t) => t.id === v.slice(2)) : null);
async function loadCustomTpl() {
  S.ctpl = customTemplates(buildLibrary(await db.noteLevelOps()));
}
// 自作テンプレートを追加: PDF(全ページ、20 ページまで)か画像を、テンプレートとして保存する
async function addCustomTpl(file, pickerEl) {
  try {
    toast('テンプレートを読み込んでいます…', 60000);
    const pdf = file.type === 'application/pdf' || /\.pdf$/i.test(file.name) ? file : await imageToPdf(file);
    const { hash, sizes } = await importPdf(pdf);
    const base = file.name.replace(/\.[^.]+$/, '') || 'テンプレート';
    const ops = sizes.slice(0, 20).map((sz, i) => S.rec.make(newId(), 'tpl.add', { name: sizes.length > 1 ? `${base} (${i + 1})` : base, hash, page: i + 1, w: sz.w, h: sz.h }));
    await db.putOps(ops, S.rec.clock);
    dav.schedule();
    await loadCustomTpl();
    const pick = 'c:' + ops[0].n;
    for (const id of ['nn-tpl', 'pp-tpl']) {
      const el = $('#' + id);
      const size = id === 'nn-tpl' ? sizeById($('#nn-size').value) : $('#pp-size').value ? sizeById($('#pp-size').value) : addRef || PAGE_A4;
      tplPicker(el, el === pickerEl ? pick : el.dataset.value, size);
    }
    toast(sizes.length > 20 ? `${sizes.length}ページのうち、最初の20ページをテンプレートに追加しました` : `テンプレートを${Math.min(sizes.length, 20)}つ追加しました`);
  } catch (err) {
    toast('テンプレートを読み込めませんでした: ' + err.message, 6000);
  }
}
async function deleteCustomTpl(t, el) {
  if (!(await askConfirm({ heading: '自作テンプレートを削除', message: `「${t.name}」をテンプレートの一覧から外します。このテンプレートで作ったページはそのまま残ります。`, ok: '削除', danger: true }))) return;
  await db.putOps([S.rec.make(t.id, 'tpl.delete', {})], S.rec.clock);
  dav.schedule();
  await loadCustomTpl();
  for (const id of ['nn-tpl', 'pp-tpl']) {
    const p = $('#' + id);
    tplPicker(p, p.dataset.value, id === 'nn-tpl' ? sizeById($('#nn-size').value) : addRef || PAGE_A4);
  }
  el.querySelector('[tabindex="0"]')?.focus(); // 消したあとは、選んでいる見本へ
}
// 紙の色を選ぶ。tplEl: 用紙の見本(選んだ色で見本の紙を塗る)
function paperPicker(el, value, tplEl) {
  el.innerHTML = '';
  for (const p of PAPERS) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'paper-opt';
    b.dataset.paper = p.id;
    b.style.setProperty('--paper', p.c);
    b.setAttribute('role', 'radio');
    b.setAttribute('aria-label', '紙の色: ' + p.label);
    b.title = p.label;
    b.onclick = () => { setPick(el, p.id); tintTpl(tplEl, p.id); };
    el.appendChild(b);
  }
  setPick(el, value);
  tintTpl(tplEl, value);
  if (tplEl) syncSizeSel(tplEl); // 自作テンプレートを選んでいるなら、作り直した紙の色も止める
}
function tintTpl(tplEl, paper) {
  if (tplEl) tplEl.style.setProperty('--paper', paperColor({ type: 'blank', paper }));
}
function setPick(el, value) {
  el.dataset.value = value;
  for (const b of el.children) {
    const on = (b.dataset.tpl || b.dataset.cover || b.dataset.paper) === value;
    b.classList.toggle('on', on);
    b.setAttribute('aria-checked', on);
  }
  // ラジオの作法: 選んでいる1つだけタブで止まり、矢印キーで選び直す
  for (const b of el.children) b.tabIndex = b.getAttribute('aria-checked') === 'true' ? 0 : -1;
  if (!el.querySelector('[tabindex="0"]') && el.firstElementChild) el.firstElementChild.tabIndex = 0;
  if (!el._roving) {
    el._roving = true;
    el.addEventListener('keydown', (e) => {
      const d = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[e.key];
      if (!d) return;
      const items = [...el.children], i = items.indexOf(document.activeElement);
      if (i < 0) return;
      e.preventDefault();
      const nb = items[(i + d + items.length) % items.length];
      nb.focus();
      nb.click();
    });
  }
}
function coverPicker(el, value, onPick) {
  el.innerHTML = '';
  for (const c of COVERS) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'cover-opt';
    b.dataset.cover = c;
    b.style.setProperty('--cover', c);
    b.setAttribute('role', 'radio');
    b.setAttribute('aria-label', '表紙の色: ' + COVER_NAMES[COVERS.indexOf(c)]);
    b.title = COVER_NAMES[COVERS.indexOf(c)];
    b.onclick = () => { setPick(el, c); onPick?.(c); };
    el.appendChild(b);
  }
  setPick(el, value);
}

// ---------- op の記録 ----------
function mk(t, p, n = S.note.id) {
  return S.rec.make(n, t, p);
}
async function commit(ops) {
  // 閲覧専用のノートは書き換えない(ページの追加・貼り付け・取り消しなど、どの操作から来ても)
  if (isRO() && ops.some((op) => op.n === S.note.id)) { toast('閲覧専用です。書くには、その他のメニューの「閲覧専用」を外してください'); return false; }
  for (const op of ops) if (S.note && op.n === S.note.id) applyOp(S.note, op);
  try {
    await db.putOps(ops, S.rec.clock);
    setSaved(true);
    dav.schedule();
    const mine = S.note ? ops.filter((op) => op.n === S.note.id) : []; // 別のノートへ送った op は、このノートの検索・サムネイルに関係しない
    if (S.note) for (const op of mine) if (op.t === 'page.add') search.markDirty(S.note.id, op.p.page.id);
    if (S.note) thumbsDirty(mine);
    return true;
  } catch (e) {
    setSaved(false);
    toast('保存に失敗しました: ' + e.message, 6000);
    return false;
  }
}
// 線が変わったページのサムネイルを少し後で描き直す
const dirtyThumbs = new Set();
let thumbTimer = 0;
function thumbsDirty(ops) {
  if (!S.sidebar || !S.thumbs?.size) return;
  for (const op of ops) {
    const p = op.p || {};
    if (op.t === 'stroke.add' || op.t === 'item.add') dirtyThumbs.add(p.s.pageId);
    const ids = p.ids || Object.keys(p.tf || p.styles || {});
    for (const id of ids) { const d = S.note.strokes.get(id)?.data; if (d) dirtyThumbs.add(d.pageId); }
  }
  clearTimeout(thumbTimer);
  thumbTimer = setTimeout(function run() {
    // 書いている最中は描き直さない(ペンの動きを邪魔しない)
    if (active || penPending) { thumbTimer = setTimeout(run, 600); return; }
    for (const id of dirtyThumbs) {
      const row = S.thumbs.get(id), pg = S.note && pagesOf(S.note).find((x) => x.id === id);
      if (row && pg && row.dataset.drawn) drawThumb(row.querySelector('canvas'), pg);
    }
    dirtyThumbs.clear();
  }, 600);
}

function setSaved(ok) {
  const el = $('#saved');
  if (el) el.textContent = ok ? '端末に保存済み' : '保存エラー';
}
function setSyncStatus(msg) {
  for (const el of document.querySelectorAll('.sync-status')) el.textContent = msg;
  const bad = /失敗|エラー|できません/.test(msg || '');
  $('.sync-dot').hidden = !bad;
  $('#sync-btn').title = bad ? '同期: ' + msg : '同期';
  // アカウントの鍵が断られたら、本棚のボタン・同期のダイアログ・開いているアカウントの画面をログインの状態に戻す
  accountUI.refresh();
}

// 他の端末の変更が届いたとき
async function onRemoteChange(noteIds) {
  for (const n of noteIds) search.markNoteDirty(n);
  if (S.tabs.length) { const at = Date.now(); reconcileTabs(buildLibrary(await db.noteLevelOps()), at); renderTabs(); } // ほかの端末での名前の変更・削除をタブに映す
  if (S.note && noteIds.has(S.note.id)) {
    // 書いている途中なら、書き終えてから描き直す(描き直すと書いている欄が消える。
    // 変換中の文字があるうちに欄を消すと、iPad ではアプリが落ちることがある)
    if (S.edit) { S.edit.remote = true; return; }
    const top = $('#scroller').scrollTop;
    const ops = await db.opsForNote(S.note.id);
    const note = emptyNote(S.note.id);
    for (const op of ops) applyOp(note, op);
    S.note = note;
    $('#title').textContent = note.title;
    renderPages();
    $('#scroller').scrollTop = top;
  } else if (!$('#library').hidden) {
    showLibrary();
  }
}

// 同期のダイアログを開く
function openSync() {
  $('#device-id').textContent = S.rec.device;
  accountUI.refresh();
  showDialog($('#sync-dialog'), null);
}

// ---------- ノート一覧 ----------
// iPhone・iPad の Safari では、7日ほど開かないとサイトの保存(IndexedDB)が消されることがある。
// ログインしていない人(ノートがこの端末にしかない)にだけ、アカウントを作って同期するよう案内する。
// 「ホーム画面に追加」は勧めない(ホーム画面から開くと保存の場所が Safari と別になり、ノートが空に見えるため)
const HOME_TIP_KEY = 'daigaku-note.home-tip-closed';
function isIosSafari() {
  const ua = navigator.userAgent;
  const ios = /iPhone|iPad|iPod/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1);
  // iOS の Chrome・Firefox・Edge や、LINE などのアプリの中のブラウザは除く(文言が合わないため)
  const other = /CriOS|FxiOS|EdgiOS|OPiOS|Line\/|FBAN|FBAV|Instagram|Twitter/.test(ua) || !/Safari\//.test(ua);
  const standalone = navigator.standalone === true || matchMedia('(display-mode: standalone)').matches;
  return !native.isNative && ios && !other && !standalone;
}
function updateHomeTip() {
  const tip = $('#home-tip');
  if (!tip) return;
  let closed = false;
  try { closed = localStorage.getItem(HOME_TIP_KEY) === '1'; } catch {}
  tip.hidden = closed || accountUI.loggedIn() || !isIosSafari();
  // 前にログインしたことがある人には「ログインする」(アカウントを作り直させない)
  tip.querySelector('.home-tip-signup').textContent = accountUI.hadAccount() ? 'ログインする' : 'アカウントを作る';
}
function bindHomeTip() {
  const tip = $('#home-tip');
  if (!tip) return;
  tip.querySelector('.home-tip-close').addEventListener('click', () => {
    try { localStorage.setItem(HOME_TIP_KEY, '1'); } catch {}
    tip.hidden = true;
  });
  tip.querySelector('.home-tip-signup').addEventListener('click', () => accountUI.goAuth(accountUI.hadAccount() ? 'login' : 'signup'));
  updateHomeTip();
}

function bindLibrary() {
  const newNote = async () => {
    await loadCustomTpl();
    $('#nn-title').value = '';
    setPick($('#nn-cover'), COVERS[Math.floor(Math.random() * COVERS.length)]);
    // 前に作ったノートと同じ用紙・サイズ・紙の色から始める
    $('#nn-size').value = S.nn.size;
    tplPicker($('#nn-tpl'), S.nn.tpl, sizeById(S.nn.size));
    paperPicker($('#nn-paper'), S.nn.paper, $('#nn-tpl'));
    showDialog($('#new-dialog'), $('#nn-title'));
  };
  // 「新規」: ノートを作るか、ファイルを読み込むかを選ぶ
  S.newMenu = (anchor) => openPopover(anchor, (body, close) => menu(body, [
    { icon: 'notebook', label: 'ノート', id: 'new-notebook', onClick: newNote },
    { icon: 'folder', label: 'フォルダ', id: 'new-folder', onClick: newFolder },
    { icon: 'pdf', label: 'PDF を読み込む', id: 'open-pdf', onClick: () => $('#pdf-input').click() },
    { icon: 'import', label: 'GoodNotes から取り込む(.goodnotes)', id: 'open-gn', onClick: () => $('#gn-input').click() },
  ], close), { className: 'new-menu' });
  $('#nn-cancel').onclick = () => $('#new-dialog').close();
  $('#new-form').onsubmit = async (e) => {
    e.preventDefault();
    const title = $('#nn-title').value.trim() || '無題のノート';
    const size = sizeById($('#nn-size').value);
    const ruling = $('#nn-tpl').dataset.value;
    const paper = $('#nn-paper').dataset.value;
    const cover = $('#nn-cover').dataset.value;
    S.nn = { tpl: ruling, size: $('#nn-size').value, paper };
    savePrefs();
    const id = newId();
    const ct = customTpl(ruling); // 自作テンプレートなら、その PDF のページを背景に、その大きさで
    const ops = [
      S.rec.make(id, 'note.create', { title, cover, ...(curFolder() ? { folder: curFolder() } : {}) }),
      S.rec.make(id, 'page.add', { page: ct ? { id: newId(), w: ct.w, h: ct.h, order: 1, bg: { type: 'pdf', hash: ct.hash, page: ct.page, tpl: ct.id } }
        : { id: newId(), w: size.w, h: size.h, order: 1, bg: blankBg(ruling, paper) } }),
    ];
    await db.putOps(ops, S.rec.clock);
    dav.schedule();
    $('#new-dialog').close();
    location.hash = '#/note/' + id;
  };
  $('#pdf-input').onchange = async (e) => {
    const file = e.target.files[0];
    e.target.value = '';
    if (!file) return;
    try {
      toast('PDFを読み込んでいます…', 60000);
      const into = curFolder(); // 読み込んでいるあいだに別のフォルダを開いても、押したときのフォルダに入れる
      const { hash, sizes } = await importPdf(file);
      const id = newId();
      const ops = [S.rec.make(id, 'note.create', { title: file.name.replace(/\.pdf$/i, ''), ...(into ? { folder: into } : {}) })];
      sizes.forEach((sz, i) => ops.push(S.rec.make(id, 'page.add', { page: { id: newId(), w: sz.w, h: sz.h, order: i + 1, bg: { type: 'pdf', hash, page: i + 1 } } })));
      await db.putOps(ops, S.rec.clock);
      dav.schedule();
      for (const op of ops.slice(1)) search.markDirty(id, op.p.page.id);
      toast(`${sizes.length}ページのPDFを読み込みました`);
      location.hash = '#/note/' + id;
    } catch (err) {
      toast('PDFを読み込めませんでした: ' + err.message, 6000);
    }
  };
  $('#gn-input').onchange = (e) => {
    const files = [...e.target.files];
    e.target.value = '';
    importGoodnotesFiles(files);
  };
  $('#sync-btn').onclick = () => openSync();
  accountUI.init({ askConfirm, toast, showDialog, coarse, setSyncStatus, route, countNotes, penBusy: () => !!(active || penPending) });
  // 本棚の下の広告(アプリ版の無料プランだけ)。ログイン中で特典をまだ受け取っていなければ、受け取るまで出さない
  ads.init({ adFree: () => adFree(dav.config().user), unknown: () => { const c = dav.config(); return !!c.account && cachedPerks(c.user) === null; }, toast, openDoc });
  $('#sync-close').onclick = () => $('#sync-dialog').close();
  $('#sync-export').onclick = async () => {
    const json = await buildSyncFile(S.rec.device);
    if ((await download(JSON.stringify(json), `かきためノート同期-${S.rec.device}-${stamp()}.json`, 'application/json')) === 'saved') {
      toast(`${json.ops.length}件の変更を書き出しました`);
    }
  };
  $('#sync-import').onclick = () => $('#sync-input').click();
  $('#sync-input').onchange = async (e) => {
    const files = [...e.target.files];
    e.target.value = '';
    let added = 0, total = 0;
    try {
      for (const f of files) {
        const r = await importSyncFile(JSON.parse(await f.text()), S.rec);
        added += r.added;
        total += r.total;
        for (const n of r.notes) search.markNoteDirty(n);
      }
      toast(added ? `${added}件の新しい変更を取り込みました(全${total}件)` : 'すべて取り込み済みでした');
      $('#sync-dialog').close();
      dav.schedule();
      route();
    } catch (err) {
      toast('取り込めませんでした: ' + err.message, 6000);
    }
  };
  let qTimer;
  $('#search').oninput = () => {
    clearTimeout(qTimer);
    qTimer = setTimeout(runSearch, 200);
  };
}

let searchSeq = 0;
async function runSearch() {
  const seq = ++searchSeq;
  const q = $('#search').value.trim();
  const box = $('#results');
  if (!q) {
    box.hidden = true;
    $('#notes').hidden = false;
    showLibrary(); // 空のときの案内を出し直す
    return;
  }
  const lib = buildLibrary(await db.noteLevelOps());
  // 検索の対象は、今の絞り込み(すべて / お気に入り / ゴミ箱)に合わせる
  const f = S.lib.filter;
  const live = new Map([...lib.values()].filter((n) => n.titleS && !n.purged && !n.locked && (f === 'trash' ? n.deleted : !n.deleted && (f !== 'fav' || n.fav))).map((n) => [n.id, n])); // ロック中のノートは検索に出さない
  const hits = await search.query(q, live);
  if (seq !== searchSeq) return; // もっと新しい検索が始まっている
  box.hidden = false;
  $('#notes').hidden = true;
  $('#empty').hidden = true;
  if (!hits.length) {
    box.innerHTML = `<p class="empty">「${esc(q)}」は見つかりませんでした。</p>`;
    return;
  }
  // ゴミ箱のノートは開けないので、押すと「元に戻す / 完全に削除」を出す
  const trash = f === 'trash';
  box.innerHTML = hits.slice(0, 100).map((h) => `
    ${trash ? `<button type="button" class="hit" data-id="${esc(h.noteId)}" aria-haspopup="menu">` : `<a class="hit" href="#/note/${esc(h.noteId)}${h.pageId ? '/p/' + esc(h.pageId) : ''}">`}
      <span class="hit-title">${h.pageId ? esc(h.title) : h.snippet}${h.pageNo ? ` <span class="hit-page">${h.pageNo}ページ目</span>` : ''}</span>
      ${h.pageId ? `<span class="hit-snip">${h.snippet}</span>` : ''}
      <span class="hit-src">${h.source}</span>
    ${trash ? '</button>' : '</a>'}`).join('');
  if (trash) for (const b of box.querySelectorAll('button.hit')) b.onclick = () => trashMenu(b, live.get(b.dataset.id));
}

function coverColor(n) {
  if (isColor(n.cover)) return n.cover; // 形の違う色は使わない(HTML の style に入るため)
  let h = 0;
  for (const ch of n.id) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return COVERS[h % 6]; // 表紙を選べるようになる前のノートは、前と同じ6色から決める
}

const fmtDate = (t) => {
  if (!t) return '';
  const d = new Date(t), now = new Date();
  if (d.toDateString() === now.toDateString()) return '今日 ' + d.toLocaleTimeString('ja-JP', { hour: '2-digit', minute: '2-digit' });
  return d.toLocaleDateString('ja-JP', d.getFullYear() === now.getFullYear() ? { month: 'long', day: 'numeric' } : { dateStyle: 'medium' });
};

async function showLibrary() {
  closeEditor();
  closePopover();
  $('#library').hidden = false;
  $('#editor').hidden = true;
  document.title = 'かきためノート';
  S.unlocked.clear(); // 本棚に戻ったら、ロック中のノートはまた閉じる
  const readAt = Date.now();
  const [ops, metas] = await Promise.all([db.noteLevelOps(), db.allNoteMeta()]);
  const lib = buildLibrary(ops);
  reconcileTabs(lib, readAt);
  const upd = new Map(metas.map((m) => [m.id, m.updatedAt]));
  const f = S.lib.filter, trash = f === 'trash';
  const fs = foldersOf(lib);
  if (S.lib.folder && !fs.has(S.lib.folder)) { // 開いていたフォルダが消えた(ほかの端末で削除など)
    S.lib.folder = null;
    history.replaceState(null, '', '#/');
  }
  const here = f === 'all' ? S.lib.folder : null; // フォルダで分けるのは「すべて」のときだけ
  const all = [...lib.values()].filter((n) => n.titleS && !n.purged);
  const notes = all.filter((n) => (trash ? n.deleted : !n.deleted && (f !== 'fav' || n.fav) && (f !== 'all' || folderOfNote(n, fs) === here)));
  // 並べ替え: 最終変更日(新しい順)/ 作成日(新しい順)/ 名前(あいうえお順)
  const byName = new Intl.Collator('ja', { numeric: true, sensitivity: 'base' });
  const cmpFn = S.lib.sort === 'name' ? (a, b) => byName.compare(a.title, b.title)
    : S.lib.sort === 'created' ? (a, b) => (b.created || upd.get(b.id) || 0) - (a.created || upd.get(a.id) || 0)
    : (a, b) => (upd.get(b.id) || 0) - (upd.get(a.id) || 0);
  notes.sort(cmpFn);
  // この場所のフォルダ(名前順。作成日の並べ替えのときは新しい順)
  const subs = f === 'all' ? [...fs.values()].filter((x) => x.parent === here) : [];
  subs.sort(S.lib.sort === 'created' ? (a, b) => (b.created || 0) - (a.created || 0) : (a, b) => byName.compare(a.name, b.name));
  const liveNotes = all.filter((n) => !n.deleted);
  refreshLibBar(all.filter((n) => n.deleted).length);
  renderCrumbs(fs, here);
  const grid = $('#notes');
  grid.innerHTML = '';
  grid.classList.toggle('list', S.lib.view === 'list');
  $('#empty').hidden = notes.length + subs.length > 0 || !$('#results').hidden;
  $('#empty').textContent = trash ? 'ゴミ箱は空です。' : f === 'fav' ? 'お気に入りのノートはまだありません。ノートの☆を押すと、ここに並びます。'
    : here ? 'このフォルダは空です。「新規」からノートを作るか、ノートのメニューの「移動」で入れてください。' : 'ノートはまだありません。「新規」から作成するか、PDF を読み込んでください。';
  // 先頭は「新規」(ゴミ箱では、空にするボタン)
  if (!trash) {
    const nt = document.createElement('div');
    nt.className = 'card new-card';
    nt.innerHTML = `<button id="new-note" class="cover new-cover" aria-haspopup="menu">${icon('plus', 40)}</button><div class="meta"><div class="name">新規</div></div>`;
    nt.querySelector('#new-note').onclick = (e) => S.newMenu(e.currentTarget);
    grid.appendChild(nt);
    for (const fo of subs) grid.appendChild(folderCard(fo, fs, liveNotes));
  } else if (notes.length) {
    const bar = document.createElement('div');
    bar.className = 'trash-bar';
    bar.innerHTML = `<p class="trash-note">表紙を押すと、元に戻すか完全に削除するかを選べます。</p><button type="button" id="empty-trash" class="danger">ゴミ箱を空にする</button>`;
    bar.querySelector('#empty-trash').onclick = () => emptyTrash(notes);
    grid.appendChild(bar);
  }
  for (const n of notes) {
    const card = document.createElement('div');
    card.className = 'card' + (trash ? ' in-trash' : '');
    card.innerHTML = `
      ${trash ? '<button type="button" class="cover" aria-haspopup="menu"' : `<a class="cover" href="#/note/${esc(n.id)}"`} style="--cover:${coverColor(n)}">
        <span class="label"><span class="label-title"></span></span>
      ${trash ? '</button>' : '</a>'}
      ${n.locked ? `<span class="lock-badge" title="ロック中" aria-label="ロック中">${icon('lock', 16)}</span>` : ''}
      ${trash ? '' : `<button class="fav-btn${n.fav ? ' on' : ''}" type="button" data-id="${esc(n.id)}" aria-pressed="${!!n.fav}" title="お気に入り" aria-label="お気に入り">${icon('star', 18)}</button>`}
      <div class="meta">
        <button class="name-btn" aria-haspopup="menu" title="ノートの操作"><span class="name"></span>${icon('chevron', 16)}</button>
        <div class="date"></div>
      </div>`;
    card.querySelector('.label-title').textContent = n.title;
    card.querySelector('.name').textContent = n.title;
    card.querySelector('.date').textContent = fmtDate((S.lib.sort === 'created' && n.created) || upd.get(n.id));
    const nb = card.querySelector('.name-btn');
    const menuFn = () => (trash ? trashMenu(nb, n) : noteMenu(nb, n));
    nb.onclick = menuFn;
    longPress(card.querySelector('.cover'), menuFn);
    if (trash) card.querySelector('.cover').onclick = menuFn;
    const fb = card.querySelector('.fav-btn');
    if (fb) fb.onclick = async () => {
      if (fb.disabled) return;
      fb.disabled = true; // 描き直すまで連打を受けない
      try { await setFav(n, fb.getAttribute('aria-pressed') !== 'true'); } finally { fb.disabled = false; }
      // 描き直したあとも同じボタンにフォーカス(お気に入りの絞り込みで消えたら、帯のボタンへ)
      ($(`#notes .fav-btn[data-id="${CSS.escape(n.id)}"]`) || $('.lib-filter .on'))?.focus();
    };
    grid.appendChild(card);
  }
  if ($('#search').value.trim()) runSearch();
}

// 長押し(指・ペン)と右クリックでメニューを出す。長押しのあとの「開く」は止める
function longPress(el, fn) {
  let timer = 0, start = null, fired = false;
  el.addEventListener('pointerdown', (e) => {
    fired = false;
    if (e.pointerType === 'mouse') return;
    start = [e.clientX, e.clientY];
    timer = setTimeout(() => { fired = true; navigator.vibrate?.(10); fn(); }, 480);
  });
  el.addEventListener('pointermove', (e) => {
    if (start && Math.hypot(e.clientX - start[0], e.clientY - start[1]) > 10) { clearTimeout(timer); start = null; }
  });
  for (const t of ['pointerup', 'pointercancel', 'pointerleave']) el.addEventListener(t, () => { clearTimeout(timer); start = null; });
  // 先に登録しておけば、長押しのあとの click を後の onclick より先に止められる
  el.addEventListener('click', (e) => { if (fired) { e.preventDefault(); e.stopImmediatePropagation(); fired = false; } });
  el.addEventListener('contextmenu', (e) => { e.preventDefault(); if (!fired) fn(); });
}

function noteMenu(anchor, n) {
  const covers = document.createElement('div');
  covers.className = 'menu-covers';
  covers.innerHTML = '<div class="menu-cap">表紙の色</div><div class="cover-pick small"></div>';
  coverPicker(covers.querySelector('.cover-pick'), coverColor(n), async (c) => {
    await db.putOps([S.rec.make(n.id, 'note.cover', { cover: c })], S.rec.clock);
    dav.schedule();
    closePopover();
    showLibrary();
  });
  openPopover(anchor, (body, close) => menu(body, [
    { icon: 'rename', label: '名前を変更', attrs: { 'data-act': 'rename' }, onClick: async () => {
      const title = await askName('名前を変更', n.title);
      if (!title || title === n.title) return;
      await db.putOps([S.rec.make(n.id, 'note.rename', { title })], S.rec.clock);
      dav.schedule();
      showLibrary();
    } },
    { icon: 'copy', label: '複製', attrs: { 'data-act': 'dup' }, onClick: () => duplicateNote(n) },
    { icon: 'lock', label: n.locked ? 'ロックを外す…' : 'ロックする…', attrs: { 'data-act': 'lock' }, onClick: () => setNoteLock(n, !n.locked) },
    { icon: 'move', label: '移動…', attrs: { 'data-act': 'move' }, onClick: () => moveNote(anchor, n) },
    { icon: 'star', label: n.fav ? 'お気に入りから外す' : 'お気に入りにする', attrs: { 'data-act': 'fav' }, onClick: () => setFav(n, !n.fav) },
    { icon: 'export', label: '同期ファイルとして書き出す', attrs: { 'data-act': 'export' }, onClick: async () => {
      if (n.locked && !(await unlockNote(n))) return; // ロック中は、パスコードを入れてから
      const json = await buildSyncFile(S.rec.device, n.id);
      if ((await download(JSON.stringify(json), `${safeName(n.title)}.daigaku.json`, 'application/json')) === 'saved') toast('書き出しました');
    } },
    '-',
    { el: covers },
    '-',
    { icon: 'trash', label: 'ゴミ箱に入れる', danger: true, attrs: { 'data-act': 'delete' }, onClick: async () => {
      await db.putOps([S.rec.make(n.id, 'note.delete', {})], S.rec.clock);
      dav.schedule();
      showLibrary();
      toast(`「${n.title}」をゴミ箱に入れました`, 6000, { label: '元に戻す', run: async () => {
        await db.putOps([S.rec.make(n.id, 'note.restore', {})], S.rec.clock);
        dav.schedule();
        if (!$('#library').hidden) showLibrary();
      } });
    } },
  ], close), { align: 'start' });
}

// ---------- フォルダ ----------
// 新しいノート・読み込んだノートを入れるフォルダ(「すべて」でフォルダを開いているときだけ)
const curFolder = () => (S.lib.filter === 'all' ? S.lib.folder : null);

async function newFolder() {
  const name = await askName('新しいフォルダ', '');
  if (!name) return;
  await db.putOps([S.rec.make(newId(), 'folder.create', { name, parent: curFolder() })], S.rec.clock);
  dav.schedule();
  showLibrary();
}

// 書類 › 親 › 今のフォルダ
function renderCrumbs(fs, here) {
  const nav = $('#crumbs');
  nav.hidden = !here;
  if (!here) return;
  const path = [];
  for (let c = fs.get(here); c && path.length < 64; c = c.parent ? fs.get(c.parent) : null) path.unshift(c);
  nav.innerHTML = '';
  const add = (label, href) => {
    if (nav.childNodes.length) nav.insertAdjacentHTML('beforeend', '<span class="crumb-sep" aria-hidden="true">›</span>');
    const el = document.createElement(href ? 'a' : 'span');
    el.className = 'crumb';
    el.title = label;
    if (href) el.href = href; else el.setAttribute('aria-current', 'page');
    el.textContent = label;
    nav.appendChild(el);
  };
  add('書類', '#/');
  path.forEach((c, i) => add(c.name, i < path.length - 1 ? '#/f/' + c.id : null));
  document.title = `${path[path.length - 1].name} - かきためノート`;
}

function folderCard(fo, fs, liveNotes) {
  const tree = folderTree(fs, fo.id);
  const count = liveNotes.filter((n) => tree.has(folderOfNote(n, fs))).length;
  const inner = [...fs.values()].filter((x) => x.parent === fo.id).length;
  const card = document.createElement('div');
  card.className = 'card folder-card';
  card.innerHTML = `
    <a class="cover folder-cover" href="#/f/${esc(fo.id)}">${icon('folder', 64)}</a>
    <div class="meta">
      <button class="name-btn" aria-haspopup="menu" title="フォルダの操作"><span class="name"></span>${icon('chevron', 16)}</button>
      <div class="date"></div>
    </div>`;
  card.querySelector('.name').textContent = fo.name;
  card.querySelector('.cover').setAttribute('aria-label', `フォルダ「${fo.name}」`);
  card.querySelector('.date').textContent = [count ? `${count}冊` : 'ノートなし', inner ? `フォルダ${inner}個` : ''].filter(Boolean).join('・');
  const nb = card.querySelector('.name-btn');
  nb.onclick = () => folderMenu(nb, fo);
  longPress(card.querySelector('.cover'), () => folderMenu(nb, fo));
  return card;
}

function folderMenu(anchor, fo) {
  openPopover(anchor, (body, close) => menu(body, [
    { icon: 'rename', label: '名前を変更', attrs: { 'data-act': 'frename' }, onClick: async () => {
      const name = await askName('フォルダの名前を変更', fo.name);
      if (!name || name === fo.name) return;
      await db.putOps([S.rec.make(fo.id, 'folder.rename', { name })], S.rec.clock);
      dav.schedule();
      showLibrary();
    } },
    { icon: 'move', label: '移動…', attrs: { 'data-act': 'fmove' }, onClick: () => moveFolder(anchor, fo) },
    '-',
    { icon: 'trash', label: '削除…', danger: true, attrs: { 'data-act': 'fdelete' }, onClick: () => deleteFolder(fo) },
  ], close));
}

// 移動先を選ぶメニュー。skip: 選べないフォルダ(自分と、その中のフォルダ)
async function pickFolder(anchor, current, skip = new Set()) {
  const fs = foldersOf(buildLibrary(await db.noteLevelOps()));
  const byName = new Intl.Collator('ja', { numeric: true, sensitivity: 'base' });
  const rows = [];
  const walk = (parent, depth) => {
    for (const fo of [...fs.values()].filter((x) => x.parent === parent).sort((a, b) => byName.compare(a.name, b.name))) {
      if (skip.has(fo.id)) continue;
      rows.push({ fo, depth });
      walk(fo.id, depth + 1);
    }
  };
  walk(null, 0);
  return new Promise((resolve) => {
    let picked;
    openPopover(anchor, (body, close) => {
      body.insertAdjacentHTML('beforeend', '<div class="menu-cap">移動先</div>');
      menu(body, [
        { icon: 'notebook', label: '書類(いちばん上)', disabled: current == null, attrs: { 'data-dest': '' }, keepOpen: true, onClick: () => { picked = null; close(); } },
        ...rows.map(({ fo, depth }) => ({ icon: 'folder', label: fo.name, disabled: fo.id === current, attrs: { 'data-dest': fo.id, style: `padding-left:${10 + depth * 18}px` }, keepOpen: true, onClick: () => { picked = fo.id; close(); } })),
      ], close);
    }, { className: 'folder-pick', onClose: () => resolve(picked) });
  });
}

async function moveNote(anchor, n) {
  const fs = foldersOf(buildLibrary(await db.noteLevelOps()));
  const dest = await pickFolder(anchor, folderOfNote(n, fs));
  if (dest === undefined) return;
  await db.putOps([S.rec.make(n.id, 'note.move', { folder: dest })], S.rec.clock);
  dav.schedule();
  showLibrary();
  toast(`「${n.title}」を「${dest ? fs.get(dest)?.name : '書類'}」に移動しました`);
}
async function moveFolder(anchor, fo) {
  const fs = foldersOf(buildLibrary(await db.noteLevelOps()));
  const dest = await pickFolder(anchor, fo.parent, folderTree(fs, fo.id));
  if (dest === undefined) return;
  await db.putOps([S.rec.make(fo.id, 'folder.move', { parent: dest })], S.rec.clock);
  dav.schedule();
  showLibrary();
  toast(`「${fo.name}」を「${dest ? fs.get(dest)?.name : '書類'}」に移動しました`);
}
// フォルダを消す: 中のフォルダも消し、中のノートはゴミ箱へ(ゴミ箱から戻すと、いちばん上に出る)
async function deleteFolder(fo) {
  const lib = buildLibrary(await db.noteLevelOps());
  const fs = foldersOf(lib);
  const tree = folderTree(fs, fo.id);
  const inside = [...lib.values()].filter((n) => n.titleS && !n.purged && !n.deleted && tree.has(folderOfNote(n, fs)));
  const subs = tree.size - 1;
  const msg = `フォルダ「${fo.name}」${subs ? `と、中のフォルダ ${subs} 個` : ''}を削除します。`
    + (inside.length ? `中のノート ${inside.length} 冊はゴミ箱に入ります。ゴミ箱から戻すと、本棚のいちばん上に出ます。` : '');
  if (!(await askConfirm({ heading: 'フォルダを削除', message: msg, ok: '削除', danger: true }))) return;
  await db.putOps([...inside.map((n) => S.rec.make(n.id, 'note.delete', {})), ...[...tree].map((id) => S.rec.make(id, 'folder.delete', {}))], S.rec.clock);
  dav.schedule();
  if (tree.has(S.lib.folder)) location.hash = fo.parent ? '#/f/' + fo.parent : '#/';
  else showLibrary();
  toast(`フォルダ「${fo.name}」を削除しました`);
}

// 本棚の上の帯: 表示するノート・並べ替え・並べ方
function bindLibBar() {
  for (const b of document.querySelectorAll('.lib-filter [data-f]')) b.onclick = () => { S.lib.filter = b.dataset.f; showLibrary(); };
  $('#lib-sort').onchange = (e) => { S.lib.sort = e.target.value; savePrefs(); showLibrary(); };
  $('#lib-view').onclick = () => { S.lib.view = S.lib.view === 'list' ? 'grid' : 'list'; savePrefs(); showLibrary(); };
}
async function setFav(n, fav) {
  await db.putOps([S.rec.make(n.id, 'note.fav', { fav })], S.rec.clock);
  dav.schedule();
  await showLibrary();
}
function refreshLibBar(trashCount) {
  for (const b of document.querySelectorAll('.lib-filter [data-f]')) {
    const on = b.dataset.f === S.lib.filter;
    b.classList.toggle('on', on);
    b.setAttribute('aria-pressed', on);
    if (b.dataset.f === 'trash') b.textContent = trashCount ? `ゴミ箱 ${trashCount}` : 'ゴミ箱';
  }
  $('#lib-sort').value = S.lib.sort;
  const list = S.lib.view === 'list';
  const vb = $('#lib-view');
  vb.innerHTML = icon(list ? 'grid' : 'list', 20);
  vb.title = list ? 'グリッド表示に切り替え' : 'リスト表示に切り替え';
  vb.setAttribute('aria-label', vb.title);
}

// ゴミ箱のノートの操作: 元に戻す / 完全に削除
function trashMenu(anchor, n) {
  openPopover(anchor, (body, close) => menu(body, [
    { icon: 'restore', label: '元に戻す', attrs: { 'data-act': 'restore' }, onClick: async () => {
      await db.putOps([S.rec.make(n.id, 'note.restore', {})], S.rec.clock);
      dav.schedule();
      showLibrary();
      toast(`「${n.title}」を元に戻しました`);
    } },
    '-',
    { icon: 'trash', label: '完全に削除…', danger: true, attrs: { 'data-act': 'purge' }, onClick: async () => {
      if (!(await askConfirm({ heading: '完全に削除', message: `「${n.title}」をゴミ箱から外し、本棚にも検索にも出なくします。元に戻せません。`, ok: '完全に削除', danger: true }))) return;
      await db.putOps([S.rec.make(n.id, 'note.purge', {})], S.rec.clock);
      dav.schedule();
      showLibrary();
    } },
  ], close));
}
async function emptyTrash(notes) {
  if (!(await askConfirm({ heading: 'ゴミ箱を空にする', message: `ゴミ箱の ${notes.length} 冊を外し、本棚にも検索にも出なくします。元に戻せません。`, ok: '空にする', danger: true }))) return;
  await db.putOps(notes.map((n) => S.rec.make(n.id, 'note.purge', {})), S.rec.clock);
  dav.schedule();
  showLibrary();
}

// ノートを複製する: 今の状態(ページ・背景・線・画像・テキスト)を新しいノートとして作る。履歴は引き継がない
async function duplicateNote(n) {
  if (n.locked && !(await unlockNote(n))) return; // ロック中は、パスコードを入れてから(複製はロックなしになるため)
  const src = emptyNote(n.id);
  for (const op of await db.opsForNote(n.id)) applyOp(src, op);
  const id = newId();
  const title = `${n.title} のコピー`;
  const ops = [S.rec.make(id, 'note.create', { title, cover: coverColor(n), ...(n.folder ? { folder: n.folder } : {}) })];
  let order = 1;
  for (const pg of pagesOf(src)) {
    const pid = newId();
    ops.push(S.rec.make(id, 'page.add', { page: { id: pid, w: pg.w, h: pg.h, order: order++, bg: bgOf(pg) } }));
    for (const st of strokesOf(src, pg.id)) {
      const d = TF.transformData(styleOf(st), st.off, TF.IDENTITY);
      const nd = { ...d, id: newId(), pageId: pid };
      ops.push(S.rec.make(id, addType(nd), { s: nd }));
    }
  }
  await db.putOps(ops, S.rec.clock);
  search.markNoteDirty(id); // PDF の文字を検索できるように
  dav.schedule();
  showLibrary();
  toast(`「${title}」を作りました`);
}

// ---------- エディタのツールバー ----------
const ERASER_SIZES = [5, 10, 22]; // 画面上の半径(px)
const narrow = () => window.innerWidth <= 520;
const inkTool = () => (S.tool === 'marker' ? (S.markerMode === 'tape' ? 'tape' : 'marker') : 'pen');
const toolState = () => S[inkTool()];

// ツールバーのボタンは最初に作って使い回す(作り直すと、開いているポップオーバーの位置がずれるため)
function buildToolbar() {
  const sw = $('#colors'), ws = $('#widths');
  for (let i = 0; i < 3; i++) {
    const c = document.createElement('button');
    c.className = 'swatch';
    c.onclick = () => onColorSlot(c, i);
    sw.appendChild(c);
    const w = document.createElement('button');
    w.className = 'width';
    w.innerHTML = '<span></span>';
    w.onclick = () => onWidthSlot(w, i);
    ws.appendChild(w);
  }
  // 消しゴムのときは、色の場所に消しゴムの種類のボタンを出す(押すと種類・消すものを選べる)
  const em = document.createElement('button');
  em.id = 'eraser-kind';
  em.className = 'chip';
  em.innerHTML = `${icon('eraser', 18)}<span class="chip-label"></span>${icon('chevron', 14)}`;
  em.onclick = () => eraserPopover(em);
  sw.appendChild(em);
}

function refreshToolbar() {
  syncHiddenTools();
  const ro = isRO();
  $('#editor').classList.toggle('ro', ro);
  $('#ro-badge').hidden = !ro;
  for (const t of ['pen', 'marker', 'eraser', 'lasso', 'text', 'sticky', 'laser']) {
    const b = $('#tool-' + t);
    b.classList.toggle('on', S.tool === t);
    b.setAttribute('aria-pressed', S.tool === t);
  }
  // テキストの道具: 色と太さの場所に、文字の色と文字の設定を出す
  // 付箋のときは、付箋の色を並べる(書いている途中の付箋なら、文字の設定も出す)
  const stickyMode = S.tool === 'sticky';
  const textMode = S.tool === 'text' || (stickyMode && !!S.edit);
  for (const id of ['#colors', '#sep-widths', '#widths']) $(id).hidden = textMode || stickyMode;
  $('#text-opts').hidden = !textMode;
  $('#sticky-opts').hidden = !stickyMode;
  if (stickyMode) {
    const cur = S.edit && isSticky(S.edit.d) ? S.edit.d.fill : S.sticky.color;
    for (const b of $('#sticky-opts').children) { const on = b.dataset.c === cur; b.classList.toggle('on', on); b.setAttribute('aria-checked', on); }
  }
  if (textMode) {
    const t = textState();
    $('#text-color').style.setProperty('--c', t.color);
    $('#text-color').setAttribute('aria-label', '文字の色: ' + colorName(t.color));
    $('#text-style .tc-size').textContent = Math.round(t.size);
  }
  $('#tool-pen').style.setProperty('--tc', S.pen.color);
  // 図形を描く設定のときは、ペンのボタンに印を付ける
  $('#tool-pen').classList.toggle('shape-on', !!S.pen.shape);
  $('#tool-pen').title = S.pen.shape ? `ペン: ${SHAPES[S.pen.shape]}を描く (P)。もう一度押すと設定を開く` : 'ペン (P)';
  $('#tool-marker').style.setProperty('--tc', S.markerMode === 'tape' ? S.tape.color : S.marker.color);
  $('#tool-marker').classList.toggle('tape-on', S.markerMode === 'tape');
  $('#tool-marker').title = S.markerMode === 'tape' ? 'マスキングテープ (H)。もう一度押すと設定を開く' : '蛍光ペン (H)。もう一度押すと設定を開く';
  const sh = $('#shapes');
  sh.classList.toggle('on', S.shapes);
  sh.setAttribute('aria-pressed', S.shapes);
  sh.disabled = S.tool !== 'pen' && S.tool !== 'marker';
  const er = $('#tool-eraser');
  const only = eraserOnlyLabel();
  er.classList.toggle('marker-only', only === '蛍光ペン');
  er.title = `消しゴム(${ERASER_MODES[S.eraser.mode].label}${only ? '・' + only + 'だけ' : ''}) (E)`;
  const em = $('#eraser-kind');
  em.querySelector('.chip-label').textContent = ERASER_MODES[S.eraser.mode].short;
  em.classList.toggle('on', !!only);
  em.title = '消しゴムの種類・消すもの' + (only ? `(いまは${only}だけ消す)` : '');
  em.setAttribute('aria-label', `消しゴムの種類: ${ERASER_MODES[S.eraser.mode].label}` + (only ? `、${only}だけ消す` : ''));
  $('#undo').disabled = !S.undo.length || isRO();
  $('#redo').disabled = !S.redo.length || isRO();
  $('#pages-btn').classList.toggle('on', S.sidebar);
  const eraser = S.tool === 'eraser', lasso = S.tool === 'lasso';
  const k = inkTool(), st = toolState(), sl = S.slots[k];
  // 色: 消しゴムでは出さない(場所は残して、道具のボタンが横に動かないようにする)。
  // 投げ縄では、選んだ線の色を変えるのに使う(選んでいないときは押せない)
  $('#colors').classList.toggle('eraser-mode', eraser);
  $('#colors').classList.toggle('lasso-on', lasso); // スマホ幅では、投げ縄のときだけ3色を並べる(ふだんは選んでいる色だけ)
  $('#sep-widths').classList.toggle('invisible', lasso);
  $('#widths').classList.toggle('invisible', lasso);
  [...$('#colors').querySelectorAll('.swatch')].forEach((b, i) => {
    const c = sl.colors[i], on = !lasso && i === st.ci;
    b.style.setProperty('--c', c);
    b.classList.toggle('on', on);
    b.disabled = lasso && !S.sel;
    b.title = lasso ? '選んだ線をこの色にする' : on ? '色を変える' : '色';
    b.setAttribute('aria-label', (lasso ? '選んだ線の色: ' : on ? '色(もう一度押すと変更): ' : '色: ') + colorName(c));
    b.setAttribute('aria-pressed', on);
  });
  [...$('#widths').children].forEach((b, i) => {
    let px, on, label;
    if (eraser) {
      on = i === S.eraser.si;
      px = [8, 14, 24][i]; // 消える範囲(直径 10/20/44px)の大小が分かる大きさ
      label = ['小さい消しゴム', '中くらいの消しゴム', '大きい消しゴム'][i];
      b.style.setProperty('--wc', 'transparent');
      b.classList.add('ring');
    } else {
      const [lo, hi] = WIDTH_RANGE[k], w = sl.widths[i];
      on = i === st.wi;
      // 見た目の太さは 4〜16px に収める
      px = 4 + Math.round(((w - lo) / (hi - lo)) * 12);
      label = `太さ ${w}pt`;
      b.style.setProperty('--wc', k === 'marker' ? st.color + '99' : st.color);
      b.classList.remove('ring');
    }
    b.classList.toggle('on', on);
    b.firstChild.style.width = b.firstChild.style.height = px + 'px';
    b.title = on && !eraser ? '太さを変える' : label;
    b.setAttribute('aria-label', on && !eraser ? label + '(もう一度押すと変更)' : label);
    b.setAttribute('aria-pressed', on);
  });
}

function onColorSlot(b, i) {
  const k = inkTool();
  if (S.tool === 'lasso') {
    if (S.sel) { recolorSelection(S.slots.pen.colors[i]); useColor('pen', S.slots.pen.colors[i]); savePrefs(); }
    return;
  }
  if (S.tool === 'eraser') return;
  if (S[k].ci === i) return colorPopover(b, k, i);
  closePopover();
  S[k].ci = i;
  S[k].color = S.slots[k].colors[i];
  useColor(k, S[k].color);
  savePrefs();
  refreshToolbar();
}

function onWidthSlot(b, i) {
  // スマホ幅では選択中の1つだけ見せているので、押したら候補を出す
  if (narrow() && b.classList.contains('on')) return S.tool === 'eraser' ? eraserSizePopover(b) : widthPopover(b, inkTool(), i);
  if (S.tool === 'eraser') {
    S.eraser.si = i;
    savePrefs();
    return refreshToolbar();
  }
  const k = inkTool();
  if (S[k].wi === i) return widthPopover(b, k, i);
  closePopover();
  S[k].wi = i;
  S[k].width = S.slots[k].widths[i];
  savePrefs();
  refreshToolbar();
}

const COLOR_NAMES = {
  '#000000': '黒', '#1f2937': '墨', '#4b5563': '濃い灰', '#9ca3af': '灰', '#ffffff': '白', '#1e3a8a': '紺', '#2563eb': '青',
  '#0ea5e9': '水色', '#0d9488': '青緑', '#16a34a': '緑', '#65a30d': '黄緑', '#ca8a04': '黄土', '#f59e0b': '山吹', '#ea580c': '橙',
  '#dc2626': '赤', '#be185d': '臙脂', '#db2777': '桃', '#9333ea': '紫', '#6d28d9': '菫', '#78350f': '茶',
  '#fde047': '黄', '#fef08a': '薄い黄', '#fdba74': '橙', '#fca5a5': '赤', '#f9a8d4': '桃', '#d8b4fe': '藤', '#a5b4fc': '青紫',
  '#93c5fd': '空色', '#67e8f9': '水色', '#86efac': '緑', '#bef264': '黄緑', '#d1d5db': '灰',
};
const colorName = (c) => COLOR_NAMES[c] || c;

// 色を選ぶ: プリセット(並びを編集できる)/ カスタム(色の表・HEX・スポイト)/ 履歴(最近使った色)
const HIST_MAX = 12, PALETTE_MAX = 40;
const isHex = (c) => /^#[0-9a-f]{6}$/i.test(c);
function hsl(h, s, l) {
  const k = (n) => (n + h / 30) % 12, a = s * Math.min(l, 1 - l);
  const f = (n) => Math.round(255 * (l - a * Math.max(-1, Math.min(k(n) - 3, 9 - k(n), 1))));
  return '#' + [f(0), f(8), f(4)].map((v) => v.toString(16).padStart(2, '0')).join('');
}
// カスタムの色の表: 灰色の列 + 12色相 × 明るさ8段
const COLOR_TABLE = (() => {
  const rows = [];
  for (let r = 0; r < 8; r++) {
    const l = 0.18 + r * 0.095;
    const row = [hsl(0, 0, Math.min(1, r / 7))];
    for (let h = 0; h < 12; h++) row.push(hsl(h * 30, 0.85, l));
    rows.push(row);
  }
  return rows;
})();
function useColor(k, c) {
  const h = S.colorHist[k].filter((x) => x !== c);
  h.unshift(c);
  S.colorHist[k] = h.slice(0, HIST_MAX);
}
function colorPopover(anchor, k, i) {
  openPopover(anchor, (body, close) => {
    body.classList.add('palette', 'color-pop');
    let tab = 'preset', editing = false;
    body.innerHTML = `<div class="cp-head"><span class="cp-title">${k === 'marker' ? '蛍光ペンの色' : 'ペンの色'}</span><button type="button" class="cp-edit link">編集</button></div>
      <div class="seg lasso-mode cp-tabs" role="tablist"></div><div class="cp-body"></div>`;
    const tabs = body.querySelector('.cp-tabs'), main = body.querySelector('.cp-body'), editBtn = body.querySelector('.cp-edit');
    const pick = (c, keep) => {
      S.slots[k].colors[i] = c;
      S[k].ci = i;
      S[k].color = c;
      useColor(k, c);
      savePrefs();
      refreshToolbar();
      // カスタムでは開いたまま(中身は作り直さない。作り直すと、続けて押した色が効かないことがある)
      if (!keep) close();
    };
    const dot = (c, on) => {
      const name = editing ? `${colorName(c)}をプリセットから外す` : colorName(c);
      return `<button type="button" class="pal-c${on ? ' on' : ''}" data-c="${c}" style="--c:${c}" title="${name}" aria-label="${name}" aria-pressed="${on}"></button>`;
    };
    const render = () => {
      for (const b of tabs.children) { b.classList.toggle('on', b.dataset.t === tab); b.setAttribute('aria-selected', b.dataset.t === tab); }
      body.classList.toggle('wide', tab === 'custom');
      editBtn.hidden = tab !== 'preset';
      editBtn.textContent = editing ? '完了' : '編集';
      const cur = S[k].color;
      if (tab === 'preset') {
        const pal = S.palettes[k];
        main.innerHTML = `<div class="pal-grid${editing ? ' editing' : ''}">${pal.map((c) => dot(c, c === cur)).join('')}</div>`
          + (editing ? '<p class="menu-note">色を押すとプリセットから外します。</p><button type="button" class="cp-reset link">最初の色に戻す</button>' : '');
        main.querySelectorAll('.pal-c').forEach((b) => (b.onclick = () => {
          if (!editing) return pick(b.dataset.c);
          if (S.palettes[k].length <= 1) return toast('プリセットには1色以上残してください');
          S.palettes[k] = S.palettes[k].filter((x) => x !== b.dataset.c);
          savePrefs();
          render();
        }));
        const rs = main.querySelector('.cp-reset');
        if (rs) rs.onclick = () => { S.palettes[k] = [...(k === 'marker' ? MARKER_PALETTE : k === 'tape' ? TAPE_PALETTE : PEN_PALETTE)]; savePrefs(); render(); };
      } else if (tab === 'custom') {
        main.innerHTML = `<div class="cp-table">${COLOR_TABLE.map((row) => row.map((c) => `<button type="button" class="cp-cell" data-c="${c}" style="--c:${c}" aria-label="${c}"></button>`).join('')).join('')}</div>
          <div class="cp-row"><span class="cp-swatch" style="--c:${cur}"></span><label class="cp-hex">HEX <input type="text" maxlength="7" spellcheck="false" autocomplete="off" value="${isHex(cur) ? cur : ''}" aria-label="色の HEX"></label>
          <label class="cp-native" title="ほかの色…"><input type="color" value="${isHex(cur) ? cur : '#000000'}" aria-label="ほかの色"></label>
          ${'EyeDropper' in window ? `<button type="button" class="cp-drop icon-btn small" title="画面から色を取る(スポイト)" aria-label="スポイト">${icon('pen', 18)}</button>` : ''}</div>
          <button type="button" class="cp-add">プリセットに追加</button>`;
        let chosen = cur;
        const sw = main.querySelector('.cp-swatch'), hex = main.querySelector('.cp-hex input'), nat = main.querySelector('.cp-native input');
        const set = (c, apply) => {
          chosen = c.toLowerCase();
          sw.style.setProperty('--c', chosen);
          if (document.activeElement !== hex) hex.value = chosen;
          nat.value = chosen;
          main.querySelectorAll('.cp-cell').forEach((x) => { x.classList.toggle('on', x.dataset.c === chosen); x.setAttribute('aria-pressed', x.dataset.c === chosen); });
          if (apply) pick(chosen, true);
        };
        main.querySelectorAll('.cp-cell').forEach((b) => (b.onclick = () => set(b.dataset.c, true)));
        // 「#」なし・3桁(#fa0 → #ffaa00)でもよい。Enter で決める
        const parse = (v) => { v = v.trim().replace(/^#?/, '#'); if (/^#[0-9a-f]{3}$/i.test(v)) v = '#' + [...v.slice(1)].map((x) => x + x).join(''); return isHex(v) ? v : null; };
        hex.oninput = () => { const v = parse(hex.value); if (v) set(v, false); };
        hex.onchange = () => { const v = parse(hex.value); if (v) set(v, true); else hex.value = chosen; };
        hex.onkeydown = (e) => { if (e.key === 'Enter') { e.preventDefault(); hex.blur(); } };
        nat.oninput = () => set(nat.value, false);
        nat.onchange = () => set(nat.value, true);
        const drop = main.querySelector('.cp-drop');
        if (drop) drop.onclick = async () => { try { const r = await new window.EyeDropper().open(); set(r.sRGBHex, true); } catch {} };
        main.querySelector('.cp-add').onclick = () => {
          if (S.palettes[k].length >= PALETTE_MAX) toast(`プリセットは${PALETTE_MAX}色までです。「編集」で色を外してから追加してください`);
          else if (!S.palettes[k].includes(chosen)) { S.palettes[k].push(chosen); savePrefs(); toast('プリセットに追加しました'); }
          else toast('この色はもうプリセットにあります');
        };
        set(isHex(cur) ? cur : '#000000', false);
      } else {
        const h = S.colorHist[k];
        main.innerHTML = h.length ? `<div class="pal-grid">${h.map((c) => dot(c, c === cur)).join('')}</div>` : '<p class="menu-note">まだありません。色を選ぶと、ここに並びます。</p>';
        main.querySelectorAll('.pal-c').forEach((b) => (b.onclick = () => pick(b.dataset.c)));
      }
    };
    for (const [t, label] of [['preset', 'プリセット'], ['custom', 'カスタム'], ['hist', '履歴']]) {
      const b = document.createElement('button');
      b.type = 'button'; b.dataset.t = t; b.textContent = label; b.setAttribute('role', 'tab');
      b.onclick = () => { tab = t; editing = false; render(); retargetPopover(anchor, anchor); }; // 高さが変わるので置き直す
      tabs.appendChild(b);
    }
    editBtn.onclick = () => { editing = !editing; render(); };
    render();
  });
}

function widthPopover(anchor, k, i) {
  openPopover(anchor, (body) => {
    body.classList.add('width-pop');
    const [lo, hi, step] = WIDTH_RANGE[k];
    const color = S[k].color;
    body.innerHTML = `${narrow() ? '<div class="wp-slots"></div>' : ''}<div class="wp-preview"><svg viewBox="0 0 200 40" width="200" height="40" aria-hidden="true"><path d="M10 28 C 50 4, 90 4, 110 20 S 170 36, 190 12" fill="none" stroke="${color}" stroke-linecap="round" ${k === 'marker' ? 'opacity=".45"' : ''}/></svg></div>
      <div class="wp-row"><input type="range" min="${lo}" max="${hi}" step="${step}" aria-label="太さ"><output></output></div>`;
    const r = body.querySelector('input'), out = body.querySelector('output'), path = body.querySelector('path');
    const slots = body.querySelector('.wp-slots');
    if (slots) {
      S.slots[k].widths.forEach((w, j) => {
        const b = document.createElement('button');
        b.type = 'button';
        b.className = 'wp-slot' + (j === S[k].wi ? ' on' : '');
        b.textContent = (k === 'marker' ? w.toFixed(0) : w.toFixed(1)) + 'pt';
        b.onclick = () => {
          i = j;
          S[k].wi = j;
          S[k].width = S.slots[k].widths[j];
          r.value = S[k].width;
          for (const x of slots.children) x.classList.toggle('on', x === b);
          show();
          savePrefs();
          refreshToolbar();
          retargetPopover(anchor, (anchor = $('#widths').children[j]));
        };
        slots.appendChild(b);
      });
    }
    r.value = S[k].width;
    const show = () => {
      const w = +r.value;
      out.textContent = (k === 'marker' ? w.toFixed(0) : w.toFixed(1)) + ' pt';
      path.setAttribute('stroke-width', Math.min(30, w * 1.2));
    };
    show();
    r.oninput = () => {
      const v = Math.round(Math.round(+r.value / step) * step * 10) / 10;
      S.slots[k].widths[i] = v;
      S[k].wi = i;
      S[k].width = v;
      if (slots) slots.children[i].textContent = (k === 'marker' ? v.toFixed(0) : v.toFixed(1)) + 'pt';
      show();
      refreshToolbar();
    };
    r.onchange = () => savePrefs();
  }, { onClose: savePrefs });
}

function eraserSizePopover(anchor) {
  openPopover(anchor, (body, close) => menu(body, ['小さい', '中くらい', '大きい'].map((label, j) => ({
    label, on: undefined, attrs: { 'data-size': j }, icon: j === S.eraser.si ? 'check' : undefined,
    onClick: () => { S.eraser.si = j; savePrefs(); refreshToolbar(); },
  })), close));
}

const ERASER_MODES = {
  precise: { label: '正確な消しゴム', short: '正確', note: 'なぞった所だけを普通の半分の幅で細かく消します' },
  normal: { label: '普通の消しゴム', short: '普通', note: 'なぞった所だけを消します' },
  stroke: { label: 'ストローク消しゴム', short: 'ストローク', note: '触れた線を丸ごと消します' },
};
// 消すものを絞っているときの名前(絞っていなければ空)
function eraserOnlyLabel() {
  const p = S.eraser.pick;
  if (p.pen && p.marker) return '';
  return p.pen ? 'ペン' : '蛍光ペン';
}
function eraserPopover(anchor) {
  openPopover(anchor, (body, close) => {
    const head = document.createElement('div');
    head.className = 'lasso-head';
    head.innerHTML = '<span class="menu-cap">消しゴムの種類</span><div class="seg lasso-mode eraser-mode-seg" role="radiogroup" aria-label="消しゴムの種類"></div><p class="menu-note"></p><span class="menu-cap">消すもの</span>';
    const seg = head.querySelector('.eraser-mode-seg'), note = head.querySelector('.menu-note');
    const show = () => {
      for (const x of seg.children) { x.classList.toggle('on', x.dataset.mode === S.eraser.mode); x.setAttribute('aria-checked', x.dataset.mode === S.eraser.mode); }
      note.textContent = ERASER_MODES[S.eraser.mode].note;
    };
    for (const [mode, m] of Object.entries(ERASER_MODES)) {
      const b = document.createElement('button');
      b.type = 'button';
      b.dataset.mode = mode;
      b.textContent = m.short;
      b.setAttribute('role', 'radio');
      b.onclick = () => { S.eraser.mode = mode; savePrefs(); show(); refreshToolbar(); };
      seg.appendChild(b);
    }
    show();
    const toggle = (k) => (b) => {
      const p = S.eraser.pick;
      if (p[k] && Object.values(p).filter(Boolean).length === 1) return toast('消すものは1つ以上選んだままにしてください');
      p[k] = !p[k];
      b.classList.toggle('checked', p[k]);
      b.setAttribute('aria-checked', p[k]);
      b.querySelector('.switch')?.classList.toggle('on', p[k]);
      savePrefs();
      refreshToolbar();
    };
    menu(body, [
      { el: head },
      { icon: 'pen', label: 'ペン', on: S.eraser.pick.pen, keepOpen: true, attrs: { 'data-pick': 'pen' }, onClick: toggle('pen') },
      { icon: 'marker', label: '蛍光ペン', on: S.eraser.pick.marker, keepOpen: true, attrs: { 'data-pick': 'marker' }, onClick: toggle('marker') },
      { icon: 'tape', label: 'マスキングテープ', on: S.eraser.pick.tape !== false, keepOpen: true, attrs: { 'data-pick': 'tape' }, onClick: toggle('tape') },
      '-',
      { icon: 'back', label: '消したら前の道具に戻す', id: 'eraser-back', on: S.eraser.back, keepOpen: true, onClick: (b) => {
        S.eraser.back = !S.eraser.back;
        b.classList.toggle('checked', S.eraser.back);
        b.setAttribute('aria-checked', S.eraser.back);
        b.querySelector('.switch')?.classList.toggle('on', S.eraser.back);
        savePrefs();
      } },
      { icon: 'trash', label: 'このページを消去…', id: 'clear-page', danger: true, onClick: () => clearPage(currentPage()) },
    ], close);
  });
}

// ペンの設定: ペン先の種類・筆圧感度・手ぶれ補正・線の種類
function penPopover(anchor) {
  openPopover(anchor, (body) => {
    body.classList.add('pen-pop');
    body.innerHTML = `<div class="pp-title"></div><svg class="pp-preview" viewBox="0 0 220 44" width="220" height="44" aria-hidden="true"></svg>
      <div class="seg lasso-mode pp-nibs" role="radiogroup" aria-label="ペン先の種類"></div><p class="menu-note pp-note"></p>
      <label class="pp-row"><span>筆圧感度</span><input type="range" min="0" max="100" step="5" class="pp-sens" aria-label="筆圧感度"><output></output></label>
      <label class="pp-row"><span>手ぶれ補正</span><input type="range" min="0" max="100" step="5" class="pp-stab" aria-label="手ぶれ補正"><output></output></label>
      <span class="menu-cap">線の種類</span><div class="seg lasso-mode pp-dash" role="radiogroup" aria-label="線の種類"></div>
      <span class="menu-cap">図形を描く(ドラッグした範囲に描く)</span><div class="seg lasso-mode pp-shapes" role="radiogroup" aria-label="図形を描く"></div>
      <button type="button" class="menu-item pp-color">${icon('palette', 20)}<span class="menu-label">ペンの色を選ぶ…</span></button>`;
    body.querySelector('.pp-color').onclick = () => colorPopover($('#colors').querySelectorAll('.swatch')[Math.max(0, S.pen.ci)], 'pen', Math.max(0, S.pen.ci));
    const nibs = body.querySelector('.pp-nibs'), dash = body.querySelector('.pp-dash');
    const sens = body.querySelector('.pp-sens'), stab = body.querySelector('.pp-stab');
    let show = () => {
      const pen = S.pen;
      body.querySelector('.pp-title').textContent = PEN_NIBS[pen.nib].label;
      body.querySelector('.pp-note').textContent = PEN_NIBS[pen.nib].note;
      for (const b of nibs.children) { b.classList.toggle('on', b.dataset.v === pen.nib); b.setAttribute('aria-checked', b.dataset.v === pen.nib); }
      for (const b of dash.children) { b.classList.toggle('on', b.dataset.v === (pen.dash || '')); b.setAttribute('aria-checked', b.dataset.v === (pen.dash || '')); }
      sens.value = pen.sens; sens.nextElementSibling.textContent = pen.sens + '%';
      stab.value = pen.stab; stab.nextElementSibling.textContent = pen.stab + '%';
      // ボールペン・線の種類が実線以外のときは、太さが変わらないので筆圧感度は使わない
      // 図形を描くときは筆圧を使わない(いつも同じ太さ)ので、ペン先と筆圧感度は効かない
      sens.disabled = pen.nib === 'ball' || !!pen.dash || !S.pressure || !!pen.shape;
      for (const b of nibs.children) b.disabled = !!pen.shape;
      if (pen.shape) body.querySelector('.pp-note').textContent = `いまは${SHAPES[pen.shape]}を描きます(いつも同じ太さ)。ふつうに書くときは「なし」を選びます`;
      sens.closest('.pp-row').classList.toggle('off', sens.disabled);
      // 見本の線(軽い→強い→軽い筆圧で書いたつもり)
      const pts = [];
      for (let i = 0; i <= 40; i++) { const t = i / 40; pts.push(10 + 200 * t, 24 - 12 * Math.sin(t * Math.PI * 2), 0.05 + 0.5 * Math.sin(t * Math.PI)); }
      if (pen.sens !== 50) for (let i = 2; i < pts.length; i += 3) pts[i] = Math.max(0, Math.min(1, 0.2 + (pts[i] - 0.2) * (pen.sens / 50)));
      const d = { tool: 'pen', color: pen.color, width: Math.max(1.5, pen.width * 1.6), pr: pen.nib === 'ball' ? false : 2, pts, sm: 1 };
      if (pen.nib !== 'fountain') d.nib = pen.nib;
      if (pen.dash) d.dash = pen.dash;
      body.querySelector('.pp-preview').innerHTML = strokeSvg('pv', d, geometry(d));
    };
    for (const [v, n] of Object.entries(PEN_NIBS)) {
      const b = document.createElement('button');
      b.type = 'button'; b.dataset.v = v; b.textContent = n.label; b.setAttribute('role', 'radio');
      b.onclick = () => { S.pen.nib = v; savePrefs(); show(); };
      nibs.appendChild(b);
    }
    for (const [v, label] of [['', '実線'], ['dash', '破線'], ['dot', '点線']]) {
      const b = document.createElement('button');
      b.type = 'button'; b.dataset.v = v; b.textContent = label; b.setAttribute('role', 'radio');
      b.onclick = () => { S.pen.dash = v; savePrefs(); show(); };
      dash.appendChild(b);
    }
    const shapes = body.querySelector('.pp-shapes');
    for (const [v, label] of [['', 'なし'], ...Object.entries(SHAPES)]) {
      const b = document.createElement('button');
      b.type = 'button'; b.dataset.v = v; b.textContent = label; b.setAttribute('role', 'radio');
      b.onclick = () => { S.pen.shape = v; savePrefs(); show(); refreshToolbar(); };
      shapes.appendChild(b);
    }
    const showShapes = () => { for (const b of shapes.children) { const on = b.dataset.v === (S.pen.shape || ''); b.classList.toggle('on', on); b.setAttribute('aria-checked', on); } };
    const show0 = show;
    show = () => { show0(); showShapes(); };
    sens.oninput = () => { S.pen.sens = +sens.value; show(); };
    stab.oninput = () => { S.pen.stab = +stab.value; show(); };
    sens.onchange = stab.onchange = () => savePrefs();
    show();
  }, { onClose: savePrefs });
}

// 投げ縄の設定: 囲み方と、選ぶものの種類
const LASSO_PICKS = [['pen', 'pen', '手書き(ペン)'], ['marker', 'marker', '蛍光ペン'], ['tape', 'tape', 'マスキングテープ'], ['image', 'file', '画像'], ['text', 'rename', 'テキストボックス・付箋']];
function lassoPopover(anchor) {
  openPopover(anchor, (body, close) => {
    const head = document.createElement('div');
    head.className = 'lasso-head';
    head.innerHTML = '<span class="menu-cap">囲み方</span><div class="seg lasso-mode" role="radiogroup" aria-label="囲み方"></div><span class="menu-cap">選ぶもの</span>';
    const seg = head.querySelector('.lasso-mode');
    for (const [mode, label] of [['free', 'フリーハンド'], ['rect', '長方形']]) {
      const b = document.createElement('button');
      b.type = 'button';
      b.dataset.mode = mode;
      b.textContent = label;
      b.setAttribute('role', 'radio');
      const show = () => { for (const x of seg.children) { x.classList.toggle('on', x.dataset.mode === S.lasso.mode); x.setAttribute('aria-checked', x.dataset.mode === S.lasso.mode); } };
      b.onclick = () => { S.lasso.mode = mode; savePrefs(); show(); };
      seg.appendChild(b);
      show();
    }
    menu(body, [
      { el: head },
      ...LASSO_PICKS.map(([k, ic, label]) => ({
        icon: ic, label, on: S.lasso.pick[k], keepOpen: true, attrs: { 'data-pick': k },
        onClick: (b) => {
          // 全部をオフにはしない(何も選べなくなるので)
          if (S.lasso.pick[k] && Object.values(S.lasso.pick).filter(Boolean).length === 1) return toast('選ぶものは1つ以上選んだままにしてください');
          S.lasso.pick[k] = !S.lasso.pick[k];
          b.classList.toggle('checked', S.lasso.pick[k]);
          b.setAttribute('aria-checked', S.lasso.pick[k]);
          b.querySelector('.switch')?.classList.toggle('on', S.lasso.pick[k]);
          savePrefs();
        },
      })),
      '-',
      {
        // オン: 1本の指でも囲める(スクロール・拡大は2本指)。オフ: 指はスクロールだけ(ペンで囲む)
        icon: 'finger', label: '指でも囲む', on: S.lasso.finger, keepOpen: true, attrs: { 'data-opt': 'finger', title: 'オンのときは、2本の指でスクロール・拡大します' },
        onClick: (b) => {
          S.lasso.finger = !S.lasso.finger;
          b.classList.toggle('checked', S.lasso.finger);
          b.setAttribute('aria-checked', S.lasso.finger);
          b.querySelector('.switch')?.classList.toggle('on', S.lasso.finger);
          savePrefs();
        },
      },
    ], close);
  });
}

function setTool(t) {
  if (S.edit && t !== S.tool) commitText(); // 道具を変えたら、書いている途中の文字を確定する
  if (t !== 'lasso') clearSelection();
  // 選んでいる道具をもう一度押すと、その道具の設定を出す
  if (S.tool === t) {
    if (t === 'pen') penPopover($('#tool-pen'));
    else if (t === 'marker') markerPopover($('#tool-marker'));
    else if (t === 'eraser') eraserPopover($('#tool-eraser'));
    else if (t === 'lasso') lassoPopover($('#tool-lasso'));
    else if (t === 'text') textStylePopover($('#tool-text'));
    return;
  }
  closePopover();
  if ((t === 'eraser' || t === 'laser') && S.tool !== t) S.prevTool = S.tool;
  S.tool = t;
  if (t !== 'eraser') hideEraserRing();
  savePrefs();
  refreshToolbar();
}

function moreMenu(anchor) {
  const zoom = document.createElement('div');
  zoom.className = 'menu-zoom';
  zoom.innerHTML = `<span class="menu-cap">表示の大きさ(数字を押すと幅に合わせる)</span>
    <div class="zoom-row"><button type="button" id="zoom-out" aria-label="縮小">${icon('zoomOut', 20)}</button><button type="button" id="zoom-label" title="幅に合わせる"></button><button type="button" id="zoom-in" aria-label="拡大">${icon('zoomIn', 20)}</button></div>`;
  const zl = zoom.querySelector('#zoom-label');
  const showZ = () => (zl.textContent = Math.round(S.zoom * 100) + '%');
  showZ();
  zoom.querySelector('#zoom-in').onclick = () => { setZoom(S.zoom * 1.25); showZ(); };
  zoom.querySelector('#zoom-out').onclick = () => { setZoom(S.zoom / 1.25); showZ(); };
  zl.onclick = () => { setZoom(fitZoom()); showZ(); };
  openPopover(anchor, (body, close) => menu(body, [
    { el: zoom },
    '-',
    { icon: 'page', label: 'ページを追加…', id: 'add-page', onClick: () => openAddDialog() },
    { icon: 'thumbs', label: 'ページへ移動…', id: 'goto-page', onClick: () => gotoPagePopover($('#page-ind')) },
    { icon: 'bookmark', label: currentPage()?.mark ? 'このページのしおりを外す' : 'このページにしおりを付ける', id: 'mark-page', onClick: () => { const pg = currentPage(); if (pg) toggleMark(pg); } },
    { icon: 'pdf', label: 'PDF のページを追加…', id: 'add-pdf', onClick: () => $('#pdf-add-input').click() },
    { icon: 'export', label: 'PDF に書き出す', id: 'export-pdf', onClick: exportCurrentPdf },
    { icon: 'print', label: '印刷…', id: 'print-note', onClick: () => printNote() },
    { icon: 'file', label: '貼り付け', id: 'paste', disabled: !S.clip, onClick: pasteHere },
    '-',
    { icon: 'rename', label: '名前を変更', onClick: renameNote },
    { icon: 'laser', label: 'レーザーポインター', id: 'laser-menu', on: S.tool === 'laser', onClick: () => setTool(S.tool === 'laser' ? (S.prevTool && S.prevTool !== 'laser' ? S.prevTool : 'pen') : 'laser') },
    { icon: 'ruler', label: '定規', id: 'ruler-menu', on: !!S.ruler, onClick: () => toggleRuler() },
    { icon: 'eye', label: '閲覧専用', id: 'ro-menu', on: isRO(), onClick: () => setRO(!isRO()) },
    { icon: 'present', label: '発表モード', id: 'present-menu', onClick: () => enterPresent() },
    { icon: 'zoomwin', label: '拡大ウインドウ', id: 'zw-menu', on: !!S.zw, onClick: () => toggleZoomWin() },
    { icon: 'timer', label: 'タイマー', id: 'timer-menu', on: !$('#timer').hidden, onClick: () => toggleTimer() },
    { icon: 'settings', label: '設定…', id: 'open-settings', onClick: openSettings },
    // 図形補正のボタンはスマホ幅ではツールバーに出さないので、ここからも切り替えられるようにする
    { icon: 'shapes', label: '図形補正', id: 'shapes-menu', on: S.shapes, onClick: () => $('#shapes').click() },
    { icon: 'finger', label: '指で書く', id: 'finger', on: fingerDraws(), onClick: () => {
      S.finger = fingerDraws() ? 'off' : 'on';
      savePrefs();
      toast(S.finger === 'on' ? '指でも書けるようにしました。2本の指でスクロールします' : 'ペンだけで書けるようにしました。指ではスクロールします' + (S.lasso.finger ? '(投げ縄では1本の指で囲めます)' : ''));
    } },
    { icon: 'pen', label: '筆圧で太さを変える', id: 'pressure', on: S.pressure, onClick: () => {
      S.pressure = !S.pressure;
      savePrefs();
      toast(S.pressure ? 'ペンで書くと、筆圧で線の太さが変わるようにしました' : '筆圧を使わず、一定の太さで書くようにしました');
    } },
  ], close), { align: 'end' });
}

// ---------- ツールバーの並び ----------
const TOOL_INFO = {
  pen: { id: 'tool-pen', icon: 'pen', label: 'ペン' },
  marker: { id: 'tool-marker', icon: 'marker', label: '蛍光ペン' },
  eraser: { id: 'tool-eraser', icon: 'eraser', label: '消しゴム' },
  lasso: { id: 'tool-lasso', icon: 'lasso', label: '投げ縄' },
  text: { id: 'tool-text', icon: 'text', label: 'テキスト' },
  sticky: { id: 'tool-sticky', icon: 'sticky', label: '付箋' },
  image: { id: 'tool-image', icon: 'image', label: '画像' },
  laser: { id: 'tool-laser', icon: 'laser', label: 'レーザーポインター' },
  shapes: { id: 'shapes', icon: 'shapes', label: '図形補正' },
};
// 隠した道具も、選んでいるあいだは見せる(何を選んでいるか分かるように)
function syncHiddenTools() {
  for (const k of S.tb.order) document.getElementById(TOOL_INFO[k].id)?.classList.toggle('tb-hidden', S.tb.hidden.includes(k) && S.tool !== k);
}
// 設定に合わせて、道具を並べ替え・隠し、ツールバーを上か下に置く
function applyToolbarLayout() {
  const box = $('#tool-list');
  for (const k of S.tb.order) {
    const b = document.getElementById(TOOL_INFO[k].id);
    if (!b) continue;
    box.appendChild(b);
  }
  syncHiddenTools();
  const tb = document.querySelector('.ed-row.toolbar');
  const bottom = S.tb.pos === 'bottom';
  if (bottom && tb.parentElement.classList.contains('ed-top')) $('#editor').appendChild(tb);
  else if (!bottom && !tb.parentElement.classList.contains('ed-top')) $('.ed-top').insertBefore(tb, $('#pdf-add-input'));
  tb.classList.toggle('bottom', bottom);
  $('#editor').classList.toggle('tb-bottom', bottom);
  if (S.ruler) placeRuler();
}

// ---------- 設定 ----------
const darkMQ = window.matchMedia ? matchMedia('(prefers-color-scheme: dark)') : null;
function applyTheme() {
  const root = document.documentElement;
  if (S.theme === 'system') delete root.dataset.theme;
  else root.dataset.theme = S.theme;
  try { localStorage.setItem('daigaku-note-theme', S.theme); } catch {}
  const dark = S.theme === 'dark' || (S.theme === 'system' && darkMQ?.matches);
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', dark ? '#16181d' : '#2f5d9e');
}
darkMQ?.addEventListener?.('change', () => { if (S.theme === 'system') applyTheme(); });

function openSettings() {
  closePopover();
  const body = $('#settings-body');
  body.innerHTML = '';
  const section = (title) => {
    const h = document.createElement('h3');
    h.className = 'set-cap';
    h.textContent = title;
    body.appendChild(h);
  };
  // 選ぶもの(ラジオ)
  const choice = (label, name, options, value, onChange, hint) => {
    const row = document.createElement('div');
    row.className = 'set-row';
    row.innerHTML = `<span class="set-text"><span class="set-label" id="set-${name}"></span><span class="set-hint"></span></span><div class="seg" role="radiogroup" aria-labelledby="set-${name}"></div>`;
    row.querySelector('.set-label').textContent = label;
    const h = row.querySelector('.set-hint');
    if (hint) h.textContent = hint;
    else h.remove();
    const seg = row.querySelector('.seg');
    for (const [v, text] of options) {
      const l = document.createElement('label');
      l.innerHTML = `<input type="radio" name="set-${name}" value="${v}"${v === value ? ' checked' : ''}><span></span>`;
      l.querySelector('span').textContent = text;
      l.querySelector('input').onchange = () => onChange(v);
      seg.appendChild(l);
    }
    body.appendChild(row);
  };
  // 入れる・切る(スイッチ)
  const toggle = (label, hint, get, set, id) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'set-row set-switch';
    b.id = id;
    b.setAttribute('role', 'switch');
    b.innerHTML = `<span class="set-text"><span class="set-label"></span><span class="set-hint"></span></span><span class="switch" aria-hidden="true"></span>`;
    b.querySelector('.set-label').textContent = label;
    b.querySelector('.set-hint').textContent = hint;
    const show = () => { b.setAttribute('aria-checked', !!get()); b.querySelector('.switch').classList.toggle('on', !!get()); };
    b.onclick = () => { set(!get()); savePrefs(); show(); };
    show();
    body.appendChild(b);
  };
  section('画面');
  choice('画面の色', 'theme', [['system', '端末に合わせる'], ['light', 'ライト'], ['dark', 'ダーク']], S.theme, (v) => { S.theme = v; applyTheme(); savePrefs(); });
  choice('ページの送り方', 'hs', [['v', '縦にスクロール'], ['h', '横に1ページずつ']], S.hs ? 'h' : 'v', (v) => { S.hs = v === 'h'; savePrefs(); applyHs(); });
  section('書く');
  choice('指で書く', 'finger', [['auto', '自動'], ['on', '書く'], ['off', '書かない']], S.finger, (v) => { S.finger = v; savePrefs(); },
    '自動: ペンを使うまでは指で書き、ペンを使ったらペンだけで書く。指で書くときは、2本の指でスクロール・拡大する。投げ縄は、投げ縄の設定の「指でも囲む」がオンなら1本の指でも囲める' + (S.penSeen ? '。この端末ではペンを使ったので、自動では今はペンだけで書く' : ''));
  toggle('筆圧で太さを変える', 'ペンで書いたときだけ', () => S.pressure, (v) => { S.pressure = v; }, 'set-pressure');
  toggle('図形補正', '書き終えると、まっすぐな線や図形に直す。ペンを止めると、離す前に確かめられる', () => S.shapes, (v) => { S.shapes = v; refreshToolbar(); }, 'set-shapes');
  toggle('こすって消す', 'ペンで、書いた線の上を素早く何度も往復すると消える。ゆっくり往復したときは消さない', () => S.scribble, (v) => { S.scribble = v; }, 'set-scribble');
  toggle('消したら前の道具に戻す', '消しゴムで1回消したら、その前に使っていた道具に戻る', () => S.eraser.back, (v) => { S.eraser.back = v; }, 'set-eraser-back');
  section('ツールバー');
  choice('置く場所', 'tbpos', [['top', '上'], ['bottom', '下']], S.tb.pos, (v) => { S.tb.pos = v; savePrefs(); applyToolbarLayout(); });
  const list = document.createElement('div');
  list.className = 'tb-list';
  list.setAttribute('role', 'list');
  list.setAttribute('aria-label', 'ツールバーの道具');
  body.appendChild(list);
  const renderList = () => {
    list.innerHTML = '';
    S.tb.order.forEach((k, i) => {
      const row = document.createElement('div');
      row.className = 'tb-row';
      row.setAttribute('role', 'listitem');
      const shown = !S.tb.hidden.includes(k);
      row.innerHTML = `<span class="tb-ic">${icon(TOOL_INFO[k].icon, 20)}</span><span class="tb-name"></span>
        <button type="button" class="icon-btn small tb-up" aria-label="${TOOL_INFO[k].label}を前へ" title="前へ"${i === 0 ? ' disabled' : ''}>${icon('up', 18)}</button>
        <button type="button" class="icon-btn small tb-down" aria-label="${TOOL_INFO[k].label}を後ろへ" title="後ろへ"${i === S.tb.order.length - 1 ? ' disabled' : ''}>${icon('down', 18)}</button>
        <button type="button" class="tb-show" role="switch" aria-checked="${shown}" aria-label="${TOOL_INFO[k].label}を出す"${k === 'pen' ? ' disabled title="ペンはいつも出します"' : ''}><span class="switch${shown ? ' on' : ''}" aria-hidden="true"></span></button>`;
      row.querySelector('.tb-name').textContent = TOOL_INFO[k].label + (k === 'shapes' ? '(スマホの幅ではその他のメニューに出ます)' : '');
      const move = (d) => {
        const o = S.tb.order;
        [o[i], o[i + d]] = [o[i + d], o[i]];
        savePrefs(); applyToolbarLayout(); renderList();
        const r = list.querySelectorAll('.tb-row')[i + d]; // 端まで動かしてその矢印が止まったら、もう一方の矢印へ
        (r?.querySelector((d < 0 ? '.tb-up' : '.tb-down') + ':not(:disabled)') || r?.querySelector('.tb-up:not(:disabled), .tb-down:not(:disabled)'))?.focus();
      };
      row.querySelector('.tb-up').onclick = () => move(-1);
      row.querySelector('.tb-down').onclick = () => move(1);
      row.querySelector('.tb-show').onclick = () => {
        if (k === 'pen') return;
        S.tb.hidden = shown ? [...S.tb.hidden, k] : S.tb.hidden.filter((x) => x !== k);
        savePrefs(); applyToolbarLayout(); renderList();
        list.querySelectorAll('.tb-row')[i]?.querySelector('.tb-show')?.focus();
      };
      list.appendChild(row);
    });
  };
  renderList();
  const reset = document.createElement('button');
  reset.type = 'button';
  reset.className = 'link-btn tb-reset';
  reset.textContent = 'ツールバーを元に戻す';
  reset.onclick = () => { S.tb = { order: Object.keys(TOOL_INFO), hidden: [], pos: 'top' }; savePrefs(); applyToolbarLayout(); openSettings(); };
  body.appendChild(reset);
  section('ロック');
  const lockRow = document.createElement('div');
  lockRow.className = 'set-row';
  lockRow.innerHTML = `<span class="set-text"><span class="set-label">ロック用のパスコード</span><span class="set-hint">ノートのメニューの「ロックする」で使います。パスコードはこの端末だけのもので、ノートの中身は暗号化されません</span></span><span class="set-btns"></span>`;
  const lb = lockRow.querySelector('.set-btns');
  const mkBtn = (label, fn) => { const b = document.createElement('button'); b.type = 'button'; b.textContent = label; b.onclick = fn; lb.appendChild(b); };
  if (S.lockHash) {
    mkBtn('変更…', async () => { if ((await checkPasscode('今のパスコード')) && (await setPasscode())) openSettings(); });
    mkBtn('消す…', async () => { if (await checkPasscode('今のパスコード')) { S.lockHash = null; savePrefs(); toast('パスコードを消しました。ロック中のノートを開くときに、パスコードをまた決めます'); openSettings(); } });
  } else mkBtn('決める…', async () => { if (await setPasscode()) openSettings(); });
  body.appendChild(lockRow);
  section('このアプリについて');
  const ver = document.createElement('p');
  ver.className = 'set-hint set-about';
  ver.textContent = `かきためノート ${APP_VERSION}`;
  body.appendChild(ver);
  const legal = document.createElement('p');
  legal.className = 'set-hint set-about set-legal';
  legal.innerHTML = '<a href="terms.html" target="_blank" rel="noopener" data-doc>利用規約</a> ・ <a href="privacy.html" target="_blank" rel="noopener" data-doc>プライバシーポリシー</a> ・ 問い合わせ: <a href="mailto:quizmake.official@gmail.com">quizmake.official@gmail.com</a>';
  body.appendChild(legal);
  showDialog($('#settings-dialog'));
}

async function exportCurrentPdf() {
  try {
    toast('PDFを作成しています…', 60000);
    const bytes = await exportPdf(S.note);
    const r = await download(new Blob([bytes], { type: 'application/pdf' }), `${safeName(S.note.title)}.pdf`);
    if (r === 'saved') toast('PDFを書き出しました');
    else if (r === 'cancelled') $('#toast').hidden = true; // 失敗なら download() のエラーを出したままにする
  } catch (e) {
    toast('PDFを書き出せませんでした: ' + e.message, 6000);
  }
}

// ページだけを PDF に書き出す(ファイル名にページ番号を付ける)。書き出しの途中でノートを閉じても大丈夫なように、最初にノートを取っておく
async function exportPagesPdf(pgs) {
  const note = S.note;
  const all = pagesOf(note), nos = pgs.map((p) => all.indexOf(p) + 1);
  try {
    toast('PDFを作成しています…', 60000);
    const bytes = await exportPdf(note, pgs.map((p) => p.id));
    const r = await download(new Blob([bytes], { type: 'application/pdf' }), `${safeName(note.title)}-p${nos.join('_')}.pdf`);
    if (r === 'saved') toast('PDFを書き出しました');
    else if (r === 'cancelled') $('#toast').hidden = true;
  } catch (e) {
    toast('PDFを書き出せませんでした: ' + e.message, 6000);
  }
}

// ページを画像にする。背景(PDF・罫線・紙の色)・画像・テキスト・手書きを、1pt = 3px(長い辺 3600px まで)で描く
async function pageCanvas(note, pg) {
  const k = Math.min(3, 3600 / Math.max(pg.w, pg.h));
  const c = document.createElement('canvas');
  c.width = Math.round(pg.w * k);
  c.height = Math.round(pg.h * k);
  const ctx = c.getContext('2d');
  const bg = bgOf(pg);
  ctx.fillStyle = paperColor(bg);
  ctx.fillRect(0, 0, c.width, c.height);
  if (bg?.type === 'pdf') await renderPdfPage(c, bg.hash, bg.page, null, bg.rot || 0);
  const list = layered(strokesOf(note, pg.id));
  // 画像は読み込み終わるのを待つ(最大 5 秒)。文字はフォントを読み終えてから
  const hashes = [...new Set(list.filter((e) => e.data.tool === 'image' && e.data.hash).map((e) => e.data.hash))];
  const until = Date.now() + 5000;
  while (hashes.some((h) => !imageElement(h)) && Date.now() < until) {
    if (S.note !== note) throw new Error('書き出しの途中でノートを閉じました');
    await new Promise((r) => setTimeout(r, 60));
  }
  // 文字に使う書体を読み込んでから描く(まだ画面で使っていない書体は、読み込まれていないことがある)
  const fonts = [...new Set(list.filter((e) => e.data.tool === 'text').map((e) => fontOf(styleOf(e))))];
  await Promise.all(fonts.map((f) => document.fonts?.load(f).catch(() => {})));
  await document.fonts?.ready;
  if (S.note !== note) throw new Error('書き出しの途中でノートを閉じました'); // 画像を手放したあとなので、欠けたまま書き出さない
  const c2 = scaledCtx(c, pg);
  if (bg?.type === 'blank') paintTemplate(c2, bg, pg.w, pg.h);
  for (const e of list) {
    if (isItem(e.data)) drawItem(c2, styleOf(e), e.off);
    else drawStroke(c2, styleOf(e), e.off, geoOf(e));
  }
  return c;
}
async function exportPagePng(pg) {
  const note = S.note, no = pagesOf(note).indexOf(pg) + 1;
  try {
    toast('画像を作成しています…', 60000);
    const c = await pageCanvas(note, pg);
    const blob = await new Promise((r) => c.toBlob(r, 'image/png'));
    if (!blob) throw new Error('画像を作れませんでした');
    const r = await download(blob, `${safeName(note.title)}-p${no}.png`, 'image/png');
    if (r === 'saved') toast('画像を書き出しました');
    else if (r === 'cancelled') $('#toast').hidden = true;
  } catch (e) {
    toast('画像を書き出せませんでした: ' + e.message, 6000);
  }
}

// 印刷: PDF を作って印刷の画面を出す。
// パソコンの Chrome・Edge は、見えない枠に PDF を読み込んでそのまま印刷の画面を出す。
// それ以外(Safari・iPad・スマホ)は、押した直後に開いた新しいタブに PDF を出して、そこから印刷してもらう(ポップアップを止められないように)。
// アプリ版は、PDF を保存・共有の画面に出す
let printFrame = null;
async function printNote(pageIds = null) {
  const note = S.note;
  const ua = navigator.userAgent;
  const frameOk = !native.isNative && /Chrome\//.test(ua) && !/Mobile|Android|iPad|iPhone/.test(ua) && !(navigator.maxTouchPoints > 1 && /Macintosh/.test(ua));
  const win = !native.isNative && !frameOk ? window.open('', '_blank') : null;
  try {
    toast('印刷の準備をしています…', 60000);
    const bytes = await exportPdf(note, pageIds);
    const blob = new Blob([bytes], { type: 'application/pdf' });
    if (native.isNative) {
      $('#toast').hidden = true;
      const r = await download(blob, `${safeName(note.title)}.pdf`);
      if (r === 'saved') toast('共有の画面から「プリント」を選んでください', 6000);
      return;
    }
    const url = URL.createObjectURL(blob);
    if (!frameOk) {
      if (win) { win.location.href = url; setTimeout(() => URL.revokeObjectURL(url), 10 * 60 * 1000); toast('開いた PDF から印刷してください', 6000); }
      else { URL.revokeObjectURL(url); toast('新しいタブを開けませんでした。「PDF に書き出す」で保存してから印刷してください', 8000); }
      return; // 新しいタブで読み終わるまで、URL は 10 分残す
    }
    printFrame?.remove(); // 前の印刷の枠を片付ける
    const f = (printFrame = document.createElement('iframe'));
    f.className = 'print-frame';
    f.setAttribute('aria-hidden', 'true');
    f.src = url;
    document.body.appendChild(f);
    const cleanup = () => { if (printFrame === f) printFrame = null; f.remove(); URL.revokeObjectURL(url); };
    try {
      await new Promise((res, rej) => {
        const t = setTimeout(() => rej(new Error('PDF を読み込めませんでした')), 15000);
        f.onload = () => { clearTimeout(t); res(); };
      });
      $('#toast').hidden = true;
      f.contentWindow.focus();
      f.contentWindow.print();
    } catch (e) { cleanup(); throw e; }
    setTimeout(() => { if (printFrame === f) cleanup(); }, 10 * 60 * 1000); // 印刷の画面を閉じるまで待てないので、十分あとで片付ける
  } catch (e) {
    win?.close();
    toast('印刷できませんでした: ' + e.message, 6000);
  }
}

async function renameNote() {
  const title = await askName('ノートの名前', S.note.title);
  if (!title || title === S.note.title) return;
  await commit([mk('note.rename', { title })]);
  $('#title').textContent = S.note.title;
  document.title = S.note.title + ' - かきためノート';
  const tab = S.tabs.find((x) => x.id === S.note.id);
  if (tab) { tab.title = S.note.title.slice(0, 200); savePrefs(); renderTabs(); }
}

function bindEditor() {
  $('#back').onclick = () => (location.hash = '#/');
  for (const t of ['pen', 'marker', 'eraser', 'lasso', 'text', 'sticky', 'laser']) $('#tool-' + t).onclick = () => setTool(t);
  bindRuler();
  bindTimer();
  bindZoomWin();
  bindPresent();
  for (const c of STICKY_COLORS) {
    const b = document.createElement('button');
    b.className = 'swatch sticky-c';
    b.dataset.c = c;
    b.style.setProperty('--c', c);
    b.setAttribute('role', 'radio');
    b.setAttribute('aria-label', '付箋の色: ' + (STICKY_NAMES[c] || c));
    b.title = STICKY_NAMES[c] || c;
    // 幅 800px 以下(10色が並びきらない)では今の色だけを出すので、押したら全部の色を出す(style.css と同じ境目)
    b.onclick = () => (window.innerWidth <= 800 && b.classList.contains('on') ? stickyColorPopover(b) : setStickyColor(c));
    $('#sticky-opts').appendChild(b);
  }
  $('#text-color').onclick = (e) => textColorPopover(e.currentTarget);
  // 画像: 道具ではなく、押したらファイルを選ぶ(スマホでは写真・カメラも選べる)
  $('#tool-image').onclick = () => { if (S.edit) commitText(); $('#img-input').click(); }; // 選ぶ画面はすぐ開く(待つと開けないブラウザがある)
  $('#img-input').onchange = async (e) => {
    const files = [...e.target.files];
    e.target.value = '';
    if (files.length) await insertImages(files);
  };
  // 貼り付け(コピーした画像)とドラッグ&ドロップでも入れる
  // Ctrl+V: コピーした画像(ほかのアプリから)があればそれを、なければこのアプリでコピーした線などを貼る
  document.addEventListener('paste', (e) => {
    if ($('#editor').hidden || S.edit || isRO() || e.target.closest?.('input, textarea, [contenteditable]')) return;
    clearTimeout(pasteFallback);
    if (Date.now() - fallbackAt < 1000) return; // 待ちきれずにもう貼ったあとに届いた(二重に貼らない)
    const files = [...(e.clipboardData?.files || [])].filter((f) => f.type.startsWith('image/'));
    if (files.length) { e.preventDefault(); insertImages(files); return; }
    if (S.clip) { e.preventDefault(); pasteHere(); }
  });
  $('#scroller').addEventListener('dragover', (e) => { if ([...(e.dataTransfer?.items || [])].some((it) => it.type.startsWith('image/'))) e.preventDefault(); });
  $('#scroller').addEventListener('drop', async (e) => {
    const files = [...(e.dataTransfer?.files || [])].filter((f) => f.type.startsWith('image/'));
    if (!files.length) return;
    e.preventDefault();
    if (isRO()) return toast('閲覧専用のノートには入れられません');
    if (S.edit) await commitText();
    const pageEl = e.target.closest?.('.page');
    const v = pageEl && S.views.get(pageEl.dataset.id);
    insertImages(files, v && v.ready ? { v, at: pagePoint(v, e) } : null);
  });
  $('#text-style').onclick = (e) => textStylePopover(e.currentTarget);
  $('#shapes').onclick = () => {
    S.shapes = !S.shapes;
    savePrefs();
    refreshToolbar();
    toast(S.shapes ? '図形補正をオンにしました。書き終えると、直線・折れ線・弧・円・三角形・四角形などに整えます' : '図形補正をオフにしました');
  };
  $('#undo').onclick = undo;
  $('#redo').onclick = redo;
  $('#more-btn').onclick = (e) => moreMenu(e.currentTarget);
  $('#pages-btn').onclick = () => toggleSidebar();
  $('#pages-close').onclick = () => toggleSidebar(false);
  for (const b of document.querySelectorAll('.sb-tabs [data-v]')) b.onclick = () => { S.sbView = b.dataset.v; renderSidebar(); };
  $('#sb-scrim').onclick = () => toggleSidebar(false);
  $('#page-ind').onclick = (e) => gotoPagePopover(e.currentTarget);
  $('#sb-add').onclick = () => openAddDialog();
  $('#pdf-add-input').onchange = addPdfPages;
  $('#title').onclick = renameNote;
  bindAddDialog();
  document.addEventListener('keydown', (e) => {
    if ($('#editor').hidden || e.target.closest('input, select, textarea, dialog')) return;
    if (S.present) {
      const k = e.key;
      if (k === ' ' && e.target.closest('button')) return; // ボタンにフォーカスがあるときは、ボタンを押す
      if (k === 'ArrowRight' || k === 'ArrowDown' || k === 'PageDown' || k === ' ') { e.preventDefault(); presentGo(1); return; } // 押し続けると続けて送る
      if (k === 'ArrowLeft' || k === 'ArrowUp' || k === 'PageUp') { e.preventDefault(); presentGo(-1); return; }
      if (k === 'Escape') { e.preventDefault(); exitPresent(); return; }
    }
    if (S.hs && !e.ctrlKey && !e.metaKey && ['ArrowLeft', 'ArrowRight', 'PageUp', 'PageDown'].includes(e.key) && !S.sel) {
      e.preventDefault();
      hsGo(e.key === 'ArrowRight' || e.key === 'PageDown' ? 1 : -1);
      return;
    }
    if (e.repeat) return;
    const mod = e.ctrlKey || e.metaKey;
    const k = e.key.toLowerCase();
    if (isRO() && !(mod && ['=', '+', '-', '0', 'c'].includes(k))) return; // 閲覧専用: 拡大縮小とコピーだけ
    if (mod && k === 'z') { e.preventDefault(); e.shiftKey ? redo() : undo(); }
    else if (mod && k === 'y') { e.preventDefault(); redo(); }
    else if (mod && (k === '=' || k === '+')) { e.preventDefault(); setZoom(S.zoom * 1.25); }
    else if (mod && k === '-') { e.preventDefault(); setZoom(S.zoom / 1.25); }
    else if (mod && k === '0') { e.preventDefault(); setZoom(fitZoom()); }
    else if (mod && k === 'c' && S.sel) { e.preventDefault(); copySelection(); }
    else if (mod && k === 'x' && S.sel) { e.preventDefault(); cutSelection(); }
    else if (mod && k === 'd' && S.sel) { e.preventDefault(); duplicateSelection(); }
    // Ctrl+V は paste イベントで受ける(ほかのアプリでコピーした画像も貼れるように)。
    // paste が届かないブラウザ(文字の入力欄がないと出さないもの)のために、少し待って届かなければ自分で貼る
    else if (mod && k === 'v' && S.clip) { clearTimeout(pasteFallback); pasteFallback = setTimeout(() => { if (S.clip && !S.edit) { fallbackAt = Date.now(); pasteHere(); } }, 80); }
    else if (mod) return;
    else if (k === 'p') setTool('pen');
    else if (k === 'h') setTool('marker');
    else if (k === 'e') setTool('eraser');
    else if (k === 'l') setTool('lasso');
    else if (k === 't') setTool('text');
    else if (k === 'n') setTool('sticky');
    else if ((k === 'delete' || k === 'backspace') && S.sel) deleteSelection();
    else if (k === 'escape') clearSelection();
  });
  bindInput();
  // 右クリック(マウス): コピーしたものがあれば、その場所に「貼り付け」を出す
  $('#scroller').addEventListener('contextmenu', (e) => {
    const pageEl = e.target.closest?.('.page');
    if (!pageEl || e.target.closest('.sel-bar, .paste-chip')) return;
    e.preventDefault();
    const v = S.views.get(pageEl.dataset.id);
    if (!S.clip || !v || !v.ready) return;
    const [x, y] = pagePoint(v, e);
    showPasteChip(v, x, y);
  });
  $('#scroller').addEventListener('scroll', onScroll, { passive: true });
  window.addEventListener('resize', () => {
    if (!S.note) return;
    keepPosition(() => { if (S.fit) S.zoom = fitZoom(); layoutPages(); });
  });
}

async function openNote(id, pageId) {
  if (!S.note || S.note.id !== id) {
    closeEditor();
    const ops = await db.opsForNote(id);
    const note = emptyNote(id);
    for (const op of ops) applyOp(note, op);
    if (!note.titleS || note.deleted || note.purged) { dropTab(id); location.hash = '#/'; return; }
    if (note.locked && !S.unlocked.has(id)) {
      if (!(await unlockNote(note))) { if (!S.note) location.hash = '#/'; return; }
    }
    if (!accountUI.canUse()) return; // 読み込んでいるあいだにログインが切れた(ログインのページを出したまま)
    S.note = note;
    S.undo = [];
    S.redo = [];
    $('#library').hidden = true;
    $('#editor').hidden = false;
    $('#title').textContent = note.title;
    document.title = note.title + ' - かきためノート';
    setSaved(true);
    if (window.innerWidth <= 700) S.sidebar = false; // スマホではノートを開くたびに閉じた状態から
    $('#sidebar').hidden = !S.sidebar;
    $('#sb-scrim').hidden = !S.sidebar;
    $('#editor').classList.toggle('hs', S.hs);
    S.zoom = fitZoom();
    S.fit = true;
    renderPages();
    $('#scroller').scrollTop = 0;
    // タブで戻ってきたときは、最後に見ていたページから
    const tab = touchTab(note);
    if (!pageId && tab.page && S.views.has(tab.page)) showPage(S.views.get(tab.page));
    refreshToolbar();
    onScroll();
  }
  renderTabs();
  placeRuler();
  if (pageId) showPage(S.views.get(pageId));
}

// ---------- タブ(開いたノート) ----------
function touchTab(note) {
  let t = S.tabs.find((x) => x.id === note.id);
  if (!t) {
    t = { id: note.id, title: note.title.slice(0, 200), page: null };
    S.tabs.push(t);
    // 多すぎたら、いま開いたもの以外で古いものから閉じる
    while (S.tabs.length > MAX_TABS) S.tabs.splice(S.tabs.findIndex((x) => x !== t), 1);
  }
  t.title = note.title.slice(0, 200);
  t.opened = Date.now(); // reconcileTabs 用(保存はされるが、読み込みでは捨てる)
  savePrefs();
  return t;
}
// タブを、いまあるノートに合わせる(名前を直し、消えたノートのタブは閉じる)
// readAt: 一覧を読み始めた時刻。そのあとで開いたタブ(読んだ一覧にまだ無い新しいノート)は外さない
function reconcileTabs(lib, readAt = 0) {
  let changed = false;
  S.tabs = S.tabs.filter((t) => {
    const n = lib.get(t.id);
    if (!n && (t.opened || 0) >= readAt) return true;
    if (!n || !n.titleS || n.deleted || n.purged) { changed = true; return false; }
    const title = n.title.slice(0, 200);
    if (t.title !== title) { t.title = title; changed = true; }
    return true;
  });
  if (changed) savePrefs();
}
function dropTab(id) {
  const i = S.tabs.findIndex((x) => x.id === id);
  if (i < 0) return;
  S.tabs.splice(i, 1);
  savePrefs();
  renderTabs();
}
// 今のノートの、見ているページを覚える(タブで戻ったとき用)
function rememberTabPage() {
  const t = S.note && S.tabs.find((x) => x.id === S.note.id);
  const pg = t && currentPage();
  if (pg) { t.page = pg.id; savePrefs(); }
}
function renderTabs() {
  const bar = $('#tabs');
  bar.hidden = S.tabs.length < 2 || !S.note;
  bar.innerHTML = '';
  if (bar.hidden) return;
  for (const t of S.tabs) {
    const on = S.note && t.id === S.note.id;
    const el = document.createElement('div');
    el.className = 'tab' + (on ? ' on' : '');
    el.innerHTML = `<button type="button" class="tab-go"${on ? ' aria-current="page"' : ''}><span class="tab-name"></span></button><button type="button" class="tab-x icon-btn small" title="タブを閉じる">${icon('close', 14)}</button>`;
    el.querySelector('.tab-name').textContent = t.title || '無題';
    el.querySelector('.tab-go').title = t.title;
    el.querySelector('.tab-x').setAttribute('aria-label', `「${t.title}」のタブを閉じる`);
    el.querySelector('.tab-go').onclick = () => { if (!on) location.hash = '#/note/' + t.id; };
    el.querySelector('.tab-x').onclick = () => closeTab(t.id);
    bar.appendChild(el);
  }
  bar.querySelector('.tab.on')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
}
function closeTab(id) {
  const i = S.tabs.findIndex((x) => x.id === id);
  if (i < 0) return;
  const cur = S.note && S.note.id === id;
  S.tabs.splice(i, 1);
  savePrefs();
  if (cur) {
    const next = S.tabs[i] || S.tabs[i - 1];
    location.hash = next ? '#/note/' + next.id : '#/'; // 今のタブを閉じたら、となりのタブへ(無ければ本棚)
  } else renderTabs();
}

function closeEditor() {
  if (S.present) exitPresent(true);
  rememberTabPage();
  if (S.zw) closeZoomWin();
  S.ruler = null; // 定規はノートを閉じたらしまう
  $('#ruler').hidden = true;
  S.revealed.clear();
  if (S.edit) commitText();
  if (S.io) S.io.disconnect();
  for (const v of S.views.values()) releaseView(v);
  S.views.clear();
  S.note = null;
  S.sel = null;
  closePopover();
  const pages = $('#pages');
  if (pages) pages.innerHTML = '';
  $('#pp-list').innerHTML = '';
  S.thumbs = new Map();
  releaseImages();
}

function fitZoom() {
  const sc = $('#scroller');
  const pages = S.note ? pagesOf(S.note) : [];
  const maxW = Math.max(PAGE_A4.w, ...pages.map((p) => p.w));
  // 左右の余白(切り欠きを避ける幅を含む。#pages の padding)を除いた幅に合わせる
  const ps = getComputedStyle($('#pages'));
  const pad = S.hs && !S.present ? 48 : (parseFloat(ps.paddingLeft) || 16) + (parseFloat(ps.paddingRight) || 16); // 横送りの左右の余白は、端のページを真ん中に出すためのもの
  const avail = (sc.clientWidth || window.innerWidth) - pad;
  if (S.present || S.hs) { // 発表モード・横送り: ページ全体が画面に入る大きさ
    const maxH = Math.max(...pages.map((p) => p.h), 1);
    return clampZoom(Math.min(avail / maxW, ((sc.clientHeight || window.innerHeight) - 40) / maxH, 4));
  }
  return clampZoom(Math.min(avail / maxW, 1.5));
}
const clampZoom = (z) => Math.max(0.3, Math.min(4, z));

// ---------- ページの表示 ----------
// 背景の PDF だけキャンバス(画像)で描き、罫線と手書きは SVG(ベクター)で描く。
// SVG はブラウザが拡大率に合わせて描き直すので、どれだけ拡大してもギザギザにならない。
const SVGNS = 'http://www.w3.org/2000/svg';

function renderPages() {
  const wrap = $('#pages');
  if (S.edit) commitText(); // 書いている欄を、確定してから(フォーカスを外してから)消す
  if (S.io) S.io.disconnect();
  for (const v of S.views.values()) releaseView(v);
  S.views.clear();
  S.sel = null;
  wrap.innerHTML = '';
  S.io = new IntersectionObserver(onIntersect, { root: $('#scroller'), rootMargin: '800px 800px' }); // 横送りでも、となりのページを先に描く
  const pages = pagesOf(S.note);
  pages.forEach((pg, i) => {
    const el = document.createElement('div');
    el.className = 'page';
    el.dataset.id = pg.id;
    el.innerHTML = `<canvas class="bg"></canvas>
      <svg class="ink" xmlns="${SVGNS}" viewBox="0 0 ${pg.w} ${pg.h}" preserveAspectRatio="none"><g class="tpl"></g><g class="strokes"></g><g class="live"></g></svg>`;
    wrap.appendChild(el);
    const v = {
      pg, el, bg: el.querySelector('.bg'), tpl: el.querySelector('.tpl'), strokes: el.querySelector('.strokes'),
      live: el.querySelector('.live'), els: new Map(), visible: false, ready: false, holder: {}, bgZoom: 0,
    };
    S.views.set(pg.id, v);
    el.style.background = paperColor(bgOf(pg)); // 描く前から紙の色にしておく
    sizeView(v);
    S.io.observe(el);
  });
  // 最後のページの下に「ページを追加」
  const add = document.createElement('button');
  add.className = 'add-tile';
  add.id = 'add-tile';
  add.innerHTML = `${icon('plus', 22)}<span>ページを追加</span>`;
  add.title = '最後のページと同じ用紙で追加(長押し・右クリックで用紙を選ぶ)';
  longPress(add, () => openAddDialog('last', pagesOf(S.note).at(-1)));
  add.onclick = () => addPage('last', undefined, undefined, pagesOf(S.note).at(-1));
  wrap.appendChild(add);
  sizeAddTile();
  renderSidebar();
  onScroll();
}

function sizeAddTile() {
  const pages = pagesOf(S.note);
  const last = pages[pages.length - 1];
  const t = $('#add-tile');
  if (t && last) t.style.width = last.w * S.zoom + 'px';
}

function sizeView(v) {
  v.el.style.width = v.pg.w * S.zoom + 'px';
  v.el.style.height = v.pg.h * S.zoom + 'px';
}

let bgTimer = 0;
function layoutPages() {
  for (const v of S.views.values()) sizeView(v);
  sizeAddTile();
  // PDF の背景は拡大率が決まってから描き直す(SVG はそのままで滑らか)
  clearTimeout(bgTimer);
  bgTimer = setTimeout(() => { for (const v of S.views.values()) if (v.visible && v.bgZoom !== S.zoom) paintBg(v); }, 250);
  scheduleDetail();
  drawSelection();
  if (S.zw) zwPlace();
  styleTextEditor(); // 書いている途中のテキストボックスも拡大率に合わせる
  refreshToolbar();
}

// 拡大率を変える。focus(#scroller の中の位置。省略すると真ん中)の下にあるページの点を、同じ画面の位置に残す。
// ページのまわりの余白や、幅の狭いページを真ん中に寄せる分は拡大率に比例しないので、スクロールの量を
// 拡大率の比で計算するとずれる(指を離したときに画面が跳ねていた)。ページの位置を測り直して合わせる。
// before: ページの位置を測ったあと、大きさを変える前にすること(指で拡大した途中の見た目を外すなど)
function setZoom(z, focus, before) {
  z = clampZoom(z);
  const sc = $('#scroller'), sr = sc.getBoundingClientRect();
  const fx = focus ? focus.x : sc.clientWidth / 2;
  const fy = focus ? focus.y : sc.clientHeight / 2;
  const X = sr.left + fx, Y = sr.top + fy;
  // 基準にするページ: その点を含むページ、なければいちばん近いページ
  let anchor = null, best = Infinity;
  for (const v of S.views.values()) {
    const r = v.el.getBoundingClientRect();
    const d = Math.hypot(Math.max(r.left - X, 0, X - r.right), Math.max(r.top - Y, 0, Y - r.bottom));
    if (d < best && r.width > 0) { best = d; anchor = { el: v.el, u: (X - r.left) / r.width, w: (Y - r.top) / r.height }; }
  }
  const cx = (sc.scrollLeft + fx) / S.zoom, cy = (sc.scrollTop + fy) / S.zoom;
  before?.();
  S.zoom = z;
  S.fit = Math.abs(z - fitZoom()) < 0.005;
  layoutPages();
  if (anchor) {
    const r = anchor.el.getBoundingClientRect();
    sc.scrollLeft += r.left + anchor.u * r.width - X;
    sc.scrollTop += r.top + anchor.w * r.height - Y;
  } else {
    sc.scrollLeft = cx * z - fx;
    sc.scrollTop = cy * z - fy;
  }
}

// 表示を作り直しても、今見ているページの同じ場所(ページの何割目か)に戻す
function keepPosition(fn) {
  const sc = $('#scroller');
  const pg = currentPage();
  let frac = 0, fx = 0;
  const v = pg && S.views.get(pg.id);
  const hs = S.hs && !S.present;
  if (v) {
    const r = v.el.getBoundingClientRect(), sr = sc.getBoundingClientRect();
    if (hs) { frac = (sr.left - r.left) / r.width; fx = sc.scrollHeight > sc.clientHeight ? sc.scrollTop / (sc.scrollHeight - sc.clientHeight) : 0; }
    else { frac = (sr.top - r.top) / r.height; fx = sc.scrollWidth > sc.clientWidth ? sc.scrollLeft / (sc.scrollWidth - sc.clientWidth) : 0; }
  }
  fn();
  const nv = pg && S.views.get(pg.id);
  if (!nv) return;
  const r = nv.el.getBoundingClientRect(), sr = sc.getBoundingClientRect();
  if (hs) { // 横送り: 横の位置を戻し、縦は割合で戻す
    sc.scrollLeft += r.left - sr.left + frac * r.width;
    sc.scrollTop = fx * Math.max(0, sc.scrollHeight - sc.clientHeight);
    return;
  }
  sc.scrollTop += r.top - sr.top + frac * r.height;
  sc.scrollLeft = fx * Math.max(0, sc.scrollWidth - sc.clientWidth);
}

function onIntersect(entries) {
  for (const en of entries) {
    const v = S.views.get(en.target.dataset.id);
    if (!v) continue;
    if (en.isIntersecting && !v.visible) { v.visible = true; paintView(v); }
    else if (!en.isIntersecting && v.visible) { v.visible = false; releaseView(v); }
  }
}

function releaseView(v) {
  cancelPdfRender(v.holder);
  dropDetail(v);
  v.bg.width = v.bg.height = 0; // メモリを返す
  v.tpl.innerHTML = v.strokes.innerHTML = v.live.innerHTML = '';
  v.els.clear();
  v.ready = false;
  v.bgZoom = 0;
}

function canvasSize(v) {
  const dpr = window.devicePixelRatio || 1;
  let cw = v.pg.w * S.zoom * dpr, ch = v.pg.h * S.zoom * dpr;
  const k = Math.min(1, Math.sqrt(MAX_CANVAS_PX / (cw * ch)));
  return [Math.round(cw * k), Math.round(ch * k)];
}

function paintView(v) {
  v.ready = true;
  paintBg(v);
  paintInk(v);
}

function paintBg(v) {
  const bg = bgOf(v.pg);
  cancelPdfRender(v.holder);
  const holder = v.holder = {};
  // 背景を変えた・回したときは、前の背景の絵を残さない(拡大率だけ変えたときは、描き直すまで残す)
  const bgKey = bg?.type === 'pdf' ? `${bg.hash}|${bg.page}|${bg.rot || 0}` : '';
  const sameBg = v.bgKey === bgKey;
  v.bgKey = bgKey;
  if (!sameBg) dropDetail(v);
  v.bgZoom = S.zoom;
  if (bg && bg.type === 'pdf') {
    v.el.style.background = '';
    v.tpl.innerHTML = '';
    const c = v.bg;
    const [w, h] = canvasSize(v);
    // 拡大率を変えて描き直すときは、描き終わるまで前の絵を(引き伸ばして)出しておき、白く光らないようにする。
    // 初めて描くときだけ、先に白い紙を出す
    const first = !c.width || !sameBg;
    if (first) {
      [c.width, c.height] = [w, h];
      const ctx = c.getContext('2d');
      ctx.fillStyle = '#fff';
      ctx.fillRect(0, 0, w, h);
    }
    const off = first ? c : document.createElement('canvas');
    if (!first) [off.width, off.height] = [w, h];
    renderPdfPage(off, bg.hash, bg.page, holder, bg.rot || 0).then((done) => {
      if (!done || !v.ready || v.holder !== holder) { if (off !== c) off.width = off.height = 0; return; }
      if (off !== c) {
        [c.width, c.height] = [w, h];
        c.getContext('2d').drawImage(off, 0, 0);
        off.width = off.height = 0; // メモリを返す
      }
      if (S.zw && S.zw.pageId === v.pg.id) zwPaintBg();
      scheduleDetail();
    }).catch((e) => {
      if (off !== c) off.width = off.height = 0;
      if (v.holder !== holder || !v.ready) return;
      if (off !== c) [c.width, c.height] = [w, h];
      const ctx = c.getContext('2d');
      ctx.fillStyle = '#999';
      ctx.font = `${14 * c.width / v.pg.w}px sans-serif`;
      ctx.fillText(e.message, 20, 40);
    });
  } else {
    v.bg.width = v.bg.height = 0;
    v.el.style.background = paperColor(bg);
    v.tpl.innerHTML = templateSvg(bg, v.pg.w, v.pg.h);
    if (S.zw && S.zw.pageId === v.pg.id) zwPaintBg();
  }
}

// ---------- 拡大したときの PDF の細かい描き直し ----------
// 背景の PDF は、ページ全体を1枚のキャンバスに描いている。iPad の上限があるので大きさに天井があり、
// 大きく拡大すると文字がぼやける。そのときは、見えている所(と少しの余白)だけを画面の細かさで描いた
// キャンバスを上に重ねる。位置と大きさはページに対する割合で置くので、拡大や移動の途中でもずれない
// (描き直すまでは少しぼやけるだけ)。スクロールや拡大が止まってから描き直す
const DETAIL_MAX_PX = 8_000_000; // 重ねるキャンバスの上限(画面1枚分より大きい)
let detailTimer = 0;
function scheduleDetail() {
  clearTimeout(detailTimer);
  detailTimer = setTimeout(paintDetails, 180);
}
function dropDetail(v) {
  cancelPdfRender(v.dholder); // 描いている途中のものも取りやめる
  v.dholder = null;
  if (!v.detail) return;
  v.detail.c.width = v.detail.c.height = 0;
  v.detail.c.remove();
  v.detail = null;
}
function paintDetails() {
  if (!S.note) return;
  if (pinch) return scheduleDetail(); // 指で拡大している途中は待つ
  const sc = $('#scroller'), sr = sc.getBoundingClientRect();
  const dpr = window.devicePixelRatio || 1;
  for (const v of S.views.values()) {
    const bg = bgOf(v.pg);
    // 全体のキャンバスでほぼ足りているとき(上限で少し粗くなるだけ、8割以上の細かさ)は重ねない。
    // 大きい iPad で幅に合わせたときのように、ほとんど変わらないのに描き直しが増えるのを避ける
    if (!v.ready || !v.visible || bg?.type !== 'pdf' || canvasSize(v)[0] >= v.pg.w * S.zoom * dpr * 0.8) { dropDetail(v); continue; }
    const r = v.el.getBoundingClientRect();
    const m = 0.15 * Math.max(sr.width, sr.height); // 少し動かしてもすぐぼやけないよう、まわりも描く
    const x0 = Math.max(0, sr.left - r.left - m), x1 = Math.min(r.width, sr.right - r.left + m);
    const y0 = Math.max(0, sr.top - r.top - m), y1 = Math.min(r.height, sr.bottom - r.top + m);
    if (x1 - x0 < 1 || y1 - y0 < 1) { dropDetail(v); continue; }
    const part = { x0: x0 / r.width, y0: y0 / r.height, x1: x1 / r.width, y1: y1 / r.height };
    const key = `${S.zoom}|${bg.hash}|${bg.page}|${bg.rot || 0}`;
    // 今の絵が同じ拡大率で、見えている所を覆っていれば描き直さない
    const d = v.detail;
    const view = { x0: Math.max(0, sr.left - r.left) / r.width, y0: Math.max(0, sr.top - r.top) / r.height, x1: Math.min(r.width, sr.right - r.left) / r.width, y1: Math.min(r.height, sr.bottom - r.top) / r.height };
    if (d && d.key === key && d.part.x0 <= view.x0 + 1e-6 && d.part.y0 <= view.y0 + 1e-6 && d.part.x1 >= view.x1 - 1e-6 && d.part.y1 >= view.y1 - 1e-6) continue;
    let w = (x1 - x0) * dpr, h = (y1 - y0) * dpr;
    const k = Math.min(1, Math.sqrt(DETAIL_MAX_PX / (w * h)));
    w = Math.max(1, Math.round(w * k)); h = Math.max(1, Math.round(h * k));
    const c = document.createElement('canvas');
    c.className = 'detail';
    c.width = w; c.height = h;
    Object.assign(c.style, { left: part.x0 * 100 + '%', top: part.y0 * 100 + '%', width: (part.x1 - part.x0) * 100 + '%', height: (part.y1 - part.y0) * 100 + '%' });
    cancelPdfRender(v.dholder);
    const holder = v.dholder = {};
    renderPdfPage(c, bg.hash, bg.page, holder, bg.rot || 0, part).then((done) => {
      const nb = bgOf(v.pg); // 描いている間に背景を変えていたら使わない
      if (!done || v.dholder !== holder || !v.ready || nb?.type !== 'pdf' || `${S.zoom}|${nb.hash}|${nb.page}|${nb.rot || 0}` !== key) { c.width = c.height = 0; return; }
      // 描き終えてから差し替える(描いている途中の白い絵を見せない)
      const old = v.detail;
      v.bg.after(c);
      v.detail = { c, key, part };
      if (old) { old.c.width = old.c.height = 0; old.c.remove(); }
    }).catch(() => { c.width = c.height = 0; });
  }
}

function templateSvg(bg, w, h, minW = 0) {
  const prim = templatePrims(bg, w, h);
  const groups = new Map();
  for (const [x0, y0, x1, y1, t, c] of prim.lines) {
    const k = `${t}|${c}`;
    groups.set(k, (groups.get(k) || '') + `M${x0.toFixed(2)} ${y0.toFixed(2)}L${x1.toFixed(2)} ${y1.toFixed(2)}`);
  }
  let out = '';
  for (const [k, d] of groups) {
    const [t, c] = k.split('|');
    out += `<path d="${d}" stroke="${c}" stroke-width="${Math.max(+t, minW)}" fill="none"/>`;
  }
  if (prim.dots.length) {
    const [, , r, c] = prim.dots[0];
    out += `<path d="${prim.dots.map(([x, y]) => `M${x.toFixed(2)} ${y.toFixed(2)}h0`).join('')}" stroke="${c}" stroke-width="${Math.max(r * 2, minW * 1.6)}" stroke-linecap="round" fill="none"/>`;
  }
  return out;
}

// サムネイル用(キャンバス)
function paintTemplate(ctx, bg, w, h, minW = 0) {
  const prim = templatePrims(bg, w, h);
  for (const [x0, y0, x1, y1, t, c] of prim.lines) {
    ctx.strokeStyle = c;
    ctx.lineWidth = Math.max(t, minW);
    ctx.beginPath();
    ctx.moveTo(x0, y0);
    ctx.lineTo(x1, y1);
    ctx.stroke();
  }
  for (const [x, y, r, c] of prim.dots) {
    ctx.fillStyle = c;
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.fill();
  }
}

function scaledCtx(canvas, pg) {
  const ctx = canvas.getContext('2d');
  const s = canvas.width / pg.w;
  ctx.setTransform(s, 0, 0, s, 0, 0);
  return ctx;
}

// 描く順番(部品は手書きの下。最前面・最背面にしたものはその位置)
function layered(list) { return paintOrder(list); }
function inkSvg(e) {
  const d = styleOf(e);
  if (isItem(d)) return itemSvg(e.id, d, e.off);
  const svg = strokeSvg(e.id, d, geoOf(e), e.off);
  // めくったテープは薄くして、下の文字を見せる
  return d.tool === 'tape' && S.revealed.has(e.id) ? svg.replace('class="tape"', 'class="tape revealed"') : svg;
}
// 画像を読み終えたら、その画像のあるページとサムネイルを描き直す
let laterHashes = null;
function onImageLoaded(hashes) {
  if (!S.note) return;
  const pages = new Set();
  for (const e of S.note.strokes.values()) if (e.alive && e.data && hashes.has(e.data.hash)) pages.add(e.data.pageId);
  for (const id of pages) {
    const v = S.views.get(id);
    // 書いている・消している・動かしている最中のページは、終わってから描き直す
    if (v && v.ready && ((active && active.v === v) || (penPending && penPending.a.v === v))) {
      // 書き終わってから1回だけ描き直す(先送りした画像はまとめておく)
      if (!laterHashes) {
        laterHashes = new Set();
        setTimeout(() => { const hs = laterHashes; laterHashes = null; onImageLoaded(hs); }, 400);
      }
      for (const h of hashes) laterHashes.add(h);
      continue;
    }
    if (v && v.ready) paintInk(v);
    const row = S.thumbs?.get(id), pg = S.note.pages.get(id);
    if (row && pg && row.dataset.drawn) drawThumb(row.querySelector('canvas'), pg);
  }
}

// 線の形は一度作ったら覚えておく(線の中身は変わらないので)
function geoOf(e) {
  if (!e.geo) e.geo = geometry(e.data);
  return e.geo;
}

// hidden: 消しゴムで消している最中の線 / moving: { ids:Set, dx, dy } 投げ縄で動かしている最中の線
function paintInk(v, hidden, moving) {
  if (S.zw && S.zw.pageId === v.pg.id) zwPaint(true);
  if (!v.ready) return;
  if ((hidden || moving) && v.els.size) {
    // 描き直さず、該当する線だけ隠す・ずらす
    if (hidden) for (const id of hidden) { const el = v.els.get(id); if (el) el.style.display = 'none'; }
    if (moving) {
      for (const id of moving.ids) {
        const el = v.els.get(id), st = S.note.strokes.get(id);
        if (el && st) el.setAttribute('transform', `translate(${st.off[0] + moving.dx} ${st.off[1] + moving.dy})`);
      }
    }
    return;
  }
  v.strokes.innerHTML = layered(strokesOf(S.note, v.pg.id)).map(inkSvg).join('');
  v.els.clear();
  for (const el of v.strokes.children) v.els.set(el.dataset.id, el);
}

// 確定した線を1本だけ足す
function appendStroke(v, id) {
  const e = S.note.strokes.get(id);
  if (!v.ready || !e) return;
  v.strokes.insertAdjacentHTML('beforeend', inkSvg(e));
  v.els.set(id, v.strokes.lastElementChild);
}

// 書いている最中の線(毎フレーム描き直す)
// ---------- レーザーポインター(保存しない。離すと少しして消える) ----------
function laserPaint(a) {
  if (!a.pts.length) return;
  const d = a.pts.map(([x, y], i) => `${i ? 'L' : 'M'}${x.toFixed(1)} ${y.toFixed(1)}`).join('') + (a.pts.length === 1 ? 'h0.01' : '');
  const w = 3 / S.zoom;
  paintLive(a.v, `<g class="laser"${a.fading ? ' style="opacity:0;transition:opacity .6s"' : ''}><path d="${d}" stroke="#ff3b30" stroke-opacity=".35" stroke-width="${w * 4}" fill="none" stroke-linecap="round" stroke-linejoin="round"/><path d="${d}" stroke="#ff3b30" stroke-width="${w}" fill="none" stroke-linecap="round" stroke-linejoin="round"/></g>`);
}
function laserFade(a) {
  const g = a.v.live.querySelector('.laser');
  if (!g) return;
  setTimeout(() => {
    if (active && active.kind === 'laser' && active.v === a.v) return; // もう次をなぞっている
    g.style.transition = 'opacity .6s';
    g.style.opacity = '0';
    setTimeout(() => { if (g.isConnected && !(active && active.v === a.v)) paintLive(a.v, ''); }, 650);
  }, 700);
}

// ---------- 閲覧専用(書けないようにして、読むことに集中する。ノートごと・端末ごと) ----------
function isRO() { return !!(S.note && S.ro.has(S.note.id)); }
async function setRO(on) {
  if (!S.note) return;
  if (on) {
    if (S.edit) await commitText();
    flushPen();
    clearSelection();
    closePopover();
    if (S.zw) closeZoomWin();
    S.ro.add(S.note.id);
  } else S.ro.delete(S.note.id);
  savePrefs();
  refreshToolbar();
  toast(on ? '閲覧専用にしました。書くには、その他のメニューの「閲覧専用」を外してください' : '書けるようにしました');
}

// ---------- ノートのロック(この端末のパスコードで開く。中身を暗号にするものではない) ----------
async function passHash(code, salt) {
  const buf = new TextEncoder().encode(salt + ':' + code);
  return [...new Uint8Array(await crypto.subtle.digest('SHA-256', buf))].map((b) => b.toString(16).padStart(2, '0')).join('');
}
const codeOk = (c) => /^\d{4,12}$/.test(c || '');
// パスコードを決める(2 回入れてもらう)。決めたら true
async function setPasscode() {
  const a = await askName('ロック用のパスコードを決める(数字 4〜12 桁)', '', { secret: true });
  if (a == null) return false;
  if (!codeOk(a)) { toast('数字 4〜12 桁で入れてください'); return false; }
  const b = await askName('もう一度入れてください', '', { secret: true });
  if (b !== a) { if (b != null) toast('1 回目と 2 回目の入力が違います'); return false; }
  const salt = [...crypto.getRandomValues(new Uint8Array(12))].map((x) => x.toString(16).padStart(2, '0')).join('');
  S.lockHash = { salt, hash: await passHash(a, salt) };
  savePrefs();
  toast('パスコードを決めました。この端末だけで使います');
  return true;
}
// 間違いが続いたら、次に入れられるまで待ってもらう(3 回目から 2・4・8… 秒、最大 60 秒)
const LOCKTRY = { fails: 0, until: 0 };
async function checkPasscode(heading) {
  const wait = LOCKTRY.until - Date.now();
  if (wait > 0) { toast(`あと ${Math.ceil(wait / 1000)} 秒待ってから入れてください`); return false; }
  const c = await askName(heading, '', { secret: true });
  if (c == null) return false;
  if (S.lockHash && (await passHash(c, S.lockHash.salt)) === S.lockHash.hash) { LOCKTRY.fails = 0; return true; }
  LOCKTRY.fails++;
  if (LOCKTRY.fails >= 3) LOCKTRY.until = Date.now() + Math.min(60000, 1000 * 2 ** (LOCKTRY.fails - 2));
  toast('パスコードが違います');
  return false;
}
async function setNoteLock(n, lock) {
  if (lock && !S.lockHash && !(await setPasscode())) return;
  if (!lock && !(await checkPasscode(`「${n.title}」のロックを外す: パスコード`))) return;
  await db.putOps([S.rec.make(n.id, 'note.lock', { lock })], S.rec.clock);
  dav.schedule();
  showLibrary();
  toast(lock ? `「${n.title}」をロックしました` : `「${n.title}」のロックを外しました`);
}
// ロック中のノートを開く。この端末にパスコードが無いとき(ほかの端末でロックした)は、まず決めてもらう
async function unlockNote(note) {
  if (!S.lockHash) {
    toast('このノートはロックされています。この端末で使うパスコードを決めてください', 6000);
    if (!(await setPasscode())) return false;
    S.unlocked.add(note.id);
    return true;
  }
  if (!(await checkPasscode(`「${note.title}」はロックされています: パスコード`))) return false;
  S.unlocked.add(note.id);
  return true;
}

// ---------- 発表モード(画面いっぱいに 1 ページずつ。レーザーで指し示す) ----------
function enterPresent() {
  if (S.present || !S.note) return;
  const pg = currentPage();
  if (S.zw) closeZoomWin();
  // 戻すときのために、見ていた位置(ページと、その中の割合)と定規も覚える
  const sc = $('#scroller'), v0 = pg && S.views.get(pg.id);
  const frac = v0 ? (sc.getBoundingClientRect().top - v0.el.getBoundingClientRect().top) / Math.max(1, v0.el.offsetHeight) : 0;
  S.present = { tool: S.tool, sidebar: S.sidebar, zoom: S.zoom, fit: S.fit, pg: pg && pg.id, frac, ruler: S.ruler };
  if (S.ruler) { S.ruler = null; placeRuler(); } // 発表のじゃまになるので、定規はしまっておく
  if (S.sidebar) { S.sidebar = false; $('#sidebar').hidden = true; $('#sb-scrim').hidden = true; }
  $('#editor').classList.add('present');
  $('#present-bar').hidden = false;
  // 画面いっぱい(できる端末だけ。できなくても、画面の中で発表モードにする)
  document.documentElement.requestFullscreen?.().catch(() => {});
  if (S.tool !== 'laser') setTool('laser');
  S.fit = true;
  requestAnimationFrame(() => {
    if (!S.present) return; // すぐに終えた
    S.zoom = fitZoom();
    layoutPages();
    if (pg) presentShow(pg);
  });
}
function exitPresent(quiet) {
  if (!S.present) return;
  const p = S.present, pg = currentPage();
  S.present = null;
  $('#editor').classList.remove('present');
  $('#present-bar').hidden = true;
  if (document.fullscreenElement) document.exitFullscreen?.().catch(() => {});
  S.fit = p.fit;
  if (quiet) { S.tool = p.tool; return; } // ノートを閉じるとき: 道具と表示の決め方だけ戻す
  if (p.tool !== S.tool) setTool(p.tool);
  S.zoom = p.fit ? fitZoom() : p.zoom;
  if (p.sidebar) toggleSidebar(true);
  layoutPages();
  // 発表の前に見ていた所へ戻す(発表中にページを送っていたら、そのページの先頭へ)
  const back = pg && pg.id !== p.pg ? { id: pg.id, frac: 0 } : { id: p.pg, frac: p.frac };
  const v = back.id && S.views.get(back.id);
  if (v) { const sc = $('#scroller'); sc.scrollTop += v.el.getBoundingClientRect().top - sc.getBoundingClientRect().top + back.frac * v.el.offsetHeight; }
  if (p.ruler) { S.ruler = p.ruler; placeRuler(); }
}
// ページを画面の真ん中に出す
function presentShow(pg) {
  const v = S.views.get(pg.id), sc = $('#scroller');
  if (!v) return;
  const r = v.el.getBoundingClientRect(), s = sc.getBoundingClientRect();
  sc.scrollTop += r.top - s.top - (s.height - r.height) / 2;
  sc.scrollLeft += r.left - s.left - (s.width - r.width) / 2;
  const pages = pagesOf(S.note);
  $('#present-bar .pr-no').textContent = `${pages.indexOf(pg) + 1} / ${pages.length}`;
}
function presentGo(d) {
  const pages = pagesOf(S.note), cur = currentPage();
  const next = pages[Math.max(0, Math.min(pages.length - 1, pages.indexOf(cur) + d))];
  if (next) presentShow(next);
}
function bindPresent() {
  const bar = $('#present-bar');
  bar.querySelector('.pr-prev').onclick = () => presentGo(-1);
  bar.querySelector('.pr-next').onclick = () => presentGo(1);
  bar.querySelector('.pr-laser').onclick = () => setTool('laser');
  bar.querySelector('.pr-pen').onclick = () => setTool('pen');
  bar.querySelector('.pr-x').onclick = () => exitPresent();
  // 画面いっぱいを Esc などで抜けたら、発表モードも終える
  document.addEventListener('fullscreenchange', () => { if (!document.fullscreenElement && S.present) exitPresent(); });
  // スクロールしたら、ページ番号を合わせる
  $('#scroller').addEventListener('scroll', () => {
    if (!S.present) return;
    const pages = pagesOf(S.note), pg = currentPage();
    if (pg) bar.querySelector('.pr-no').textContent = `${pages.indexOf(pg) + 1} / ${pages.length}`;
    bar.querySelector('.pr-laser').classList.toggle('on', S.tool === 'laser');
    bar.querySelector('.pr-pen').classList.toggle('on', S.tool === 'pen');
  }, { passive: true });
}

// ---------- 拡大ウインドウ(下の大きな枠に書くと、ページの小さな枠に入る) ----------
const ZW = { k: 0, frame: 0, maxX: 0 };
function zwHeight() { // 枠の高さ(ページの座標)= 幅 × 書く場所の縦横比
  const pad = $('#zoom-win .zw-pad');
  return S.zw.w * (pad.clientHeight / Math.max(1, pad.clientWidth));
}
function toggleZoomWin(on = !S.zw) {
  if (!on) return closeZoomWin();
  const pg = currentPage();
  if (!pg) return;
  $('#zoom-win').hidden = false;
  // 最初の枠: 見ている所のあたりの左端から、ページ幅の 4 割
  const v = S.views.get(pg.id), sc = $('#scroller').getBoundingClientRect(), r = v.el.getBoundingClientRect();
  const w = pg.w * 0.4;
  S.zw = { pageId: pg.id, x: 24, y: 0, w };
  const visTop = Math.max(0, (sc.top - r.top) / S.zoom);
  S.zw.y = Math.min(Math.max(visTop + 40, 22 * (72 / 25.4) - 20), pg.h - zwHeight() - 8);
  keepPosition(() => { if (S.fit) S.zoom = fitZoom(); layoutPages(); });
  zwPlace(true);
}
function closeZoomWin() {
  S.zw = null;
  $('#zoom-win').hidden = true;
  document.querySelector('.zw-target')?.remove();
  if (S.note) keepPosition(() => layoutPages());
}
// 枠を動かして、ページの中に収め、ページの上の印と拡大ウインドウを描き直す。show: 枠が見えるようにスクロール
function zwPlace(show) {
  if (!S.zw || !S.note) return;
  const v = S.views.get(S.zw.pageId);
  if (!v) return closeZoomWin();
  const h = zwHeight();
  S.zw.w = Math.min(S.zw.w, v.pg.w);
  S.zw.x = Math.min(Math.max(0, S.zw.x), v.pg.w - S.zw.w);
  S.zw.y = Math.min(Math.max(0, S.zw.y), Math.max(0, v.pg.h - h));
  let t = v.el.querySelector('.zw-target');
  if (!t) {
    document.querySelector('.zw-target')?.remove();
    t = document.createElement('div');
    t.className = 'zw-target';
    v.el.appendChild(t);
  }
  Object.assign(t.style, { left: S.zw.x * S.zoom + 'px', top: S.zw.y * S.zoom + 'px', width: S.zw.w * S.zoom + 'px', height: h * S.zoom + 'px' });
  if (show) t.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  zwPaintBg();
  zwPaint(true);
}
// 拡大ウインドウの背景(PDF はページの背景のキャンバスから切り出す。罫線は SVG を写す)
function zwPaintBg() {
  const v = S.views.get(S.zw.pageId), pad = $('#zoom-win .zw-pad'), c = pad.querySelector('.zw-bg');
  const h = zwHeight();
  pad.querySelector('.zw-svg').setAttribute('viewBox', `${S.zw.x} ${S.zw.y} ${S.zw.w} ${h}`);
  pad.style.background = v.el.style.background || '#fff';
  pad.querySelector('.zw-tpl').innerHTML = v.tpl.innerHTML;
  c.width = pad.clientWidth * devicePixelRatio;
  c.height = pad.clientHeight * devicePixelRatio;
  const ctx = c.getContext('2d');
  ctx.clearRect(0, 0, c.width, c.height);
  if (v.bg.width) {
    const k = v.bg.width / v.pg.w;
    ctx.drawImage(v.bg, S.zw.x * k, S.zw.y * k, S.zw.w * k, h * k, 0, 0, c.width, c.height);
  }
}
// inkChanged: 線の層が変わった(書き終えた・消したなど)。書いている途中は live の層だけ写す(線の多いページでも軽く)
function zwPaint(inkChanged) {
  if (!S.zw) return;
  if (inkChanged) ZW.inkDirty = true;
  if (ZW.frame) return;
  ZW.frame = requestAnimationFrame(() => {
    ZW.frame = 0;
    const v = S.zw && S.views.get(S.zw.pageId);
    if (!v) return;
    if (ZW.inkDirty || ZW.inkPage !== v.pg.id) { $('#zoom-win .zw-ink').innerHTML = v.strokes.innerHTML; ZW.inkDirty = false; ZW.inkPage = v.pg.id; }
    $('#zoom-win .zw-live').innerHTML = v.live.innerHTML;
  });
}
// 書く場所の上の点 → そのページの、画面上の位置(ふつうに書いたときと同じ処理に渡す)
function zwEvent(e, v) {
  const pad = $('#zoom-win .zw-pad').getBoundingClientRect(), r = v.el.getBoundingClientRect();
  const h = zwHeight();
  const map = (ev) => {
    const px = S.zw.x + ((ev.clientX - pad.left) / pad.width) * S.zw.w;
    const py = S.zw.y + ((ev.clientY - pad.top) / pad.height) * h;
    return {
      zw: true, type: ev.type, pointerId: ev.pointerId, pointerType: ev.pointerType, pressure: ev.pressure, button: ev.button, buttons: ev.buttons,
      timeStamp: ev.timeStamp, tiltX: ev.tiltX, tiltY: ev.tiltY, shiftKey: ev.shiftKey,
      clientX: r.left + px * S.zoom, clientY: r.top + py * S.zoom, target: v.el,
      // 本当に触れている画面上の位置と、拡大ウインドウでの見え方の倍率(消しゴムの丸い印に使う)
      rawX: ev.clientX, rawY: ev.clientY, zwScale: pad.width / S.zw.w / S.zoom,
      preventDefault() {}, stopPropagation() {},
    };
  };
  const out = map(e);
  const co = e.getCoalescedEvents ? e.getCoalescedEvents() : [];
  out.getCoalescedEvents = () => (co.length ? co.map(map) : [out]);
  return out;
}
function bindZoomWin() {
  const box = $('#zoom-win'), pad = box.querySelector('.zw-pad');
  const step = (dx, dy) => () => { const h = zwHeight(); S.zw.x += dx * S.zw.w * 0.6; S.zw.y += dy * h * 0.8; zwPlace(true); };
  box.querySelector('.zw-left').onclick = step(-1, 0);
  box.querySelector('.zw-right').onclick = step(1, 0);
  box.querySelector('.zw-up').onclick = step(0, -1);
  box.querySelector('.zw-down').onclick = step(0, 1);
  box.querySelector('.zw-nl').onclick = () => zwNewLine();
  box.querySelector('.zw-x').onclick = () => closeZoomWin();
  let cur = null;
  pad.addEventListener('pointerdown', (e) => {
    if (!S.zw || cur) return;
    if (e.pointerType === 'touch' && !fingerDraws()) return; // 指で書かない設定のときは、指では書かない
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    const v = S.views.get(S.zw.pageId);
    if (!v) return;
    if (!v.ready) { zwPlace(true); return; } // 枠のページが画面の外で描かれていない: まず見せる
    if (!['pen', 'marker', 'eraser', 'laser'].includes(S.tool)) setTool('pen'); // 拡大ウインドウでは書く道具だけ
    e.preventDefault();
    try { pad.setPointerCapture(e.pointerId); } catch {}
    if (e.pointerType === 'pen') lastPenTime = Date.now(); // 直後の手のひらを無視するため
    cur = { id: e.pointerId, v };
    ZW.maxX = 0;
    onDown(zwEvent(e, v));
    if (active && active.id === e.pointerId) {
      active.zw = true;
      // ならす強さは、拡大して見せている倍率で決める(本体で書いたときと同じ効き方に)
      if (active.d) active.d.sm = smoothStrength(pad.clientWidth / S.zw.w, e.pointerType === 'pen' && penFracSeen);
    }
  });
  pad.addEventListener('pointermove', (e) => {
    if (!cur || e.pointerId !== cur.id) return;
    if (e.pointerType === 'pen') lastPenTime = Date.now();
    const r = pad.getBoundingClientRect();
    ZW.maxX = Math.max(ZW.maxX, (e.clientX - r.left) / r.width);
    onMove(zwEvent(e, cur.v));
  });
  const up = async (e) => {
    if (!cur || e.pointerId !== cur.id) return;
    const v = cur.v;
    cur = null;
    await onUp(zwEvent(e, v));
    zwPaint(true);
    // 右の端(印のある所)まで書いたら、枠を右へ送る。ページの右端なら改行
    if (S.zw && S.tool !== 'eraser' && ZW.maxX > 0.78) {
      if (S.zw.x + S.zw.w >= v.pg.w - 1) zwNewLine();
      else { S.zw.x += S.zw.w * 0.55; zwPlace(true); }
    }
  };
  pad.addEventListener('pointerup', up);
  pad.addEventListener('pointercancel', up);
  window.addEventListener('pointerup', (e) => { if (cur && e.pointerId === cur.id) up(e); }, true); // 念のため(つかみが外れたとき)
  window.addEventListener('resize', () => { if (S.zw) zwPlace(); });
}
// 改行: 左端に戻して、1 行(枠の高さの 8 割)下へ。ページの下まで来たら次のページへ
function zwNewLine() {
  const v = S.views.get(S.zw.pageId), h = zwHeight();
  S.zw.x = 24;
  S.zw.y += h * 0.8;
  if (S.zw.y + h > v.pg.h) {
    const pages = pagesOf(S.note), next = pages[pages.indexOf(v.pg) + 1];
    if (next) { S.zw.pageId = next.id; S.zw.y = 22 * (72 / 25.4) - 20; }
    else S.zw.y = v.pg.h - h;
  }
  zwPlace(true);
}

// ---------- タイマー(どの画面でも前に出る小さな窓。ドラッグで動かす) ----------
const TM = { mode: 'down', total: 5 * 60 * 1000, left: 5 * 60 * 1000, up: 0, running: false, endAt: 0, startAt: 0, tick: 0, end: 0, ac: null };
function toggleTimer(on = $('#timer').hidden) {
  $('#timer').hidden = !on;
  if (on) { showTimer(); clampTimer(); $('#timer .tm-start').focus(); }
}
// 動かした位置を画面の中に収める(画面の向き・大きさが変わったとき)
function clampTimer() {
  const el = $('#timer');
  if (el.hidden || !el.style.left) return;
  el.style.left = Math.min(Math.max(4, parseFloat(el.style.left)), innerWidth - el.offsetWidth - 4) + 'px';
  el.style.top = Math.min(Math.max(4, parseFloat(el.style.top)), innerHeight - el.offsetHeight - 4) + 'px';
}
const fmtMs = (ms) => {
  const t = Math.max(0, Math.ceil(ms / 1000)), h = Math.floor(t / 3600), m = Math.floor((t % 3600) / 60), s = t % 60;
  return (h ? h + ':' + String(m).padStart(2, '0') : String(m).padStart(2, '0')) + ':' + String(s).padStart(2, '0');
};
function timerNow() {
  if (TM.mode === 'down') return TM.running ? TM.endAt - Date.now() : TM.left;
  return TM.running ? TM.up + Date.now() - TM.startAt : TM.up;
}
function showTimer() {
  const el = $('#timer');
  el.querySelector('.tm-time').textContent = fmtMs(timerNow());
  el.querySelector('.tm-start').textContent = TM.running ? '一時停止' : timerNow() > 0 && timerNow() !== (TM.mode === 'down' ? TM.total : 0) ? '再開' : '開始';
  el.querySelector('.tm-presets').hidden = TM.mode !== 'down';
  el.classList.toggle('running', TM.running);
  el.classList.toggle('done', TM.mode === 'down' && !TM.running && TM.left <= 0);
}
// 時間になったときの知らせ(音は「開始」を押したときに用意した AudioContext で鳴らす。鳴らせなくても画面と振動で分かる)
function timerFinish() {
  if (!TM.running || TM.mode !== 'down') return;
  TM.running = false;
  TM.left = 0;
  clearTimeout(TM.tick);
  showTimer();
  navigator.vibrate?.([200, 100, 200]);
  const ac = TM.ac;
  const beep = () => {
    try {
      for (let i = 0; i < 3; i++) {
        const o = ac.createOscillator(), g = ac.createGain(), t = ac.currentTime + i * 0.35;
        o.frequency.value = 880;
        g.gain.setValueAtTime(0.0001, t);
        g.gain.exponentialRampToValueAtTime(0.25, t + 0.02);
        g.gain.exponentialRampToValueAtTime(0.0001, t + 0.25);
        o.connect(g).connect(ac.destination);
        o.start(t);
        o.stop(t + 0.3);
      }
    } catch {}
  };
  if (ac) Promise.resolve(ac.resume?.()).then(beep, beep); // 止まっていたら動かしてから鳴らす
  $('#timer').hidden = false;
  clampTimer();
  toast('時間になりました', 6000);
}
// 表示の更新(200ms ごと)。終わりの知らせは別に予約する(タブが裏にあっても、なるべく時間どおりに)
function timerLoop() {
  clearTimeout(TM.tick);
  clearTimeout(TM.end);
  if (!TM.running) return;
  if (TM.mode === 'down') {
    const left = TM.endAt - Date.now();
    if (left <= 0) return timerFinish();
    TM.end = setTimeout(timerFinish, left);
  }
  showTimer();
  TM.tick = setTimeout(timerLoop, 200);
}
function timerStop() {
  if (!TM.running) return;
  if (TM.mode === 'down') TM.left = TM.endAt - Date.now(); else TM.up += Date.now() - TM.startAt;
  TM.running = false;
  clearTimeout(TM.tick);
  clearTimeout(TM.end);
}
function setTimerMinutes(min) {
  timerStop();
  TM.mode = 'down';
  TM.total = TM.left = Math.round(min * 60 * 1000);
  showTimer();
}
function bindTimer() {
  const el = $('#timer');
  el.querySelector('.tm-x').onclick = () => toggleTimer(false);
  for (const r of el.querySelectorAll('input[name=tm-mode]')) r.onchange = () => {
    timerStop(); // 動いている途中で切り替えたら止める
    TM.mode = r.value;
    showTimer();
  };
  for (const b of el.querySelectorAll('.tm-presets [data-min]')) b.onclick = async () => {
    let min = +b.dataset.min;
    if (b.dataset.min === 'custom') {
      const v = await askName('タイマーの時間(分)', String(Math.round(TM.total / 60000)));
      min = parseFloat((v || '').replace(/[^\d.]/g, ''));
      if (!(min >= 1) || min > 24 * 60) return v && toast('1分から1440分までの数字で入れてください');
    }
    setTimerMinutes(min);
  };
  el.querySelector('.tm-start').onclick = () => {
    // 音を鳴らす準備は、押したとき(操作のあと)にしておく(iPad などは操作の無い所では音を出せない)
    if (!TM.ac) { try { TM.ac = new (window.AudioContext || window.webkitAudioContext)(); } catch {} }
    TM.ac?.resume?.();
    if (TM.running) timerStop();
    else {
      if (TM.mode === 'down') { if (TM.left <= 0) TM.left = TM.total; TM.endAt = Date.now() + TM.left; } else TM.startAt = Date.now();
      TM.running = true;
    }
    showTimer();
    timerLoop();
  };
  el.querySelector('.tm-reset').onclick = () => {
    timerStop();
    if (TM.mode === 'down') TM.left = TM.total; else TM.up = 0;
    showTimer();
  };
  // 上の帯をつかんで動かす(画面の外へは出さない)
  let drag = null;
  const head = el.querySelector('.tm-head');
  head.addEventListener('pointerdown', (e) => {
    if (e.target.closest('button')) return;
    const r = el.getBoundingClientRect();
    drag = { id: e.pointerId, dx: e.clientX - r.left, dy: e.clientY - r.top };
    try { head.setPointerCapture(e.pointerId); } catch {}
    e.preventDefault();
  });
  head.addEventListener('pointermove', (e) => {
    if (!drag || e.pointerId !== drag.id) return;
    const w = el.offsetWidth, h = el.offsetHeight;
    el.style.left = Math.min(Math.max(4, e.clientX - drag.dx), innerWidth - w - 4) + 'px';
    el.style.top = Math.min(Math.max(4, e.clientY - drag.dy), innerHeight - h - 4) + 'px';
    el.style.right = 'auto';
  });
  const end = (e) => { if (drag && e.pointerId === drag.id) drag = null; };
  head.addEventListener('pointerup', end);
  head.addEventListener('pointercancel', end);
  // 画面に戻ったら、止まっていた間の分も進める(バックグラウンドでは描き直しが止まるため)
  document.addEventListener('visibilitychange', () => { if (!document.hidden && TM.running) timerLoop(); });
  // 画面の大きさ・向きが変わったら、画面の中に収め直す
  window.addEventListener('resize', clampTimer);
}

// ---------- 定規(画面の上に置く。ペン・蛍光ペンを縁に沿わせる) ----------
const RULER_W = 560, RULER_H = 64;
function toggleRuler(on = !S.ruler) {
  const body = $('.ed-body').getBoundingClientRect();
  S.ruler = on ? { x: body.left + body.width / 2, y: body.top + body.height / 2, a: 0 } : null;
  placeRuler();
  toast(on ? '定規を出しました。縁の近くから書くと、線が縁に沿ってまっすぐになります' : '定規をしまいました');
}
function placeRuler() {
  const el = $('#ruler');
  el.hidden = !S.ruler || !S.note;
  if (el.hidden) return;
  const body = $('.ed-body').getBoundingClientRect();
  // 画面の大きさ・ツールバーの場所・ページ一覧で表示域が変わっても、定規の中心は表示域の中に置く
  S.ruler.x = Math.min(Math.max(S.ruler.x, body.left + 24), body.right - 24);
  S.ruler.y = Math.min(Math.max(S.ruler.y, body.top + 24), body.bottom - 24);
  el.style.width = Math.min(RULER_W, body.width * 0.9) + 'px';
  el.style.left = S.ruler.x - body.left + 'px';
  el.style.top = S.ruler.y - body.top + 'px';
  el.style.transform = `translate(-50%, -50%) rotate(${S.ruler.a}rad)`;
  const deg = ((Math.round((S.ruler.a * 180) / Math.PI) % 360) + 360) % 360;
  el.querySelector('.ruler-deg').textContent = `${deg > 180 ? deg - 360 : deg}°`;
}
// 縁(上と下の2本)のうち、押した所から近いほう。遠ければ null(ふつうに書く)
function rulerEdgeNear(e) {
  if (!S.ruler || $('#ruler').hidden || (S.tool !== 'pen' && S.tool !== 'marker')) return null;
  const w = $('#ruler').offsetWidth, r = S.ruler;
  const ux = Math.cos(r.a), uy = Math.sin(r.a), nx = -uy, ny = ux; // 長い向き・それと直角
  const dx = e.clientX - r.x, dy = e.clientY - r.y;
  const along = dx * ux + dy * uy, across = dx * nx + dy * ny;
  if (Math.abs(along) > w / 2 + 20) return null;
  const off = across < 0 ? -RULER_H / 2 : RULER_H / 2;
  if (Math.abs(across - off) > 28 || Math.abs(across) < RULER_H / 2 - 8) return null; // 縁から 28px 以内で、定規の内側ではない
  return { px: r.x + nx * off, py: r.y + ny * off, ux, uy, nx, ny, side: Math.sign(off) };
}
// 押した点を縁の線の上に移す(線の太さの半分だけ外へ)
function rulerProject(rl, e) {
  const t = (e.clientX - rl.px) * rl.ux + (e.clientY - rl.py) * rl.uy;
  const gap = 1.5 * rl.side;
  return { clientX: rl.px + rl.ux * t + rl.nx * gap, clientY: rl.py + rl.uy * t + rl.ny * gap };
}
function bindRuler() {
  const el = $('#ruler');
  let drag = null;
  el.addEventListener('pointerdown', (e) => {
    if (e.target.closest('.ruler-x')) return;
    e.preventDefault();
    // 本物の定規と同じで、上には書けない。ペンと、書いている最中・直後の手のひらでは動かさない
    if (e.pointerType === 'pen' || (e.pointerType === 'touch' && palmRecent())) return;
    e.stopPropagation();
    try { el.setPointerCapture(e.pointerId); } catch {}
    const rot = !!e.target.closest('.ruler-rot');
    drag = { id: e.pointerId, rot, sx: e.clientX, sy: e.clientY, x0: S.ruler.x, y0: S.ruler.y, a0: S.ruler.a, b0: Math.atan2(e.clientY - S.ruler.y, e.clientX - S.ruler.x) };
  });
  el.addEventListener('pointermove', (e) => {
    if (!drag || e.pointerId !== drag.id) return;
    if (drag.rot) {
      let a = drag.a0 + Math.atan2(e.clientY - S.ruler.y, e.clientX - S.ruler.x) - drag.b0;
      const step = Math.PI / 4, near = Math.round(a / step) * step;
      if (Math.abs(a - near) < (3 * Math.PI) / 180) a = near; // 0°・45°・90° の近くは吸い付く
      S.ruler.a = a;
    } else {
      S.ruler.x = drag.x0 + e.clientX - drag.sx;
      S.ruler.y = drag.y0 + e.clientY - drag.sy;
    }
    placeRuler();
  });
  const end = (e) => { if (drag && e.pointerId === drag.id) drag = null; };
  el.addEventListener('pointerup', end);
  el.addEventListener('pointercancel', end);
  el.querySelector('.ruler-x').onclick = () => toggleRuler(false);
  // キーボード: 矢印で動かす、Shift+矢印で回す
  el.tabIndex = 0;
  el.addEventListener('keydown', (e) => {
    const d = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[e.key];
    if (!d) return;
    e.preventDefault();
    if (e.shiftKey) S.ruler.a += ((d[0] + d[1]) * Math.PI) / 180;
    else { S.ruler.x += d[0] * 10; S.ruler.y += d[1] * 10; }
    placeRuler();
  });
  window.addEventListener('resize', () => { if (S.ruler) placeRuler(); });
}

function paintLive(v, svg) {
  v.live.innerHTML = svg || '';
  if (S.zw && S.zw.pageId === v.pg.id) zwPaint(); // 拡大ウインドウにも書いている途中の線を見せる
}

// ---------- 入力(ペン・マウス・指) ----------
let active = null; // 書いている最中の線 / 消している最中 / 投げ縄
const touches = new Map();
let pinch = null, inertia = null, lastPenTime = 0, liveFrame = 0;
let tapStart = null; // テキストの道具で指で押したところ
let pasteFallback = 0, fallbackAt = 0;
const isTouchEv = (e) => e.pointerType === 'touch';
// 指で書くか。auto はペンを使うまで指で書く(ペンを持っていない人がすぐ書けるように)
const fingerDraws = () => S.finger === 'on' || (S.finger === 'auto' && !S.penSeen);
// 指で書いている途中の、その指の位置と書き始めた時刻・場所(2本目の指が触れたときに、スクロールへ切り替えるため)。
// 拡大ウインドウの中の指は入れない(ウインドウ側で扱う)
const fingerAt = new Map();
// 指で始めた操作(書きかけの線など)を、何も残さずにやめる
function dropFingerAction() {
  const a = active;
  active = null;
  hideEraserRing();
  cancelAnimationFrame(liveFrame);
  clearTimeout(a.holdTimer);
  if (a.v) { paintLive(a.v, ''); paintInk(a.v); }
  if (S.sel?.tmp) endTmpSelection();
  else if (S.sel) drawSelection();
  return a;
}
// テキスト・付箋の道具でじかに動かすときの仮の選択を外し、それまでの選択があれば戻す(消えたものは除く)
function endTmpSelection() {
  const prev = S.sel?.prev;
  clearSelection();
  const ids = prev && new Set([...prev.ids].filter((id) => S.note.strokes.get(id)?.alive));
  if (ids && ids.size) { S.sel = { pageId: prev.pageId, ids }; refreshToolbar(); drawSelection(); }
}
const fingerActive = () => active && !active.pen && fingerAt.has(active.id);
// 2本目の指が触れた: 1本目の指で書き始めて間もなく、ほとんど動かしていなければ、書きかけを取り消して2本指の操作にする
function fingerToGesture(e) {
  // 指で書いているとき、または指で選んだものを動かし始めたとき(2本指の拡大・スクロールを枠の中から始めた)
  if (!fingerActive() || active.id === e.pointerId || !(fingerDraws() || active.kind === 'move' || active.kind === 'lasso' || active.kind === 'resize')) return false;
  const f = fingerAt.get(active.id);
  if (performance.now() - f.t > 700 || Math.hypot(f.x - f.sx, f.y - f.sy) > 40) return false;
  const a = dropFingerAction();
  gestureDown({ pointerId: a.id, clientX: f.x, clientY: f.y, target: e.target });
  return true;
}
// この端末で初めてペンを使った: 自動のときは、これからはペンだけで書き、指はスクロールにする
function notePen(e) {
  if (e.pointerType !== 'pen' || S.penSeen) return;
  S.penSeen = true;
  savePrefs();
  if (S.finger !== 'auto') return;
  // ペンより先に手のひらが触れて線を書き始めていたら、それは取り消して、ペンで書けるようにする
  if (fingerActive()) dropFingerAction();
  toast(`ペンを使ったので、これからはペンで書き、指ではスクロールします${S.lasso.finger ? '(投げ縄では1本の指で囲めます)' : ''}。設定の「指で書く」で変えられます`);
}
// ペンを離した直後の線。iPad では手のひらが触れたときなどに、書いている途中で
// ペンの入力がいったん途切れる(pointercancel / pointerup)ことがある。すぐに同じ場所から
// 続きが来たら同じ線としてつなぐため、確定を少し待つ。
let penPending = null;
// つなぐのは pointercancel(システムが止めた)のときだけ。pointerup は本当にペンを離したとみなす
// (実機では、小さな文字を書くときの離してから次を書くまでが 70〜110ms ほどで、待つと別の線がつながってしまった)
const PEN_JOIN = { cancel: { ms: 400, px: 64 } };
const palmRecent = () => !!active || !!penPending || Date.now() - lastPenTime < 600;

function bindInput() {
  const sc = $('#scroller');
  // iPad Safari: Apple Pencil でスクロールしないようにする
  sc.addEventListener('touchstart', (e) => {
    noteForce(e);
    // 選んだものの「切り取り」などのボタン・貼り付けのボタンは、ペンでも押せるようにする
    // (touchstart を止めると、iPad ではボタンを押したこと(click)が届かない)
    const stylus = [...e.touches].some((t) => t.touchType === 'stylus');
    // (ペンで書いている最中・直後の指は手のひらとみなし、ボタンも押さない)
    if (e.target.closest?.('.sel-bar, .paste-chip') && (stylus || !palmRecent())) return;
    if (stylus || palmRecent()) e.preventDefault();
  }, { passive: false });
  sc.addEventListener('touchmove', (e) => { noteForce(e); if (active || touches.size) e.preventDefault(); }, { passive: false });
  // ペンを離したら force は使わない(すぐ次の線を書き始めたときに、前の線の値が混ざらないように)
  const forceEnd = (e) => { if ([...e.changedTouches].some((t) => t.touchType === 'stylus')) penForce.t = 0; };
  sc.addEventListener('touchend', forceEnd);
  sc.addEventListener('touchcancel', forceEnd);
  if (/[?&]debug/.test(location.search)) {
    for (const t of ['pointerdown', 'pointerup', 'pointercancel']) sc.addEventListener(t, (e) => debugCount(`${t.slice(7)}:${e.pointerType}`), true);
  }
  document.addEventListener('pointerdown', notePen, true);
  sc.addEventListener('pointerdown', onDown);
  sc.addEventListener('pointermove', onMove);
  // 消しゴムを選んでいるときは、ペン(ホバーできる iPad)やマウスを近づけただけでも消す範囲の円を見せる
  sc.addEventListener('pointermove', (e) => {
    if (active || e.pointerType === 'touch') return;
    if (S.tool === 'eraser' && e.target.closest?.('.page') && !e.target.closest('.page-foot')) showEraserRing(e);
    else hideEraserRing();
  });
  sc.addEventListener('pointerleave', () => { if (!active) hideEraserRing(); });
  // 指で触れたら、近づけていたペンの印は消す(ペンが離れたことが届かない機器のため)
  sc.addEventListener('pointerdown', (e) => { if (e.pointerType === 'touch' && !(active && active.kind === 'erase')) hideEraserRing(); }, true);
  sc.addEventListener('pointerup', onUp);
  sc.addEventListener('pointercancel', onUp);
  sc.addEventListener('wheel', (e) => {
    if (S.hs && !e.ctrlKey && !S.present && Math.abs(e.deltaY) > Math.abs(e.deltaX) && sc.scrollHeight <= sc.clientHeight + 1) {
      // 横送りで、ページが縦に収まっているとき: 縦のホイールでページを送る(続けて回しても 1 枚ずつ)
      e.preventDefault();
      if (performance.now() - (hsWheelAt || 0) > 350 && Math.abs(e.deltaY) > 4) { hsWheelAt = performance.now(); hsGo(e.deltaY > 0 ? 1 : -1); }
      return;
    }
    if (e.ctrlKey) { // トラックパッドのピンチ
      e.preventDefault();
      const r = sc.getBoundingClientRect();
      setZoom(S.zoom * Math.exp(-e.deltaY / 100), { x: e.clientX - r.left, y: e.clientY - r.top });
    }
  }, { passive: false });
}

// ?debug を付けて開くと、入力イベントの回数を画面の隅に表示する(不具合の調査用)
const debugCounts = {};
function debugCount(k) {
  if (!/[?&]debug/.test(location.search)) return;
  if (k) debugCounts[k] = (debugCounts[k] || 0) + 1;
  let el = document.getElementById('debug-box');
  if (!el) {
    el = document.createElement('pre');
    el.id = 'debug-box';
    el.style.cssText = 'position:fixed;right:8px;bottom:8px;z-index:99;margin:0;padding:6px 8px;font:12px monospace;background:rgba(255,255,255,.9);border:1px solid #ccc;border-radius:6px;pointer-events:none';
    document.body.appendChild(el);
  }
  el.textContent = APP_VERSION + '\n' +Object.entries(debugCounts).map(([a, b]) => `${a} ${b}`).join('\n') + '\n' + debugGaps.join('\n');
}
// 図形補正の様子(最後の数本): オン/オフ、最後に止めていた時間と揺れ、整えた結果
const debugShapes = [];
function debugShape(a) {
  const still = a.holdT ? ((performance.now() - a.holdT) / 1000).toFixed(2) + '秒' : '-';
  const r = !S.shapes ? 'オフ' : `止めた ${still} 揺れ ${(a.holdMax || 0).toFixed(1)}px → ${a.dbgShape || '待ち中に離した'}${a.unshapedN ? ' 戻した' + a.unshapedN : ''} 点 ${a.d.pts.length / 3}`;
  debugShapes.push('図形 ' + r);
  if (debugShapes.length > 4) debugShapes.shift();
  debugCounts['図形'] = '\n' + debugShapes.join('\n');
  debugCount(null);
}
// 書いている線の入力の中身(1回の move にまとめられた点の数、座標が整数か、筆圧)
const debugOn = /[?&]debug/.test(location.search);
const dbgIn = { tf: [], src: '-', mp: new Set(), frames: 0, co: 0, coInt: 0, mainInt: 0, p0: 0, pr: new Set(), skipped: 0, at: [0, 0, 0], old: 0, zig: 0, dup: 0 };
function debugInput(e, evs) {
  const isInt = (ev) => Number.isInteger(ev.clientX) && Number.isInteger(ev.clientY);
  dbgIn.frames++;
  dbgIn.co += evs.length;
  dbgIn.coInt += evs.filter(isInt).length;
  if (isInt(e)) dbgIn.mainInt++;
  evs.forEach((ev, i) => { if (isInt(ev)) dbgIn.at[i === 0 ? 0 : i === evs.length - 1 ? 2 : 1]++; });
  for (const ev of evs) { if (!(ev.pressure > 0)) dbgIn.p0++; dbgIn.pr.add(Math.round(ev.pressure * 1000)); }
  dbgIn.mp.add(Math.round(e.pressure * 1000));
  const last = evs[evs.length - 1];
  debugCounts['move'] = `${dbgIn.frames} 点/回 ${(dbgIn.co / dbgIn.frames).toFixed(1)} 整数 ${dbgIn.coInt}/${dbgIn.co} 本体整数 ${dbgIn.mainInt} 筆圧0 ${dbgIn.p0} 筆圧の種類 ${dbgIn.pr.size} 最後とずれ ${last ? Math.hypot(last.clientX - e.clientX, last.clientY - e.clientY).toFixed(2) : '-'}\n整数の位置(先頭/途中/最後) ${dbgIn.at.join('/')} 使わなかった点 ${dbgIn.skipped}\n古い点 ${dbgIn.old} 同じ位置 ${dbgIn.dup} 折り返し ${dbgIn.zig}\n筆圧の種類 本体 ${dbgIn.mp.size} touch.force ${dbgIn.tf.length} 使っているもの ${dbgIn.src}\nforce 最小/中央/最大 ${forceStats()}`;
  if (dbgIn.frames % 10 === 0) debugCount(null);
}

// 実機の force の分布(太さの式を決めるため)
function debugForce(v) { dbgIn.tf.push(Math.round(v * 100) / 100); if (dbgIn.tf.length > 5000) dbgIn.tf.shift(); }
function forceStats() {
  if (!dbgIn.tf.length) return '-';
  const s = [...dbgIn.tf].sort((x, y) => x - y);
  return `${s[0]}/${s[s.length >> 1]}/${s[s.length - 1]}`;
}

// 点が行ったり来たりしていないか(短い間隔で向きが 120° 以上変わる)を数える
function debugZig(a, ev) {
  const q = [ev.clientX, ev.clientY], h = (a.dbgHist ||= []);
  if (h.length && h[h.length - 1][0] === q[0] && h[h.length - 1][1] === q[1]) { dbgIn.dup++; return; }
  if (h.length >= 2) {
    const [p0, p1] = h.slice(-2);
    const ux = p1[0] - p0[0], uy = p1[1] - p0[1], vx = q[0] - p1[0], vy = q[1] - p1[1];
    const lu = Math.hypot(ux, uy), lv = Math.hypot(vx, vy);
    if (lu && lv && (ux * vx + uy * vy) / (lu * lv) < -0.5) dbgIn.zig++;
  }
  h.push(q);
  if (h.length > 3) h.shift();
}

// ペンが途切れて再開したときの間隔(時間・距離・つないだか)
const debugGaps = [];
function debugGap(how, dt, dist, ok) {
  debugGaps.unshift(`${how} ${Math.round(dt)}ms ${Math.round(dist)}px ${ok ? 'つないだ' : '別の線'}`);
  debugGaps.length = Math.min(debugGaps.length, 8);
  debugCount(ok ? 'joined' : 'notjoined');
}

// ---------- 筆圧 ----------
// iPad Safari では Apple Pencil でも pointer イベントの pressure が一定(0.5)のままのことがある(実機で確認)。
// そこでタッチイベントの force(Apple Pencil では 0〜1)も覚えておき、本物の筆圧が来ているほうを使う。
// 「本物」とみなすのは、0 以外で 2 種類以上の値が来たとき。筆圧のないペン(USB-C の Apple Pencil など)は
// 一定の値(0.5 や 1)しか返さないので、一定の太さのまま(以前と同じ見た目)にする。
const penForce = { v: 0, t: 0 }; // 最後に来た Apple Pencil の force と、その時刻
const pressureSeen = { co: new Set(), main: new Set(), tf: new Set() }; // 来た値の種類(2 種類で打ち切り)
const seen = (k, p) => { const st = pressureSeen[k]; if (p > 0 && st.size < 2) st.add(Math.round(p * 100)); return st.size >= 2; };
function noteForce(e) {
  for (const t of e.changedTouches) {
    if (t.touchType !== 'stylus' || !(t.force > 0)) continue;
    penForce.v = Math.min(1, t.force);
    penForce.t = performance.now();
    seen('tf', penForce.v);
    if (debugOn) debugForce(penForce.v);
  }
}
// 1つの点の筆圧(0〜1)。本物の筆圧がわからなければ null
function penPressure(ev, main) {
  const coOk = seen('co', ev.pressure), mainOk = main ? seen('main', main.pressure) : pressureSeen.main.size >= 2;
  let p = null, src = '';
  if (coOk) { p = ev.pressure > 0 ? ev.pressure : null; src = 'pointer'; }
  else if (mainOk) { p = main && main.pressure > 0 ? main.pressure : null; src = 'pointer本体'; }
  else if (pressureSeen.tf.size >= 2 && penForce.t && performance.now() - penForce.t < 150) { p = penForce.v; src = 'touch.force'; }
  if (debugOn && src) dbgIn.src = src;
  return p == null ? null : Math.min(1, p);
}

function pagePoint(v, e) {
  const r = v.el.getBoundingClientRect();
  return [(e.clientX - r.left) / S.zoom, (e.clientY - r.top) / S.zoom];
}

function onDown(e) {
  if (!S.note) return;
  if (e.pointerType === 'touch' && !e.zw) fingerAt.set(e.pointerId, { x: e.clientX, y: e.clientY, sx: e.clientX, sy: e.clientY, t: performance.now() });
  // ペンでボタンを押した: 先に触れていた手のひらの操作(選んだものを動かしている途中など)はやめる
  if (e.pointerType === 'pen' && fingerActive()) dropFingerAction();
  if (e.target.closest('.sel-bar, .paste-chip, .text-editor')) return;
  hidePasteChip();
  // 書いている途中のテキストボックスの外をペン・マウスで押したら、そこで書き終える(その押した操作は使わない)。
  // 指はスクロールに使うので、軽く押したときだけ書き終える(gestureUp)
  if (S.edit && !(isTouchEv(e) && !fingerDraws())) { e.preventDefault(); commitText(); return; }
  const isTouch = e.pointerType === 'touch';
  // 閲覧専用: 指はスクロール・拡大だけ。ペンとマウスでは何もしない(マウスはホイールでスクロール)
  if (isRO()) {
    if (isTouch && !e.zw && !palmRecent()) return gestureDown(e);
    return;
  }
  // 指で書くとき: 1本目の指で書き始めてすぐ2本目の指が触れたら、書きかけをやめて2本指のスクロール・拡大にする
  if (isTouch && fingerToGesture(e)) return gestureDown(e);
  // ペンで書いている最中・直後の指は手のひらとみなして無視する
  if (isTouch && palmRecent()) return;
  // 指でも、投げ縄で選んだものは動かせる・枠のつまみはつかめるようにする。
  // 「指でも囲む」がオンなら、枠の外も1本の指で囲める(スクロールは2本指)。オフなら枠の外はスクロール
  const onSel = isTouch && S.tool === 'lasso' && S.sel && (e.target.closest?.('.sel-h') || inSelection(e));
  const fingerLasso = isTouch && S.tool === 'lasso' && S.lasso.finger;
  if (isTouch && !fingerDraws() && !onSel && !fingerLasso) return gestureDown(e);
  if (isTouch && touches.size) return gestureDown(e); // 2本指のスクロール・拡大の途中に、ほかの指が触れた
  if (e.pointerType === 'pen') {
    // 手のひらを先に置いていた場合: 指の操作(スクロール・ズーム、選んだものを動かしている途中)を止める
    if (touches.size) { touches.clear(); pinch = null; $('#pages').style.transform = ''; }
    if (fingerActive()) dropFingerAction();
    // 途切れた線の続きならつなぐ
    // 前のペンの入力が終わらないまま、新しいペンの入力が始まった: 同じペンなので引き継ぐ
    if (active && active.kind === 'draw' && active.pen && active.id !== e.pointerId) {
      e.preventDefault();
      debugGap('重なり', 0, 0, true);
      active.id = e.pointerId;
      addPoint(e);
      return;
    }
    // 図形を描いている途中に、離した知らせが来ないまま次のペン入力が来た: 同じペンなので続きとして引き継ぐ
    if (active && active.kind === 'shape' && active.id !== e.pointerId) { e.preventDefault(); active.id = e.pointerId; return; }
    if (!active && penPending && !(S.tool === 'pen' && S.pen.shape) && S.tool !== 'lasso' && S.tool !== 'eraser' && !(e.buttons & 32) && e.button !== 5) {
      const pp = penPending;
      const dt = performance.now() - pp.t, dist = Math.hypot(e.clientX - pp.x, e.clientY - pp.y);
      // 速く書いているときは、途切れている間にペンが進んだ分も許す
      const lim = PEN_JOIN[pp.how];
      const ok = dt < lim.ms && dist < lim.px + (pp.a.speed || 0) * dt * 1.5;
      debugGap(pp.how, dt, dist, ok);
      if (ok) {
        clearTimeout(pp.timer);
        penPending = null;
        e.preventDefault();
        lastPenTime = Date.now();
        if (!e.zw) try { $('#scroller').setPointerCapture(e.pointerId); } catch {} // 拡大ウインドウからの入力は、ウインドウ側でつかんでいる
        active = pp.a;
        active.id = e.pointerId;
        addPoint(e);
        return;
      }
    }
  }
  flushPen();
  if (active) return;
  if (e.pointerType === 'mouse' && e.button !== 0 && e.button !== 5) return;
  const pageEl = e.target.closest?.('.page');
  // ページの外で指が触れた: 指で書くときも、そこからはスクロールにする(2本目の指が来たら拡大)
  if (!pageEl || e.target.closest('.page-foot')) { if (e.pointerType === 'touch' && !e.zw && (fingerDraws() || fingerLasso)) gestureDown(e); return; }
  const v = S.views.get(pageEl.dataset.id);
  if (!v || !v.ready) return;
  e.preventDefault();
  stopInertia();
  if (!e.zw) try { $('#scroller').setPointerCapture(e.pointerId); } catch {}
  if (e.pointerType === 'pen') lastPenTime = Date.now();
  const [x, y] = pagePoint(v, e);
  const eraser = S.tool === 'eraser' || (e.buttons & 32) || e.button === 5;
  if (S.tool === 'laser' && !eraser) {
    active = { id: e.pointerId, v, kind: 'laser', pts: [[x, y]] };
    laserPaint(active);
    return;
  }
  if (eraser) {
    active = { id: e.pointerId, v, kind: 'erase', hits: new Set(), cut: S.eraser.mode !== 'stroke' ? new Map() : null, byTool: S.tool === 'eraser' };
    showEraserRing(e);
    eraseAt(e);
  } else if (S.tool === 'text' || S.tool === 'sticky') {
    // 離したときに、押した所へ文字を打つ・付箋を貼る。テキストボックス・付箋・画像の上から動かしたら、それを動かす
    active = { id: e.pointerId, v, kind: 'texttap', x, y, cx: e.clientX, cy: e.clientY, touch: isTouch, item: itemAt(v, x, y)?.id };
  } else if (S.tool === 'lasso') {
    const b = S.sel && S.sel.pageId === v.pg.id && S.sel.box;
    const h = b && e.target.closest('.sel-h');
    if (h) {
      // 四隅のつまみ: 向かいの角を中心に、縦横同じ倍率で拡大縮小 / 下のつまみ: 中心を軸に回転
      const cx = (b.x0 + b.x1) / 2, cy = (b.y0 + b.y1) / 2;
      if (h.dataset.h === 'rot') {
        active = { id: e.pointerId, v, kind: 'rotate', cx, cy, a0: Math.atan2(y - cy, x - cx), m: TF.IDENTITY };
      } else if (h.dataset.h.length === 1) {
        // 辺のつまみ(部品を1つだけ選んでいるとき): その辺だけを動かして、幅か高さを変える。文字の大きさは変えない
        const st = S.note.strokes.get([...S.sel.ids][0]);
        if (!st || !st.alive || !isItem(st.data)) return;
        active = { id: e.pointerId, v, kind: 'resize', edge: h.dataset.h, st, r0: itemRect(styleOf(st), st.off), sx: x, sy: y, r: null };
      } else {
        const c = h.dataset.h; // nw / ne / se / sw
        const ax = c.includes('w') ? b.x1 : b.x0, ay = c.includes('n') ? b.y1 : b.y0;
        active = { id: e.pointerId, v, kind: 'scale', ax, ay, d0: Math.max(1, Math.hypot(x - ax, y - ay)), m: TF.IDENTITY };
      }
      document.querySelector('.sel-box')?.classList.add('busy');
    } else if (b && (isTouch ? inSelection(e) : x >= b.x0 && x <= b.x1 && y >= b.y0 && y <= b.y1)) { // 指は少し広めにつかめる
      active = { id: e.pointerId, v, kind: 'move', sx: x, sy: y, dx: 0, dy: 0, cx: e.clientX, cy: e.clientY, touch: isTouch };
    } else {
      // 今の選択は、囲み始めたとき(動かしたとき)に外す。指は2本指の拡大・手のひらのこともあるので、押しただけでは外さない
      active = { id: e.pointerId, v, kind: 'lasso', poly: [[x, y]], sx: x, sy: y, cx: e.clientX, cy: e.clientY, touch: isTouch };
    }
  } else {
    const st = toolState();
    if (S.tool === 'pen' && S.pen.shape) {
      // 図形を描く: 押した所から離した所までの範囲に描く(離すまで形を見せる)
      active = { id: e.pointerId, v, kind: 'shape', x0: x, y0: y, x1: x, y1: y };
      return;
    }
    const d = { id: newId(), pageId: v.pg.id, tool: inkTool(), color: st.color, width: st.width, pr: e.pointerType === 'pen' && S.tool === 'pen' && S.pen.nib !== 'ball', pts: [] };
    if (S.tool === 'marker' && S.straight) d.straight = true; // 書いている間だけ使う印(保存の前に外す)
    if (S.tool === 'pen') {
      // ペン先の種類と線の種類(古い版は知らない項目を無視して、ふつうのペンとして描く)
      if (S.pen.nib !== 'fountain') d.nib = S.pen.nib;
      if (S.pen.dash) d.dash = S.pen.dash;
    }
    // ならす強さ: 指・マウスは画面上で約 2.5px 分、ペンは弱め。拡大して書くほど小さくして、小さな字の形を崩さない
    d.sm = smoothStrength(S.zoom, e.pointerType === 'pen' && penFracSeen);
    active = { id: e.pointerId, v, kind: 'draw', pen: e.pointerType === 'pen', d, lastMove: performance.now(), t0: performance.now(), ruler: rulerEdgeNear(e) };
    // 前の線の force を書き始めに使わない(touchend が届かなかったときの念のため)。
    // 直前(50ms 以内)の値は、この線の touchstart が先に届いたものなので残す
    if (active.pen && performance.now() - penForce.t > 50) penForce.t = 0;
    addPoint(e);
  }
}

function onMove(e) {
  const f = e.pointerType === 'touch' && fingerAt.get(e.pointerId);
  if (f) { f.x = e.clientX; f.y = e.clientY; }
  if (e.pointerType === 'touch' && touches.has(e.pointerId)) {
    if (palmRecent()) return; // 手のひらが動いてもスクロールしない
    return gestureMove(e);
  }
  if (!active || e.pointerId !== active.id) return;
  if (e.pointerType === 'pen') lastPenTime = Date.now();
  if (active.kind === 'draw') {
    // 画面上の速さ(px/ms)を覚えておく(途切れた線をつなぐ判定に使う)
    const now = performance.now(), l = active.lastXY;
    if (l && now > active.lastT) {
      const sp = Math.hypot(e.clientX - l[0], e.clientY - l[1]) / (now - active.lastT);
      active.speed = 0.7 * (active.speed || 0) + 0.3 * Math.min(sp, 5);
    }
    active.lastXY = [e.clientX, e.clientY];
    active.lastT = now;
  }
  const evs = e.getCoalescedEvents ? e.getCoalescedEvents() : [e];
  const a = active;
  if (debugOn && a.kind === 'draw') debugInput(e, evs);
  for (const ev of evs.length ? evs : [e]) {
    if (a.kind === 'erase') eraseAt(ev);
    else if (a.kind === 'laser') a.pts.push(pagePoint(a.v, ev));
    else if (a.kind === 'draw') {
      // iPad Safari では、まとめて届く点のうち一部だけ座標が整数に丸められている。
      // 丸められた点は本当の位置から最大 0.5px ずれ、線に周期的なカクつきができるので、
      // ペンで小数の座標が来ている線では、整数の点を使わない
      const int = Number.isInteger(ev.clientX) && Number.isInteger(ev.clientY);
      // 前に使った点より古い点(同じ点が2回届いたもの)は使わない。使うと線が行ったり来たりして太って見える
      if (ev.timeStamp && a.lastTs && ev.timeStamp < a.lastTs) { if (debugOn) dbgIn.old++; continue; }
      if (!int) { a.frac = true; if (a.pen) penFracSeen = true; }
      else if (a.pen && (a.frac || evs.some((x) => !Number.isInteger(x.clientX)))) { if (debugOn) dbgIn.skipped++; continue; }
      if (debugOn) debugZig(a, ev);
      if (ev.timeStamp) a.lastTs = ev.timeStamp;
      addPoint(ev, e);
    }
    else if (a.kind === 'lasso') {
      const p = pagePoint(a.v, ev);
      if (!a.dragged && Math.hypot(ev.clientX - a.cx, ev.clientY - a.cy) > (a.touch ? 10 : 6)) { a.dragged = true; clearSelection(); } // 指はペンより揺れる
      if (S.lasso.mode === 'rect') {
        a.poly = [[a.sx, a.sy], [p[0], a.sy], [p[0], p[1]], [a.sx, p[1]]];
        continue;
      }
      const l = a.poly[a.poly.length - 1];
      if (Math.hypot(p[0] - l[0], p[1] - l[1]) > 2 / S.zoom) a.poly.push(p);
    } else if (a.kind === 'shape') {
      [a.x1, a.y1] = pagePoint(a.v, ev);
    } else if (a.kind === 'scale') {
      const [x, y] = pagePoint(a.v, ev);
      // 小さくしすぎて見えなくならないよう、5% までにとどめる
      const k = Math.max(0.05, Math.hypot(x - a.ax, y - a.ay) / a.d0);
      a.m = TF.scaleAbout(a.ax, a.ay, k);
    } else if (a.kind === 'rotate') {
      const [x, y] = pagePoint(a.v, ev);
      let t = Math.atan2(y - a.cy, x - a.cx) - a.a0;
      // 0°・45°・90°… の近く(4° 以内)ではその角度に吸い付かせる
      const step = Math.PI / 4, near = Math.round(t / step) * step;
      if (Math.abs(t - near) < (4 * Math.PI) / 180) t = near;
      a.m = TF.rotateAbout(a.cx, a.cy, t);
      a.deg = Math.round((t * 180) / Math.PI);
    } else if (a.kind === 'move') {
      const [x, y] = pagePoint(a.v, ev);
      a.dx = x - a.sx;
      a.dy = y - a.sy;
    } else if (a.kind === 'resize') {
      const [x, y] = pagePoint(a.v, ev);
      a.r = resizedRect(a, x - a.sx, y - a.sy);
    } else if (a.kind === 'texttap' && a.item && Math.hypot(ev.clientX - a.cx, ev.clientY - a.cy) >= (a.touch ? 10 : 6)) {
      // テキスト・付箋の道具で、部品の上から動かし始めた: その部品を動かす
      const st = S.note.strokes.get(a.item);
      if (!st || !st.alive) { a.item = null; continue; }
      S.sel = { pageId: a.v.pg.id, ids: new Set([st.id]), tmp: true, prev: S.sel }; // tmp: 動かし終えたら元の選択に戻す
      drawSelection();
      Object.assign(a, { kind: 'move', sx: a.x, sy: a.y, dx: 0, dy: 0 });
      const [x, y] = pagePoint(a.v, ev);
      a.dx = x - a.sx;
      a.dy = y - a.sy;
    }
  }
  if (a.kind === 'erase') showEraserRing(e);
  if (a.kind === 'laser') requestLive(() => laserPaint(a));
  if (a.kind === 'lasso') requestLive(() => paintLive(a.v, lassoSvg(a.poly)));
  if (a.kind === 'move') requestLive(() => { if (!S.sel) return; paintInk(a.v, null, { ids: S.sel.ids, dx: a.dx, dy: a.dy }); drawSelection(a.dx, a.dy); });
  if (a.kind === 'shape') requestLive(() => { const d = shapeData(a); paintLive(a.v, d ? strokeSvg('live', d, geometry(d)) : ''); });
  if (a.kind === 'scale' || a.kind === 'rotate') requestLive(() => previewTransform(a.v, a.m, a.kind === 'rotate' ? `${a.deg || 0}°` : ''));
  if (a.kind === 'resize' && a.r) requestLive(() => previewResize(a));
}

// 拡大縮小・回転の途中経過: 選んだ線と枠に行列をかけて見せるだけ(確定は指を離したとき)
function previewTransform(v, m, label) {
  if (!S.sel) return;
  for (const id of S.sel.ids) {
    const el = v.els.get(id), st = S.note.strokes.get(id);
    if (!el || !st) continue;
    const mm = isItem(st.data) ? TF.itemMatrix(st.data, st.off, m) : TF.multiply(m, TF.translate(st.off[0], st.off[1]));
    el.setAttribute('transform', `matrix(${mm.map((x) => +x.toFixed(4)).join(' ')})`);
  }
  const box = document.querySelector('.sel-box'), b = S.sel.box;
  if (box && b) {
    const z = S.zoom, [tx, ty] = TF.apply(m, b.x0, b.y0);
    box.style.transform = `matrix(${m[0]}, ${m[1]}, ${m[2]}, ${m[3]}, ${(tx - b.x0) * z}, ${(ty - b.y0) * z})`;
    // 角度の表示は枠と一緒に傾かないよう、枠の外(ページの上)に出す
    let t = v.el.querySelector('.sel-angle');
    if (label) {
      if (!t) { t = document.createElement('span'); t.className = 'sel-angle'; v.el.appendChild(t); }
      const [ax, ay] = TF.apply(m, (b.x0 + b.x1) / 2, b.y1);
      Object.assign(t.style, { left: ax * z + 'px', top: ay * z + 40 + 'px' });
      t.textContent = label;
    }
  }
}

function requestLive(fn) {
  cancelAnimationFrame(liveFrame);
  liveFrame = requestAnimationFrame(fn);
}

function lassoSvg(poly) {
  const d = poly.map(([x, y], i) => (i ? 'L' : 'M') + x.toFixed(1) + ' ' + y.toFixed(1)).join('') + 'Z';
  return `<path d="${d}" fill="rgba(47,93,158,.06)" stroke="#2f5d9e" stroke-width="1" stroke-dasharray="4 4" vector-effect="non-scaling-stroke"/>`;
}

// ペンから小数の座標が届いたことがあるか。整数の座標しか来ない機器では、点が最大 0.5px ずれて
// カクつくので、ペンでも弱くならさない(指・マウスと同じ強さにする)
let penFracSeen = false;

// main: まとめて届いた点のときの、イベント本体(筆圧の取得に使う)
function addPoint(e, main = e) {
  const a = active, d = a.d;
  if (a.shaped) {
    // 図形に整えたあと、ペンを止めた位置から大きく動かしたら、書いている途中で止まっただけとみなして
    // 整える前の線に戻し、続きを書けるようにする。小さな揺れは無視する(図形のまま)
    // 止めている間に届いた点も、戻したときに使えるよう取っておく
    if (!a.unshaped) return;
    if (Math.hypot(e.clientX - a.holdAt[0], e.clientY - a.holdAt[1]) < UNSHAPE_PX) {
      if (a.held.length < 2000) a.held.push([e, main]);
      return;
    }
    d.pts = a.unshaped;
    delete d.shape;
    a.shaped = false;
    a.unshaped = null;
    a.holdAt = null;
    if (debugOn) { a.unshapedN = (a.unshapedN || 0) + 1; a.dbgShape = ''; }
    const held = a.held;
    a.held = [];
    for (const [he, hm] of held) addPoint(he, hm);
  }
  holdCheck(a, e);
  let [x, y] = pagePoint(a.v, a.ruler ? rulerProject(a.ruler, e) : e); // 定規に沿わせる
  // 手ぶれ補正: 入力の位置を少し遅れて追いかけさせ、細かな揺れをならす(強いほど遅れる)。
  // ペンを離したときに、遅れた分は本当の位置まで足す(finishStroke)
  const stab = d.tool === 'pen' ? S.pen.stab || 0 : 0;
  if (stab > 0) {
    a.raw = [x, y];
    if (a.fx != null) {
      const k = 1 - Math.min(0.88, (stab / 100) * 0.88);
      x = a.fx + (x - a.fx) * k;
      y = a.fy + (y - a.fy) * k;
    }
  }
  const n0 = d.pts.length / 3;
  if (n0) {
    const lx = d.pts[d.pts.length - 3], ly = d.pts[d.pts.length - 2];
    if (Math.hypot(x - lx, y - ly) < 0.5 / S.zoom) return; // 近すぎる点は捨てる(手ぶれ補正の位置も進めない)
  }
  if (stab > 0) { a.fx = x; a.fy = y; }
  // 筆圧。本物の筆圧が来たら、その線は太さが変わる線(pr: 2)にする。それまでに置いた点(書き始めは
  // force がまだ届いていないことがある)には、最初に来た筆圧を入れておく。
  // 本物の筆圧が来ない機器や、筆圧をオフにしているときは、今までどおり一定の太さ(p = 0.5)のまま。
  // Safari は途中の点で筆圧 0 を返すことがあるので、そのときは直前の筆圧を使う
  let p = 0.5;
  if (d.pr) {
    let q = S.pressure && a.pen ? penPressure(e, main) : null;
    // 筆圧感度: 50 がふつう。上げると軽い・強いの差が大きく、下げると小さくなる(0.2 前後がふつうの筆圧)。
    // 届いた筆圧にだけかける(前の点の値を使い回すときは、もうかかっているのでかけない)
    if (q != null && d.tool === 'pen' && S.pen.sens !== 50) q = Math.max(0, Math.min(1, 0.2 + (q - 0.2) * (S.pen.sens / 50)));
    if (q != null) {
      // 書き始め(最初の 60ms)は、Apple Pencil の筆圧が 0 付近から立ち上がる途中なので、線の頭だけ細い
      // くさび形になる。この間はそれまでの最大の筆圧にそろえ、前の点にも入れ直す
      const now = performance.now();
      if (d.pr !== 2) { d.pr = 2; a.pT0 = now; a.pMax = 0; }
      if (now - a.pT0 < 60 && q > a.pMax) {
        a.pMax = q;
        const rq = Math.round(q * 100) / 100;
        for (let i = 2; i < d.pts.length; i += 3) d.pts[i] = rq;
      }
      p = now - a.pT0 < 60 ? a.pMax : q;
    } else if (d.pr === 2 && n0) p = d.pts[d.pts.length - 1];
  }
  if (d.straight && d.pts.length >= 3) d.pts.length = 3; // 直線で描く: 書き始めと今の位置の2点だけ
  d.pts.push(Math.round(x * 100) / 100, Math.round(y * 100) / 100, Math.round(p * 100) / 100);
  requestLive(() => paintLive(a.v, strokeSvg('live', d, geometry(d))));
}

// 図形補正: 書き終わりにペンを止めたら(HOLD_MS の間 HOLD_PX 以内にとどまったら)図形に整える。
// 止めているつもりでもペン先は少し揺れて点が届き続けるので、点が来るたびに待ち直すのではなく、
// 止まり始めた位置から HOLD_PX 以上動いたときだけ待ち直す
const HOLD_MS = 500, HOLD_PX = 5, UNSHAPE_PX = 14; // 画面上の px
function holdCheck(a, e) {
  if (!S.shapes || a.ruler || a.zw) return; // 拡大ウインドウの線は、画面の px で止まったかを測れないので整えない // 定規に沿わせた線は、もうまっすぐなので整えない
  if (a.holdAt) {
    const dd = Math.hypot(e.clientX - a.holdAt[0], e.clientY - a.holdAt[1]);
    if (dd < HOLD_PX) { if (debugOn) a.holdMax = Math.max(a.holdMax || 0, dd); return; }
  }
  a.holdAt = [e.clientX, e.clientY];
  if (debugOn) { a.holdT = performance.now(); a.holdMax = 0; }
  clearTimeout(a.holdTimer);
  a.holdTimer = setTimeout(() => {
    if (debugOn) a.dbgShape = active !== a ? '別の線' : a.shaped ? '整え済み' : '';
    if (active !== a || a.shaped) return;
    const d = a.d, shape = recognizeShape(d.pts);
    if (debugOn) a.dbgShape = shape ? shape.type : '図形でない';
    if (!shape) return;
    a.unshaped = d.pts;
    a.held = [];
    d.pts = shape.pts;
    d.shape = shape.type;
    a.shaped = true;
    cancelAnimationFrame(liveFrame);
    paintLive(a.v, strokeSvg('live', d, geometry(d)));
  }, HOLD_MS);
}

// 消しゴムが消せる線か(画像・テキストは消さない。消すものの種類で絞る)
const erasable = (d) => !isItem(d) && (d.tool === 'marker' ? S.eraser.pick.marker : d.tool === 'tape' ? S.eraser.pick.tape !== false : S.eraser.pick.pen);

// 消しゴムの範囲の半径(画面上の px)。正確な消しゴムは、同じ大きさの設定でも半分の範囲だけ消す
const eraserRadiusPx = () => ERASER_SIZES[S.eraser.si ?? 1] * (S.eraser.mode === 'precise' ? 0.5 : 1);

// 消しゴムの丸い印: 消している間(とペンやマウスを近づけている間)、消す範囲を円で見せる。
// 画面に固定した円をペン先の位置へ動かすだけなので、ページの描き直しはしない
let eraserRing = null;
function showEraserRing(e) {
  if (!eraserRing) {
    eraserRing = document.createElement('div');
    eraserRing.className = 'eraser-ring';
    eraserRing.setAttribute('aria-hidden', 'true');
    document.body.appendChild(eraserRing);
  }
  const r = eraserRadiusPx() * (e.zwScale || 1);
  const x = e.rawX ?? e.clientX, y = e.rawY ?? e.clientY;
  eraserRing.style.width = eraserRing.style.height = `${r * 2}px`;
  eraserRing.style.transform = `translate(${x - r}px, ${y - r}px)`;
  eraserRing.hidden = false;
}
// 離したとき: ペンやマウスがまだ近くにある(ホバーできる)なら、印は残して次のホバーで動かす
function hideEraserRing(e) {
  if (!eraserRing) return;
  if (e && e.type === 'pointerup' && e.pointerType === 'mouse' && S.tool === 'eraser' && !e.zw) return;
  eraserRing.hidden = true;
}

function eraseAt(e) {
  const a = active;
  const [x, y] = pagePoint(a.v, e);
  const partial = S.eraser.mode !== 'stroke';
  const r = eraserRadiusPx() / S.zoom;
  if (!partial) {
    let changed = false;
    for (const st of strokesOf(S.note, a.v.pg.id, a.hits)) {
      if (!erasable(st.data)) continue;
      if (strokeHit(st, x, y, r)) { a.hits.add(st.id); changed = true; }
    }
    if (changed) paintInk(a.v, a.hits);
    return;
  }
  // なぞった所だけ消す: 速く動かして点が飛んでも消し残さないよう、前の位置からの間も細かくたどる
  const l = a.last || [x, y];
  const n = Math.max(1, Math.ceil(Math.hypot(x - l[0], y - l[1]) / (r / 2)));
  a.last = [x, y];
  let changed = false;
  const list = strokesOf(S.note, a.v.pg.id).filter((st) => erasable(st.data)); // 1回の移動につき1回だけ取る
  for (let k = 1; k <= n; k++) {
    const cx = l[0] + ((x - l[0]) * k) / n, cy = l[1] + ((y - l[1]) * k) / n;
    for (const st of list) {
      let c = a.cut.get(st.id);
      if (!c) {
        if (!strokeHit(st, cx, cy, r)) continue;
        // 当たった線は、ずれ(off)を足し込み、点を細かくしてから切る(図形の長い辺の途中も消せるように)
        const d = styleOf(st), P = d.pts, base = new Array(P.length);
        for (let i = 0; i < P.length; i += 3) { base[i] = P[i] + st.off[0]; base[i + 1] = P[i + 1] + st.off[1]; base[i + 2] = P[i + 2]; }
        c = { d, pieces: [ER.densify(base, Math.max(0.5, r / 3))], cut: false, svg: '' };
        a.cut.set(st.id, c);
      }
      const next = ER.cutPieces(c.pieces, cx, cy, r + c.d.width / 2);
      // 縁をかすめただけで点が1つも消えなかった線は、書き換えない(確定時にも触らない)
      if (next !== c.pieces) { c.pieces = next; c.cut = true; c.svg = null; changed = true; }
    }
  }
  if (changed) {
    const cutIds = new Set([...a.cut].filter(([, c]) => c.cut).map(([id]) => id));
    paintInk(a.v, cutIds);
    // 途中経過: 確定したときに残るかけらだけを描く(形は変わった線だけ作り直す)
    requestLive(() => paintLive(a.v, [...a.cut.values()].filter((c) => c.cut).map((c) => {
      if (c.svg == null) c.svg = ER.keepPieces(c.pieces, minPiece(c.d)).map((P) => { const pd = ER.pieceData(c.d, P); return strokeSvg('erasing', pd, geometry(pd)); }).join('');
      return c.svg;
    }).join('')));
  }
}
// これより短いかけらは残さない(消しゴムの縁に残ったかす)
const minPiece = (d) => Math.max(0.3, d.width * 0.6);

async function onUp(e) {
  fingerAt.delete(e.pointerId);
  if (e.pointerType === 'touch' && touches.has(e.pointerId)) return gestureUp(e);
  if (!active || e.pointerId !== active.id) return;
  const a = active;
  active = null;
  cancelAnimationFrame(liveFrame);
  if (a.kind === 'erase') hideEraserRing(e);
  if (a.kind === 'laser') return laserFade(a);
  if (a.kind === 'erase' && a.cut) return finishPartialErase(a);
  if (a.kind === 'erase') {
    if (!a.hits.size) return;
    const ids = [...a.hits];
    pushUndo({ undo: [['stroke.undel', { ids }]], redo: [['stroke.del', { ids }]], pages: [a.v.pg.id] });
    await commit([mk('stroke.del', { ids })]);
    paintInk(a.v);
    return backFromEraser(a);
  }
  if (a.kind === 'shape') {
    paintLive(a.v, '');
    // 途中で入力が取り消されても(手が触れたなど)、そこまでの形で描く
    const d = shapeData(a);
    if (!d) return;
    pushUndo({ undo: [['stroke.del', { ids: [d.id] }]], redo: [['stroke.undel', { ids: [d.id] }]], pages: [a.v.pg.id] });
    const saving = commit([mk('stroke.add', { s: d })]);
    appendStroke(a.v, d.id);
    await saving;
    return;
  }
  if (a.kind === 'texttap') {
    if (e.type !== 'pointercancel' && Math.hypot(e.clientX - a.cx, e.clientY - a.cy) < 10) textTap(a.v, a.x, a.y);
    return;
  }
  if (a.kind === 'scale' || a.kind === 'rotate') {
    // 途中で入力が取り消されたとき(通知が来たなど)は、変形しないで元に戻す
    if (e.type === 'pointercancel') { paintInk(a.v); drawSelection(); return; }
    return finishTransform(a);
  }
  if (a.kind === 'lasso') {
    paintLive(a.v, '');
    // 囲まずに軽く押しただけ: コピーしたものがあれば、その場所に「貼り付け」を出す
    if (e.type === 'pointercancel') return; // 手のひらと判断されて取り消された: 何もしない(選択もそのまま)
    if (!a.dragged) {
      // 指で軽く押した: テープならめくる・戻す(付箋の上に貼ったテープも、めくるほうを先にする)
      if (a.touch && toggleTapeAt(a.v, a.sx, a.sy)) return;
      // 軽く押した所に画像・テキストボックス・付箋があれば、それを選ぶ(いちばん上のもの)
      const pick = S.lasso.pick;
      const hit = itemAt(a.v, a.sx, a.sy, (d) => pick[d.tool === 'image' ? 'image' : 'text'] !== false);
      if (hit) {
        S.sel = { pageId: a.v.pg.id, ids: new Set([hit.id]) };
        refreshToolbar();
        drawSelection();
      } else if (!a.touch) clearSelection(); // ペン・マウスで何もない所を押した: 選択を外す(指は手のひらのこともあるので外さない)
      // コピーしたものがあれば、その場所に「貼り付け」を出す
      if (S.clip && !hit && (!a.touch || !S.sel)) showPasteChip(a.v, a.sx, a.sy);
      return;
    }
    if (a.poly.length < 3) return;
    const pick = S.lasso.pick;
    const kind = (d) => (d.tool === 'image' ? 'image' : d.tool === 'text' ? 'text' : d.tool === 'marker' ? 'marker' : d.tool === 'tape' ? 'tape' : 'pen');
    const inLasso = (st) => pick[kind(st.data)] !== false && (isItem(st.data) ? itemInLasso(st, a.poly, pointInPolygon) : strokeInLasso(st, a.poly));
    const ids = new Set(strokesOf(S.note, a.v.pg.id).filter(inLasso).map((st) => st.id));
    if (ids.size) {
      S.sel = { pageId: a.v.pg.id, ids };
      refreshToolbar();
      drawSelection();
    }
    return;
  }
  if (a.kind === 'move') {
    if (!S.sel) { paintInk(a.v); return; } // 動かしている間に選択が外れた(削除・切り取りなど)
    // テキスト・付箋の道具で部品をじかに動かしたときは、動かし終えたら選択を外す(枠は動かしている間だけ出す)
    const tmp = S.sel.tmp;
    const done = () => { paintInk(a.v); if (tmp) endTmpSelection(); else drawSelection(); };
    // 途中で入力が取り消されたとき(iPad が手のひらと判断したときなど)は、動かさないで元に戻す
    if (e.type === 'pointercancel') return done();
    // 指で軽く押しただけ(指はペンより揺れるので、画面上で 10px 未満): 動かさない。テープならめくる
    if (a.touch && Math.hypot(e.clientX - a.cx, e.clientY - a.cy) < 10) {
      done();
      if (!tmp) toggleTapeAt(a.v, a.sx, a.sy);
      return;
    }
    if (Math.abs(a.dx) < 0.5 && Math.abs(a.dy) < 0.5) return done();
    const before = {}, after = {};
    for (const id of S.sel.ids) {
      const st = S.note.strokes.get(id);
      if (!st || !st.alive) continue;
      before[id] = st.off;
      after[id] = [Math.round((st.off[0] + a.dx) * 10) / 10, Math.round((st.off[1] + a.dy) * 10) / 10];
    }
    if (!Object.keys(after).length) return done();
    pushUndo({ undo: [['stroke.tf', { tf: before }]], redo: [['stroke.tf', { tf: after }]], pages: [a.v.pg.id] });
    await commit([mk('stroke.tf', { tf: after })]);
    done();
    return;
  }
  if (a.kind === 'resize') {
    if (e.type === 'pointercancel' || !a.r) { paintLive(a.v, ''); paintInk(a.v); drawSelection(); return; }
    return finishResize(a);
  }
  clearTimeout(a.holdTimer);
  if (e.pointerType === 'pen' && e.type === 'pointercancel' && !a.shaped && a.d.pts.length) {
    const [x, y] = a.lastXY || [e.clientX, e.clientY];
    const how = 'cancel';
    a.holdAt = null; // つないだあとに止めたときも、図形補正の待ちを始め直す
    penPending = { a, x, y, how, t: performance.now(), timer: setTimeout(flushPen, PEN_JOIN[how].ms) };
    paintLive(a.v, strokeSvg('live', a.d, geometry(a.d)));
    lastPenTime = Date.now();
    return;
  }
  return finishStroke(a);
}

// 確定を待っている線があれば確定する
function flushPen() {
  if (!penPending) return;
  const { a, timer, t } = penPending;
  clearTimeout(timer);
  penPending = null;
  a.tEnd = t; // 書き終えたのは入力が取り消されたとき(こすって消すの速さの判定に使う)
  finishStroke(a);
}

// 線の大きさ(画面上の px、縦横の長いほう)。離したときの図形補正で、小さな字まで整えないために使う
function strokeScreenSize(d) {
  let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
  for (let i = 0; i < d.pts.length; i += 3) {
    x0 = Math.min(x0, d.pts[i]); x1 = Math.max(x1, d.pts[i]);
    y0 = Math.min(y0, d.pts[i + 1]); y1 = Math.max(y1, d.pts[i + 1]);
  }
  return Math.max(x1 - x0, y1 - y0) * S.zoom;
}

async function finishStroke(a) {
  const d = a.d;
  if (d.straight) { delete d.straight; if (d.pts.length >= 6) d.shape = 'line'; } // 直線は角を残す(なめらかにしない)
  // テープの道具で、テープを軽く押しただけ: 新しく描かずに、そのテープをめくる・戻す
  if (d.tool === 'tape' && strokeScreenSize(d) < 6 && d.pts.length) {
    toggleTapeAt(a.v, d.pts[0], d.pts[1]);
    paintLive(a.v, ''); // 押しただけの小さなテープは残さない(外れた所を押したときも)
    return;
  }
  // 手ぶれ補正で遅れていた分を、ペンを離した位置まで足す
  if (a.raw && d.pts.length && !a.shaped) {
    const lx = d.pts[d.pts.length - 3], ly = d.pts[d.pts.length - 2];
    if (Math.hypot(a.raw[0] - lx, a.raw[1] - ly) > 0.3) d.pts.push(Math.round(a.raw[0] * 100) / 100, Math.round(a.raw[1] * 100) / 100, d.pts[d.pts.length - 1]);
  }
  // ペンでごしごし往復した: 下の線を消して、ごしごしの線は残さない
  // (判定は待たずにその場で済ませる。待つと、直後の「元に戻す」やノートを閉じる操作より保存が遅れる)
  const scrub = S.scribble && d.tool === 'pen' && !a.shaped && !a.ruler && !d.shape && scribblePlan(a);
  if (scrub) return eraseByScribble(a, scrub);
  // 図形補正がオンなら、ペンを離したときにも図形に整える(止めて整えたものはそのまま)。
  // 小さな線(画面上で 30px 未満。ふつうの大きさの字)は、止めたときだけ整える
  if (S.shapes && !a.shaped && d.pts.length && strokeScreenSize(d) >= 30) {
    const shape = recognizeShape(d.pts);
    if (debugOn) a.dbgShape = '離した: ' + (shape ? shape.type : '図形でない');
    if (shape) { d.pts = shape.pts; d.shape = shape.type; }
  }
  if (debugOn && d.pts.length) debugShape(a);
  if (!d.pts.length) return paintLive(a.v, '');
  pushUndo({ undo: [['stroke.del', { ids: [d.id] }]], redo: [['stroke.undel', { ids: [d.id] }]], pages: [a.v.pg.id] });
  // commit は最初に op をノートに反映するので、その直後に確定した線を足し、書いている最中の線を消す
  const saving = commit([mk('stroke.add', { s: d })]);
  appendStroke(a.v, d.id);
  paintLive(a.v, '');
  await saving;
}

// ペンでごしごし往復した線(js/scribble.js)なら、その範囲で消す線と残るかけら(消すものがなければ null)。
// ごしごしでも、下にペンの線がなければ null(ふつうの線として残す)。DOM の外の計算だけで、待たない
function scribblePlan(a) {
  const d = a.d, P = d.pts;
  // 画面上の px ÷ ページの単位(拡大ウインドウで書いたときは、そこでの見え方の倍率)
  const pad = a.zw && S.zw && $('#zoom-win .zw-pad');
  const k = pad ? pad.clientWidth / S.zw.w : S.zoom;
  // 書いていた時間(入力が取り消されて、つなぐのを待っていた間は数えない)
  const mids = SC.scribbleInfo(P, k, a.t0 ? (a.tEnd || performance.now()) - a.t0 : NaN);
  if (!mids) return null;
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (let i = 0; i < P.length; i += 3) { x0 = Math.min(x0, P[i]); x1 = Math.max(x1, P[i]); y0 = Math.min(y0, P[i + 1]); y1 = Math.max(y1, P[i + 1]); }
  const H = SC.hull(P), half = d.width / 2, step = Math.max(0.5, 2 / k);
  // 往復ごとの真ん中あたりの線(点の間も当たりを調べる。速く動かすと点がまばらになる)
  const runs = mids.map((parts) => parts.map((q) => ER.densify(q, step)));
  const crossed = new Set(); // 真ん中でペンの線と交わった・重なった往復の番号
  const cut = new Map();
  for (const st of strokesOf(S.note, a.v.pg.id)) {
    if (isItem(st.data)) continue;
    const sd = styleOf(st), m = half + sd.width / 2, b = st.bbox;
    if (b.x1 + st.off[0] < x0 - m || b.x0 + st.off[0] > x1 + m || b.y1 + st.off[1] < y0 - m || b.y0 + st.off[1] > y1 + m) continue;
    const base = new Array(sd.pts.length);
    for (let i = 0; i < base.length; i += 3) { base[i] = sd.pts[i] + st.off[0]; base[i + 1] = sd.pts[i + 1] + st.off[1]; base[i + 2] = sd.pts[i + 2]; }
    const pieces = SC.scribbleCut(ER.densify(base, step), H, m);
    if (!pieces) continue;
    // マスキングテープの所では消さない(テープの下に隠した線まで、見えないまま消してしまうので)
    if (sd.tool === 'tape') return null;
    if (!erasable(sd)) continue;
    cut.set(st.id, { d: sd, pieces, cut: true });
    // ごしごしの線が、往復の真ん中でペンの線と交わったか(蛍光ペンの帯の上に字を書いただけ・図形の中を塗っただけのときは消さない)
    if (sd.tool !== 'pen') continue;
    // bbox は太さの 1.5 倍ずつ広げてある(js/model.js bboxOf)ので、それを除いた大きさで見る
    const small = Math.max(b.x1 - b.x0, b.y1 - b.y0) - 3 * sd.width <= sd.width * 2 + 1;
    // 線に沿ってこする(交わらない)ときは、ペン先の中心が線のインクの上(細い線でも画面上で 1.2px 以内)を通ったかで見る
    const rOn = Math.max(0, 1.2 / k - sd.width / 2);
    const along = [], crossHere = new Set();
    runs.forEach((parts, j) => {
      for (const Q of parts) {
        // 交わったか。点(「・」)のような小さな線は交わりにくいので、真ん中が上を通ったかで見る
        if (small ? Q.some((_, i) => i % 3 === 0 && strokeHit(st, Q[i], Q[i + 1], half)) : SC.crosses(Q, sd.pts, st.off[0], st.off[1])) { crossed.add(j); crossHere.add(j); return; }
      }
      // 沿ってこすった: 往復の真ん中の6割以上が線の上
      let on = 0, all = 0;
      for (const Q of parts) for (let i = 0; i < Q.length; i += 3) { all++; if (strokeHit(st, Q[i], Q[i + 1], rOn)) on++; }
      if (all >= 3 && on >= all * 0.6) along.push(j);
    });
    // 沿ってこするのは、往復の半分以上がその線の上を通った(沿った・交わった)ときだけ数える
    // (太い枠の中を塗るとき、最初と最後の往復だけが枠の辺に沿うのでは消さない)
    if (along.length >= 2 && along.length + crossHere.size >= runs.length / 2) for (const j of along) crossed.add(j);
  }
  // 2本以上の往復で交わった・重なったときだけ消す
  return cut.size && crossed.size >= 2 ? cut : null;
}
// ごしごしで消すのを確定する(元に戻す記録は、待たずにその場で積む)
async function eraseByScribble(a, cut) {
  const done = finishPartialErase({ v: a.v, cut });
  const entry = S.undo[S.undo.length - 1];
  toast('こすった所の線を消しました', 4000, { label: '元に戻す', run: () => {
    if (S.undo[S.undo.length - 1] === entry) undo();
    else toast('あとで別の操作をしたので、ここからは戻せません。ツールバーの「元に戻す」を使ってください', 4000);
  } });
  await done;
}

// なぞった所だけ消したのを確定する: 当たった線を消し、残ったかけらを新しい線として足す
async function finishPartialErase(a) {
  paintLive(a.v, '');
  const cut = [...a.cut].filter(([, c]) => c.cut);
  if (!cut.length) return;
  const oldIds = [], ops = [], newIds = [];
  const selOld = new Set(), selNew = [];
  for (const [id, c] of cut) {
    oldIds.push(id);
    const inSel = S.sel && S.sel.ids.has(id);
    if (inSel) selOld.add(id);
    // ごく短いかけら(消しゴムの縁に残ったかす)は残さない
    for (const P of ER.keepPieces(c.pieces, minPiece(c.d))) {
      const nd = { ...ER.pieceData(c.d, P), id: newId() };
      newIds.push(nd.id);
      if (inSel) selNew.push(nd.id);
      ops.push(mk('stroke.add', { s: nd }));
    }
  }
  ops.unshift(mk('stroke.del', { ids: oldIds }));
  const undo = [['stroke.undel', { ids: oldIds }]], redo = [['stroke.del', { ids: oldIds }]];
  if (newIds.length) { undo.unshift(['stroke.del', { ids: newIds }]); redo.push(['stroke.undel', { ids: newIds }]); }
  pushUndo({ undo, redo, pages: [a.v.pg.id] });
  await commit(ops);
  // 投げ縄で選んでいた線を一部消したら、選択を残ったかけらに付け替える
  if (selOld.size && S.sel) {
    const ids = new Set([...S.sel.ids].filter((id) => !selOld.has(id)).concat(selNew));
    if (ids.size) S.sel = { pageId: S.sel.pageId, ids }; else clearSelection();
  }
  paintInk(a.v);
  if (S.sel) drawSelection();
  backFromEraser(a);
}

// 「消したら前の道具に戻す」がオンなら、消しゴムの道具で消し終えたときに前の道具へ戻す(ペンの消しゴムボタンのときは何もしない)
function backFromEraser(a) {
  if (!S.eraser.back || !a.byTool || S.tool !== 'eraser') return;
  setTool(S.prevTool && S.prevTool !== 'eraser' ? S.prevTool : 'pen');
}

// ページの手書き・画像・テキストを全部消す(元に戻せる)
async function clearPage(pg) {
  if (!pg) return;
  const ids = strokesOf(S.note, pg.id).map((st) => st.id);
  if (!ids.length) return toast('このページには消すものがありません');
  const n = pagesOf(S.note).findIndex((p) => p.id === pg.id) + 1;
  const ok = await askConfirm({ heading: `${n}ページ目を消去`, message: 'このページの手書き・画像・テキストをすべて消します(用紙と PDF は残ります)。あとで「元に戻す」で戻せます。', ok: '消去', danger: true });
  if (!ok) return;
  if (S.sel && S.sel.pageId === pg.id) clearSelection();
  pushUndo({ undo: [['stroke.undel', { ids }]], redo: [['stroke.del', { ids }]], pages: [pg.id] });
  await commit([mk('stroke.del', { ids })]);
  const v = S.views.get(pg.id);
  if (v) paintInk(v);
  // この消去だけを戻す(直後に別の操作をしていても、それは戻さない)
  toast(`${n}ページ目を消去しました`, 6000, { label: '元に戻す', run: async () => {
    pushUndo({ undo: [['stroke.del', { ids }]], redo: [['stroke.undel', { ids }]], pages: [pg.id] });
    await commit([mk('stroke.undel', { ids })]);
    const w = S.views.get(pg.id);
    if (w) paintInk(w);
  } });
}

// 図形のデータ(ペンの色・太さ・線の種類で描く)。小さすぎるときは null
function shapeData(a) {
  if (tooSmall(a.x0, a.y0, a.x1, a.y1, 3 / S.zoom)) return null;
  const pts = shapePts(S.pen.shape, a.x0, a.y0, a.x1, a.y1, S.pen.width);
  if (!pts.length) return null;
  const d = { id: a.did || (a.did = newId()), pageId: a.v.pg.id, tool: 'pen', color: S.pen.color, width: S.pen.width, pr: false, shape: S.pen.shape, pts };
  if (S.pen.dash) d.dash = S.pen.dash;
  return d;
}

// ---------- マスキングテープ ----------
// (x, y) にあるテープをめくる・戻す。テープがあれば true
function toggleTapeAt(v, x, y) {
  // 上から順に見て、テープより先に部品(付箋・画像など)に当たったら、テープはその下に隠れている
  let hit = null;
  for (const st of paintOrder(strokesOf(S.note, v.pg.id)).reverse()) {
    if (isItem(st.data)) { const r = itemRect(st.data, st.off); if (x >= r.x && x <= r.x + r.w && y >= r.y && y <= r.y + r.h) break; continue; }
    if (st.data.tool === 'tape' && strokeHit(st, x, y, 2 / S.zoom)) { hit = st; break; }
  }
  if (!hit) return false;
  if (S.revealed.has(hit.id)) S.revealed.delete(hit.id); else S.revealed.add(hit.id);
  paintInk(v);
  return true;
}
function tapeIds(pageOnly) {
  const ids = [];
  for (const pg of pageOnly ? [pageOnly] : pagesOf(S.note)) for (const st of strokesOf(S.note, pg.id)) if (st.data.tool === 'tape') ids.push(st.id);
  return ids;
}
// 蛍光ペンの道具の設定: 蛍光ペン / マスキングテープ、直線で描く、色、テープをまとめて操作
function markerPopover(anchor) {
  openPopover(anchor, (body, close) => {
    const head = document.createElement('div');
    head.className = 'lasso-head';
    head.innerHTML = '<span class="menu-cap">描くもの</span><div class="seg lasso-mode mk-mode" role="radiogroup" aria-label="描くもの"></div><p class="menu-note mk-note"></p>';
    const seg = head.querySelector('.mk-mode'), note = head.querySelector('.mk-note');
    const show = () => {
      for (const b of seg.children) { const on = b.dataset.v === S.markerMode; b.classList.toggle('on', on); b.setAttribute('aria-checked', on); }
      note.textContent = S.markerMode === 'tape' ? '下の文字を隠す暗記用の帯。押すとめくれて下が見えます' : '下の文字が透けて見えるペン';
    };
    for (const [v, label] of [['marker', '蛍光ペン'], ['tape', 'マスキングテープ']]) {
      const b = document.createElement('button');
      b.type = 'button'; b.dataset.v = v; b.textContent = label; b.setAttribute('role', 'radio');
      b.onclick = () => { S.markerMode = v; savePrefs(); show(); refreshToolbar(); };
      seg.appendChild(b);
    }
    show();
    const v = S.views.get(currentPage()?.id);
    const setAll = (ids, reveal) => { for (const id of ids) reveal ? S.revealed.add(id) : S.revealed.delete(id); for (const w of S.views.values()) if (w.ready) paintInk(w); };
    menu(body, [
      { el: head },
      { icon: 'pen', label: '直線で描く', id: 'mk-straight', on: S.straight, keepOpen: true, onClick: (b) => {
        S.straight = !S.straight;
        b.classList.toggle('checked', S.straight); b.setAttribute('aria-checked', S.straight); b.querySelector('.switch')?.classList.toggle('on', S.straight);
        savePrefs();
      } },
      { icon: 'palette', label: '色を選ぶ…', onClick: () => { const k = inkTool(); colorPopover($('#colors').querySelectorAll('.swatch')[Math.max(0, S[k].ci)], k, Math.max(0, S[k].ci)); } },
      '-',
      { icon: 'tape', label: 'テープを全部めくる', onClick: () => setAll(tapeIds(), true) },
      { icon: 'tape', label: 'テープを全部戻す', onClick: () => setAll(tapeIds(), false) },
      { icon: 'trash', label: 'このページのテープをすべて削除…', danger: true, disabled: !v, onClick: async () => {
        const ids = tapeIds(v.pg);
        if (!ids.length) return toast('このページにテープはありません');
        if (!(await askConfirm({ heading: 'テープをすべて削除', message: `このページのマスキングテープ ${ids.length} 本を削除します。あとで「元に戻す」で戻せます。`, ok: '削除', danger: true }))) return;
        pushUndo({ undo: [['stroke.undel', { ids }]], redo: [['stroke.del', { ids }]], pages: [v.pg.id] });
        await commit([mk('stroke.del', { ids })]);
        paintInk(v);
      } },
    ], close);
  });
}

// ---------- テキストボックス ----------
// 背景と枠の組み合わせ(テキストボックスのスタイル)
const TEXT_BGS = {
  none: { label: 'なし', fill: null, border: null },
  box: { label: '枠', fill: null, border: { w: 1, color: '#374151' } },
  white: { label: '白', fill: '#ffffff', border: { w: 1, color: '#d1d5db' } },
  yellow: { label: '黄', fill: '#fef08a', border: null },
  pink: { label: '桃', fill: '#fbcfe8', border: null },
  blue: { label: '水色', fill: '#bfdbfe', border: null },
  green: { label: '緑', fill: '#bbf7d0', border: null },
  gray: { label: '灰', fill: '#e5e7eb', border: null },
};
const TEXT_FONTS = [['', '標準'], ['serif', '明朝'], ['mono', '等幅']];
// いま変える対象: 書いている途中ならそのテキストボックス、そうでなければ新しく置くときの設定
const textState = () => (S.edit ? S.edit.d : S.text);

// ---------- 付箋 ----------
const STICKY_COLORS = ['#fca5a5', '#fdba74', '#fef08a', '#bbf7d0', '#99f6e4', '#bfdbfe', '#ddd6fe', '#fbcfe8', '#e5e7eb', '#ffffff'];
const STICKY_NAMES = { '#fca5a5': '赤', '#fdba74': '橙', '#fef08a': '黄', '#bbf7d0': '緑', '#99f6e4': '青緑', '#bfdbfe': '水色', '#ddd6fe': '紫', '#fbcfe8': '桃', '#e5e7eb': '灰', '#ffffff': '白' };
const STICKY_SIZE = 140; // 付箋の一辺(pt)
// 付箋か(この道具で貼ったもの・GoodNotes から取り込んだもの。取り込んだ付箋は下の小さな文字 foot で見分ける)
const isSticky = (d) => !!(d && (d.sticky || d.foot));
// 付箋の色を全部並べる(スマホ幅ではツールバーに今の色だけを出すので、押したらこれを出す)
function stickyColorPopover(anchor) {
  openPopover(anchor, (body, close) => {
    body.classList.add('palette');
    const cur = S.edit && isSticky(S.edit.d) ? S.edit.d.fill : S.sticky.color;
    body.innerHTML = `<div class="pal-grid sticky-grid">${STICKY_COLORS.map((c) => `<button type="button" class="pal-c${c === cur ? ' on' : ''}" data-c="${c}" style="--c:${c}" title="${STICKY_NAMES[c]}" aria-label="付箋の色: ${STICKY_NAMES[c]}" aria-pressed="${c === cur}"></button>`).join('')}</div>`;
    body.querySelectorAll('.pal-c').forEach((b) => (b.onclick = () => { setStickyColor(b.dataset.c); close(); }));
  }, { onClose: () => S.edit?.ta.focus() });
}
function placeSticky(v, x, y) {
  const s = Math.min(STICKY_SIZE, v.pg.w - 8, v.pg.h - 8);
  const x0 = Math.max(4, Math.min(x - s / 2, v.pg.w - s - 4)), y0 = Math.max(4, Math.min(y - s / 2, v.pg.h - s - 4));
  const now = new Date();
  const d = {
    tool: 'text', sticky: true, text: '', size: 14, font: '', color: '#1f2937', pad: 10, padT: 10, wrap: true, width: 0,
    fill: S.sticky.color, radius: 2, foot: `${now.getMonth() + 1}/${now.getDate()}`,
    border: S.sticky.color === '#ffffff' ? { w: 1, color: '#d1d5db' } : undefined,
    pts: cornerPts(x0, y0, s, s),
  };
  if (!d.border) delete d.border;
  openTextEditor(v, null, d);
}
// 付箋の色: 書いている途中の付箋ならその付箋に、そうでなければ次に貼る付箋に
function setStickyColor(c) {
  if (S.edit && isSticky(S.edit.d)) {
    const d = S.edit.d;
    d.fill = c;
    if (c === '#ffffff') d.border = { w: 1, color: '#d1d5db' }; else delete d.border;
    styleTextEditor();
    S.edit.ta.focus();
  } else {
    S.sticky.color = c;
    savePrefs();
  }
  refreshToolbar();
}

// テキストボックスのデータを、文字の設定から作る(位置と幅はあとで決める)
function textData(t) {
  const bg = TEXT_BGS[t.bg] || TEXT_BGS.none;
  const pad = Math.round(t.size * 0.35 * 100) / 100;
  const d = { tool: 'text', text: '', size: t.size, font: t.font || '', color: t.color, pad, padT: pad, wrap: true, width: 0, bg: t.bg || 'none' };
  if (bg.fill) d.fill = bg.fill;
  if (bg.border) d.border = { ...bg.border };
  if (bg.fill || bg.border) d.radius = 4;
  for (const k of ['bold', 'italic', 'underline', 'strike']) if (t[k]) d[k] = true;
  if (t.align === 'center' || t.align === 'right') d.align = t.align;
  return d;
}

// テキストの道具で押した: 文字があればそれを書き直す、なければ新しく置く
function textTap(v, x, y) {
  const hit = itemAt(v, x, y, (d) => d.tool === 'text');
  if (hit) return openTextEditor(v, hit);
  if (S.tool === 'sticky') return placeSticky(v, x, y);
  const d = textData(S.text);
  // 幅: 押した所からページの右端の少し手前まで(最大 260pt、最小 80pt)
  const w = Math.max(80, Math.min(260, v.pg.w - x - 12));
  const x0 = Math.max(4, Math.min(x, v.pg.w - w - 4));
  d.pts = cornerPts(x0, y - d.size * 0.6, w, d.size * LINE_HEIGHT + d.pad * 2);
  openTextEditor(v, null, d);
}

// 書く画面: ページの上に文字を打つ欄を重ねる(見た目は保存したときと同じになるようにそろえる)
function openTextEditor(v, st, d0) {
  if (S.edit) commitText();
  clearSelection();
  const d = st ? { ...styleOf(st) } : d0;
  if (st) { // ずれ(off)を足し込んで、書き直したら新しいテキストボックスとして置く
    const r = itemRect(d, st.off);
    d.pts = cornerPts(r.x, r.y, r.w, r.h);
    if (!d.bg) d.bg = Object.keys(TEXT_BGS).find((k) => (TEXT_BGS[k].fill || null) === (d.fill || null) && !!TEXT_BGS[k].border === !!d.border) || 'none';
  }
  const ta = document.createElement('textarea');
  ta.className = 'text-editor';
  ta.rows = 1;
  ta.value = d.text || '';
  ta.setAttribute('aria-label', 'テキスト');
  ta.spellcheck = false;
  v.el.appendChild(ta);
  // 取り込んだテキスト(bg なし)は、書き直しても元の枠の高さより小さくしない(付箋などの見た目を保つ)
  // 付箋は四角のまま(文字が少なくても小さくしない)
  // 辺のつまみで文字より高くした枠も、その高さを保つ
  const keep = isSticky(d) || (st && !st.data.bg) || (st && itemRect(d).h > textHeight(d) + 1) ? itemRect(d).h : 0;
  S.edit = { v, id: st ? st.id : null, d, ta, keepH: keep, orig: st ? textKey(styleOf(st)) : null, noteId: S.note.id };
  if (st) paintInk(v, new Set([st.id])); // 書き直している間は、元の文字を隠す
  ta.addEventListener('input', () => { d.text = ta.value; sizeTextEditor(); });
  ta.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !e.isComposing) { e.preventDefault(); commitText(); } // 変換中の Esc は変換の取り消しに使う
    e.stopPropagation(); // 文字を打っている間は、P・E などのショートカットを効かせない
  });
  styleTextEditor();
  refreshToolbar();
  ta.focus();
  ta.setSelectionRange(ta.value.length, ta.value.length);
}

function styleTextEditor() {
  const ed = S.edit;
  if (!ed) return;
  const { d, ta } = ed, z = S.zoom, r = itemRect(d);
  Object.assign(ta.style, {
    left: r.x * z + 'px', top: r.y * z + 'px', width: r.w * z + 'px',
    font: `${d.italic ? 'italic ' : ''}${d.bold ? 'bold ' : ''}${d.size * z}px ${fontFamily(d)}`,
    lineHeight: String(LINE_HEIGHT), color: d.color, textAlign: d.align || 'left',
    padding: `${(d.padT ?? d.pad) * z}px ${d.pad * z}px ${d.pad * z}px`,
    background: d.fill || 'rgba(255,255,255,.6)', borderRadius: (d.radius || 0) * z + 'px',
    textDecoration: [d.underline && 'underline', d.strike && 'line-through'].filter(Boolean).join(' ') || 'none',
    whiteSpace: d.wrap === false ? 'pre' : 'pre-wrap',
    boxShadow: d.border ? `inset 0 0 0 ${Math.max(1, d.border.w * z)}px ${d.border.color}` : 'none',
  });
  sizeTextEditor();
}
function sizeTextEditor() {
  const ta = S.edit?.ta;
  if (!ta) return;
  ta.style.height = 'auto';
  // 付箋・取り込んだテキストは、書いている間も元の大きさより小さくしない
  ta.style.height = Math.max(ta.scrollHeight, (S.edit.keepH || 0) * S.zoom) + 'px';
}

// 書き終える: 空なら置かない(書き直しなら消す)。高さは文字に合わせる
async function commitText() {
  const ed = S.edit;
  if (!ed) return;
  S.edit = null;
  const { v, d, ta, id } = ed;
  // 先にフォーカスを外して、変換中の文字を確定させてから読む。欄を消すのは少しあとにする
  // (iPad で変換中・キーボードが出ている間に、フォーカスのある欄をすぐ消すと、アプリが落ちることがある)
  try { ta.blur(); } catch {}
  ta.readOnly = true;
  ta.classList.add('closing');
  setTimeout(() => ta.remove(), 250);
  refreshToolbar();
  try {
    await saveText(ed);
  } finally {
    // 書いている間にほかの端末の変更が届いていたら、保存し終えてから描き直す(もう次の欄を書いているなら、それを書き終えてから)
    if (ed.remote) {
      if (S.edit) S.edit.remote = true;
      else if (S.note && S.note.id === ed.noteId) await onRemoteChange(new Set([ed.noteId]));
    }
  }
}
async function saveText(ed) {
  const { v, d, ta, id } = ed;
  const text = (ta.value || '').replace(/\s+$/, '');
  const old = id && S.note.strokes.get(id);
  const oldText = old ? styleOf(old).text : null;
  // 付箋は、何も書かずに閉じても・書き直しで空にしても貼ったまま(消すときは投げ縄で)
  if (!text && !isSticky(d)) {
    if (old) {
      pushUndo({ undo: [['stroke.undel', { ids: [id] }]], redo: [['stroke.del', { ids: [id] }]], pages: [v.pg.id] });
      await commit([mk('stroke.del', { ids: [id] })]);
    }
    paintInk(v);
    return;
  }
  d.text = text;
  const r = itemRect(d);
  d.pts = cornerPts(r.x, r.y, r.w, Math.max(ed.keepH || 0, textHeight({ ...d })));
  // 何も変えずに閉じたときは、記録しない(移動していない・文字と見た目が同じ)
  if (old && oldText === text && ed.orig === textKey(d) && !old.off[0] && !old.off[1]) { paintInk(v); return; }
  const nd = { ...d, id: newId(), pageId: v.pg.id };
  const ops = [mk('item.add', { s: nd })];
  let undo = [['stroke.del', { ids: [nd.id] }]], redo = [['stroke.undel', { ids: [nd.id] }]];
  if (old) {
    ops.unshift(mk('stroke.del', { ids: [id] }));
    undo = [...undo, ['stroke.undel', { ids: [id] }]];
    redo = [['stroke.del', { ids: [id] }], ...redo];
  }
  pushUndo({ undo, redo, pages: [v.pg.id] });
  await commit(ops);
  paintInk(v);
}
// 文字と見た目の比べ方(項目の順番・bg の有無に左右されないように、決まった項目だけを並べる)
const TEXT_KEYS = ['text', 'size', 'font', 'color', 'fill', 'radius', 'pad', 'padT', 'wrap', 'bold', 'italic', 'underline', 'strike', 'align'];
const textKey = (d) => JSON.stringify([...TEXT_KEYS.map((k) => d[k] ?? null), d.border ? [d.border.w, d.border.color] : null]);

// 文字の設定を変えた: 書いている途中ならその場に、そうでなければ次に置く文字に使う
function setTextProp(patch) {
  const t = textState();
  Object.assign(t, patch);
  if (S.edit) {
    const d = S.edit.d;
    if ('bg' in patch) {
      const bg = TEXT_BGS[patch.bg] || TEXT_BGS.none;
      delete d.fill; delete d.border; delete d.radius;
      if (bg.fill) d.fill = bg.fill;
      if (bg.border) d.border = { ...bg.border };
      if (bg.fill || bg.border) d.radius = 4;
    }
    if ('size' in patch) d.pad = d.padT = Math.round(patch.size * 0.35 * 100) / 100;
    for (const k of ['bold', 'italic', 'underline', 'strike']) if (!d[k]) delete d[k];
    if (!d.align) delete d.align;
    styleTextEditor();
    S.edit.ta.focus();
  } else savePrefs();
  refreshToolbar();
}

function textColorPopover(anchor) {
  openPopover(anchor, (body, close) => {
    body.classList.add('palette');
    const cur = textState().color;
    body.innerHTML = `<div class="pal-grid">${PEN_PALETTE.map((c) => `<button type="button" class="pal-c${c === cur ? ' on' : ''}" data-c="${c}" style="--c:${c}" title="${colorName(c)}" aria-label="${colorName(c)}" aria-pressed="${c === cur}"></button>`).join('')}</div>`;
    body.querySelectorAll('.pal-c').forEach((b) => (b.onclick = () => { setTextProp({ color: b.dataset.c }); close(); }));
    const custom = document.createElement('label');
    custom.className = 'cp-more';
    custom.innerHTML = `<input type="color" value="${isHex(cur) ? cur : '#000000'}" aria-label="ほかの色"><span>ほかの色…</span>`;
    custom.querySelector('input').oninput = (e) => setTextProp({ color: e.target.value });
    custom.querySelector('input').onchange = () => close();
    body.appendChild(custom);
  }, { onClose: () => S.edit?.ta.focus() });
}

function textStylePopover(anchor) {
  openPopover(anchor, (body) => {
    body.classList.add('text-pop');
    body.innerHTML = `<label class="pp-row"><span>大きさ</span><input type="range" min="8" max="72" step="1" class="tp-size" aria-label="文字の大きさ"><output></output></label>
      <span class="menu-cap">書体</span><div class="seg lasso-mode tp-font" role="radiogroup" aria-label="書体"></div>
      <span class="menu-cap">文字の飾り</span><div class="seg lasso-mode tp-deco"></div>
      <span class="menu-cap">揃え</span><div class="seg lasso-mode tp-align" role="radiogroup" aria-label="揃え"></div>
      <span class="menu-cap">背景と枠</span><div class="tp-bgs"></div>`;
    const size = body.querySelector('.tp-size');
    const show = () => {
      const t = textState();
      size.value = t.size; size.nextElementSibling.textContent = Math.round(t.size) + 'pt';
      for (const b of body.querySelectorAll('[data-font]')) { const on = (t.font || '') === b.dataset.font; b.classList.toggle('on', on); b.setAttribute('aria-checked', on); }
      for (const b of body.querySelectorAll('[data-deco]')) { const on = !!t[b.dataset.deco]; b.classList.toggle('on', on); b.setAttribute('aria-pressed', on); }
      for (const b of body.querySelectorAll('[data-align]')) { const on = (t.align || '') === b.dataset.align; b.classList.toggle('on', on); b.setAttribute('aria-checked', on); }
      for (const b of body.querySelectorAll('[data-bg]')) { const on = (t.bg || 'none') === b.dataset.bg; b.classList.toggle('on', on); b.setAttribute('aria-pressed', on); }
    };
    const add = (sel, attr, items, onClick) => {
      const box = body.querySelector(sel);
      for (const [v, label, extra] of items) {
        const b = document.createElement('button');
        b.type = 'button'; b.dataset[attr] = v; b.innerHTML = label;
        if (extra) b.setAttribute('aria-label', extra);
        b.onclick = () => { onClick(v); show(); };
        box.appendChild(b);
      }
    };
    add('.tp-font', 'font', TEXT_FONTS, (v) => setTextProp({ font: v }));
    add('.tp-deco', 'deco', [['bold', '<b>B</b>', '太字'], ['italic', '<i>I</i>', '斜体'], ['underline', '<u>U</u>', '下線'], ['strike', '<s>S</s>', '取り消し線']],
      (k) => setTextProp({ [k]: !textState()[k] }));
    add('.tp-align', 'align', [['', '左'], ['center', '中央'], ['right', '右']], (v) => setTextProp({ align: v }));
    const bgs = body.querySelector('.tp-bgs');
    for (const [k, bg] of Object.entries(TEXT_BGS)) {
      const b = document.createElement('button');
      b.type = 'button'; b.className = 'tp-bg'; b.dataset.bg = k; b.title = bg.label; b.setAttribute('aria-label', '背景と枠: ' + bg.label);
      b.style.background = bg.fill || 'transparent';
      if (bg.border) b.style.boxShadow = `inset 0 0 0 1.5px ${bg.border.color}`;
      if (k === 'none') b.textContent = '∅';
      b.onclick = () => { setTextProp({ bg: k }); show(); };
      bgs.appendChild(b);
    }
    size.oninput = () => { setTextProp({ size: +size.value }); show(); };
    show();
  }, { onClose: () => { if (S.edit) S.edit.ta.focus(); else savePrefs(); } });
}

// ---------- 画像を入れる ----------
const IMG_MAX_PX = 2400; // これより大きい写真は縮めて保存する(同期の容量と読み込みの速さのため)
// 画像を読み込み、必要なら縮めて、この端末に保存する。{ hash, mime, w, h }(w・h は画素)
const IMG_MAX_BYTES = 30 * 1024 * 1024; // これより大きいファイルは読み込まない(端末のメモリが足りなくなるのを避ける)
const SHOWABLE = ['image/png', 'image/jpeg', 'image/gif', 'image/webp'];
async function storeImage(file) {
  if (file.size > IMG_MAX_BYTES) throw new Error(`画像が大きすぎます(${Math.round(file.size / 1048576)}MB)。30MB までにしてください`);
  let bmp;
  try { bmp = await createImageBitmap(file); } catch { throw new Error('画像を読み込めませんでした'); }
  let { width: w, height: h } = bmp;
  let blob = file, mime = file.type;
  try {
    const big = Math.max(w, h) > IMG_MAX_PX;
    // 大きすぎるものと、ブラウザでそのまま表示できない形式(HEIC など)は、キャンバスで描き直して保存する。
    // 透明がありうる形式(PNG・GIF・WebP)は PNG に、それ以外は JPEG にする。GIF・WebP はそのままなら動きも残る
    if (big || !SHOWABLE.includes(mime)) {
      const k = big ? IMG_MAX_PX / Math.max(w, h) : 1;
      w = Math.round(w * k); h = Math.round(h * k);
      const c = document.createElement('canvas');
      c.width = w; c.height = h;
      c.getContext('2d').drawImage(bmp, 0, 0, w, h);
      mime = ['image/png', 'image/gif', 'image/webp'].includes(mime) ? 'image/png' : 'image/jpeg';
      blob = await new Promise((res) => c.toBlob(res, mime, 0.9));
      if (!blob) throw new Error('画像を保存できませんでした');
    }
  } finally {
    bmp.close?.();
  }
  const buf = await blob.arrayBuffer();
  const hash = await sha256(buf);
  if (!(await db.hasFile(hash))) await db.putFile({ hash, name: file.name || `image.${mime.split('/')[1]}`, type: mime, data: new Blob([buf], { type: mime }) });
  return { hash, mime, w, h };
}

// 画像をページに置く。place を省くと、いま見ているページの見えている所の真ん中に置く
async function insertImages(files, place) {
  if (!S.note) return;
  const v = place?.v || S.views.get(currentPage()?.id);
  if (!v) return;
  toast(files.length > 1 ? `${files.length}枚の画像を入れています…` : '画像を入れています…', 30000);
  let cx, cy;
  if (place?.at) [cx, cy] = place.at;
  else {
    // 見えている範囲の真ん中(ページの中に収める)
    const sc = $('#scroller').getBoundingClientRect(), r = v.el.getBoundingClientRect();
    cx = Math.min(Math.max(((sc.left + sc.right) / 2 - r.left) / S.zoom, 0), v.pg.w);
    cy = Math.min(Math.max(((sc.top + sc.bottom) / 2 - r.top) / S.zoom, 0), v.pg.h);
  }
  const ops = [], ids = new Set();
  let n = 0, failed = '';
  for (const f of files) {
    let im;
    try { im = await storeImage(f); } catch (e) { failed = e.message || '画像を入れられませんでした'; continue; }
    // 大きさ: ページの幅の 60% まで(小さい画像は 1px = 0.75pt の原寸)
    const maxW = v.pg.w * 0.6, maxH = v.pg.h * 0.6;
    const k = Math.min(1, maxW / (im.w * 0.75), maxH / (im.h * 0.75));
    const w = im.w * 0.75 * k, h = im.h * 0.75 * k;
    const x = Math.max(0, Math.min(cx - w / 2 + n * 16, v.pg.w - w)), y = Math.max(0, Math.min(cy - h / 2 + n * 16, v.pg.h - h));
    const d = { id: newId(), pageId: v.pg.id, tool: 'image', hash: im.hash, mime: im.mime, pts: cornerPts(x, y, w, h), width: 0, color: '#000000' };
    ops.push(mk('item.add', { s: d }));
    ids.add(d.id);
    n++;
  }
  if (!ops.length) { toast(failed || '画像を入れられませんでした', 5000); return; }
  pushUndo({ undo: [['stroke.del', { ids: [...ids] }]], redo: [['stroke.undel', { ids: [...ids] }]], pages: [v.pg.id] });
  await commit(ops);
  paintInk(v);
  // 一部だけ入れられなかったときは、その理由を残して見せる
  if (failed) toast(`入れられなかった画像があります: ${failed}`, 6000);
  else $('#toast').hidden = true;
  // 入れた画像を選んだ状態にして、すぐ動かす・大きさを変えられるようにする
  S.tool = 'lasso';
  savePrefs();
  S.sel = { pageId: v.pg.id, ids };
  refreshToolbar();
  drawSelection();
}

// ---------- 投げ縄の選択 ----------
function selectionBox() {
  if (!S.sel) return null;
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const id of S.sel.ids) {
    const st = S.note.strokes.get(id);
    if (!st || !st.alive) continue;
    const b = st.bbox;
    x0 = Math.min(x0, b.x0 + st.off[0]); y0 = Math.min(y0, b.y0 + st.off[1]);
    x1 = Math.max(x1, b.x1 + st.off[0]); y1 = Math.max(y1, b.y1 + st.off[1]);
  }
  return x0 === Infinity ? null : { x0, y0, x1, y1 };
}

function drawSelection(dx = 0, dy = 0) {
  document.querySelectorAll('.sel-box, .sel-angle').forEach((el) => el.remove());
  if (!S.sel) return;
  const v = S.views.get(S.sel.pageId);
  const b = selectionBox();
  if (!v || !b) { S.sel = null; return; }
  S.sel.box = b;
  const el = document.createElement('div');
  el.className = 'sel-box';
  const z = S.zoom;
  Object.assign(el.style, { left: (b.x0 + dx) * z + 'px', top: (b.y0 + dy) * z + 'px', width: (b.x1 - b.x0) * z + 'px', height: (b.y1 - b.y0) * z + 'px' });
  // 枠が画面の上にはみ出すときは、ボタンの列を枠の下に出す
  const below = (b.y0 + dy) * z < 56;
  // 部品(画像・テキストボックス・付箋)を1つだけ選んでいるとき: 辺のつまみで幅・高さを変えられる。
  // 部品は傾けられないので、回転のつまみは出さない
  const one = singleItem();
  el.classList.toggle('one-item', !!one);
  el.innerHTML = `<div class="sel-bar${below && !one ? ' below' : ''}${below && one ? ' below one' : ''}"><span class="sel-label">${selLabel()}</span>`
    + '<button data-a="cut">切り取り</button><button data-a="copy">コピー</button><button data-a="dup">複製</button>'
    + '<button data-a="order" aria-haspopup="menu">重ね順</button>'
    + '<button data-a="del" class="danger">削除</button><button data-a="off" aria-label="選択解除" title="選択解除">✕</button></div>'
    + ['nw', 'ne', 'se', 'sw'].map((c) => `<span class="sel-h sel-${c}" data-h="${c}" title="${one && one.data.tool === 'text' ? 'ドラッグで文字ごと拡大・縮小' : 'ドラッグで拡大・縮小'}"></span>`).join('')
    + (one
      ? ['n', 'e', 's', 'w'].map((c) => `<span class="sel-h sel-edge sel-${c}" data-h="${c}" title="${c === 'e' || c === 'w' ? 'ドラッグで幅を変える' : 'ドラッグで高さを変える'}"></span>`).join('')
      : '<span class="sel-rot-line"></span><span class="sel-h sel-rot" data-h="rot" title="ドラッグで回転"></span>');
  el.querySelector('[data-a=order]').onclick = (ev) => orderMenu(ev.currentTarget);
  el.querySelector('[data-a=cut]').onclick = cutSelection;
  el.querySelector('[data-a=copy]').onclick = copySelection;
  el.querySelector('[data-a=del]').onclick = deleteSelection;
  el.querySelector('[data-a=dup]').onclick = duplicateSelection;
  el.querySelector('[data-a=off]').onclick = clearSelection;
  v.el.appendChild(el);
  // ボタンの列がページの左右からはみ出すときは、内側へずらす
  const bar = el.querySelector('.sel-bar');
  const left = (b.x0 + dx) * z, pw = v.el.clientWidth, bw = bar.offsetWidth;
  if (left + bw > pw - 4) bar.style.left = Math.max(-left + 4, pw - 4 - left - bw) + 'px';
  if (left < 4) bar.style.left = 4 - left + 'px';
}

// 選んでいるのが部品1つだけなら、その部品
function singleItem() {
  if (!S.sel || S.sel.ids.size !== 1) return null;
  const st = S.note.strokes.get([...S.sel.ids][0]);
  return st && st.alive && isItem(st.data) ? st : null;
}

// (x, y) にある部品のうち、いちばん上に描かれているもの。ok で種類を絞れる
function itemAt(v, x, y, ok = () => true) {
  const list = paintOrder(strokesOf(S.note, v.pg.id));
  for (let i = list.length - 1; i >= 0; i--) {
    const st = list[i], d = st.data;
    if (!isItem(d) || !ok(d)) continue;
    const r = itemRect(d, st.off);
    if (x >= r.x && x <= r.x + r.w && y >= r.y && y <= r.y + r.h) return st;
  }
  return null;
}

// ---------- 部品の幅・高さを変える(辺のつまみ) ----------
const MIN_ITEM = 16; // いちばん小さい幅・高さ(pt)
// つまみを (dx, dy) 動かしたときの四角。向かいの辺は動かさない。
// テキストボックス・付箋は文字の大きさを変えずに枠だけを変え、高さは文字が全部入るよう広げる
function resizedRect(a, dx, dy) {
  const r = a.r0, d = styleOf(a.st), text = d.tool === 'text';
  const minW = text ? Math.max(MIN_ITEM, (d.size || 16) + (d.pad || 0) * 2) : MIN_ITEM;
  let { x, y, w, h } = r;
  if (a.edge === 'e') w = Math.max(minW, r.w + dx);
  if (a.edge === 'w') { w = Math.max(minW, r.w - dx); x = r.x + r.w - w; }
  if (a.edge === 's') h = Math.max(MIN_ITEM, r.h + dy);
  if (a.edge === 'n') { h = Math.max(MIN_ITEM, r.h - dy); y = r.y + r.h - h; }
  if (text) {
    const need = textHeight({ ...d, pts: cornerPts(x, y, w, h) });
    // アプリで置いたテキストボックスは、幅を変えたら高さを文字に合わせる。付箋・取り込んだテキストは小さくしない
    const keep = isSticky(d) || !d.bg;
    if (a.edge === 'e' || a.edge === 'w') h = keep ? Math.max(r.h, need) : need;
    else if (h < need) { h = need; if (a.edge === 'n') y = r.y + r.h - h; }
  }
  return { x, y, w, h };
}
function resizedData(a, st = a.st) {
  const r = a.r;
  return { ...styleOf(st), pts: cornerPts(r.x, r.y, r.w, r.h) };
}
// 途中経過: 元の部品を隠して、変えたあとの形を上に重ねて見せる
function previewResize(a) {
  if (!S.sel || !a.r) return;
  paintInk(a.v, new Set([a.st.id]));
  paintLive(a.v, itemSvg('resizing', resizedData(a)));
  const box = document.querySelector('.sel-box'), z = S.zoom;
  if (box) {
    box.classList.add('busy');
    Object.assign(box.style, { left: a.r.x * z + 'px', top: a.r.y * z + 'px', width: a.r.w * z + 'px', height: a.r.h * z + 'px' });
  }
}
// 確定: 元の部品を消して、新しい大きさの部品を足す(拡大縮小と同じ記録のしかた。古いバージョンでも同じ形に見える)
async function finishResize(a) {
  const v = a.v, st = S.note.strokes.get(a.st.id), r = a.r, r0 = a.r0; // 途中でほかの端末の変更が届いても、今の状態を見る
  paintLive(v, '');
  if (!S.sel || !st || !st.alive || (Math.abs(r.w - r0.w) < 0.5 && Math.abs(r.h - r0.h) < 0.5 && Math.abs(r.x - r0.x) < 0.5 && Math.abs(r.y - r0.y) < 0.5)) {
    paintInk(v);
    drawSelection();
    return;
  }
  const nd = { ...resizedData(a, st), id: newId() };
  pushUndo({
    undo: [['stroke.del', { ids: [nd.id] }], ['stroke.undel', { ids: [st.id] }]],
    redo: [['stroke.del', { ids: [st.id] }], ['stroke.undel', { ids: [nd.id] }]],
    pages: [v.pg.id],
    sel: { undo: [st.id], redo: [nd.id] },
  });
  await commit([mk('stroke.del', { ids: [st.id] }), mk('item.add', { s: nd })]);
  S.sel = { pageId: v.pg.id, ids: new Set([nd.id]) };
  paintInk(v);
  drawSelection();
}

// ---------- 重ね順(最前面・最背面) ----------
function orderMenu(anchor) {
  openPopover(anchor, (body, close) => menu(body, [
    { icon: 'up', label: '最前面へ', attrs: { 'data-order': 'front' }, onClick: () => reorderSelection(true) },
    { icon: 'down', label: '最背面へ', attrs: { 'data-order': 'back' }, onClick: () => reorderSelection(false) },
  ], close));
}
// 選んだものを、ページのいちばん上(前)・いちばん下(後ろ)へ。
// 元のものを消して、重ね順(z)を付けた写しを足す(新しい種類の op を足さないので、古いバージョンでも消えたり重なったりしない。
// z を知らない古いバージョンでは、部品は今までどおり手書きの下に出る)
async function reorderSelection(front) {
  if (!S.sel) return;
  const pid = S.sel.pageId, v = S.views.get(pid);
  const all = paintOrder(strokesOf(S.note, pid));
  const sel = all.filter((st) => S.sel.ids.has(st.id));
  if (!sel.length || !v) return;
  const rest = all.filter((st) => !S.sel.ids.has(st.id));
  const n = sel.length;
  if ((front ? all.slice(-n) : all.slice(0, n)).every((st) => S.sel.ids.has(st.id))) {
    toast(front ? 'すでにいちばん前にあります' : 'すでにいちばん後ろにあります');
    return;
  }
  const layers = rest.map((st) => layerOf(st.data));
  // 前へ: 手書きと同じ段(1)以上の、いちばん上の段。同じ段の中では新しく足したものが上になる。
  // このあとに書いた線は、さらにその上に重なる
  const z = front ? Math.max(1, ...layers) : Math.min(0, ...layers) - 1;
  const oldIds = [], ops = [], newIds = new Set();
  for (const st of sel) { // 今の重なりの順のまま足す(選んだものどうしの上下は変えない)
    const nd = { ...TF.transformData(styleOf(st), st.off, TF.IDENTITY), id: newId(), z };
    if (!isItem(nd) && z === 1) delete nd.z; // 線のふだんの段
    oldIds.push(st.id);
    newIds.add(nd.id);
    ops.push(mk(addType(nd), { s: nd }));
    if (S.revealed.has(st.id)) S.revealed.add(nd.id); // めくったテープはめくったまま
  }
  ops.unshift(mk('stroke.del', { ids: oldIds }));
  const nids = [...newIds];
  pushUndo({
    undo: [['stroke.del', { ids: nids }], ['stroke.undel', { ids: oldIds }]],
    redo: [['stroke.del', { ids: oldIds }], ['stroke.undel', { ids: nids }]],
    pages: [pid],
    sel: { undo: oldIds, redo: nids },
  });
  await commit(ops);
  S.sel = { pageId: pid, ids: newIds };
  paintInk(v);
  drawSelection();
}

// 押した所が、選んでいる枠の中か(指で動かすときに使う。細い線だけを選んだときもつかめるよう、少し広めに見る)
function inSelection(e) {
  const b = S.sel?.box, pageEl = e.target.closest?.('.page');
  if (!b || !pageEl || pageEl.dataset.id !== S.sel.pageId) return false;
  const v = S.views.get(S.sel.pageId);
  if (!v || !v.ready) return false;
  const [x, y] = pagePoint(v, e), m = 12 / S.zoom;
  return x >= b.x0 - m && x <= b.x1 + m && y >= b.y0 - m && y <= b.y1 + m;
}

function selLabel() {
  let n = 0, k = 0;
  for (const id of S.sel.ids) { if (isItem(S.note.strokes.get(id)?.data)) k++; else n++; }
  return k ? (n ? `${n}本の線と${k}個の画像・テキストを選択中` : `${k}個の画像・テキストを選択中`) : `${n}本を選択中`;
}

function clearSelection() {
  const had = !!S.sel;
  S.sel = null;
  document.querySelectorAll('.sel-box, .sel-angle').forEach((el) => el.remove());
  if (had) refreshToolbar();
}

async function deleteSelection() {
  if (!S.sel) return;
  const ids = [...S.sel.ids].filter((id) => S.note.strokes.get(id)?.alive), pid = S.sel.pageId;
  if (!ids.length) return clearSelection();
  pushUndo({ undo: [['stroke.undel', { ids }]], redo: [['stroke.del', { ids }]], pages: [pid] });
  await commit([mk('stroke.del', { ids })]);
  clearSelection();
  const v = S.views.get(pid);
  if (v) paintInk(v);
}

async function duplicateSelection() {
  if (!S.sel) return;
  const pid = S.sel.pageId;
  const ops = [], ids = new Set();
  for (const id of S.sel.ids) {
    const st = S.note.strokes.get(id);
    if (!st || !st.alive || !st.data) continue; // 元に戻して消えた線は複製しない
    const d = styleOf(st);
    const nd = { ...d, id: newId(), pts: d.pts.map((v, i) => (i % 3 === 0 ? v + st.off[0] + 12 : i % 3 === 1 ? v + st.off[1] + 12 : v)) };
    ops.push(mk(addType(nd), { s: nd }));
    ids.add(nd.id);
  }
  pushUndo({ undo: [['stroke.del', { ids: [...ids] }]], redo: [['stroke.undel', { ids: [...ids] }]], pages: [pid] });
  await commit(ops);
  S.sel = { pageId: pid, ids };
  refreshToolbar();
  const v = S.views.get(pid);
  if (v) paintInk(v);
  drawSelection();
}

// 選んだものを、ずれ(off)と色の変更を足し込んだデータにする
function selectedData() {
  const out = [];
  for (const id of S.sel.ids) {
    const st = S.note.strokes.get(id);
    if (!st || !st.alive || !st.data) continue;
    out.push(TF.transformData(styleOf(st), st.off, TF.IDENTITY));
  }
  return out;
}

function copySelection() {
  if (!S.sel) return;
  const items = TF.toClip(selectedData());
  if (!items.length) return false;
  const b = S.sel.box || selectionBox();
  S.clip = { items, pageId: S.sel.pageId, cx: (b.x0 + b.x1) / 2, cy: (b.y0 + b.y1) / 2, n: {} };
  // ほかのノートにも貼れるよう、この端末に覚えておく(画像はこの端末に保存済みのファイルを指すだけ)。
  // 大きすぎて覚えられないときは、アプリを閉じるまでの間だけ貼れる
  try { localStorage.setItem(CLIP_KEY, JSON.stringify(S.clip)); } catch { try { localStorage.removeItem(CLIP_KEY); } catch {} }
  toast(`${items.length}個をコピーしました`);
  return true;
}

async function cutSelection() {
  if (!S.sel || !copySelection()) return;
  await deleteSelection();
}

// 貼り付ける。(x, y) を省くと、コピーした場所と同じ位置(同じページなら少しずらす)
async function pasteAt(v, x, y) {
  hidePasteChip();
  if (!S.clip || !v) return;
  const c = S.clip;
  if (x == null) {
    // 同じページに何度も貼ると、そのたびに少しずつずらす(重なって見えなくならないように)。
    // コピーしたページでは1回目からずらす
    c.n = c.n && typeof c.n === 'object' ? c.n : {};
    const k = (c.n[v.pg.id] || 0) + (c.pageId === v.pg.id ? 1 : 0);
    c.n[v.pg.id] = (c.n[v.pg.id] || 0) + 1;
    x = c.cx + 12 * k;
    y = c.cy + 12 * k;
  }
  const placed = TF.placeClip(c.items, x, y, v.pg);
  const ops = [], ids = new Set();
  for (const d of placed) {
    const nd = { ...d, id: newId(), pageId: v.pg.id };
    ops.push(mk(addType(nd), { s: nd }));
    ids.add(nd.id);
  }
  if (!ops.length) return;
  pushUndo({ undo: [['stroke.del', { ids: [...ids] }]], redo: [['stroke.undel', { ids: [...ids] }]], pages: [v.pg.id] });
  await commit(ops);
  paintInk(v);
  // 貼り付けたものを選んだ状態にして、すぐ動かせるようにする
  if (S.tool !== 'lasso') { S.tool = 'lasso'; savePrefs(); }
  S.sel = { pageId: v.pg.id, ids };
  refreshToolbar();
  drawSelection();
}
function pasteHere() {
  const v = S.views.get(S.sel?.pageId) || S.views.get(currentPage()?.id);
  return pasteAt(v);
}

function showPasteChip(v, x, y) {
  hidePasteChip();
  const el = document.createElement('div');
  el.className = 'paste-chip';
  Object.assign(el.style, { left: x * S.zoom + 'px', top: y * S.zoom + 'px' });
  el.innerHTML = '<button type="button">貼り付け</button>';
  el.querySelector('button').onclick = () => pasteAt(v, x, y);
  v.el.appendChild(el);
}
function hidePasteChip() {
  document.querySelectorAll('.paste-chip').forEach((el) => el.remove());
}

// 拡大縮小・回転を確定する: 元の線を消して、変形した線を新しく足す(新しい種類の op を足さないので、
// 変形を知らない古い版や同期先でも同じ形に見える。画像・テキストは item.add なので、部品に対応した版から先が対象)
async function finishTransform(a) {
  const v = a.v;
  if (!S.sel || TF.isIdentity(a.m)) { if (S.sel) { paintInk(v); drawSelection(); } return; }
  const oldIds = [], ops = [], newIds = new Set();
  for (const id of S.sel.ids) {
    const st = S.note.strokes.get(id);
    if (!st || !st.alive || !st.data) continue;
    const nd = { ...TF.transformData(styleOf(st), st.off, a.m), id: newId() };
    oldIds.push(id);
    newIds.add(nd.id);
    ops.push(mk(addType(nd), { s: nd }));
  }
  if (!ops.length) return;
  ops.unshift(mk('stroke.del', { ids: oldIds }));
  const nids = [...newIds];
  pushUndo({
    undo: [['stroke.del', { ids: nids }], ['stroke.undel', { ids: oldIds }]],
    redo: [['stroke.del', { ids: oldIds }], ['stroke.undel', { ids: nids }]],
    pages: [v.pg.id],
    // 元に戻したら元の線を、やり直したら変形した線を選び直す
    sel: { undo: oldIds, redo: nids },
  });
  await commit(ops);
  S.sel = { pageId: v.pg.id, ids: newIds };
  paintInk(v);
  drawSelection();
}

async function recolorSelection(color) {
  const before = {}, after = {};
  for (const id of S.sel.ids) {
    const st = S.note.strokes.get(id);
    before[id] = { color: styleOf(st).color };
    after[id] = { color };
  }
  const pid = S.sel.pageId;
  pushUndo({ undo: [['stroke.style', { styles: before }]], redo: [['stroke.style', { styles: after }]], pages: [pid] });
  await commit([mk('stroke.style', { styles: after })]);
  const v = S.views.get(pid);
  if (v) paintInk(v);
}

// 指: 1本でスクロール(慣性つき)、2本でズーム
function gestureDown(e) {
  const sc = $('#scroller');
  // 指で軽く押したとき(動かしたらスクロール): テープならめくる、テキスト・付箋の道具なら文字を打つ(gestureUp)
  if (touches.size === 0) tapStart = { id: e.pointerId, x: e.clientX, y: e.clientY, t: performance.now(), target: e.target };
  else tapStart = null;
  try { sc.setPointerCapture(e.pointerId); } catch {}
  stopInertia();
  touches.set(e.pointerId, { x: e.clientX, y: e.clientY, t: performance.now(), vx: 0, vy: 0 });
  if (touches.size === 2) {
    const [a, b] = [...touches.values()];
    const r = sc.getBoundingClientRect();
    pinch = { d0: Math.hypot(a.x - b.x, a.y - b.y), scale: 1, fx: (a.x + b.x) / 2 - r.left, fy: (a.y + b.y) / 2 - r.top };
    pinch.mx = pinch.fx; pinch.my = pinch.fy;
    const pages = $('#pages');
    pages.style.transformOrigin = `${sc.scrollLeft + pinch.fx - pages.offsetLeft}px ${sc.scrollTop + pinch.fy - pages.offsetTop}px`;
  }
}
function gestureMove(e) {
  const t = touches.get(e.pointerId);
  const sc = $('#scroller');
  const now = performance.now();
  const dx = e.clientX - t.x, dy = e.clientY - t.y;
  const dt = Math.max(1, now - t.t);
  t.vx = 0.8 * (dx / dt) + 0.2 * t.vx;
  t.vy = 0.8 * (dy / dt) + 0.2 * t.vy;
  t.x = e.clientX; t.y = e.clientY; t.t = now;
  if (pinch && touches.size >= 2) {
    // 2本の指の動きは別々のイベントで届く。届くたびに拡大し直すと、片方の指だけ新しい位置で計算した
    // 拡大率と中心が交互に出て、画面ががくがく揺れる。両方の指の最新の位置で、1フレームに1回だけ反映する
    if (!pinchFrame) pinchFrame = requestAnimationFrame(applyPinch);
  } else if (!pinch) {
    sc.scrollLeft -= dx;
    sc.scrollTop -= dy;
  }
}
let pinchFrame = 0;
function applyPinch() {
  pinchFrame = 0;
  if (!pinch || touches.size < 2) return;
  const sc = $('#scroller');
  {
    const [a, b] = [...touches.values()];
    pinch.scale = Math.hypot(a.x - b.x, a.y - b.y) / pinch.d0;
    const s = clampZoom(S.zoom * pinch.scale) / S.zoom;
    // 2本の指をそろえて動かしたら、その分スクロールする(拡大の中心はページの上で動かさない)
    const r = sc.getBoundingClientRect();
    const mx = (a.x + b.x) / 2 - r.left, my = (a.y + b.y) / 2 - r.top;
    sc.scrollLeft -= mx - pinch.mx;
    sc.scrollTop -= my - pinch.my;
    pinch.mx = mx; pinch.my = my;
    $('#pages').style.transform = `scale(${s})`;
  }
}
function gestureUp(e) {
  // 反映を待っている指の動きは、離した指を数から外す前に反映しておく(離したときの拡大率がずれないように)
  if (pinchFrame) { cancelAnimationFrame(pinchFrame); applyPinch(); }
  const t = touches.get(e.pointerId);
  touches.delete(e.pointerId);
  const ts = tapStart;
  tapStart = null;
  if (ts && ts.id === e.pointerId && !pinch && e.type !== 'pointercancel' && Math.hypot(e.clientX - ts.x, e.clientY - ts.y) < 10 && performance.now() - ts.t < 500) {
    if (ts.target.closest?.('.text-editor')) return; // 書いている欄の中(カーソルを動かした)
    if (S.edit) { commitText(); return; } // 書いている途中なら、外を押したら書き終えるだけ
    const pageEl = ts.target.closest?.('.page');
    const v = pageEl && S.views.get(pageEl.dataset.id);
    if (v && v.ready && !ts.target.closest('.page-foot')) {
      const [x, y] = pagePoint(v, e);
      // 指で軽く押した: テープならめくる・戻す。テキスト・付箋の道具なら文字を打つ
      if (toggleTapeAt(v, x, y)) return;
      if ((S.tool === 'text' || S.tool === 'sticky') && !isRO()) { textTap(v, x, y); return; }
    }
  }
  if (pinch) {
    if (touches.size < 2) {
      const p = pinch;
      pinch = null;
      // 指の間の真ん中の下にある点を、離したあとも同じ位置に残す(拡大の途中の見た目は、測ってから外す)
      setZoom(S.zoom * p.scale, { x: p.mx, y: p.my }, () => { $('#pages').style.transform = ''; });
      // 残った指は、そのままスクロールに使う(指で書くときに、置き直した指で線を書かないように)。
      // 広げたときの速さは使わない(離したときに慣性でスクロールしないように)
      for (const r of touches.values()) { r.vx = 0; r.vy = 0; }
    }
    return;
  }
  // 横送りで、全体表示の大きさのとき: 指を離したらページに合わせる(慣性は使わない)。拡大しているときは、ふつうにスクロール
  if (touches.size === 0 && S.hs && !S.present && S.note && S.zoom <= fitZoom() * 1.05) return hsSnap(t && performance.now() - t.t < 80 ? t.vx : 0);
  if (touches.size === 0 && t && performance.now() - t.t < 80) startInertia(t.vx, t.vy);
}
// ページを見せる: 縦なら先頭を上に、横送りなら真ん中に
function showPage(v, smooth = false) {
  if (!v) return;
  if (S.hs && !S.present) return hsShow(v.pg, smooth);
  v.el.scrollIntoView({ block: 'start', behavior: smooth ? 'smooth' : 'auto' });
}
// ---------- 横に 1 ページずつ送る ----------
let hsWheelAt = 0;
// 画面を回した・大きさが変わったとき、横送りなら今のページを真ん中に戻す
window.addEventListener('resize', () => {
  if (!S.hs || S.present || !S.note) return;
  const pg = currentPage();
  requestAnimationFrame(() => requestAnimationFrame(() => { if (pg && S.note) hsShow(pg, false); }));
});
function applyHs() {
  $('#editor').classList.toggle('hs', S.hs);
  if (!S.note) return;
  const pg = currentPage();
  S.fit = true;
  S.zoom = fitZoom();
  layoutPages();
  if (pg) hsShow(pg, false);
}
// ページを画面の真ん中へ(横送りのとき)
function hsShow(pg, smooth = true) {
  const v = S.views.get(pg.id), sc = $('#scroller');
  if (!v) return;
  const r = v.el.getBoundingClientRect(), s = sc.getBoundingClientRect();
  sc.scrollTo({ left: sc.scrollLeft + r.left - s.left - (s.width - r.width) / 2, top: S.hs ? sc.scrollTop : sc.scrollTop + r.top - s.top, behavior: smooth ? 'smooth' : 'auto' });
}
function hsGo(d) {
  const pages = pagesOf(S.note), cur = currentPage();
  const next = pages[Math.max(0, Math.min(pages.length - 1, pages.indexOf(cur) + d))];
  if (next) hsShow(next);
}
// 指を離したら、いちばん近いページに合わせる。速く払ったら、その向きのとなりへ
function hsSnap(vx) {
  if (Math.abs(vx) > 0.4) return hsGo(vx < 0 ? 1 : -1);
  const pg = currentPage();
  if (pg) hsShow(pg);
}
function startInertia(vx, vy) {
  const sc = $('#scroller');
  let last = performance.now();
  const step = (now) => {
    const dt = now - last;
    last = now;
    sc.scrollLeft -= vx * dt;
    sc.scrollTop -= vy * dt;
    const f = Math.pow(0.995, dt);
    vx *= f; vy *= f;
    if (Math.hypot(vx, vy) > 0.02) inertia = requestAnimationFrame(step);
    else inertia = null;
  };
  inertia = requestAnimationFrame(step);
}
function stopInertia() {
  if (inertia) cancelAnimationFrame(inertia);
  inertia = null;
}

// ---------- 元に戻す ----------
function pushUndo(entry) {
  if (isRO()) return; // 閲覧専用では書かない(commit が断ったあとの呼び出し)
  S.undo.push(entry);
  if (S.undo.length > 200) S.undo.shift();
  S.redo = [];
  refreshToolbar();
}
async function runEntry(list, entry, which) {
  await commit(list.map(([t, p, n]) => mk(t, p, n))); // n: 別のノートの op(ページを別のノートへ送ったとき)
  // 変形を元に戻す・やり直すときは、選んでいたものを付け替える(消えた線を選んだままにしない)
  if (entry.sel && S.sel && S.sel.pageId === entry.pages?.[0]) S.sel = { pageId: S.sel.pageId, ids: new Set(entry.sel[which]) };
  if (entry.sidebar) renderSidebar();
  if (entry.relayout) keepPosition(() => renderPages());
  else if (entry.bg) for (const id of entry.pages || []) repaintPage(id);
  else for (const id of entry.pages || []) { const v = S.views.get(id); if (v) paintInk(v); }
  if (S.sel) drawSelection();
  refreshToolbar();
}
async function undo() {
  if (isRO()) return;
  if (S.edit) await commitText(); // 書いている途中の文字を先に確定してから戻す
  flushPen();
  const e = S.undo.pop();
  if (!e) return;
  S.redo.push(e);
  await runEntry(e.undo, e, 'undo');
}
async function redo() {
  if (isRO()) return;
  if (S.edit) await commitText();
  flushPen();
  const e = S.redo.pop();
  if (!e) return;
  S.undo.push(e);
  await runEntry(e.redo, e, 'redo');
}

// ---------- ページ ----------
function currentPage() {
  const sc = $('#scroller');
  const sr = sc.getBoundingClientRect();
  // 縦なら画面の上下の真ん中、横送りなら左右の真ん中に一番近いページ
  const mid = S.hs ? sr.left + sc.clientWidth / 2 : sr.top + sc.clientHeight / 2;
  let best = null, bestD = Infinity;
  for (const v of S.views.values()) {
    const r = v.el.getBoundingClientRect();
    const a = S.hs ? r.left : r.top, b = S.hs ? r.right : r.bottom;
    const d = mid < a ? a - mid : mid > b ? mid - b : 0;
    if (d < bestD) { bestD = d; best = v.pg; }
  }
  return best;
}

// where: after(今のページの後ろ)| before(前)| last(最後)。tpl/size を省くと今のページと同じにする
// 罫線・無地の背景。白は書かない(古い版と同じ形のまま)
const blankBg = (ruling, paper) => (paper && paper !== 'white' ? { type: 'blank', ruling, paper } : { type: 'blank', ruling });

async function addPage(where = 'after', tpl, sizeId, ref = currentPage(), paper) {
  const pages = pagesOf(S.note);
  ref = ref || pages[pages.length - 1];
  const i = pages.indexOf(ref);
  let order;
  if (where === 'before') order = await freeOrder(pages[i - 1], ref);
  else if (where === 'last' || i === pages.length - 1) order = pages.length ? pages[pages.length - 1].order + 1 : 1;
  else order = await freeOrder(ref, pages[i + 1]);
  const cbg = ref && bgOf(ref);
  const ruling = (tpl && !tpl.startsWith('c:') ? tpl : null) || (cbg && cbg.type === 'blank' ? cbg.ruling : 'lines-b');
  if (paper == null) paper = cbg && cbg.type === 'blank' ? cbg.paper : undefined; // 指定がなければ、基準のページと同じ紙の色
  let w = PAGE_A4.w, h = PAGE_A4.h;
  if (sizeId) ({ w, h } = sizeById(sizeId));
  else if (ref) ({ w, h } = ref); // PDF のページの後ろでも同じ大きさにする
  const id = newId();
  // 指定がなく、基準のページが自作テンプレートなら、同じテンプレートで足す
  if (!tpl && cbg && cbg.type === 'pdf') {
    await loadCustomTpl();
    const m = cbg.tpl && S.ctpl.find((t) => t.id === cbg.tpl); // テンプレートから作ったページだけ(同じ PDF を読み込んだページは別)
    if (m && !sizeId && !cbg.rot) tpl = 'c:' + m.id;
  }
  const ct = customTpl(tpl);
  if (ct) ({ w, h } = ct);
  await commit([mk('page.add', { page: { id, w, h, order, bg: ct ? { type: 'pdf', hash: ct.hash, page: ct.page, tpl: ct.id } : blankBg(ruling, paper) } })]);
  pushUndo({ undo: [['page.delete', { pageId: id }]], redo: [['page.restore', { pageId: id }]], relayout: true });
  const top = $('#scroller').scrollTop;
  renderPages();
  $('#scroller').scrollTop = top;
  showPage(S.views.get(id), true);
  return id;
}

async function deletePage(id) {
  if (pagesOf(S.note).length <= 1) return toast('最後の1ページは削除できません');
  const no = pagesOf(S.note).findIndex((p) => p.id === id) + 1;
  await commit([mk('page.delete', { pageId: id })]);
  const entry = { undo: [['page.restore', { pageId: id }]], redo: [['page.delete', { pageId: id }]], relayout: true };
  pushUndo(entry);
  keepPosition(() => renderPages());
  toast(`${no}ページ目を削除しました`, 6000, { label: '元に戻す', run: async () => {
    if (S.undo[S.undo.length - 1] !== entry) return;
    await undo();
    showPage(S.views.get(id));
  } });
}

// ---------- ページを追加(テンプレートを絵で選ぶ) ----------
let addRef = null;
async function openAddDialog(where = 'after', ref = currentPage()) {
  closePopover();
  await loadCustomTpl();
  addRef = ref;
  for (const r of document.querySelectorAll('input[name=pp-where]')) r.checked = r.value === where;
  // 基準のページが今見ているページと違うときは、何ページ目かを書く
  const cur = currentPage();
  const no = ref ? pagesOf(S.note).indexOf(ref) + 1 : 0;
  const lbl = ref && cur && ref.id !== cur.id ? `${no}ページ目` : '今のページ';
  $('#pp-after-label').textContent = lbl + 'の後ろ';
  $('#pp-before-label').textContent = lbl + 'の前';
  $('#pp-size').options[0].textContent = lbl + 'と同じ';
  const bg = ref && bgOf(ref);
  $('#pp-size').value = '';
  // 基準のページが自作テンプレートから作ったものなら、そのテンプレートを最初に選んでおく
  const fromTpl = bg?.type === 'pdf' && bg.tpl && !bg.rot && S.ctpl.some((t) => t.id === bg.tpl) ? 'c:' + bg.tpl : null;
  tplPicker($('#pp-tpl'), fromTpl || (bg?.type === 'blank' ? (bg.ruling === 'lines' ? 'lines-b' : bg.ruling) : 'lines-b'), ref || PAGE_A4);
  paperPicker($('#pp-paper'), (bg?.type === 'blank' && PAPERS.some((p) => p.id === bg.paper) && bg.paper) || 'white', $('#pp-tpl'));
  showDialog($('#add-dialog'));
}
function bindAddDialog() {
  $('#pp-cancel').onclick = () => $('#add-dialog').close();
  $('#pp-pdf').onclick = () => { $('#add-dialog').close(); $('#pdf-add-input').click(); };
  $('#add-form').onsubmit = async (e) => {
    e.preventDefault();
    const where = document.querySelector('input[name=pp-where]:checked')?.value || 'after';
    $('#add-dialog').close();
    await addPage(where, $('#pp-tpl').dataset.value, $('#pp-size').value || undefined, addRef || undefined, $('#pp-paper').dataset.value);
  };
}

// ---------- 今のページの表示(右下の「3 / 10」) ----------
let scrollFrame = 0, indTimer = 0, curPageId = null;
function onScroll() {
  if (S.note) scheduleDetail();
  if (!active) hideEraserRing(); // 画面に固定した印は、スクロールしたら外す(次に近づけたときにまた出る)
  if (scrollFrame || !S.note) return;
  scrollFrame = requestAnimationFrame(() => {
    scrollFrame = 0;
    if (!S.note) return;
    const pages = pagesOf(S.note);
    const pg = currentPage();
    const n = pg ? pages.indexOf(pg) + 1 : 1;
    const ind = $('#page-ind');
    ind.textContent = `${n} / ${pages.length}`;
    ind.classList.add('show');
    clearTimeout(indTimer);
    indTimer = setTimeout(() => ind.classList.remove('show'), 1400);
    if (pg && pg.id !== curPageId) {
      curPageId = pg.id;
      for (const [id, t] of S.thumbs || []) t.classList.toggle('current', id === pg.id);
      if (S.sidebar) thumbIntoView(pg.id);
    }
  });
}

async function addPdfPages(e) {
  const file = e.target.files[0];
  e.target.value = '';
  if (!file) return;
  try {
    toast('PDFを読み込んでいます…', 60000);
    const { hash, sizes } = await importPdf(file);
    const pages = pagesOf(S.note);
    let order = pages.length ? pages[pages.length - 1].order : 0;
    const ops = sizes.map((sz, i) => mk('page.add', { page: { id: newId(), w: sz.w, h: sz.h, order: ++order, bg: { type: 'pdf', hash, page: i + 1 } } }));
    await commit(ops);
    pushUndo({ undo: ops.map((o) => ['page.delete', { pageId: o.p.page.id }]), redo: ops.map((o) => ['page.restore', { pageId: o.p.page.id }]), relayout: true });
    renderPages();
    showPage(S.views.get(ops[0].p.page.id));
    toast(`${sizes.length}ページを追加しました`);
  } catch (err) {
    toast('PDFを読み込めませんでした: ' + err.message, 6000);
  }
}

// ---------- ページ一覧(左のサイドバー) ----------
function toggleSidebar(on = !S.sidebar) {
  S.sidebar = on;
  savePrefs();
  refreshToolbar();
  $('#sb-scrim').hidden = !on;
  if (!S.note) { $('#sidebar').hidden = !on; return; }
  // 幅が変わるので、幅に合わせた表示ならページの大きさも合わせ直し、見ていた場所に戻す
  keepPosition(() => {
    $('#sidebar').hidden = !on;
    if (S.fit) S.zoom = fitZoom();
    layoutPages();
  });
  if (S.ruler) placeRuler();
  if (on) renderSidebar();
}

function renderSidebar() {
  S.thumbs = new Map();
  S.thumbIO?.disconnect();
  const list = $('#pp-list');
  list.innerHTML = '';
  for (const b of document.querySelectorAll('.sb-tabs [data-v]')) {
    const on = b.dataset.v === S.sbView;
    b.classList.toggle('on', on);
    b.setAttribute('aria-pressed', on);
  }
  list.classList.toggle('outline', S.sbView === 'outline');
  if (!S.sidebar || !S.note) return;
  const all = pagesOf(S.note);
  const cur = currentPage();
  curPageId = cur?.id;
  if (S.sbView === 'outline') return renderOutline(list, all, cur);
  const pages = S.sbView === 'marks' ? all.filter((p) => p.mark) : all;
  if (!pages.length) {
    list.innerHTML = '<p class="sb-empty">しおりを付けたページはありません。しおりは、サムネイルの ⌄ で開くページの操作か、その他のメニューから付けられます。</p>';
    return;
  }
  // サムネイルは見えているものだけ描く(ページが多いノート・PDF でも重くならないように)
  S.thumbIO = new IntersectionObserver((entries) => {
    for (const en of entries) {
      if (!en.isIntersecting || en.target.dataset.drawn) continue;
      const pg = S.note && pagesOf(S.note).find((x) => x.id === en.target.dataset.id);
      if (pg) { en.target.dataset.drawn = '1'; drawThumb(en.target.querySelector('canvas'), pg); }
    }
  }, { root: list, rootMargin: '400px 0px' });
  const canDrag = S.sbView === 'pages';
  pages.forEach((pg) => {
    const i = all.indexOf(pg);
    const row = document.createElement('div');
    row.className = 'pp-row' + (cur && cur.id === pg.id ? ' current' : '');
    row.dataset.id = pg.id;
    row.innerHTML = `<button class="pp-go" title="${i + 1}ページ目を表示${canDrag ? '(長押しで並べ替え)' : ''}"><canvas class="pp-thumb" width="240" height="${Math.round((240 * pg.h) / pg.w)}"></canvas>${pg.mark ? `<span class="pp-mark">${icon('bookmark', 18)}<span class="sr">しおりあり</span></span>` : ''}</button>
      ${pg.title ? '<div class="pp-title"></div>' : ''}
      <div class="pp-info"><span class="pp-no">${i + 1}</span><button class="pp-menu icon-btn small" aria-haspopup="menu" title="ページの操作" aria-label="${i + 1}ページ目の操作">${icon('chevron', 16)}</button></div>`;
    if (pg.title) row.querySelector('.pp-title').textContent = pg.title;
    list.appendChild(row);
    S.thumbs.set(pg.id, row);
    S.thumbIO.observe(row);
    const go = row.querySelector('.pp-go');
    go.onclick = (e) => {
      if (go._dragged) { go._dragged = false; e.preventDefault(); return; }
      showPage(S.views.get(pg.id));
      if (window.innerWidth <= 700) toggleSidebar(false);
    };
    if (canDrag) bindThumbDrag(row, pg);
    const mb = row.querySelector('.pp-menu');
    mb.onclick = () => pageMenu(mb, pg);
    go.addEventListener('contextmenu', (e) => { e.preventDefault(); if (!thumbDrag && !go._dragged) pageMenu(mb, pg); });
  });
  if (cur) thumbIntoView(cur.id, true);
}

// サイドバーの中だけをスクロールして、そのページのサムネイルを見せる
function thumbIntoView(id, center) {
  const list = $('#pp-list'), row = S.thumbs?.get(id);
  if (!row) return;
  const top = row.offsetTop, h = row.offsetHeight;
  if (center) list.scrollTop = top - (list.clientHeight - h) / 2;
  else if (top < list.scrollTop) list.scrollTop = top - 8;
  else if (top + h > list.scrollTop + list.clientHeight) list.scrollTop = top + h - list.clientHeight + 8;
}

// サムネイルを長押し(マウスはそのまま引っぱる)して、ページを並べ替える
let thumbDrag = null;
function bindThumbDrag(row, pg) {
  const go = row.querySelector('.pp-go');
  let st = null;
  const cancel = () => { if (st) clearTimeout(st.timer); st = null; };
  go.addEventListener('pointerdown', (e) => {
    if (e.button > 0 || thumbDrag) return;
    st = { id: e.pointerId, x: e.clientX, y: e.clientY, type: e.pointerType, timer: 0 };
    if (e.pointerType === 'mouse') try { go.setPointerCapture(e.pointerId); } catch {}
    if (e.pointerType !== 'mouse') st.timer = setTimeout(() => startThumbDrag(e, row, pg, go), 380);
  });
  go.addEventListener('pointermove', (e) => {
    if (thumbDrag && thumbDrag.row === row) return moveThumbDrag(e);
    if (!st || e.pointerId !== st.id) return;
    const d = Math.hypot(e.clientX - st.x, e.clientY - st.y);
    if (st.type === 'mouse' && d > 6) { const s0 = st; cancel(); startThumbDrag({ ...s0, clientX: e.clientX, clientY: e.clientY, pointerId: s0.id }, row, pg, go); }
    else if (st.type !== 'mouse' && d > 10) cancel(); // 一覧のスクロール
  });
  const up = (e) => {
    cancel();
    if (thumbDrag && thumbDrag.row === row) endThumbDrag(e.type === 'pointercancel');
  };
  go.addEventListener('pointerup', up);
  go.addEventListener('pointercancel', up);
}
function startThumbDrag(e, row, pg, go) {
  closePopover();
  try { go.setPointerCapture(e.pointerId); } catch {}
  navigator.vibrate?.(10);
  const list = $('#pp-list');
  const line = document.createElement('div');
  line.className = 'pp-drop';
  list.appendChild(line);
  row.classList.add('dragging');
  go._dragged = true;
  thumbDrag = { row, pg, line, y0: e.clientY, to: -1, scroll: 0 };
  moveThumbDrag(e);
}
function moveThumbDrag(e) {
  const d = thumbDrag, list = $('#pp-list');
  d.lastY = e.clientY;
  placeThumbDrag();
  // 端に近づいたら一覧を自動でスクロール(端に近いほど速く)
  const lr = list.getBoundingClientRect(), edge = 60;
  const k = e.clientY < lr.top + edge ? -(lr.top + edge - e.clientY) / edge : e.clientY > lr.bottom - edge ? (e.clientY - (lr.bottom - edge)) / edge : 0;
  d.scrollV = Math.sign(k) * Math.min(28, 4 + Math.abs(k) * 24);
  if (d.scrollV && !d.scroll) {
    const step = () => {
      const t = thumbDrag;
      if (!t || !t.scrollV) { if (t) t.scroll = 0; return; }
      const before = list.scrollTop;
      list.scrollTop += t.scrollV;
      t.y0 -= list.scrollTop - before;
      placeThumbDrag();
      t.scroll = requestAnimationFrame(step);
    };
    d.scroll = requestAnimationFrame(step);
  }
}
// 持ち上げた行と、落とす場所の線を、指の位置に合わせる
function placeThumbDrag() {
  const d = thumbDrag, list = $('#pp-list'), y = d.lastY;
  d.row.style.transform = `translateY(${y - d.y0}px)`;
  const rows = [...list.querySelectorAll('.pp-row')];
  let to = rows.length;
  for (let i = 0; i < rows.length; i++) {
    if (rows[i] === d.row) continue;
    const r = rows[i].getBoundingClientRect();
    if (y < r.top + r.height / 2) { to = i; break; }
  }
  d.to = to;
  const ref = rows[to], last = rows[rows.length - 1];
  d.line.style.top = (ref ? ref.offsetTop - 8 : last.offsetTop + last.offsetHeight + 6) + 'px';
}
async function endThumbDrag(cancelled) {
  const d = thumbDrag;
  thumbDrag = null;
  cancelAnimationFrame(d.scroll);
  d.line.remove();
  d.row.classList.remove('dragging');
  d.row.style.transform = '';
  if (cancelled || d.to < 0) return;
  const pages = pagesOf(S.note);
  const i = pages.indexOf(d.pg);
  // 行の並び(自分を含む)で to の前に入れる → 自分を除いた並びでの前後
  if (d.to === i || d.to === i + 1) return;
  const rest = pages.filter((p) => p !== d.pg);
  const at = d.to > i ? d.to - 1 : d.to;
  const keepTop = $('#pp-list').scrollTop;
  await movePage(d.pg, rest[at - 1], rest[at], true);
  $('#pp-list').scrollTop = keepTop; // 続けて並べ替えやすいように、一覧の位置はそのまま
}
document.addEventListener('touchmove', (e) => { if (thumbDrag) e.preventDefault(); }, { passive: false });

function pageMenu(anchor, pg) {
  const pages = pagesOf(S.note);
  const i = pages.indexOf(pg);
  const bg = bgOf(pg);
  const items = [
    { icon: 'up', label: '前へ移動', attrs: { 'data-a': 'up' }, disabled: i === 0, onClick: () => movePage(pg, pages[i - 2], pages[i - 1]) },
    { icon: 'down', label: '後ろへ移動', attrs: { 'data-a': 'down' }, disabled: i === pages.length - 1, onClick: () => movePage(pg, pages[i + 1], pages[i + 2]) },
    '-',
    { icon: 'page', label: '前にページを追加…', onClick: () => openAddDialog('before', pg) },
    { icon: 'page', label: '後ろにページを追加…', onClick: () => openAddDialog('after', pg) },
    { icon: 'file', label: 'このページを複製', attrs: { 'data-a': 'dup' }, onClick: () => duplicatePage(pg) },
    { icon: 'rotate', label: '右に回転', attrs: { 'data-a': 'rotr' }, onClick: () => rotatePage(pg, 90) },
    { icon: 'rotateL', label: '左に回転', attrs: { 'data-a': 'rotl' }, onClick: () => rotatePage(pg, 270) },
    '-',
    { icon: 'bookmark', label: pg.mark ? 'しおりを外す' : 'しおりを付ける', attrs: { 'data-a': 'mark' }, onClick: () => toggleMark(pg) },
    { icon: 'outline', label: pg.title ? '目次の見出しを変更…' : '目次に追加…', attrs: { 'data-a': 'title' }, onClick: () => editPageTitle(pg) },
    ...(pg.title ? [{ icon: 'close', label: '目次から外す', attrs: { 'data-a': 'untitle' }, onClick: () => setPageTitle(pg, '') }] : []),
    '-',
    { icon: 'export', label: 'このページを PDF に書き出す', attrs: { 'data-a': 'pdf1' }, onClick: () => exportPagesPdf([pg]) },
    { icon: 'image', label: 'このページを画像(PNG)に書き出す', attrs: { 'data-a': 'png1' }, onClick: () => exportPagePng(pg) },
    { icon: 'print', label: 'このページを印刷…', attrs: { 'data-a': 'print1' }, onClick: () => printNote([pg.id]) },
    '-',
    { icon: 'copy', label: '別のノートにコピー…', attrs: { 'data-a': 'copyto' }, onClick: () => sendPage(anchor, pg, false) },
    { icon: 'move', label: '別のノートに移動…', attrs: { 'data-a': 'moveto' }, disabled: pages.length <= 1, onClick: () => sendPage(anchor, pg, true) },
  ];
  if (bg && bg.type === 'blank') {
    const sel = document.createElement('div');
    sel.className = 'menu-select';
    sel.innerHTML = `<span class="menu-cap">このページの用紙</span><select class="pp-tpl" aria-label="このページの用紙">${TEMPLATES.map((t) => `<option value="${t.id}"${(bg.ruling === 'lines' ? 'lines-b' : bg.ruling) === t.id ? ' selected' : ''}>${t.label}</option>`).join('')}</select>
      <span class="menu-cap">紙の色</span><select class="pp-paper" aria-label="このページの紙の色">${PAPERS.map((p) => `<option value="${p.id}"${(bg.paper || 'white') === p.id ? ' selected' : ''}>${p.label}</option>`).join('')}</select>`;
    sel.querySelector('.pp-paper').onchange = sel.querySelector('select').onchange = async () => {
      const before = bgOf(pg);
      const nb = blankBg(sel.querySelector('.pp-tpl').value, sel.querySelector('.pp-paper').value);
      closePopover();
      await commit([mk('page.bg', { pageId: pg.id, bg: nb })]);
      pushUndo({ undo: [['page.bg', { pageId: pg.id, bg: before }]], redo: [['page.bg', { pageId: pg.id, bg: nb }]], pages: [pg.id], bg: true });
      repaintPage(pg.id);
    };
    items.push('-', { el: sel });
  }
  items.push('-', { icon: 'eraser', label: 'ページを消去…', attrs: { 'data-a': 'clear' }, onClick: () => clearPage(pg) });
  items.push({ icon: 'trash', label: 'ページを削除', danger: true, attrs: { 'data-a': 'del' }, disabled: pages.length <= 1, onClick: () => deletePage(pg.id) });
  openPopover(anchor, (body, close) => menu(body, items, close), { align: 'start' });
}

// ページを 90° 回す(rot: 90 右回り / 270 左回り)。
// 古い版や同期先でも崩れないように、元のページを消して、回した新しいページ(新しい id)に背景・線・部品を写す。
// 背景は bg.rot に角度を足す(PDF・罫線とも描くときに回す)。画像とテキストボックスは傾けず、位置だけ回す
async function rotatePage(pg, rot) {
  if (S.edit) await commitText(); // 書いている途中の文字を先に確定する(元のページに取り残さない)
  flushPen();
  const m = TF.pageRotation(rot, pg.w, pg.h);
  const [w, h] = rot % 180 ? [pg.h, pg.w] : [pg.w, pg.h];
  const bg = { ...bgOf(pg) };
  bg.rot = ((((bg.rot || 0) + rot) % 360) + 360) % 360;
  if (!bg.rot) delete bg.rot;
  const id = newId();
  const ops = [mk('page.add', { page: { id, w, h, order: pg.order, bg } })];
  if (pg.mark) ops.push(mk('page.mark', { pageId: id, mark: true }));
  if (pg.title) ops.push(mk('page.title', { pageId: id, title: pg.title }));
  for (const st of strokesOf(S.note, pg.id)) {
    const nd = { ...TF.transformData(styleOf(st), st.off, m), id: newId(), pageId: id };
    ops.push(mk(addType(nd), { s: nd }));
  }
  ops.push(mk('page.delete', { pageId: pg.id }));
  if (!(await commit(ops))) return;
  pushUndo({ undo: [['page.restore', { pageId: pg.id }], ['page.delete', { pageId: id }]], redo: [['page.restore', { pageId: id }], ['page.delete', { pageId: pg.id }]], relayout: true });
  if (S.sel && S.sel.pageId === pg.id) clearSelection();
  keepPosition(() => renderPages());
  toast(rot === 90 ? 'ページを右に回転しました' : 'ページを左に回転しました');
}

// ---------- しおり・目次 ----------
async function toggleMark(pg) {
  const before = !!pg.mark, mark = !before;
  await commit([mk('page.mark', { pageId: pg.id, mark })]);
  const entry = { undo: [['page.mark', { pageId: pg.id, mark: before }]], redo: [['page.mark', { pageId: pg.id, mark }]], sidebar: true };
  pushUndo(entry);
  renderSidebar();
  toast(mark ? 'しおりを付けました' : 'しおりを外しました', 4000, { label: '元に戻す', run: () => { if (S.undo[S.undo.length - 1] === entry) undo(); } });
}
async function setPageTitle(pg, title) {
  const before = pg.title || '';
  if (title === before) return;
  await commit([mk('page.title', { pageId: pg.id, title })]);
  pushUndo({ undo: [['page.title', { pageId: pg.id, title: before }]], redo: [['page.title', { pageId: pg.id, title }]], sidebar: true });
  renderSidebar();
}
async function editPageTitle(pg) {
  const no = pagesOf(S.note).indexOf(pg) + 1;
  const title = await askName(pg.title ? '目次の見出しを変更' : '目次に追加', pg.title || `${no}ページ目`);
  if (title == null || title === '') return; // 取り消し・空のときは何もしない(外すのは「目次から外す」)
  await setPageTitle(pg, title.slice(0, 200));
}
// 目次: 見出しを付けたページを、ページの順に並べる
function renderOutline(list, all, cur) {
  const rows = all.map((pg, i) => ({ pg, i })).filter(({ pg }) => pg.title);
  if (!rows.length) {
    list.innerHTML = '<p class="sb-empty">目次はまだありません。サムネイルの ⌄ で開くページの操作から「目次に追加」を選ぶと、見出しを付けたページがここに並びます。</p>';
    return;
  }
  for (const { pg, i } of rows) {
    const row = document.createElement('div');
    row.className = 'ol-row' + (cur && cur.id === pg.id ? ' current' : '');
    row.innerHTML = `<button type="button" class="ol-go"><span class="ol-title"></span><span class="ol-no">${i + 1}</span></button><button class="pp-menu icon-btn small" aria-haspopup="menu" title="ページの操作" aria-label="${i + 1}ページ目の操作">${icon('chevron', 16)}</button>`;
    row.querySelector('.ol-title').textContent = pg.title;
    S.thumbs.set(pg.id, row); // スクロールで今のページの印を動かすため(サムネイルは無いので描かない)
    row.querySelector('.ol-go').onclick = () => {
      showPage(S.views.get(pg.id));
      if (window.innerWidth <= 700) toggleSidebar(false);
    };
    const mb = row.querySelector('.pp-menu');
    mb.onclick = () => pageMenu(mb, pg);
    list.appendChild(row);
  }
}

// ---------- 別のノートへコピー・移動 ----------
async function pickNote(anchor) {
  const [ops, metas] = await Promise.all([db.noteLevelOps(), db.allNoteMeta()]);
  const upd = new Map(metas.map((m) => [m.id, m.updatedAt]));
  const notes = [...buildLibrary(ops).values()].filter((n) => n.titleS && !n.deleted && !n.purged && !n.locked && !S.ro.has(n.id) && n.id !== S.note.id) // ロック中・閲覧専用のノートには送らない
    .sort((a, b) => (upd.get(b.id) || 0) - (upd.get(a.id) || 0));
  if (!notes.length) { toast('ほかのノートがありません。本棚でノートを作ってください'); return; }
  return new Promise((resolve) => {
    let picked;
    openPopover(anchor, (body, close) => {
      body.insertAdjacentHTML('beforeend', '<div class="menu-cap">送り先のノート</div>');
      menu(body, notes.map((n) => ({ icon: 'notebook', label: n.title, attrs: { 'data-note': n.id }, keepOpen: true, onClick: () => { picked = n; close(); } })), close);
    }, { className: 'folder-pick', align: 'start', onClose: () => resolve(picked) });
  });
}
// ページを、ほかのノートの最後に写す(背景・線・画像・テキスト・目次の見出し)。move: 写したあと、このノートからは削除する
async function sendPage(anchor, pg, move) {
  const target = await pickNote(anchor);
  if (!target) return;
  const dst = emptyNote(target.id);
  for (const op of await db.opsForNote(target.id)) applyOp(dst, op);
  const last = pagesOf(dst).at(-1);
  const pid = newId();
  const ops = [mk('page.add', { page: { id: pid, w: pg.w, h: pg.h, order: (last ? last.order : 0) + 1, bg: bgOf(pg) } }, target.id)];
  if (pg.title) ops.push(mk('page.title', { pageId: pid, title: pg.title }, target.id));
  for (const st of strokesOf(S.note, pg.id)) {
    const d = TF.transformData(styleOf(st), st.off, TF.IDENTITY);
    const nd = { ...d, id: newId(), pageId: pid };
    ops.push(mk(addType(nd), { s: nd }, target.id));
  }
  const no = pagesOf(S.note).indexOf(pg) + 1;
  // 取り消すと、送り先のページを消す(移動なら、このノートのページも戻す)
  const entry = { undo: [['page.delete', { pageId: pid }, target.id]], redo: [['page.restore', { pageId: pid }, target.id]], relayout: move };
  if (move) {
    ops.push(mk('page.delete', { pageId: pg.id }));
    entry.undo.push(['page.restore', { pageId: pg.id }]);
    entry.redo.push(['page.delete', { pageId: pg.id }]);
  }
  if (!(await commit(ops))) return; // 保存できなかったら、取り消しの記録も積まない
  search.markNoteDirty(target.id); // 送り先の PDF の文字も検索できるように
  pushUndo(entry);
  if (move) keepPosition(() => renderPages());
  toast(`${no}ページ目を「${target.title}」の最後に${move ? '移動' : 'コピー'}しました`, 6000, { label: '元に戻す', run: () => { if (S.undo[S.undo.length - 1] === entry) undo(); } });
}

// 1ページだけ描き直す(背景・線・サムネイル)
function repaintPage(id) {
  const v = S.views.get(id);
  if (v && v.ready) { paintBg(v); paintInk(v); }
  const row = S.thumbs?.get(id), pg = pagesOf(S.note).find((x) => x.id === id);
  if (row && pg && row.dataset.drawn) drawThumb(row.querySelector('canvas'), pg);
}

// ページを複製(背景と線をそのまま写す)
async function duplicatePage(pg) {
  const pages = pagesOf(S.note);
  const i = pages.indexOf(pg);
  const next = pages[i + 1];
  const order = await freeOrder(pg, next);
  const id = newId();
  const ops = [mk('page.add', { page: { id, w: pg.w, h: pg.h, order, bg: bgOf(pg) } })];
  const ids = [];
  for (const e of strokesOf(S.note, pg.id)) {
    const nid = newId();
    ids.push(nid);
    ops.push(mk(addType(e.data), { s: { ...e.data, id: nid, pageId: id } }));
    if (e.off[0] || e.off[1]) ops.push(mk('stroke.tf', { tf: { [nid]: e.off } }));
    if (e.color) ops.push(mk('stroke.style', { styles: { [nid]: { color: e.color } } }));
  }
  await commit(ops);
  pushUndo({ undo: [['page.delete', { pageId: id }]], redo: [['page.restore', { pageId: id }]], relayout: true });
  keepPosition(() => renderPages());
  showPage(S.views.get(id), true);
  toast(`${i + 1}ページ目を複製しました`);
}

// a と b の間に入れる順番の値。間が詰まりすぎていたら、全ページの順番を振り直してから決める
async function freeOrder(a, b) {
  const ok = () => !(a && b) || (b.order - a.order > 1e-6 && (a.order + b.order) / 2 > a.order && (a.order + b.order) / 2 < b.order);
  if (!ok()) {
    const ops = pagesOf(S.note).map((p, i) => mk('page.move', { pageId: p.id, order: i + 1 }));
    await commit(ops);
  }
  return a && b ? (a.order + b.order) / 2 : a ? a.order + 1 : b ? b.order - 1 : 1;
}

// pg を a と b の間に動かす。quiet: 一覧で引っぱって動かしたとき(読んでいる場所はそのまま)
async function movePage(pg, a, b, quiet) {
  const order = await freeOrder(a, b);
  const before = pg.order; // 順番を振り直したあとの値で覚える
  await commit([mk('page.move', { pageId: pg.id, order })]);
  pushUndo({ undo: [['page.move', { pageId: pg.id, order: before }]], redo: [['page.move', { pageId: pg.id, order }]], relayout: true });
  if (quiet) return keepPosition(() => renderPages());
  renderPages();
  // メニューで動かしたときは、動かしたページを表示する
  showPage(S.views.get(pg.id));
  const n = pagesOf(S.note).indexOf(pg) + 1;
  toast(`${n}ページ目に移動しました`);
}

function drawThumb(canvas, pg) {
  const W = 120;
  canvas.width = W * 2;
  canvas.height = Math.round((W * 2 * pg.h) / pg.w);
  const ctx = canvas.getContext('2d');
  const bg = bgOf(pg);
  ctx.fillStyle = paperColor(bg);
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  const scale = canvas.width / pg.w;
  const draw = () => {
    const c2 = scaledCtx(canvas, pg);
    // 小さく描くと罫線が消えるので、画面で 0.8px 以上の太さにする
    if (bg?.type === 'blank') paintTemplate(c2, bg, pg.w, pg.h, 1.6 / scale);
    for (const e of layered(strokesOf(S.note, pg.id))) {
      if (isItem(e.data)) drawItem(c2, styleOf(e), e.off);
      else drawStroke(c2, styleOf(e), e.off, geoOf(e));
    }
  };
  if (bg?.type === 'pdf') {
    // 前の描画が終わっていなければ止める
    canvas._holder?.task?.cancel?.();
    const holder = (canvas._holder = {});
    renderPdfPage(canvas, bg.hash, bg.page, holder, bg.rot || 0).then(() => { if (canvas._holder === holder) draw(); }).catch(() => { if (canvas._holder === holder) draw(); });
  } else draw();
}

// 右下のページ表示を押すと、ページ番号を入れて移動できる
function gotoPagePopover(anchor) {
  const pages = pagesOf(S.note);
  openPopover(anchor, (body, close) => {
    body.classList.add('goto-pop');
    body.innerHTML = `<form class="goto"><label><span class="menu-cap">ページへ移動(1〜${pages.length})</span><input type="number" min="1" max="${pages.length}" inputmode="numeric"></label><button type="submit" class="primary">移動</button></form>`;
    const inp = body.querySelector('input');
    inp.value = (currentPage() ? pages.indexOf(currentPage()) : 0) + 1;
    body.querySelector('form').onsubmit = (e) => {
      e.preventDefault();
      const n = Math.max(1, Math.min(pages.length, Math.round(+inp.value || 1)));
      close();
      showPage(S.views.get(pages[n - 1].id));
    };
    setTimeout(() => { inp.focus(); inp.select(); });
  }, { align: 'end' });
}

init().catch((e) => {
  console.error(e);
  document.body.innerHTML = `<p style="padding:24px">起動できませんでした: ${esc(e.message)}</p>`;
});
