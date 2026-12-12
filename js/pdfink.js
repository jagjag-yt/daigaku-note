// PDF の中に焼き付いた GoodNotes の手書きを、かきためノートの線として抜き出す。DOM なし(Node でテストできる)。
//
// GoodNotes のノートを PDF にしてから GoodNotes に読み込み直すと(人から受け取ったノートなど)、
// 手書きは「用紙の PDF」のページの中身になり、背景と一緒に描かれる。そのままでは消しゴムや投げ縄で扱えない。
// iPad の GoodNotes が書き出した PDF では、線は1本ずつ次の形で入っている(実物の .goodnotes 12冊で確かめた):
//
//   q 0.5454546 0 0 -0.5454546 0 <ページの高さ> cm  x y m  … c  … c  S  Q
//   (投げ縄で動かした線は、行列の移動の部分が変わる: q 0.5454546 0 0 -0.5454546 6.023 569.451 cm …)
//
// 0.5454546 = 72/132(GoodNotes の座標 → PDF の pt)。太さ(w)・色(SC)・透明度(gs の CA)は q の外で1回だけ決め、
// あとの線に引き継ぐ。蛍光ペンは /CA 0.5 と /BM /Multiply。この形にぴったり合うものだけを線にして、PDF からは取り除く。
// 合わないもの(印刷された図、塗りつぶした筆の線、画像の中の手書き)は背景のまま残す。
// 注釈の手書き(/Ink)も同じように線にして、注釈から取り除く。

const SCALE = 72 / 132;
const EPS = 1e-3;

// ---------- 内容ストリームの字句 ----------
const WS = new Set([0, 9, 10, 12, 13, 32]);
const DELIM = new Set([40, 41, 60, 62, 91, 93, 123, 125, 47, 37]);
const NUM = /^[+-]?(\d+\.?\d*|\.\d+)$/;

// 字句の並び。{ k: 'n' 数 | 'm' 名前 | 'o' 演算子 | 'x' そのほか(文字列・配列など), v, s: 始まり, e: 終わり }
export function tokenize(b) {
  const out = [];
  const n = b.length;
  let i = 0;
  while (i < n) {
    const c = b[i];
    if (WS.has(c)) { i++; continue; }
    if (c === 37) { while (i < n && b[i] !== 10 && b[i] !== 13) i++; continue; } // % コメント
    const s = i;
    if (c === 40) { // ( 文字列 )
      let depth = 0;
      for (; i < n; i++) {
        if (b[i] === 92) { i++; continue; }
        if (b[i] === 40) depth++;
        else if (b[i] === 41 && --depth === 0) { i++; break; }
      }
      out.push({ k: 'x', s, e: i });
      continue;
    }
    if (c === 60 && b[i + 1] === 60) { out.push({ k: 'x', v: '<<', s, e: i + 2 }); i += 2; continue; }
    if (c === 62 && b[i + 1] === 62) { out.push({ k: 'x', v: '>>', s, e: i + 2 }); i += 2; continue; }
    if (c === 60) { while (i < n && b[i] !== 62) i++; i++; out.push({ k: 'x', s, e: i }); continue; } // <16進>
    if (c === 91 || c === 93 || c === 123 || c === 125 || c === 41 || c === 62) { out.push({ k: 'x', v: String.fromCharCode(c), s, e: i + 1 }); i++; continue; }
    if (c === 47) { // /名前
      i++;
      while (i < n && !WS.has(b[i]) && !DELIM.has(b[i])) i++;
      out.push({ k: 'm', v: String.fromCharCode(...b.subarray(s + 1, Math.min(i, s + 257))), s, e: i });
      continue;
    }
    while (i < n && !WS.has(b[i]) && !DELIM.has(b[i])) i++;
    if (i - s > 256) { out.push({ k: 'x', s, e: i }); continue; } // 長すぎるものは演算子でも数でもない
    const w = String.fromCharCode(...b.subarray(s, i));
    if (NUM.test(w)) { out.push({ k: 'n', v: +w, s, e: i }); continue; }
    out.push({ k: 'o', v: w, s, e: i });
    if (w === 'ID') { // 埋め込み画像: ID のあとは「空白 EI 区切り」までがバイナリ
      i++;
      while (i < n && !(WS.has(b[i - 1]) && b[i] === 69 && b[i + 1] === 73 && (i + 2 >= n || WS.has(b[i + 2]) || DELIM.has(b[i + 2])))) i++;
      out.push({ k: 'x', s: s + 3, e: i });
    }
  }
  return out;
}

// ---------- 行列 ----------
const mul = (a, b) => [ // a のあとに b(PDF の cm: 新しい CTM = m × 今の CTM)
  a[0] * b[0] + a[1] * b[2], a[0] * b[1] + a[1] * b[3],
  a[2] * b[0] + a[3] * b[2], a[2] * b[1] + a[3] * b[3],
  a[4] * b[0] + a[5] * b[2] + b[4], a[4] * b[1] + a[5] * b[3] + b[5],
];
const apply = (m, x, y) => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];

// ---------- 色 ----------
const hex2 = (v) => Math.round(Math.max(0, Math.min(1, v)) * 255).toString(16).padStart(2, '0');
function colorHex(kind, c) {
  if (!c || c.some((v) => !Number.isFinite(v))) return null;
  if (kind === 'gray' && c.length === 1) return '#' + hex2(c[0]).repeat(3);
  if (kind === 'rgb' && c.length === 3) return '#' + c.map(hex2).join('');
  if (kind === 'cmyk' && c.length === 4) return '#' + [0, 1, 2].map((i) => hex2((1 - c[i]) * (1 - c[3]))).join('');
  return null;
}

// ---------- 線の形 ----------
// 3次ベジェを点にする(長さに合わせて分ける)
function cubic(out, p0, p1, p2, p3, unit) {
  const len = Math.hypot(p1[0] - p0[0], p1[1] - p0[1]) + Math.hypot(p2[0] - p1[0], p2[1] - p1[1]) + Math.hypot(p3[0] - p2[0], p3[1] - p2[1]);
  const n = Math.max(1, Math.min(16, Math.ceil(len / unit)));
  for (let k = 1; k <= n; k++) {
    const t = k / n, u = 1 - t;
    const a = u * u * u, b = 3 * u * u * t, c = 3 * u * t * t, d = t * t * t;
    out.push([a * p0[0] + b * p1[0] + c * p2[0] + d * p3[0], a * p0[1] + b * p1[1] + c * p2[1] + d * p3[1]]);
  }
}

// GoodNotes の手書きの行列 [72/132, 0, 0, -72/132, e, f] か(移動 e, f は、投げ縄で動かした線に入る)
const gnMatrix = (m) => Math.abs(m[0] - SCALE) <= EPS && Math.abs(m[3] + SCALE) <= EPS && Math.abs(m[1]) <= EPS && Math.abs(m[2]) <= EPS;

const PATH = new Set(['m', 'l', 'c', 'v', 'y', 'h']);
const ARGS = { m: 2, l: 2, c: 6, v: 4, y: 4, h: 0 };

// q の位置 i から「q 行列 cm 道のり S Q」の形か。合えば { end: Q の次, m: cm の行列, segs } を返す
function inkBlock(T, i) {
  const t = T[i + 7];
  if (!t || t.k !== 'o' || t.v !== 'cm') return null;
  for (let k = 1; k <= 6; k++) if (T[i + k].k !== 'n') return null;
  const m = [1, 2, 3, 4, 5, 6].map((k) => T[i + k].v);
  if (!gnMatrix(m)) return null;
  const segs = [];
  let j = i + 8, nums = [];
  for (; j < T.length; j++) {
    const x = T[j];
    if (x.k === 'n') { nums.push(x.v); continue; }
    if (x.k !== 'o') return null;
    if (PATH.has(x.v)) {
      if (nums.length !== ARGS[x.v]) return null;
      segs.push([x.v, nums]);
      nums = [];
      continue;
    }
    if (x.v === 'S' && !nums.length && segs.length && segs[0][0] === 'm' && T[j + 1]?.k === 'o' && T[j + 1].v === 'Q') return { end: j + 2, m, segs };
    return null;
  }
  return null;
}

// 道のりを、ページの座標(左上が原点・pt)の点の並びにする。m ごとに別の線
function pathLines(segs, ctm, toPage, unit) {
  const lines = [];
  let cur = null, start = null, last = null;
  const P = (x, y) => toPage(...apply(ctm, x, y));
  for (const [op, a] of segs) {
    if (op === 'm') {
      if (cur) lines.push(cur);
      last = start = P(a[0], a[1]);
      cur = [last];
    } else if (op === 'l') {
      last = P(a[0], a[1]);
      cur.push(last);
    } else if (op === 'c' || op === 'v' || op === 'y') {
      const p1 = op === 'v' ? last : P(a[0], a[1]);
      const p2 = op === 'y' ? P(a[2], a[3]) : P(a[op === 'v' ? 0 : 2], a[op === 'v' ? 1 : 3]);
      const p3 = P(a[a.length - 2], a[a.length - 1]);
      cubic(cur, last, p1, p2, p3, unit);
      last = p3;
    } else if (op === 'h') {
      cur.push(start);
      last = start;
    }
  }
  if (cur) lines.push(cur);
  return lines;
}

// ---------- PDF の中を見る(pdf-lib) ----------
function lookup(L, ctx, v) { return v instanceof L.PDFRef ? ctx.lookup(v) : v; }
// ページの属性(親から受け継ぐものも見る)
function inherited(L, node, key) {
  let n = node;
  for (let k = 0; n && k < 32; k++) {
    const v = n.get(L.PDFName.of(key));
    if (v !== undefined) return lookup(L, n.context, v);
    n = lookup(L, n.context, n.get(L.PDFName.of('Parent')));
  }
  return undefined;
}
const num = (L, v, d) => (v instanceof L.PDFNumber ? v.asNumber() : d);
// 色空間の名前 → 'gray' | 'rgb' | 'cmyk' | null(パターン・特色など、線にしないもの)
function csKind(L, ctx, res, name) {
  const direct = { DeviceGray: 'gray', G: 'gray', DeviceRGB: 'rgb', RGB: 'rgb', DeviceCMYK: 'cmyk', CMYK: 'cmyk' }[name];
  if (direct) return direct;
  const dict = res && lookup(L, ctx, res.get(L.PDFName.of('ColorSpace')));
  let cs = dict instanceof L.PDFDict ? lookup(L, ctx, dict.get(L.PDFName.of(name))) : null;
  if (cs instanceof L.PDFName) return csKind(L, ctx, null, cs.decodeText());
  if (!(cs instanceof L.PDFArray) || !cs.size()) return null;
  const fam = lookup(L, ctx, cs.get(0));
  const fn = fam instanceof L.PDFName ? fam.decodeText() : '';
  if (fn === 'CalGray') return 'gray';
  if (fn === 'CalRGB') return 'rgb';
  if (fn === 'ICCBased') {
    const st = lookup(L, ctx, cs.get(1));
    const n = st && st.dict ? num(L, lookup(L, ctx, st.dict.get(L.PDFName.of('N'))), 0) : 0;
    return { 1: 'gray', 3: 'rgb', 4: 'cmyk' }[n] || null;
  }
  return null;
}
// gs の名前 → { CA, ca, BM, LW, dash, smask }(書いてあるものだけ)
function extGState(L, ctx, res, name) {
  const dict = res && lookup(L, ctx, res.get(L.PDFName.of('ExtGState')));
  const g = dict instanceof L.PDFDict ? lookup(L, ctx, dict.get(L.PDFName.of(name))) : null;
  if (!(g instanceof L.PDFDict)) return {};
  const out = {};
  const ca = lookup(L, ctx, g.get(L.PDFName.of('CA')));
  if (ca instanceof L.PDFNumber) out.CA = ca.asNumber();
  const lw = lookup(L, ctx, g.get(L.PDFName.of('LW')));
  if (lw instanceof L.PDFNumber) out.LW = lw.asNumber();
  const fa = lookup(L, ctx, g.get(L.PDFName.of('ca')));
  if (fa instanceof L.PDFNumber) out.ca = fa.asNumber();
  // 破線(/D [[…] 位相])と、柔らかいマスク(None 以外)は手書きにしない印として返す
  const d = lookup(L, ctx, g.get(L.PDFName.of('D')));
  if (d instanceof L.PDFArray) { const a = lookup(L, ctx, d.get(0)); out.dash = a instanceof L.PDFArray && a.size() > 0; }
  const sm = lookup(L, ctx, g.get(L.PDFName.of('SMask')));
  if (sm !== undefined) out.smask = !(sm instanceof L.PDFName && sm.decodeText() === 'None');
  let bm = lookup(L, ctx, g.get(L.PDFName.of('BM')));
  if (bm instanceof L.PDFArray) bm = lookup(L, ctx, bm.get(0));
  if (bm instanceof L.PDFName) out.BM = bm.decodeText();
  return out;
}

function contentBytes(L, ctx, contents) {
  const list = contents instanceof L.PDFArray ? contents.asArray().map((r) => lookup(L, ctx, r)) : [contents];
  const parts = [];
  for (const st of list) {
    if (!st) continue;
    if (!(st instanceof L.PDFRawStream)) return null;
    parts.push(L.decodePDFRawStream(st).decode(), new Uint8Array([10]));
  }
  const total = parts.reduce((a, p) => a + p.length, 0);
  const out = new Uint8Array(total);
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
}

// 1ページの内容ストリームから手書きを探す。返り値 { lines: [...], cut: [[始まり, 終わり], …] }
// env.box = ページの見える範囲 [x0, y0, x1, y1](切り抜きがページ全体かを見る)。
// 次のものは手書きにせず背景に残す: 切り抜き(W)の中・破線・柔らかいマスク付き、
// あとから不透明な塗り・画像が上に重なるもの(取り出すと、隠れていた部分が上に出てしまうため)
export function scanContent(bytes, res, env) {
  const T = tokenize(bytes);
  const found = []; // { lines, s, e, box: [x0, y0, x1, y1](PDF の座標), covered }
  let g = { ctm: [1, 0, 0, 1, 0, 0], w: 1, cs: 'gray', sc: [0], CA: 1, ca: 1, BM: 'Normal', clip: false, dash: false, smask: false, gn: false };
  const stack = [];
  let ops = [];
  let path = null; // 今の道のりの範囲(PDF の座標)と、ページ全体を覆う四角だけか
  let pendingClip = false;
  const nums = () => ops.filter((x) => x.k === 'n').map((x) => x.v);
  const lastName = () => { for (let k = ops.length - 1; k >= 0; k--) if (ops[k].k === 'm') return ops[k].v; return undefined; };
  const addPt = (x, y) => {
    const [X, Y] = apply(g.ctm, x, y);
    if (!path) path = { x0: X, y0: Y, x1: X, y1: Y, onlyRect: true, rects: 0, curves: 0, segs: 0 };
    path.x0 = Math.min(path.x0, X); path.y0 = Math.min(path.y0, Y); path.x1 = Math.max(path.x1, X); path.y1 = Math.max(path.y1, Y);
  };
  // 不透明なものが範囲 b に描かれた: それより前の手書きで重なるものは残す
  const cover = (b) => {
    if (!b) return;
    for (const f of found) if (!f.covered && f.box[0] < b[2] && b[0] < f.box[2] && f.box[1] < b[3] && b[1] < f.box[3]) f.covered = true;
  };
  const opaque = () => g.ca >= 0.99 && (g.BM === 'Normal' || g.BM === 'Compatible') && !g.smask;
  const box = env.box;
  for (let i = 0; i < T.length; i++) {
    const t = T[i];
    if (t.k !== 'o') { ops.push(t); continue; }
    const op = t.v;
    switch (op) {
      case 'q': {
        const blk = inkBlock(T, i);
        if (blk) {
          const color = colorHex(g.cs, g.sc);
          const ctm = mul(blk.m, g.ctm);
          if (color && g.CA > 0.02 && g.w > 0 && !g.clip && !g.dash && !g.smask) {
            const sc = Math.sqrt(Math.abs(ctm[0] * ctm[3] - ctm[1] * ctm[2]));
            const marker = g.BM === 'Multiply' || g.CA < 0.9;
            const width = g.w * sc;
            let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
            const raw = pathLines(blk.segs, ctm, (x, y) => {
              x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y);
              return env.toPage(x, y);
            }, env.unit);
            const h = width / 2;
            // 見える範囲の外にある線は取り出さない(背景に残しても見えない)
            if (box && (x1 + h < box[0] || x0 - h > box[2] || y1 + h < box[1] || y0 - h > box[3])) { i = blk.end - 1; break; }
            found.push({ lines: raw.map((line) => ({ line, color, width: width * env.k, marker })), s: t.s, e: T[blk.end - 1].e, box: [x0 - h, y0 - h, x1 + h, y1 + h], covered: false });
            i = blk.end - 1;
            break;
          }
        }
        stack.push({ ...g });
        break;
      }
      case 'Q': if (stack.length) g = stack.pop(); break;
      case 'cm': {
        const n = nums();
        if (n.length === 6) {
          g.ctm = mul(n, g.ctm);
          if (gnMatrix(n)) g.gn = true; // GoodNotes の手書きの行列の中(塗りで描いた筆の線など)
        }
        break;
      }
      case 'w': { const n = nums(); if (n.length) g.w = n[n.length - 1]; break; }
      case 'd': { const n = nums(); g.dash = n.length > 1; break; } // [配列] 位相: 配列が空でなければ破線
      case 'CS': { const name = lastName(); g.cs = name ? env.cs(res, name) : null; g.sc = g.cs === 'cmyk' ? [0, 0, 0, 1] : g.cs === 'rgb' ? [0, 0, 0] : [0]; break; }
      case 'SC': case 'SCN': g.sc = ops.some((x) => x.k === 'm') ? null : nums(); break;
      case 'G': g.cs = 'gray'; g.sc = nums(); break;
      case 'RG': g.cs = 'rgb'; g.sc = nums(); break;
      case 'K': g.cs = 'cmyk'; g.sc = nums(); break;
      case 'gs': {
        const name = lastName();
        if (name) {
          const e = env.gs(res, name);
          for (const k of ['CA', 'ca', 'BM', 'dash', 'smask']) if (k in e) g[k] = e[k];
          if ('LW' in e) g.w = e.LW;
        }
        break;
      }
      // 道のり(範囲だけ追う)
      case 'm': case 'l': { const n = nums(); if (n.length >= 2) { addPt(n[0], n[1]); path.onlyRect = false; path.segs++; } break; }
      case 'c': case 'v': case 'y': { const n = nums(); for (let k = 0; k + 1 < n.length; k += 2) addPt(n[k], n[k + 1]); if (path) { path.onlyRect = false; path.curves++; path.segs++; } break; }
      case 're': {
        const n = nums();
        if (n.length === 4) {
          const was = path ? path.onlyRect : true;
          addPt(n[0], n[1]); addPt(n[0] + n[2], n[1]); addPt(n[0], n[1] + n[3]); addPt(n[0] + n[2], n[1] + n[3]);
          path.onlyRect = was && Math.abs(g.ctm[1]) < EPS && Math.abs(g.ctm[2]) < EPS;
          path.rects++;
          path.segs += 4;
        }
        break;
      }
      case 'W': case 'W*': pendingClip = true; break;
      default:
        if (op === 'f' || op === 'F' || op === 'f*' || op === 'B' || op === 'B*' || op === 'b' || op === 'b*') {
          // 小さな塗り(点など。長い辺が 30pt 未満)と、手書きの行列の中の筆の線(曲線の輪郭)は、手書きどうしの重なりなので見ない。
          // 手書きの行列の中でも、四角や少ない辺の多角形で縦横とも 30pt 以上のもの(塗りつぶした図形・答えを隠す帯)は覆うものとみなす
          if (path && opaque()) {
            const w = path.x1 - path.x0, h = path.y1 - path.y0;
            const shape = !path.curves && (path.onlyRect || path.segs <= 12) && Math.min(w, h) >= 30; // 四角だけなら数は問わない
            if (g.gn ? shape : Math.max(w, h) >= 30) cover([path.x0, path.y0, path.x1, path.y1]);
          }
        } else if (op === 'Do' || op === 'EI') {
          // 画像・フォームが上に描かれる: その範囲で覆う
          if (opaque()) {
            const name = op === 'Do' ? lastName() : null;
            const form = name ? env.xobject(res, name) : { image: true };
            if (!form) cover(box); // 読めないもの: 保守的にページ全体
            else {
              // 画像は単位の四角、フォームは /BBox を /Matrix と今の行列で写した範囲
              const [bx0, by0, bx1, by1] = form.image ? [0, 0, 1, 1] : form.bbox;
              const m = form.image ? g.ctm : mul(form.matrix, g.ctm);
              const c = [[bx0, by0], [bx1, by0], [bx0, by1], [bx1, by1]].map(([x, y]) => apply(m, x, y));
              cover([Math.min(...c.map((p) => p[0])), Math.min(...c.map((p) => p[1])), Math.max(...c.map((p) => p[0])), Math.max(...c.map((p) => p[1]))]);
            }
          }
        } else if (op === 'sh') {
          if (opaque()) cover(box);
        }
        break;
    }
    // 道のりを使い終える演算子: 切り抜きを決めて、道のりを捨てる
    if (op === 'n' || op === 'S' || op === 's' || op === 'f' || op === 'F' || op === 'f*' || op === 'B' || op === 'B*' || op === 'b' || op === 'b*') {
      if (pendingClip) {
        const whole = path && path.onlyRect && path.rects === 1 && box && path.x0 <= box[0] + 1 && path.y0 <= box[1] + 1 && path.x1 >= box[2] - 1 && path.y1 >= box[3] - 1;
        if (!whole) g.clip = true;
        pendingClip = false;
      }
      path = null;
    }
    ops = [];
  }
  const lines = [], cut = [];
  for (const f of found) {
    if (f.covered) continue;
    lines.push(...f.lines);
    cut.push([f.s, f.e]);
  }
  return { lines, cut };
}

// 注釈の手書き(/Ink)。返り値 { lines, keep: 残す注釈の参照の並び, drop: 取り除いた注釈(とそのポップアップ)の参照 } / 何もなければ null
function scanInk(L, ctx, annots, env) {
  if (!(annots instanceof L.PDFArray)) return null;
  const lines = [], keep = [], drop = [];
  let found = false;
  for (const ref of annots.asArray()) {
    const a = lookup(L, ctx, ref);
    const sub = a instanceof L.PDFDict ? lookup(L, ctx, a.get(L.PDFName.of('Subtype'))) : null;
    const ink = sub instanceof L.PDFName && sub.decodeText() === 'Ink' ? lookup(L, ctx, a.get(L.PDFName.of('InkList'))) : null;
    const flags = a instanceof L.PDFDict ? num(L, lookup(L, ctx, a.get(L.PDFName.of('F'))), 0) : 0;
    const c = ink && lookup(L, ctx, a.get(L.PDFName.of('C')));
    const comps = c instanceof L.PDFArray ? c.asArray().map((v) => num(L, lookup(L, ctx, v), NaN)) : [0];
    const color = colorHex({ 1: 'gray', 3: 'rgb', 4: 'cmyk' }[comps.length], comps);
    if (!(ink instanceof L.PDFArray) || flags & (2 | 32) || !color) { keep.push(ref); continue; } // 隠した注釈・色のない注釈は残す
    const bs = lookup(L, ctx, a.get(L.PDFName.of('BS')));
    const border = lookup(L, ctx, a.get(L.PDFName.of('Border')));
    let w = 1;
    if (bs instanceof L.PDFDict) w = num(L, lookup(L, ctx, bs.get(L.PDFName.of('W'))), 1);
    else if (border instanceof L.PDFArray && border.size() >= 3) w = num(L, lookup(L, ctx, border.get(2)), 1);
    const CA = num(L, lookup(L, ctx, a.get(L.PDFName.of('CA'))), 1);
    if (!(w > 0) || CA <= 0.02) { keep.push(ref); continue; }
    const got = [];
    for (const arr of ink.asArray()) {
      const v = lookup(L, ctx, arr);
      if (!(v instanceof L.PDFArray)) continue;
      const n = v.asArray().map((x) => num(L, lookup(L, ctx, x), NaN));
      const line = [];
      for (let i = 0; i + 1 < n.length; i += 2) if (Number.isFinite(n[i]) && Number.isFinite(n[i + 1])) line.push(env.toPage(n[i], n[i + 1]));
      if (line.length) got.push({ line, color, width: w * env.k, marker: CA < 0.9 });
    }
    if (!got.length) { keep.push(ref); continue; }
    lines.push(...got);
    found = true;
    if (ref instanceof L.PDFRef) drop.push(ref);
    const pop = a.get(L.PDFName.of('Popup'));
    if (pop instanceof L.PDFRef) drop.push(pop);
  }
  if (!found) return null;
  const gone = new Set(drop.map(String));
  return { lines, keep: keep.filter((r) => !gone.has(String(r))), drop };
}

// GoodNotes の手書きの行列(縮尺の数字の並び)か /Ink の注釈が、PDF のどこかにありそうか。
// pdf-lib で全体を読む前に、ストリームを展開して文字の並びを探すだけの軽い下見(ふつうの講義の PDF はここで終える)
// 数の書き方が少し違っても(桁数・改行)見つかるように、正規表現で探す
const SIG = /\.545\d*\s+0\s+0\s+-0?\.545/;
const latin1 = (b) => new TextDecoder('latin1').decode(b);
const hasSig = (b) => SIG.test(latin1(b));
async function inflate(body) {
  const ds = new DecompressionStream('deflate');
  return new Uint8Array(await new Response(new Blob([body]).stream().pipeThrough(ds)).arrayBuffer());
}
export async function mayHaveInk(data) {
  const text = new TextDecoder('latin1').decode(data);
  if (/\/Subtype\s*\/Ink\b/.test(text)) return true;
  const re = /(?:^|[^d])stream\r?\n/g;
  let m;
  while ((m = re.exec(text))) {
    const start = m.index + m[0].length;
    const end = text.indexOf('endstream', start);
    if (end < 0) break;
    re.lastIndex = end + 9;
    // ストリームの辞書: 直前の「n 0 obj」から stream まで(辞書の中に << >> が入れ子になっていてもよいように)
    const dictAll = text.slice(Math.max(0, m.index - 2000), m.index);
    const objAt = dictAll.lastIndexOf('obj');
    const dict = objAt >= 0 ? dictAll.slice(objAt) : dictAll.slice(dictAll.lastIndexOf('<<'));
    if (/\/Subtype\s*\/Image/.test(dict)) continue;
    // 中身の長さ: 辞書に数で書いてあればそれを使う。なければ endstream の前の改行を除く
    // (圧縮したデータの最後のバイトがたまたま改行のこともあるので、展開に失敗したら改行を1つずつ戻して試す)
    const len = /\/Length\s+(\d+)(?!\d)(?!\s+\d+\s+R)/.exec(dict);
    let stop = end;
    const exact = len && start + +len[1] <= end ? start + +len[1] : -1;
    if (exact < 0) while (stop > start && (data[stop - 1] === 0x0a || data[stop - 1] === 0x0d)) stop--;
    let body = data.subarray(start, exact >= 0 ? exact : stop);
    const filter = /\/Filter\s*(\/[A-Za-z0-9]+|\[[^\]]*\])/.exec(dict);
    if (!filter && /\/Filter/.test(dict)) return true; // /Filter が参照などで読めない: 念のため pdf-lib で見る
    if (filter) {
      if (filter[1] !== '/FlateDecode' && !/^\[\s*\/FlateDecode\s*\]$/.test(filter[1])) return true; // 読めない圧縮は、念のため pdf-lib で見る
      let ok = false;
      for (let e = body.length + start; e <= end && e <= stop + 2 && !ok; e++) {
        try { body = await inflate(data.subarray(start, e)); ok = true; } catch { if (exact >= 0) break; }
      }
      if (!ok) return true; // 展開できないものは、念のため pdf-lib で見る
    }
    if (hasSig(body) || /\/Subtype\s*\/Ink\b/.test(latin1(body.subarray(0, 1 << 20)))) return true;
  }
  return false;
}

// これより大きい PDF は抜き出さない(iPad でメモリが足りなくなるのを避ける)
export const MAX_PDF = 150 * 1024 * 1024;

// PDF(バイト列)から手書きを抜き出す。L = pdf-lib。
// 返り値 { pages: [{ w, h, lines: [{ line: [[x, y], …], color, width, marker }] } | null, …], data: 手書きを除いた PDF }
// 手書きが見つからなければ null(元の PDF をそのまま使う)。座標はページの左上(見える範囲の左上)が原点の pt
export async function extractInk(L, data) {
  if (data.length > MAX_PDF || !(await mayHaveInk(data))) return null;
  const doc = await L.PDFDocument.load(data, { ignoreEncryption: true, updateMetadata: false });
  if (doc.isEncrypted) return null;
  const ctx = doc.context;
  const env0 = {
    cs: (res, name) => csKind(L, ctx, res, name),
    gs: (res, name) => extGState(L, ctx, res, name),
    // XObject の名前 → { image: true } | { bbox, matrix }(フォーム) | null(読めない)
    xobject: (res, name) => {
      const dict = res && lookup(L, ctx, res.get(L.PDFName.of('XObject')));
      const x = dict instanceof L.PDFDict ? lookup(L, ctx, dict.get(L.PDFName.of(name))) : null;
      if (!x || !x.dict) return null;
      const st = lookup(L, ctx, x.dict.get(L.PDFName.of('Subtype')));
      if (st instanceof L.PDFName && st.decodeText() === 'Image') return { image: true };
      const nums = (key, len) => {
        const a = lookup(L, ctx, x.dict.get(L.PDFName.of(key)));
        if (!(a instanceof L.PDFArray) || a.size() !== len) return null;
        const v = a.asArray().map((e) => num(L, lookup(L, ctx, e), NaN));
        return v.every(Number.isFinite) ? v : null;
      };
      const bb = nums('BBox', 4);
      if (!bb) return null;
      return { bbox: [Math.min(bb[0], bb[2]), Math.min(bb[1], bb[3]), Math.max(bb[0], bb[2]), Math.max(bb[1], bb[3])], matrix: nums('Matrix', 6) || [1, 0, 0, 1, 0, 0] };
    },
  };
  const all = doc.getPages();
  // 内容ストリームの参照が、いくつのページから使われているか(ほかのページでまだ使うものは消さない)
  const uses = new Map();
  const count = (r) => { if (r instanceof L.PDFRef) uses.set(String(r), (uses.get(String(r)) || 0) + 1); };
  for (const page of all) {
    const c = page.node.get(L.PDFName.of('Contents'));
    count(c);
    const ca = lookup(L, ctx, c);
    if (ca instanceof L.PDFArray) ca.asArray().forEach(count);
  }
  const drop = [];
  const pages = [];
  let any = false;
  for (const page of all) {
    await new Promise((r) => setTimeout(r, 0)); // ページごとに画面の処理を譲る
    let out = null;
    try {
      const crop = page.getCropBox(), media = page.getMediaBox();
      // pdf.js と同じく、見える範囲は CropBox と MediaBox の重なり
      const x0 = Math.max(crop.x, media.x), y0 = Math.max(crop.y, media.y);
      const x1 = Math.min(crop.x + crop.width, media.x + media.width), y1 = Math.min(crop.y + crop.height, media.y + media.height);
      if (page.getRotation().angle % 360 || !(x1 > x0) || !(y1 > y0)) { pages.push(null); continue; } // 回したページは扱わない
      const node = page.node;
      const env = { ...env0, k: 1, unit: 1.5, box: [x0, y0, x1, y1], toPage: (x, y) => [x - x0, y1 - y] };
      const res0 = inherited(L, node, 'Resources');
      const res = res0 instanceof L.PDFDict ? res0 : null;
      out = { w: x1 - x0, h: y1 - y0, lines: [] };
      const cref = node.get(L.PDFName.of('Contents'));
      const contents = lookup(L, ctx, cref);
      const bytes = contents ? contentBytes(L, ctx, contents) : null;
      if (bytes && hasSig(bytes)) {
        const { lines, cut } = scanContent(bytes, res, env);
        if (cut.length) {
          const parts = [];
          let at = 0;
          for (const [s, e] of cut) { parts.push(bytes.subarray(at, s)); at = e; }
          parts.push(bytes.subarray(at));
          const nb = new Uint8Array(parts.reduce((a, p) => a + p.length, 0));
          let o = 0;
          for (const p of parts) { nb.set(p, o); o += p.length; }
          node.set(L.PDFName.of('Contents'), ctx.register(ctx.flateStream(nb)));
          // 古い内容ストリームは、ほかのページで使っていなければ消す(手書きのデータを PDF に残さない)
          const olds = [cref, ...(contents instanceof L.PDFArray ? contents.asArray() : [])];
          for (const r of olds) {
            if (!(r instanceof L.PDFRef)) continue;
            const left = (uses.get(String(r)) || 1) - 1;
            uses.set(String(r), left);
            if (left === 0) drop.push(r);
          }
          out.lines.push(...lines);
        }
      }
      const annots = lookup(L, ctx, node.get(L.PDFName.of('Annots')));
      const ink = scanInk(L, ctx, annots, env);
      if (ink) {
        out.lines.push(...ink.lines);
        const aref = node.get(L.PDFName.of('Annots'));
        if (aref instanceof L.PDFRef) ctx.assign(aref, ctx.obj(ink.keep));
        else node.set(L.PDFName.of('Annots'), ctx.obj(ink.keep));
        drop.push(...ink.drop);
      }
    } catch (e) {
      // このページは読めなかった: 背景のまま(ほかのページは続ける)
      // 内容ストリームを差し替えたあとで失敗したときは、抜き出した線は残す(背景から消えた線をなくさない)
      console.warn('PDF のページから手書きを抜き出せませんでした', e);
    }
    if (out && out.lines.length) any = true;
    pages.push(out && out.lines.length ? out : null);
  }
  if (!any) return null;
  for (const r of drop) ctx.delete(r);
  return { pages, data: await doc.save() };
}
