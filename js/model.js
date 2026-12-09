// かきためノートのデータモデル。
// ノートは「変更(op)の記録」の積み重ねで表す。各 op には {端末ID d, 端末内連番 c, ランポート時計 l} が付く。
// 状態は op をどの順番で適用しても同じになる(LWW レジスタの集まり)ので、
// 端末ごとに書いた op を後から足し合わせるだけで同期(マージ)できる。
// DOM には依存しない(Node でテストできる)。

// note.fav: お気に入り / note.purge: ゴミ箱から完全に削除(本棚・ゴミ箱・検索に出さず、開けない。同期の記録の中身は残る)
// note.move: ノートを入れるフォルダ / folder.*: フォルダ(op の n はフォルダの id。note.create が無いので、古い版の本棚には出ない)
export const NOTE_TYPES = ['note.create', 'note.rename', 'note.delete', 'note.restore', 'note.cover', 'note.fav', 'note.purge',
  'note.move', 'folder.create', 'folder.rename', 'folder.move', 'folder.delete',
  'tpl.add', 'tpl.delete', 'note.lock']; // note.lock: ノートのロック(LWW) / tpl.*: 自作テンプレート(n はテンプレートの id。中身は PDF のページ)

export const PAGE_A4 = { w: 595.28, h: 841.89 };

export function newId(len = 12) {
  const a = new Uint8Array(len);
  crypto.getRandomValues(a);
  const chars = '0123456789abcdefghijklmnopqrstuvwxyz';
  let s = '';
  for (const b of a) s += chars[b % 36];
  return s;
}

// スタンプの比較: ランポート時計 → 端末ID の順。全端末で同じ結果になる。
export function cmp(a, b) {
  return a.l - b.l || (a.d < b.d ? -1 : a.d > b.d ? 1 : 0);
}
const newer = (s, reg) => !reg || cmp(s, reg) > 0;

export class Recorder {
  constructor(device, counter = 0, lamport = 0) {
    this.device = device;
    this.counter = counter;
    this.lamport = lamport;
  }
  make(n, t, p) {
    this.counter++;
    this.lamport++;
    return { id: `${this.device}:${this.counter}`, d: this.device, c: this.counter, l: this.lamport, n, t, p, ts: Date.now() };
  }
  observe(op) {
    if (op.l > this.lamport) this.lamport = op.l;
  }
  get clock() {
    return { c: this.counter, l: this.lamport };
  }
}

export function emptyNote(id) {
  return {
    id,
    title: '',
    titleS: null,
    created: null,
    deleted: false,
    delS: null,
    updatedAt: 0,
    pages: new Map(), // pageId -> {id, w, h, bg, order, orderS, alive, aliveS}
    strokes: new Map(), // strokeId -> {id, data, addS, alive, aliveS}
    pageStrokes: new Map(), // pageId -> Set(strokeId)
  };
}

function pageEntry(note, id) {
  let e = note.pages.get(id);
  if (!e) {
    e = { id, w: 0, h: 0, bg: null, bg2: null, bgS: null, order: 0, orderS: null, alive: false, aliveS: null };
    note.pages.set(id, e);
  }
  return e;
}
function strokeEntry(note, id) {
  let e = note.strokes.get(id);
  if (!e) {
    e = { id, data: null, addS: null, alive: false, aliveS: null, bbox: null, off: [0, 0], offS: null, color: null, colorS: null };
    note.strokes.set(id, e);
  }
  return e;
}
function setAlive(e, alive, s) {
  if (newer(s, e.aliveS)) {
    e.alive = alive;
    e.aliveS = s;
  }
}

export function applyOp(note, op) {
  const s = { l: op.l, d: op.d };
  if (op.ts > note.updatedAt) note.updatedAt = op.ts;
  const p = op.p || {};
  switch (op.t) {
    case 'note.create':
      if (note.created == null || op.ts < note.created) note.created = op.ts;
      if (typeof p.cover === 'string' && newer(s, note.coverS)) { note.cover = p.cover; note.coverS = s; }
      if (p.folder && newer(s, note.folderS)) { note.folder = p.folder; note.folderS = s; }
    // fallthrough: 作成時の名前も LWW の一票
    case 'note.rename':
      if (newer(s, note.titleS)) {
        note.title = p.title;
        note.titleS = s;
      }
      break;
    case 'note.cover': // 表紙の色
      if (newer(s, note.coverS)) { note.cover = p.cover; note.coverS = s; }
      break;
    case 'note.move': // 入れるフォルダ(null は本棚のいちばん上)
      if (newer(s, note.folderS)) { note.folder = p.folder || null; note.folderS = s; }
      break;
    case 'folder.create':
      note.kind = 'folder';
      if (note.created == null || op.ts < note.created) note.created = op.ts;
      if (newer(s, note.parentS)) { note.parent = p.parent || null; note.parentS = s; }
    // fallthrough: 作成時の名前も LWW の一票
    case 'folder.rename':
      note.kind = 'folder';
      if (newer(s, note.nameS)) { note.name = p.name; note.nameS = s; }
      break;
    case 'folder.move':
      if (newer(s, note.parentS)) { note.parent = p.parent || null; note.parentS = s; }
      break;
    case 'tpl.add': // 自作テンプレート: { name, hash, page, w, h }
      note.kind = 'tpl';
      if (note.created == null || op.ts < note.created) note.created = op.ts;
      note.tpl = { name: p.name, hash: p.hash, page: p.page, w: p.w, h: p.h };
      break;
    case 'tpl.delete':
      note.tplDeleted = true;
      break;
    case 'folder.delete': // フォルダの削除は取り消さない(中のノートはゴミ箱へ。戻すと本棚のいちばん上に出る)
      note.folderDeleted = true;
      break;
    case 'note.lock': // ロック(開くときにこの端末のパスコードを聞く。中身を暗号にするものではない)
      if (newer(s, note.lockS)) { note.locked = !!p.lock; note.lockS = s; }
      break;
    case 'note.fav': // お気に入り
      if (newer(s, note.favS)) { note.fav = !!p.fav; note.favS = s; }
      break;
    case 'note.purge': // 完全に削除(取り消せない。どの順で届いても消えたまま)
      note.purged = true;
      note.deleted = true;
      break;
    case 'note.delete':
    case 'note.restore':
      if (note.purged) break; // 完全に削除したノートは、ほかの端末で戻しても戻らない
      if (newer(s, note.delS)) {
        note.deleted = op.t === 'note.delete';
        note.delS = s;
      }
      break;
    case 'page.add': {
      const pg = p.page;
      const e = pageEntry(note, pg.id);
      e.w = pg.w;
      e.h = pg.h;
      e.bg = pg.bg;
      if (newer(s, e.orderS)) {
        e.order = pg.order;
        e.orderS = s;
      }
      setAlive(e, true, s);
      break;
    }
    case 'page.delete':
    case 'page.restore':
      setAlive(pageEntry(note, p.pageId), op.t === 'page.restore', s);
      break;
    case 'page.bg': {
      const e = pageEntry(note, p.pageId);
      if (newer(s, e.bgS)) {
        e.bg2 = p.bg;
        e.bgS = s;
      }
      break;
    }
    case 'page.mark': { // しおり
      const e = pageEntry(note, p.pageId);
      if (newer(s, e.markS)) { e.mark = !!p.mark; e.markS = s; }
      break;
    }
    case 'page.title': { // 目次の見出し(空文字は目次から外す)
      const e = pageEntry(note, p.pageId);
      if (newer(s, e.titleS)) { e.title = p.title || ''; e.titleS = s; }
      break;
    }
    case 'page.move': {
      const e = pageEntry(note, p.pageId);
      if (newer(s, e.orderS)) {
        e.order = p.order;
        e.orderS = s;
      }
      break;
    }
    case 'stroke.add':
    case 'item.add': { // 画像・テキストボックス(js/items.js)。線と同じに扱う
      const d = p.s;
      const e = strokeEntry(note, d.id);
      e.data = d;
      e.addS = s;
      e.bbox = bboxOf(d);
      setAlive(e, true, s);
      let set = note.pageStrokes.get(d.pageId);
      if (!set) note.pageStrokes.set(d.pageId, (set = new Set()));
      set.add(d.id);
      break;
    }
    case 'stroke.tf': // 移動(絶対位置のずれ)
      for (const [id, off] of Object.entries(p.tf)) {
        const e = strokeEntry(note, id);
        if (newer(s, e.offS)) {
          e.off = off;
          e.offS = s;
        }
      }
      break;
    case 'stroke.style': // 色の変更
      for (const [id, st] of Object.entries(p.styles)) {
        const e = strokeEntry(note, id);
        if (newer(s, e.colorS)) {
          e.color = st.color;
          e.colorS = s;
        }
      }
      break;
    case 'stroke.del':
    case 'stroke.undel':
      for (const id of p.ids) setAlive(strokeEntry(note, id), op.t === 'stroke.undel', s);
      break;
    default:
      // 知らない種類の op は無視する(新しい版で増えた機能を古い版が壊さないように)
      break;
  }
}

export function buildNote(id, ops) {
  const note = emptyNote(id);
  for (const op of ops) applyOp(note, op);
  return note;
}

// ページの背景(テンプレート変更があればそちらを優先)
export const bgOf = (pg) => (pg.bgS ? pg.bg2 : pg.bg);

// 線の見た目(色の変更・移動を反映したもの)
export function styleOf(e) {
  return e.color ? { ...e.data, color: e.color } : e.data;
}

export function pagesOf(note) {
  return [...note.pages.values()]
    .filter((p) => p.alive && p.w > 0)
    .sort((a, b) => a.order - b.order || (a.id < b.id ? -1 : 1));
}

export function strokesOf(note, pageId, hidden) {
  const set = note.pageStrokes.get(pageId);
  if (!set) return [];
  const out = [];
  for (const id of set) {
    const e = note.strokes.get(id);
    if (e && e.alive && e.data && !(hidden && hidden.has(id))) out.push(e);
  }
  out.sort((a, b) => cmp(a.addS, b.addS));
  return out;
}

// 重ね順: 線と部品(画像・テキスト・付箋)を描く順番。layer の小さいものから描き、同じ layer の中では足した順。
// layer はデータの z(最前面・最背面で付ける)。z の無いものは、部品が 0・線が 1(部品は手書きの下に置く)。
// z を知らないアプリの古いバージョンでは、今までどおり部品が手書きの下に出る
export const layerOf = (d) => (typeof d.z === 'number' && Number.isFinite(d.z) ? d.z : isItemData(d) ? 0 : 1);
export function paintOrder(list) {
  // list は足した順に並んでいる(strokesOf)。並べ替えは安定なので、同じ layer の中の順はそのまま
  return list.some((e) => layerOf(e.data) !== 1) ? [...list].sort((a, b) => layerOf(a.data) - layerOf(b.data)) : list;
}

export function buildLibrary(noteOps) {
  const map = new Map();
  for (const op of noteOps) {
    let n = map.get(op.n);
    if (!n) map.set(op.n, (n = emptyNote(op.n)));
    applyOp(n, op);
  }
  return map;
}

// 生きているフォルダ: id -> {id, name, parent, created}。親が無い・消えた・輪になっているものは、いちばん上に置く
export function foldersOf(lib) {
  const fs = new Map();
  for (const n of lib.values()) if (n.kind === 'folder' && n.nameS && !n.folderDeleted) fs.set(n.id, { id: n.id, name: n.name, parent: n.parent || null, created: n.created });
  for (const f of fs.values()) if (f.parent && !fs.has(f.parent)) f.parent = null;
  for (const f of fs.values()) {
    // 親をたどって自分に戻ってきたら輪(別々の端末で同時に移動したとき)。輪の中で id のいちばん小さいものを上に出す
    const seen = [];
    let c = f;
    while (c && c.parent && !seen.includes(c.id)) { seen.push(c.id); c = fs.get(c.parent); }
    if (c && seen.includes(c.id)) {
      const ring = seen.slice(seen.indexOf(c.id));
      fs.get(ring.sort()[0]).parent = null;
    }
  }
  return fs;
}
// 自作テンプレートの一覧(作った順)
export function customTemplates(lib) {
  return [...lib.values()].filter((n) => n.kind === 'tpl' && n.tpl && n.tpl.hash && !n.tplDeleted)
    .sort((a, b) => (a.created || 0) - (b.created || 0) || (a.id < b.id ? -1 : 1))
    .map((n) => ({ id: n.id, ...n.tpl }));
}

// ノートが入っているフォルダ(フォルダが消えていたら null = いちばん上)
export const folderOfNote = (n, fs) => (n.folder && fs.has(n.folder) ? n.folder : null);
// フォルダ id とその中のフォルダすべての id
export function folderTree(fs, id) {
  const out = new Set([id]);
  let grew = true;
  while (grew) {
    grew = false;
    for (const f of fs.values()) if (f.parent && out.has(f.parent) && !out.has(f.id)) { out.add(f.id); grew = true; }
  }
  return out;
}

export function bboxOf(d) {
  const pts = d.pts;
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (let i = 0; i < pts.length; i += 3) {
    const x = pts[i], y = pts[i + 1];
    if (x < x0) x0 = x;
    if (x > x1) x1 = x;
    if (y < y0) y0 = y;
    if (y > y1) y1 = y;
  }
  const m = d.width * 1.5;
  return { x0: x0 - m, y0: y0 - m, x1: x1 + m, y1: y1 + m };
}

// 点 (px,py) が線分 (ax,ay)-(bx,by) から r 以内か
function nearSeg(px, py, ax, ay, bx, by, r) {
  const dx = bx - ax, dy = by - ay;
  const len2 = dx * dx + dy * dy;
  let t = len2 ? ((px - ax) * dx + (py - ay) * dy) / len2 : 0;
  t = Math.max(0, Math.min(1, t));
  const cx = ax + t * dx - px, cy = ay + t * dy - py;
  return cx * cx + cy * cy <= r * r;
}

export function strokeHit(e, x, y, r) {
  x -= e.off[0];
  y -= e.off[1];
  const b = e.bbox;
  if (x < b.x0 - r || x > b.x1 + r || y < b.y0 - r || y > b.y1 + r) return false;
  const pts = e.data.pts;
  const rr = r + e.data.width / 2;
  if (pts.length === 3) return nearSeg(x, y, pts[0], pts[1], pts[0], pts[1], rr);
  for (let i = 3; i < pts.length; i += 3) {
    if (nearSeg(x, y, pts[i - 3], pts[i - 2], pts[i], pts[i + 1], rr)) return true;
  }
  return false;
}

// 画像・テキストボックスは別の種類の op で足す。部品を知らない古い版のアプリには無視してもらう
// (stroke.add だと古い版では枠線として描かれ、消しゴムで見えないまま消せてしまう)。移動・削除・色は線と同じ op
export const isItemData = (d) => !!d && (d.tool === 'image' || d.tool === 'text');
export const addType = (d) => (isItemData(d) ? 'item.add' : 'stroke.add');

// op が使うファイル(PDF・画像)。同期でファイルも一緒に送るため
export function fileRefs(op) {
  const p = op.p || {};
  if (op.t === 'page.add') {
    const bg = p.page && p.page.bg;
    if (bg && bg.type === 'pdf' && bg.hash) return [{ hash: bg.hash, type: 'application/pdf' }];
  } else if (op.t === 'tpl.add') {
    if (p.hash) return [{ hash: p.hash, type: 'application/pdf' }];
  } else if (op.t === 'item.add') {
    const d = p.s;
    if (d && d.tool === 'image' && d.hash) return [{ hash: d.hash, type: d.mime || 'image/png' }];
  }
  return [];
}
// 同期先に置くときのファイルの拡張子
export const fileExt = (type) => ({ 'application/pdf': 'pdf', 'image/png': 'png', 'image/jpeg': 'jpg', 'image/gif': 'gif', 'image/webp': 'webp' })[type] || 'bin';

// 筆圧から線の太さ(pt)
// pr: 2  本物の筆圧つきの線。ふつうの筆圧(0.2 前後)で今までの線とほぼ同じ太さになり、
//        軽く書くと細く(最小で 0.55 倍)、強く書くと太く(最大で 1.15 倍)なる。平方根で、弱い筆圧の差を大きめに出す
// pr: true 以前の線(筆圧は実際には一定の 0.5 だった)。見た目を変えないため式はそのまま
// nib(ペン先の種類): 'brush' 筆ペン は筆圧の差を大きく出す(最小 0.3 倍・最大 1.6 倍。ふつうの筆圧では万年筆とほぼ同じ)。
//                    'pencil' 鉛筆 は差を小さく(0.7〜1.1 倍)。それ以外(万年筆)は今までどおり
export function widthAt(d, p) {
  const q = Math.max(0, Math.min(1, p));
  if (d.pr === 2 && d.nib === 'brush') return d.width * (0.3 + 1.3 * Math.pow(q, 0.55));
  if (d.pr === 2 && d.nib === 'pencil') return d.width * (0.7 + 0.4 * Math.sqrt(q));
  if (d.pr === 2) return d.width * (0.55 + 0.6 * Math.sqrt(q));
  return d.pr ? d.width * (0.3 + p) : d.width;
}
