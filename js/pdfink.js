// PDF の中に焼き付いた GoodNotes の手書きを、かきためノートの線として抜き出す。DOM なし(Node でテストできる)。
//
// GoodNotes のノートを PDF にしてから GoodNotes に読み込み直すと(人から受け取ったノートなど)、
// 手書きは「用紙の PDF」のページの中身になり、背景と一緒に描かれる。そのままでは消しゴムや投げ縄で扱えない。
// iPad の GoodNotes が書き出した PDF では、線は1本ずつ次の形で入っている(実物の .goodnotes 12冊で確かめた):
//
//   q 0.5454546 0 0 -0.5454546 0 <ページの高さ> cm  x y m  … c  … c  S  Q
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
      out.push({ k: 'm', v: String.fromCharCode(...b.subarray(s + 1, i)), s, e: i });
      continue;
    }
    while (i < n && !WS.has(b[i]) && !DELIM.has(b[i])) i++;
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

const PATH = new Set(['m', 'l', 'c', 'v', 'y', 'h']);
const ARGS = { m: 2, l: 2, c: 6, v: 4, y: 4, h: 0 };

// q の位置 i から「q 行列 cm 道のり S Q」の形か。合えば { end: Q の次, m: cm の行列, segs } を返す
function inkBlock(T, i) {
  const t = T[i + 7];
  if (!t || t.k !== 'o' || t.v !== 'cm') return null;
  for (let k = 1; k <= 6; k++) if (T[i + k].k !== 'n') return null;
  const m = [1, 2, 3, 4, 5, 6].map((k) => T[i + k].v);
  if (Math.abs(m[0] - SCALE) > EPS || Math.abs(m[3] + SCALE) > EPS || Math.abs(m[1]) > EPS || Math.abs(m[2]) > EPS || Math.abs(m[4]) > EPS) return null;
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
// gs の名前 → { CA, BM, LW }(書いてあるものだけ)
function extGState(L, ctx, res, name) {
  const dict = res && lookup(L, ctx, res.get(L.PDFName.of('ExtGState')));
  const g = dict instanceof L.PDFDict ? lookup(L, ctx, dict.get(L.PDFName.of(name))) : null;
  if (!(g instanceof L.PDFDict)) return {};
  const out = {};
  const ca = lookup(L, ctx, g.get(L.PDFName.of('CA')));
  if (ca instanceof L.PDFNumber) out.CA = ca.asNumber();
  const lw = lookup(L, ctx, g.get(L.PDFName.of('LW')));
  if (lw instanceof L.PDFNumber) out.LW = lw.asNumber();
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
export function scanContent(bytes, res, env) {
  const T = tokenize(bytes);
  const lines = [], cut = [];
  let g = { ctm: [1, 0, 0, 1, 0, 0], w: 1, cs: 'gray', sc: [0], CA: 1, BM: 'Normal' };
  const stack = [];
  let ops = [];
  for (let i = 0; i < T.length; i++) {
    const t = T[i];
    if (t.k !== 'o') { ops.push(t); continue; }
    const nums = ops.filter((x) => x.k === 'n').map((x) => x.v);
    const name = [...ops].reverse().find((x) => x.k === 'm')?.v;
    switch (t.v) {
      case 'q': {
        const blk = inkBlock(T, i);
        if (blk) {
          const color = colorHex(g.cs, g.sc);
          const ctm = mul(blk.m, g.ctm);
          if (color && g.CA > 0.02 && g.w > 0) {
            const sc = Math.sqrt(Math.abs(ctm[0] * ctm[3] - ctm[1] * ctm[2]));
            const marker = g.BM === 'Multiply' || g.CA < 0.9;
            for (const line of pathLines(blk.segs, ctm, env.toPage, env.unit)) {
              lines.push({ line, color, width: g.w * sc * env.k, marker });
            }
            cut.push([t.s, T[blk.end - 1].e]);
            i = blk.end - 1;
            break;
          }
        }
        stack.push({ ...g });
        break;
      }
      case 'Q': if (stack.length) g = stack.pop(); break;
      case 'cm': if (nums.length === 6) g.ctm = mul(nums, g.ctm); break;
      case 'w': if (nums.length) g.w = nums[nums.length - 1]; break;
      case 'CS': g.cs = name ? env.cs(res, name) : null; g.sc = g.cs === 'cmyk' ? [0, 0, 0, 1] : g.cs === 'rgb' ? [0, 0, 0] : [0]; break;
      case 'SC': case 'SCN': g.sc = ops.some((x) => x.k === 'm') ? null : nums; break;
      case 'G': g.cs = 'gray'; g.sc = nums; break;
      case 'RG': g.cs = 'rgb'; g.sc = nums; break;
      case 'K': g.cs = 'cmyk'; g.sc = nums; break;
      case 'gs': if (name) { const e = env.gs(res, name); if ('CA' in e) g.CA = e.CA; if ('BM' in e) g.BM = e.BM; if ('LW' in e) g.w = e.LW; } break;
      default: break;
    }
    ops = [];
  }
  return { lines, cut };
}

// 注釈の手書き(/Ink)。返り値 { lines, keep: 残す注釈の参照の並び } / 何もなければ null
function scanInk(L, ctx, annots, env) {
  if (!(annots instanceof L.PDFArray)) return null;
  const lines = [], keep = [];
  let found = false;
  for (const ref of annots.asArray()) {
    const a = lookup(L, ctx, ref);
    const sub = a instanceof L.PDFDict ? lookup(L, ctx, a.get(L.PDFName.of('Subtype'))) : null;
    const ink = sub instanceof L.PDFName && sub.decodeText() === 'Ink' ? lookup(L, ctx, a.get(L.PDFName.of('InkList'))) : null;
    const flags = a instanceof L.PDFDict ? num(L, lookup(L, ctx, a.get(L.PDFName.of('F'))), 0) : 0;
    const c = ink && lookup(L, ctx, a.get(L.PDFName.of('C')));
    const comps = c instanceof L.PDFArray ? c.asArray().map((v) => num(L, lookup(L, ctx, v), NaN)) : [0];
    const color = colorHex({ 1: 'gray', 3: 'rgb', 4: 'cmyk' }[comps.length], comps);
    if (!(ink instanceof L.PDFArray) || flags & 2 || !color) { keep.push(ref); continue; } // 隠した注釈・色のない注釈は残す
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
  }
  return found ? { lines, keep } : null;
}

// PDF(バイト列)から手書きを抜き出す。L = pdf-lib。
// 返り値 { pages: [{ w, h, lines: [{ line: [[x, y], …], color, width, marker }] } | null, …], data: 手書きを除いた PDF }
// 手書きが見つからなければ null(元の PDF をそのまま使う)。座標はページの左上が原点の pt
export async function extractInk(L, data) {
  const doc = await L.PDFDocument.load(data, { ignoreEncryption: true, updateMetadata: false });
  if (doc.isEncrypted) return null;
  const ctx = doc.context;
  const env0 = {
    cs: (res, name) => csKind(L, ctx, res, name),
    gs: (res, name) => extGState(L, ctx, res, name),
  };
  const pages = [];
  let any = false;
  for (const page of doc.getPages()) {
    const box = page.getCropBox();
    if (page.getRotation().angle % 360 || !(box.width > 0) || !(box.height > 0)) { pages.push(null); continue; } // 回したページは扱わない
    const node = page.node;
    const env = { ...env0, k: 1, unit: 1.5, toPage: (x, y) => [x - box.x, box.y + box.height - y] };
    const res = inherited(L, node, 'Resources');
    const out = { w: box.width, h: box.height, lines: [] };
    const contents = lookup(L, ctx, node.get(L.PDFName.of('Contents')));
    const bytes = contents ? contentBytes(L, ctx, contents) : null;
    if (bytes) {
      const { lines, cut } = scanContent(bytes, res instanceof L.PDFDict ? res : null, env);
      if (cut.length) {
        const parts = [];
        let at = 0;
        for (const [s, e] of cut) { parts.push(bytes.subarray(at, s)); at = e; }
        parts.push(bytes.subarray(at));
        const total = parts.reduce((a, p) => a + p.length, 0);
        const nb = new Uint8Array(total);
        let o = 0;
        for (const p of parts) { nb.set(p, o); o += p.length; }
        node.set(L.PDFName.of('Contents'), ctx.register(ctx.flateStream(nb)));
        out.lines.push(...lines);
      }
    }
    const annots = lookup(L, ctx, node.get(L.PDFName.of('Annots')));
    const ink = scanInk(L, ctx, annots, env);
    if (ink) {
      out.lines.push(...ink.lines);
      node.set(L.PDFName.of('Annots'), ctx.obj(ink.keep));
    }
    if (out.lines.length) any = true;
    pages.push(out.lines.length ? out : null);
  }
  if (!any) return null;
  return { pages, data: await doc.save() };
}
