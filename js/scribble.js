// ペンでごしごし(同じ所を何度も往復)して、その下の線を消すための計算。DOM なし(Node でテストできる)。
//
// 判定(isScribble): ある向きに沿って、行ったり来たりした回数を数える。向きは線の主軸(その場でごしごし)と、
// それと直角の向き(字の上を横へ進みながら縦にごしごし)の2つを調べる。
//   ・その向きで折り返した回数が SCRIBBLE.turns 以上
//   ・1本の往復の幅が画面上で SCRIBBLE.amp px 以上。ほとんどの往復の幅がそろっている
//   ・同じ場所で往復している。横へ進むなら1往復ごとに少しずつ(波線〜〜〜のように大きく進まない)
//   ・ゆっくり書いたものではない(1往復あたり平均 SCRIBBLE.ms ミリ秒以内)
// 「W」「M」「Z」「そ」は折り返しが4回以下なので当たらない。さらに app.js では、下にペンの線があるときだけ消す(何もない所なら、ふつうの線として残す)。
// 消す線(scribbleCut): ごしごしの範囲(点の凸包を少し広げた多角形)に入った所を切り取る。
//   残りが元の長さの半分未満になった線は、丸ごと消す(字の一部だけが残らないように)。

export const SCRIBBLE = {
  turns: 5, // 折り返しの回数(5回 = 6本の往復。4回では「そ」や続け字の「三」が当たる)
  amp: 14, // 1本の往復の最小の幅(画面上の px)
  ms: 260, // 1本の往復にかけてよい平均の時間
  keep: 0.5, // 残りがこれ未満なら丸ごと消す
};

// 点の並び [x, y, p, …] の主軸(単位ベクトル)と重心
function axis(P) {
  const n = P.length / 3;
  let mx = 0, my = 0;
  for (let i = 0; i < P.length; i += 3) { mx += P[i]; my += P[i + 1]; }
  mx /= n; my /= n;
  let sxx = 0, syy = 0, sxy = 0;
  for (let i = 0; i < P.length; i += 3) {
    const dx = P[i] - mx, dy = P[i + 1] - my;
    sxx += dx * dx; syy += dy * dy; sxy += dx * dy;
  }
  const th = 0.5 * Math.atan2(2 * sxy, sxx - syy);
  return { ux: Math.cos(th), uy: Math.sin(th), mx, my };
}

// 主軸の上の位置の並びから、折り返した所の位置を取り出す(hys より小さい戻りは揺れとして数えない)
// 返す並びの idx に、それぞれの位置の点の番号(0 から、点ごと)を入れる
export function turnPoints(s, hys) {
  const ext = [s[0]], idx = [0];
  let dir = 0, e = s[0], ei = 0;
  for (let i = 1; i < s.length; i++) {
    const v = s[i];
    if (dir === 0) {
      if (v - s[0] >= hys) { dir = 1; e = v; ei = i; } else if (s[0] - v >= hys) { dir = -1; e = v; ei = i; }
    } else if (dir === 1) {
      if (v > e) { e = v; ei = i; } else if (e - v >= hys) { ext.push(e); idx.push(ei); dir = -1; e = v; ei = i; }
    } else if (v < e) { e = v; ei = i; }
    else if (v - e >= hys) { ext.push(e); idx.push(ei); dir = 1; e = v; ei = i; }
  }
  if (dir === 0) { ext.push(s[s.length - 1]); idx.push(s.length - 1); } else { ext.push(e); idx.push(ei); }
  ext.idx = idx;
  return ext;
}

// ごしごしか。pts はページ上の座標、k は画面上の px ÷ ページの単位(拡大率)、ms は書くのにかかった時間。
// 往復の向きは、主軸(その場でごしごし)と、主軸と直角の向き(字の上を横へ進みながら縦にごしごし)の両方で調べる
export function isScribble(pts, k, ms) {
  return !!scribbleInfo(pts, k, ms);
}

// ごしごしなら、それぞれの往復の「真ん中あたり」(折り返しの近くを除いた所)の線の並びを返す(往復ごとに [[x, y, p, …], …])。
// ごしごしでなければ null。消すのは、往復の真ん中でペンの線を横切ったときだけにする(app.js)。
// 図形の中を塗りつぶす・網かけするときは、折り返しの所で外の線に触れるだけなので、それでは消さない
export function scribbleInfo(pts, k, ms) {
  const n = pts.length / 3;
  if (n < 12 || !(k > 0)) return null;
  const { ux, uy, mx, my } = axis(pts);
  let len = 0;
  for (let i = 3; i < pts.length; i += 3) len += Math.hypot(pts[i] - pts[i - 3], pts[i + 1] - pts[i - 2]);
  return alongAxis(pts, ux, uy, mx, my, k, ms, len) || alongAxis(pts, -uy, ux, mx, my, k, ms, len);
}

// 往復ごとに、折り返しの近く(往復の幅の両端 15%)を除いた線 [[x, y, p, …], …](帯の境目は点の間を切って求める。
// 速く書くと点がまばらで、帯の中に点が1つもないこともあるので)
function middles(pts, s, ext) {
  const out = [], idx = ext.idx;
  for (let j = 1; j < ext.length; j++) {
    const lo0 = Math.min(ext[j - 1], ext[j]), hi0 = Math.max(ext[j - 1], ext[j]), m = (hi0 - lo0) * 0.15;
    const lo = lo0 + m, hi = hi0 - m;
    const parts = [];
    let cur = [];
    const at = (i, t) => { const a = i * 3, b = a + 3; return [pts[a] + (pts[b] - pts[a]) * t, pts[a + 1] + (pts[b + 1] - pts[a + 1]) * t, pts[a + 2] + (pts[b + 2] - pts[a + 2]) * t]; };
    for (let i = idx[j - 1]; i < idx[j]; i++) {
      // 点 i から i+1 の間のうち、帯 [lo, hi] に入る範囲 [t0, t1]
      const a = s[i], b = s[i + 1];
      let t0 = 0, t1 = 1;
      if (a === b) { if (a < lo || a > hi) t1 = -1; } else {
        const u = (lo - a) / (b - a), v = (hi - a) / (b - a);
        t0 = Math.max(0, Math.min(u, v)); t1 = Math.min(1, Math.max(u, v));
      }
      if (t1 < t0) { if (cur.length) { parts.push(cur); cur = []; } continue; }
      if (!cur.length || t0 > 0) { if (cur.length) { parts.push(cur); cur = []; } cur.push(...at(i, t0)); }
      cur.push(...at(i, t1));
      if (t1 < 1) { parts.push(cur); cur = []; }
    }
    if (cur.length) parts.push(cur);
    out.push(parts.filter((q) => q.length >= 6));
  }
  return out;
}

function alongAxis(pts, ux, uy, mx, my, k, ms, len) {
  const n = pts.length / 3;
  const s = new Array(n);
  let t0 = Infinity, t1 = -Infinity;
  for (let i = 0, j = 0; i < pts.length; i += 3, j++) {
    const dx = pts[i] - mx, dy = pts[i + 1] - my;
    s[j] = dx * ux + dy * uy;
    const t = -dx * uy + dy * ux;
    if (t < t0) t0 = t;
    if (t > t1) t1 = t;
  }
  const amp = SCRIBBLE.amp / k;
  const ext = turnPoints(s, amp * 0.6);
  const turns = ext.length - 2;
  if (turns < SCRIBBLE.turns) return null;
  // 往復の幅(端の2本は途中から始まる・途中で終わることが多いので、内側だけで見る)
  const sweeps = [];
  for (let i = 1; i < ext.length; i++) sweeps.push(Math.abs(ext[i] - ext[i - 1]));
  const inner = sweeps.slice(1, -1);
  const sorted = [...inner].sort((a, b) => a - b);
  const med = sorted[Math.floor(sorted.length / 2)];
  if (med < amp) return null;
  // 幅がそろっている(中央値の半分に満たない往復は 1/4 まで)
  if (inner.filter((w) => w < med * 0.5).length > inner.length / 4) return null;
  // 同じ場所に重なっている、または横へ進むとしても1往復ごとに少しずつ(波線〜〜〜のように大きく進むものは当たらない)
  const spread = t1 - t0;
  if (spread > med * 2.5 && spread / sweeps.length > med * 0.45) return null;
  // 往復の長さに対して、線の長さが長すぎない(くるくる回る線でなく、行ったり来たり)
  const along = sweeps.reduce((a, b) => a + b, 0);
  if (len > Math.hypot(along, spread) * 1.6) return null;
  // ゆっくり丁寧に書いた往復(網かけなど)は消さない
  if (Number.isFinite(ms) && ms > SCRIBBLE.ms * sweeps.length) return null;
  // 同じ向きにくるくる回る線(字を何重にも丸で囲む・「ℓℓℓ」)は、ごしごしではない。
  // ごしごしは折り返すたびに左回り・右回りが入れ替わるので、回った角度を足し合わせると 0 に近い
  if (winding(pts, amp * 0.15) >= Math.max(1.5, sweeps.length * 0.12)) return null;
  return middles(pts, s, ext);
}

// 線が同じ向きに何周回ったか(左回り・右回りを打ち消し合ったあとの周の数)。点は step ごとに取り直して手の揺れを除く。
// ほぼ真後ろへの折り返し(150°を超える曲がり)は、どちら回りかが揺れで決まるので数えない
export function winding(pts, step) {
  const q = [[pts[0], pts[1]]];
  for (let i = 3; i < pts.length; i += 3) {
    const l = q[q.length - 1];
    if (Math.hypot(pts[i] - l[0], pts[i + 1] - l[1]) >= step) q.push([pts[i], pts[i + 1]]);
  }
  let sum = 0, prev = null;
  for (let i = 1; i < q.length; i++) {
    const a = Math.atan2(q[i][1] - q[i - 1][1], q[i][0] - q[i - 1][0]);
    if (prev != null) {
      let d = a - prev;
      while (d > Math.PI) d -= 2 * Math.PI;
      while (d <= -Math.PI) d += 2 * Math.PI;
      if (Math.abs(d) <= (150 * Math.PI) / 180) sum += d;
    }
    prev = a;
  }
  return Math.abs(sum) / (2 * Math.PI);
}

// 凸包(反時計回り)
export function hull(pts) {
  const p = [];
  for (let i = 0; i < pts.length; i += 3) p.push([pts[i], pts[i + 1]]);
  p.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  if (p.length < 3) return p;
  const cross = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const lo = [], up = [];
  for (const q of p) { while (lo.length >= 2 && cross(lo[lo.length - 2], lo[lo.length - 1], q) <= 0) lo.pop(); lo.push(q); }
  for (let i = p.length - 1; i >= 0; i--) { const q = p[i]; while (up.length >= 2 && cross(up[up.length - 2], up[up.length - 1], q) <= 0) up.pop(); up.push(q); }
  lo.pop(); up.pop();
  return lo.concat(up);
}

// 点 (x, y) が凸多角形 H の中、または縁から m 以内にあるか
export function nearHull(H, x, y, m) {
  if (H.length < 3) {
    // 点・線分(ほぼ一直線のごしごし)
    if (!H.length) return false;
    const [a, b] = [H[0], H[H.length - 1]];
    return segDist(x, y, a[0], a[1], b[0], b[1]) <= m;
  }
  let inside = true;
  for (let i = 0; i < H.length; i++) {
    const a = H[i], b = H[(i + 1) % H.length];
    if ((b[0] - a[0]) * (y - a[1]) - (b[1] - a[1]) * (x - a[0]) < 0) { inside = false; break; }
  }
  if (inside) return true;
  for (let i = 0; i < H.length; i++) {
    const a = H[i], b = H[(i + 1) % H.length];
    if (segDist(x, y, a[0], a[1], b[0], b[1]) <= m) return true;
  }
  return false;
}
function segDist(px, py, ax, ay, bx, by) {
  const dx = bx - ax, dy = by - ay, l2 = dx * dx + dy * dy;
  let u = l2 ? ((px - ax) * dx + (py - ay) * dy) / l2 : 0;
  u = Math.max(0, Math.min(1, u));
  return Math.hypot(ax + u * dx - px, ay + u * dy - py);
}

const pathLen = (P) => { let l = 0; for (let i = 3; i < P.length; i += 3) l += Math.hypot(P[i] - P[i - 3], P[i + 1] - P[i - 2]); return l; };

// 線(ずれを足し込み、点を細かくした点の並び P)から、ごしごしの範囲に入った点を取り除いたかけらの並び。
// 範囲に1点も入らなければ null。残りが元の長さの keep 未満なら [](丸ごと消す)
export function scribbleCut(P, H, m) {
  const out = [];
  let cur = [], hit = false;
  for (let i = 0; i < P.length; i += 3) {
    if (nearHull(H, P[i], P[i + 1], m)) { hit = true; if (cur.length) { out.push(cur); cur = []; } }
    else cur.push(P[i], P[i + 1], P[i + 2]);
  }
  if (cur.length) out.push(cur);
  if (!hit) return null;
  const total = pathLen(P);
  const left = out.reduce((a, q) => a + pathLen(q), 0);
  if (total <= 0 || left < total * SCRIBBLE.keep) return [];
  return out;
}

// 点の並び Q の線と、点の並び B(ずれ ox, oy を足す)の線が交わるか(かすめただけ・沿っているだけでは交わらない)
export function crosses(Q, B, ox, oy) {
  let qx0 = Infinity, qy0 = Infinity, qx1 = -Infinity, qy1 = -Infinity;
  for (let i = 0; i < Q.length; i += 3) { qx0 = Math.min(qx0, Q[i]); qx1 = Math.max(qx1, Q[i]); qy0 = Math.min(qy0, Q[i + 1]); qy1 = Math.max(qy1, Q[i + 1]); }
  for (let j = 3; j < B.length; j += 3) {
    const bx0 = B[j - 3] + ox, by0 = B[j - 2] + oy, bx1 = B[j] + ox, by1 = B[j + 1] + oy;
    if (Math.max(bx0, bx1) < qx0 || Math.min(bx0, bx1) > qx1 || Math.max(by0, by1) < qy0 || Math.min(by0, by1) > qy1) continue;
    for (let i = 3; i < Q.length; i += 3) if (segX(Q[i - 3], Q[i - 2], Q[i], Q[i + 1], bx0, by0, bx1, by1)) return true;
  }
  return false;
}
function segX(ax, ay, bx, by, cx, cy, dx, dy) {
  const d1 = (dx - cx) * (ay - cy) - (dy - cy) * (ax - cx), d2 = (dx - cx) * (by - cy) - (dy - cy) * (bx - cx);
  const d3 = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax), d4 = (bx - ax) * (dy - ay) - (by - ay) * (dx - ax);
  return ((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) && ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0));
}
