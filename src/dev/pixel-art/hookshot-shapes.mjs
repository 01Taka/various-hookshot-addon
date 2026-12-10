// フックショットのドット絵（32×32）を、図形（線・円・楕円・曲線）から計算して art/ に書き出す。
//   pnpm icons:shapes                  … 全部書き出す
//   pnpm icons:shapes bamboo_hookshot  … 名前を指定したものだけ書き出す
// 書き出した art/*.txt は普通のテキストなので、直接直してもよい（ただし、このスクリプトをもう一度回すと上書きされる）。
// 座標はドットの中心が (x + 0.5, y + 0.5)。外周 1 ドットは縁取り用に空けておく（描けるのは 1〜30）。
// 形は「握りが左下・先端が右上」の向きで描き、書き出すときに左右を反転する（MIRROR）。
// そのため、このファイルの「左下」「右上」などの言葉や下書きは、反転する前の向きのまま。
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const ART = path.join(ROOT, "art");
const N = 32;
/** 縁取りの色（ベースのないもの＝テンプレートの決まり）。auto は部品ごとに自動（バニラのアイテムのように）。1 色か、2 色（明・暗）でも書ける。アイテムごとに変えるときは SHAPES の outline に書く */
const OUTLINE = "auto";
/** 書き出すときに左右を反転する（握りが右下・先端が左上になる） */
const MIRROR = true;

// ---- 描くための道具 ----

class Canvas {
  constructor() {
    this.g = Array.from({ length: N }, () => Array(N).fill("."));
  }
  /** fn(px, py) が文字を返したドットを塗る（null なら塗らない） */
  paint(fn) {
    for (let y = 1; y <= N - 2; y++) {
      for (let x = 1; x <= N - 2; x++) {
        const c = fn(x + 0.5, y + 0.5, x, y, this.g[y][x]);
        if (c) this.g[y][x] = c;
      }
    }
    return this;
  }
  fill(pred, ch) {
    return this.paint((x, y, ix, iy, cur) => (pred(x, y, cur) ? ch : null));
  }
  disc([cx, cy], r, ch) {
    return this.fill((x, y) => Math.hypot(x - cx, y - cy) <= r, ch);
  }
  ring([cx, cy], r0, r1, ch) {
    return this.fill((x, y) => { const d = Math.hypot(x - cx, y - cy); return d >= r0 && d <= r1; }, ch);
  }
  /** 太さ w の線（両端は丸い） */
  seg(a, b, w, ch) {
    return this.fill((x, y) => segDist([x, y], a, b) <= w / 2, ch);
  }
  /** 折れ線・曲線（点の列）を太さ w で */
  path(points, w, ch) {
    return this.fill((x, y) => {
      for (let i = 0; i + 1 < points.length; i++) if (segDist([x, y], points[i], points[i + 1]) <= w / 2) return true;
      return false;
    }, ch);
  }
  /** 多角形の中 */
  poly(points, ch) {
    return this.fill((x, y) => inPoly([x, y], points), ch);
  }
  /** 楕円。ra は angle の向きの半径、rb はそれに直交する向きの半径 */
  ellipse([cx, cy], ra, rb, angle, ch) {
    const c = Math.cos(angle), s = Math.sin(angle);
    return this.fill((x, y) => {
      const dx = x - cx, dy = y - cy, a = dx * c + dy * s, b = -dx * s + dy * c;
      return (a / ra) ** 2 + (b / rb) ** 2 <= 1;
    }, ch);
  }
  /** ドットの番号で長方形（両端を含む） */
  rect(x0, y0, x1, y1, ch) {
    return this.paint((x, y, ix, iy) => (ix >= x0 && ix <= x1 && iy >= y0 && iy <= y1 ? ch : null));
  }
  /** 今 from の文字になっている所だけを塗り替える */
  recolor(pred, from, ch) {
    return this.paint((x, y, ix, iy, cur) => (cur === from && pred(x, y, ix, iy) ? ch : null));
  }
  /** 描いた所全体を、上下・左右の空白がそろうように（割り切れないときは 1 ドット以内の差で）ずらす */
  center() {
    let x0 = N, y0 = N, x1 = -1, y1 = -1;
    this.g.forEach((r, y) => r.forEach((ch, x) => {
      if (ch === ".") return;
      x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y);
    }));
    if (x1 < 0) return this;
    const dx = Math.floor((N - 1 - x1 - x0) / 2), dy = Math.floor((N - 1 - y1 - y0) / 2);
    const old = this.g;
    this.g = Array.from({ length: N }, (_, y) => Array.from({ length: N }, (_, x) => old[y - dy]?.[x - dx] ?? "."));
    return this;
  }
  rows() {
    return this.g.map((r) => r.join(""));
  }
}

function segDist([px, py], [ax, ay], [bx, by]) {
  const dx = bx - ax, dy = by - ay, l2 = dx * dx + dy * dy;
  const t = l2 ? Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / l2)) : 0;
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
}

function inPoly([x, y], pts) {
  let inside = false;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const [xi, yi] = pts[i], [xj, yj] = pts[j];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

// 道具の軸：左下 (2.5, 29.5) から右上へ。u は軸に沿った長さ（右上の角まで約 38）、v は軸に直交（+ が右下側）
const R2 = Math.SQRT2;
const AXIS = -Math.PI / 4;
const D = (u, v = 0) => [2.5 + (u + v) / R2, 29.5 + (v - u) / R2];
const UV = (x, y) => [(x - 2.5 - (y - 29.5)) / R2, (x - 2.5 + (y - 29.5)) / R2];

/** 2 次ベジェ曲線 */
function bezier(P0, P1, P2, steps = 200) {
  return Array.from({ length: steps + 1 }, (_, i) => {
    const t = i / steps;
    return [0, 1].map((k) => (1 - t) ** 2 * P0[k] + 2 * t * (1 - t) * P1[k] + t * t * P2[k]);
  });
}

/** 点の列の、先頭からの長さ */
function arcLengths(pts) {
  const s = [0];
  for (let i = 1; i < pts.length; i++) s.push(s[i - 1] + Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]));
  return s;
}

// ---- 共通の部品 ----

// ---- ワイヤー型：寝かせた握り → 曲がった長い鎖（ロープ・糸）→ 槍の穂先 ----

// 形はユーザーの下書きのまま。文字は部品：
//   X … 穂先（右上の 7 行目まで・23 列から右）と、そこから下の鎖・ロープ・糸（握りの所は各アイテムが分ける）
//   Y … 剛体ワイヤーでは鎖。ジップラインでは柵（立っている支点と、発射途中で穂先といっしょに飛んでいく柵）
//   Z … ぶら下がった鎖（ジップラインの取っ手）
// 3 つとも穂先の形は同じ。巻き取りは本体ではなくプレイヤー側なので、本体はシンプルにする

/** 剛体ワイヤー：寝かせた握り（穂先より下の X）→ 中抜きの四角と短い線が交互に連なる鉄の鎖（Y）→ 穂先 */
const RIGID_SKETCH = [
  "................................",
  ".............................XX.",
  "...........................XXXX.",
  ".........................XXXXX..",
  "........................XXXXXX..",
  ".........................XXXX...",
  ".........................XXXX...",
  ".......................YY..X....",
  ".....................YYYY.......",
  ".....................Y.Y........",
  ".....................Y.Y........",
  ".....................YYY........",
  ".................YYYY.Y.........",
  "...............YYY..YYY.........",
  "...............Y.YYYY...........",
  "..............YYY...............",
  "..............Y.Y...............",
  "..............Y.Y...............",
  "..............YYY...............",
  "...............Y................",
  "..............YYY...............",
  "..............Y.Y...............",
  "..............Y.Y...............",
  "..............YYY...............",
  "..........YYYY.Y................",
  ".......XXYY..YYY................",
  ".....XXXX.YYYY..................",
  "....XXX.........................",
  "...XXX..........................",
  ".XXXX...........................",
  ".XX.............................",
  "................................",
];

/** 伸縮ロープ：寝かせた握り → 大きな輪を作ってたるんだリード → 穂先 */
const ELASTIC_SKETCH = [
  "................................",
  ".............................XX.",
  "...........................XXXX.",
  ".........................XXXXX..",
  "........................XXXXXX..",
  ".........................XXXX...",
  ".........................XXXX...",
  ".......................XX..X....",
  ".........XXXXXXX.......XX.......",
  "........XXXXXXXXXX....XX........",
  ".......XXXX....XXXX...XX........",
  "......XXX.........XX.XX.........",
  "......XX..........XXXXX.........",
  ".....XX............XXX..........",
  ".....XX............XX...........",
  ".....XX...........XXXX..........",
  "......X.........XXX.XX..........",
  "......XX.......XXX..XX..........",
  "......XXX....XXXX..XX...........",
  ".......XXXXXXXX...XXX...........",
  ".........XXX.....XXX............",
  "................XXX.............",
  "..............XXX...............",
  "............XXXX................",
  "..........XXXX..................",
  ".......XXXX.....................",
  ".....XXXX.......................",
  "....XXX.........................",
  "...XXX..........................",
  ".XXXX...........................",
  ".XX.............................",
  "................................",
];
/** 伸縮ロープの握りの所（25 行より下で、10 列まで） */
const inElasticGrip = (x, y) => y >= 25 && x <= 10;

/**
 * ジップライン：発射途中の絵。左下の立っている柵に糸を結び（白い帯が柵に巻き付いている所）、
 * 糸の先の穂先が、もう一つの柵（穂先と同じ向きに傾いて飛んでいく）を連れていく。糸には鎖の取っ手がぶら下がる
 */
const ZIPLINE_SKETCH = [
  "................................",
  ".............................XX.",
  "...........................XXXX.",
  ".........................XXXXX..",
  "........................XXXXXX..",
  ".........................XXXX...",
  "....................YY...XXXX...",
  "....................YYYXX..X....",
  ".....................YXXX.......",
  ".....................XXXY.......",
  ".....................XXYYY......",
  "....................XX..YYY.....",
  "..................XXX....YYY....",
  ".................XX.......YYY...",
  "...............XXXX........YYY..",
  "..YYY.........XXX...........YY..",
  "..YYY.......XXX.Z...............",
  "..YYY.....XXX...Z...............",
  ".XXXXXXXXXX....ZZZ..............",
  ".XXXXXX........Z.Z..............",
  "..YYY..........Z.Z..............",
  "..YYY..........ZZZ..............",
  "..YYY...........Z...............",
  "..YYY...........Z...............",
  "..YYY............Z..............",
  "..YYY...........ZZZ.............",
  "..YYY...........Z.Z.............",
  "..YYY...........Z.Z.............",
  "..YYY...........ZZZ.............",
  "..YYY............Z..............",
  "..YYY...........................",
  "................................",
];

/** 下書きの穂先の所（7 行目まで・23 列から右）。中筋（k）は道具の軸 x + y = 31 の上 */
const inSpear = (x, y) => y <= 7 && x >= 23;

/**
 * 下書きを描く。下書きの文字ごとに pick(文字, 列, 行) が返した文字で塗る（null なら塗らない）。
 * X の穂先の所は、pick より先に穂先（K・中筋 k）にする
 */
function sketch(c, rows, pick) {
  c.paint((x, y, ix, iy) => {
    const ch = rows[iy][ix];
    if (ch === ".") return null;
    if (ch === "X" && inSpear(ix, iy)) return ix + iy === 31 && iy >= 2 && iy <= 5 ? "k" : "K";
    return pick(ch, ix, iy);
  });
}

/**
 * 外とつながっていない小さな透明の所（maxSize ドットまで。鎖の輪の穴）を、縁取りしない透明 "," にする。
 * バニラの鎖と同じく、穴から後ろが透けて見える（鎖の色が縁取りに近い暗い色なので、縁取りで埋めると穴が消える）
 */
function seeThroughHoles(c, maxSize = 4) {
  const seen = Array.from({ length: N }, () => Array(N).fill(false));
  for (let y0 = 0; y0 < N; y0++) {
    for (let x0 = 0; x0 < N; x0++) {
      if (seen[y0][x0] || c.g[y0][x0] !== ".") continue;
      const region = [], stack = [[x0, y0]];
      let open = false;
      seen[y0][x0] = true;
      while (stack.length) {
        const [x, y] = stack.pop();
        region.push([x, y]);
        if (x === 0 || y === 0 || x === N - 1 || y === N - 1) open = true;
        for (const [nx, ny] of [[x + 1, y], [x - 1, y], [x, y + 1], [x, y - 1]]) {
          if (nx < 0 || ny < 0 || nx >= N || ny >= N || seen[ny][nx] || c.g[ny][nx] !== ".") continue;
          seen[ny][nx] = true;
          stack.push([nx, ny]);
        }
      }
      if (!open && region.length <= maxSize) for (const [x, y] of region) c.g[y][x] = ",";
    }
  }
}

/** 握り（G）に巻き紐（g）の斜めの縞を入れる */
const wrapGrip = (c) => c.recolor((x, y) => ((x * 0.85 - y * 0.5 + 40) % 2.2) < 0.6, "G", "g");

/** 小さめの 3 本爪（装置型の先） */
function smallClaw(c, ch) {
  c.seg(D(29.5, 0), D(31, 0), 3.4, ch);
  c.poly([D(30.5, -1.7), D(38.3, 0), D(30.5, 1.7)], ch);
  for (const s of [-1, 1]) {
    c.path([D(30.2, s * 1.1), D(31, s * 3.8), D(33.4, s * 5)], 1.9, ch);
  }
}

/** まっすぐな鎖。表向きの輪（穴あき）と横向きの輪を交互に */
function chain(c, u0, u1, face, edge) {
  let i = 0;
  for (let u = u0 + 1.9; u < u1 - 0.5; u += 3.0, i++) {
    if (i % 2 === 0) {
      c.ellipse(D(u, 0), 2.5, 1.9, AXIS, face);
      c.ellipse(D(u, 0), 1.2, 0.55, AXIS, ",");
    } else {
      c.seg(D(u - 2.1, 0), D(u + 2.1, 0), 1.5, edge);
    }
  }
}

/** 道具の手元（グリップ） */
function grip(c, ch, u1 = 7.5, w = 3.4) {
  c.seg(D(0.3, 0), D(u1, 0), w, ch);
}

/** 先が J 字に曲がったフック */
function jHook(c, ch, u0 = 27) {
  const pts = [D(u0, 0)];
  const cu = u0 + 3.2, cv = 3;
  for (let i = 0; i <= 40; i++) {
    const p = (Math.PI * i) / 40;
    pts.push(D(cu + 3 * Math.sin(p), cv - 3 * Math.cos(p)));
  }
  pts.push(D(cu - 1.6, cv + 2.6));
  c.path(pts, 2.3, ch);
}

/** 竹の先を、曲線の終わりから何ドットぶん短くするか */
const BAMBOO_TRIM = 3;
/** 竹の葉：[付け根, 先, いちばん太い所の幅]（反転する前の向き。竹の先は右上で右を向く） */
const BAMBOO_LEAVES = [
  [[17.5, 5.8], [20.0, 13.5], 3.4],
];

/** スライムの玉：[軸方向の半径（潰れる向き）, 横方向の半径]。下（手前）から順に */
// 潰しすぎると、45° に傾いた長い辺がまっすぐな段々になって角ばって見えるので、縦横の比は 0.75 くらいまでにする
const SLIME_BLOBS = [[7.2, 7.2], [5.4, 6.4], [4.2, 5.6]];
/** 隣り合う玉を、軸の向きにどれだけ重ねるか */
const SLIME_OVERLAP = 0.8;
/** 玉の中心と半径。上（奥）の玉から順に返すので、後から描く下の玉が手前に重なる */
function slimeBlobs() {
  const out = [];
  let u = 1.6 + SLIME_BLOBS[0][0];
  SLIME_BLOBS.forEach(([a, b], i) => {
    if (i > 0) u += SLIME_BLOBS[i - 1][0] + a - SLIME_OVERLAP;
    out.push({ p: D(u, 0), a, b });
  });
  return out.reverse();
}

// ---- 作るもの ----

const IRON = "#f2f2f2 #c4c4c4 #8a8a8a";
const STEEL = "#9aa3ad #6d757e #4a5058";
const WOOD = "#8a6a44 #664c2f #4a361f";

/** @type {Record<string, {kind: "templates"|"items", note: string[], base?: string, outline?: string, palette: Record<string,string>, draw: (c: Canvas) => void}>} */
// 装置型の玉（サイクロン）：左上から光を当てた球。detail(nx, ny, nz) が文字を返したら、そこはその文字にする
const BALL = [16, 16], BALL_R = 11.5;
function ball(c, detail = () => null) {
  const L = [-0.5, -0.6, 0.62], ln = Math.hypot(...L);
  c.paint((x, y) => {
    const nx = (x - BALL[0]) / BALL_R, ny = (y - BALL[1]) / BALL_R, r2 = nx * nx + ny * ny;
    if (r2 > 1) return null;
    const nz = Math.sqrt(1 - r2);
    const d = detail(nx, ny, nz);
    if (d) return d;
    const I = (nx * L[0] + ny * L[1] + nz * L[2]) / ln;
    return I > 0.93 ? "h" : I > 0.75 ? "a" : I > 0.55 ? "b" : I > 0.33 ? "c" : I > 0.1 ? "d" : "e";
  });
}

// マグネットの色：新しい銅と酸化した銅（明るい順に 3 つと巻き線の暗い色）、点灯した銅の電球の光（芯・まわり）、磁力線
const COPPER = ["#f2a07a", "#d47048", "#9c4a2a", "#6e301a"];
const OXIDIZED = ["#86dcbc", "#4fa88a", "#2e6e5a", "#1f4a3e"];
const BULB_GLOW = [["#fffbe0", "#f8dc8c"], ["#ffd27a", "#f0962e"]];
const FIELD_LINE = ["#ffc8a4", "#b8f4dc"];
/** 色を混ぜて使うので、使った色ごとに 1 文字を割り当てる。pal は描き終わったときにそろう */
const MAGNET = (() => {
  const pool = [..."ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789"];
  const pal = {}, key = new Map();
  const hex = (s) => [1, 3, 5].map((i) => parseInt(s.slice(i, i + 2), 16));
  return {
    pal,
    mix: (p, q, t) => "#" + hex(p).map((v, i) => Math.round(v + (hex(q)[i] - v) * t).toString(16).padStart(2, "0")).join(""),
    ch(col) {
      if (!key.has(col)) {
        if (key.size >= pool.length) throw new Error("マグネットの色が多すぎて文字が足りない");
        key.set(col, pool[key.size]);
        pal[pool[key.size - 1]] = col;
      }
      return key.get(col);
    },
  };
})();

const SHAPES = {
  // ===== テンプレート =====
  "hookshot-wire": {
    kind: "templates",
    note: [
      "握りから鎖・ロープを飛ばすフック（剛体ワイヤー・伸縮ロープ・ジップラインなど）。巻き取りは本体ではなくプレイヤー側なので、本体はシンプルに",
      "寝かせた細い握り → 曲がった長い鎖（中抜きの四角と短い線が交互。ユーザーの下書き） → 右上の角いっぱいの槍の穂先",
      "G: 握り / g: 巻き紐 / C: 鎖の輪（穴は縁取りの暗い色） / K: 穂先 / k: 穂先の中筋",
    ],
    palette: {
      G: "#7a5232 #5a3a22 #3a2414", g: "#c8a070",
      C: "#495065 #3e4453 #252c3d", // バニラの鎖の色
      K: IRON, k: "#ffffff",
    },
    draw(c) {
      sketch(c, RIGID_SKETCH, (ch) => (ch === "Y" ? "C" : "G"));
      seeThroughHoles(c);
      wrapGrip(c);
    },
  },
  "hookshot-pole": {
    kind: "templates",
    note: ["長い棒の先に曲がったフックが付いたもの", "K: 曲がったフック / B: フックを留める帯 / S: 長い軸 / G: 握り"],
    palette: { K: IRON, B: WOOD, S: "#c8ad6e #a3884f #7a6232", G: "#6b5530 #4f3e22 #382b17" },
    draw(c) {
      c.seg(D(0.3, 0), D(27, 0), 2.8, "S");
      grip(c, "G", 8, 3.4);
      c.seg(D(24, 0), D(27.5, 0), 3.8, "B");
      jHook(c, "K", 27.5);
    },
  },
  "hookshot-device": {
    kind: "templates",
    note: ["力を出す装置が付いたもの（マグネット・サイクロン・反重力など）", "K: フック / S: 軸 / B: 装置の外側 / C: 光る芯 / c: 芯の明るい所 / G: グリップ"],
    palette: { K: IRON, S: STEEL, B: "#7b838d #5a6168 #3c4147", C: "#8fe3ff #3fb4e0 #1f7aa0", c: "#e6faff", G: "#5a6370 #3f4650 #2a2f36" },
    draw(c) {
      c.seg(D(6, 0), D(31, 0), 2.6, "S");
      grip(c, "G");
      c.disc(D(17, 0), 6.6, "B");
      c.disc(D(17, 0), 3.8, "C");
      c.disc(D(15.6, -1.2), 1.2, "c");
      smallClaw(c, "K");
    },
  },

  // ===== ワイヤー型 =====
  rigid_hookshot: {
    kind: "items",
    base: "hookshot-wire",
    note: ["剛体ワイヤーフック（レシピ：鉄の槍・鉄の鎖・ディスペンサー）", "革巻きの握り → 曲がった長い鉄の鎖 → 鉄の槍の穂先（テンプレートのまま）"],
    palette: {},
    draw(c) {
      sketch(c, RIGID_SKETCH, (ch) => (ch === "Y" ? "C" : "G"));
      seeThroughHoles(c);
      wrapGrip(c);
    },
  },
  elastic_hookshot: {
    kind: "items",
    base: "hookshot-wire",
    note: ["伸縮ロープフック（レシピ：鉄の槍・リード・ディスペンサー）", "革巻きの握り → 大きな輪を作ってたるんだリード（L）→ 鉄の槍の穂先"],
    palette: { L: "#ae734b #a6673d #85461b" }, // バニラのリードの色（いちばん暗い #5e2f10 は、バニラでは縁取りに使われているので、縁取り（auto）に任せる）
    draw(c) {
      sketch(c, ELASTIC_SKETCH, (ch, x, y) => (inElasticGrip(x, y) ? "G" : "L"));
      wrapGrip(c);
    },
  },
  zipline_hookshot: {
    kind: "items",
    base: "hookshot-wire",
    note: [
      "ジップラインフック（レシピ：鉄の槍・糸・木のフェンス・鉄の鎖）",
      "発射途中の絵：左下の立っている柵（F）に白い糸（s）を結び、穂先が、穂先と同じ向きに傾いたもう一つの柵を連れて飛ぶ。糸には鉄の鎖の取っ手（C）がぶら下がる",
    ],
    palette: { F: "#c09660 #966f3f #6b4f2b", s: "#ffffff #e2e2e2 #b4b4b4" },
    draw(c) {
      sketch(c, ZIPLINE_SKETCH, (ch) => ({ Y: "F", Z: "C", X: "s" })[ch]);
      seeThroughHoles(c);
    },
  },

  // ===== 素材の棒 =====
  rod_hookshot: {
    kind: "items",
    base: "hookshot-pole",
    note: ["ロッドフック（レシピ：棒 ×3）", "マスをいっぱいに使った、まっすぐな木の棒。k は木の節"],
    palette: { S: "#896727 #684e1e #493615", k: "#281e0b" }, // バニラの棒の色
    draw(c) {
      c.seg(D(-0.2, 0), D(38.6, 0), 3.3, "S");
      c.recolor((x, y) => Math.hypot(x - D(12, 0.4)[0], y - D(12, 0.4)[1]) < 0.8, "S", "k");
      c.recolor((x, y) => Math.hypot(x - D(26, -0.4)[0], y - D(26, -0.4)[1]) < 0.8, "S", "k");
    },
  },
  bamboo_hookshot: {
    kind: "items",
    base: "hookshot-pole",
    note: [
      "竹ポールフック（レシピ：竹 ×3）",
      "下はほぼまっすぐ立ち、上に行くほど右へ寝ていく竹。2 次ベジェ曲線 P0=(3.6,29.4) P1=(4.6,4.4) P2=(29.4,3.4)",
      "太さは一定（3 ドット）。節（N）は曲線の長さで等間隔に 3 つ、曲線に垂直な帯で、少し太くふくらむ。n は節の根元側の影",
      "先端の少し手前から、両端のとがった葉（F）を 1 枚、横へ垂らす。色はマイクラの竹（くすんだ緑）に寄せ、葉は竹より明るくして見分ける",
    ],
    palette: { S: "#78a030 #568112 #3d5a1f", N: "#97c463", n: "#3d5a1f", F: "#a8cc6a #7aa83a #4a6e1c" },
    draw(c) {
      const pts = bezier([3.6, 29.4], [4.6, 4.4], [29.4, 3.4], 400);
      const s = arcLengths(pts), L = s[s.length - 1];
      // 葉：付け根 b から先 t へ、いちばん太い所が幅 w の細長い菱形。竹より先に描き、付け根は竹の下に隠す
      for (const [b, t, w] of BAMBOO_LEAVES) {
        const len = Math.hypot(t[0] - b[0], t[1] - b[1]), d = [(t[0] - b[0]) / len, (t[1] - b[1]) / len], n = [-d[1], d[0]];
        const at = (a, side) => [b[0] + d[0] * a + n[0] * side, b[1] + d[1] * a + n[1] * side];
        c.poly([at(0, w * 0.1), at(len * 0.45, w / 2), t, at(len * 0.45, -w / 2), at(0, -w * 0.1)], "F");
      }
      c.path(pts.filter((_, i) => s[i] <= L - BAMBOO_TRIM), 3.2, "S"); // 先の BAMBOO_TRIM ぶんは葉の房にゆずる
      const NODES = 3;
      for (let k = 1; k <= NODES; k++) {
        const target = (L * k) / (NODES + 1);
        const i = s.findIndex((v) => v >= target);
        const p = pts[i], q = pts[Math.min(i + 1, pts.length - 1)];
        const l = Math.hypot(q[0] - p[0], q[1] - p[1]), tan = [(q[0] - p[0]) / l, (q[1] - p[1]) / l];
        c.paint((x, y, ix, iy, cur) => {
          const dx = x - p[0], dy = y - p[1];
          const along = dx * tan[0] + dy * tan[1], across = Math.abs(-dx * tan[1] + dy * tan[0]);
          if (Math.abs(along) < 0.7 && across <= 2.2) return "N";
          if (along <= -0.7 && along > -1.7 && cur === "S") return "n";
          return null;
        });
      }
    },
  },
  bone_hookshot: {
    kind: "items",
    base: "hookshot-pole",
    note: [
      "骨のフックショット（レシピ：骨 ×3）",
      "3 本の骨を、左下から右上へ Z 字につないだ形。折れ線 (3.4,27.4)→(22.6,23.6)→(8.6,9.4)→(28.6,4.2)",
      "k は骨のこぶ。つなぎ目は角の外側に 2 つ並べて ω のようにする",
    ],
    outline: "#7b7e6b", // バニラの骨の縁取り
    palette: { S: "#fcfbed #e8e5d2 #cbc6a5", k: "#fffffd #e8e5d2 #cbc6a5" }, // バニラの骨の色（こぶ k は光をいちばん明るい色に）
    draw(c) {
      const P = [[3.4, 27.4], [22.6, 23.6], [8.6, 9.4], [28.6, 4.2]];
      const unit = (a) => { const l = Math.hypot(a[0], a[1]); return [a[0] / l, a[1] / l]; };
      for (let i = 0; i < 3; i++) c.seg(P[i], P[i + 1], 3.0, "S");
      for (const j of [1, 2]) {
        const a = unit([P[j - 1][0] - P[j][0], P[j - 1][1] - P[j][1]]), b = unit([P[j + 1][0] - P[j][0], P[j + 1][1] - P[j][1]]);
        const out = unit([-(a[0] + b[0]), -(a[1] + b[1])]), side = [-out[1], out[0]];
        for (const s of [-1, 1]) c.disc([P[j][0] + out[0] * 1.9 + side[0] * s * 1.9, P[j][1] + out[1] * 1.9 + side[1] * s * 1.9], 1.9, "k");
      }
      for (const [e, n] of [[0, 1], [3, 2]]) {
        const o = unit([P[e][0] - P[n][0], P[e][1] - P[n][1]]), side = [-o[1], o[0]];
        for (const s of [-1, 1]) c.disc([P[e][0] + o[0] * 0.6 + side[0] * s * 1.6, P[e][1] + o[1] * 0.6 + side[1] * s * 1.6], 1.6, "k");
      }
    },
  },
  spring_hookshot: {
    kind: "items",
    base: "hookshot-pole",
    note: [
      "スライムバネフック（レシピ：スライムボール ×3）",
      "下から 丸 → 少し潰れた丸 → さらに潰れた丸 と、すき間なく少し重ねて連なる（下の玉が手前）",
      "玉は球として光を当てて塗り分ける（左上が明るく、右下へ暗く）。色はバニラのスライムボール：h 光 / a〜d 明→暗 / 縁取りもバニラと同じ",
    ],
    outline: "#34532f",
    palette: { h: "#c9fece", a: "#8cd782", b: "#76be6d", m: "#71ac63", c: "#57914f", d: "#477a42" },
    draw(c) {
      for (const { p, a, b } of slimeBlobs()) {
        // 楕円の中の位置から球の面の向きを出し、光（反転した後の左上・手前から）との角度で塗り分ける。
        // 書き出すときに左右反転するので、計算の向きでは右上から当てる
        const ax = [Math.cos(AXIS), Math.sin(AXIS)], bx = [-ax[1], ax[0]];
        const L = [0.5, -0.6, 0.62], ln = Math.hypot(...L);
        c.paint((x, y, ix, iy, cur) => {
          const dx = x - p[0], dy = y - p[1];
          const nu = (dx * ax[0] + dy * ax[1]) / a, nv = (dx * bx[0] + dy * bx[1]) / b, r2 = nu * nu + nv * nv;
          // 手前の玉のすぐ外側に見えている奥の玉は、影（d）にして玉の境目を分ける
          if (r2 > 1) return cur !== "." && Math.sqrt(r2) < 1 + 1.2 / Math.min(a, b) ? "d" : null;
          const n = [nu * ax[0] + nv * bx[0], nu * ax[1] + nv * bx[1], Math.sqrt(1 - r2)];
          const I = (n[0] * L[0] + n[1] * L[1] + n[2] * L[2]) / ln;
          return I > 0.95 ? "h" : I > 0.8 ? "a" : I > 0.6 ? "b" : I > 0.38 ? "m" : I > 0.12 ? "c" : "d";
        });
      }
      c.center(); // 玉の並びの両端の空白をそろえる
    },
  },
  redstone_hookshot: {
    kind: "items",
    note: [
      "レッドストーン跳弾フック（レシピ：レッドストーン ×3・アメジストの欠片 ×2）",
      "手元から撃ったレッドストーンのビームが、アメジストの結晶 2 本で跳ね返って先へ届く。どの区間もまっすぐで、奥へ行くほど細い",
      "ビームは芯から c（白っぽい）・r（明るい赤）・R（赤）・e（縁の暗い赤）。結晶は A、稜線 b・a、ビームが当たった所は g で光る",
      "この絵は書き出したときの向き（先が左上）で描き、最後に左右を反転しておく（書き出すときにもう一度反転されて戻る）",
    ],
    palette: { c: "#fff4f0", r: "#ff6a50", R: "#e01e12", e: "#9a0c06", A: "#e6b8ff #a274da #6a44a8", a: "#fdf0ff", b: "#cf9ef5", g: "#ffd8f4" },
    draw(c) {
      // ビーム：手元 → 左の結晶で反射 → 右の結晶で反射 → 先
      const path = [[28.6, 30.2], [6.2, 14.8], [15.6, 7.3], [5.6, 1.2]];
      const segs = [];
      let total = 0;
      for (let i = 0; i + 1 < path.length; i++) {
        const [a, b] = [path[i], path[i + 1]], l = Math.hypot(b[0] - a[0], b[1] - a[1]);
        segs.push({ a, b, l, s0: total });
        total += l;
      }
      c.paint((x, y) => {
        let d = Infinity, t = 0; // いちばん近い所までの距離と、手元からの割合
        for (const g of segs) {
          const dx = g.b[0] - g.a[0], dy = g.b[1] - g.a[1];
          const u = Math.max(0, Math.min(1, ((x - g.a[0]) * dx + (y - g.a[1]) * dy) / (g.l * g.l)));
          const dd = Math.hypot(x - (g.a[0] + dx * u), y - (g.a[1] + dy * u));
          if (dd < d) { d = dd; t = (g.s0 + u * g.l) / total; }
        }
        const h = (3.8 - 2.0 * t) / 2; // 太さ：手元 3.8 → 先 1.8（奥行き）
        if (d > h) return null;
        const f = d / h;
        return f < 0.3 ? "c" : f < 0.6 ? "r" : f > 0.85 && h > 1.1 ? "e" : "R";
      });
      // アメジストの結晶 2 本（縦長で上下がとがる）。ビームの上に描いて、ビームが結晶の面で折れ返るように見せる
      const crystal = { 2: [17, 17], 3: [16, 17], 4: [16, 18], 5: [16, 18], 6: [16, 18], 7: [16, 18], 8: [16, 18], 9: [16, 18], 10: [17, 18], 11: [17, 17] };
      const crystalL = { 8: [3, 3], 9: [3, 4], 10: [2, 4], 20: [3, 4], 19: [3, 5], 21: [4, 4] };
      for (let y = 11; y <= 18; y++) crystalL[y] = [2, 5];
      for (const rows of [crystal, crystalL]) for (const [y, [x0, x1]] of Object.entries(rows)) c.rect(x0, +y, x1, +y, "A");
      for (let y = 10; y <= 19; y++) c.g[y][3] = "b";
      for (let y = 4; y <= 10; y++) c.g[y][17] = "b";
      c.g[9][3] = "a";
      c.g[4][17] = "a";
      for (const [x, y] of [[5, 13], [5, 14], [5, 15], [5, 16], [4, 14], [4, 15], [16, 6], [16, 7], [16, 8], [17, 7]]) c.g[y][x] = "g";
      c.g = c.g.map((r) => r.reverse()); // 書き出しの反転で、描いた向きに戻す
    },
  },

  // ===== 装置型：投げると着いた所で働く装置そのもの（杖ではない）。3 つとも絵の真ん中に、ほぼ同じ大きさで =====
  magnet_hookshot: {
    kind: "items",
    note: [
      "マグネットフック（レシピ：錆止めした銅の鎖 ×4・銅の電球）",
      "電磁石の筒。巻き線は左下の新しい銅から右上の酸化した青緑へ、少しずつ色が変わる（N と S が入れ替わる）",
      "巻き線のすき間は点灯した銅の電球のように光る。まわりの点線は磁力線。形は筒の真ん中を通る斜めの線で対称",
    ],
    palette: MAGNET.pal,
    draw(c) {
      const { ch, mix } = MAGNET;
      const L = 13.6, HALF = L / 2, STEPS = 8;
      const d = [Math.SQRT1_2, -Math.SQRT1_2], n = [Math.SQRT1_2, Math.SQRT1_2];
      // su：筒の真ん中からの、軸に沿った距離（右上が +）。v：軸に直交（右下が +）
      const suv = (x, y) => [(x - 16) * d[0] + (y - 16) * d[1], (x - 16) * n[0] + (y - 16) * n[1]];
      const colorT = (su) => Math.min(1, Math.max(0, Math.round(((su + HALF) / L) * (STEPS - 1)) / (STEPS - 1)));
      // 形は |su| だけで決めるので、両端が対称になる
      const kind = (au, v) => {
        if (au < HALF + 0.5) {
          if (Math.abs(v) >= 4.7) return null;
          if (au % 1.6 < 0.55) return "wind";
          return Math.abs(v) < 2.4 ? (Math.abs(v) < 1.0 ? "glow2" : "glow") : "body";
        }
        return au <= HALF + 3.4 && Math.abs(v) < 6.4 ? "cap" : null;
      };
      c.paint((x, y) => {
        const [su, v] = suv(x, y);
        const k = kind(Math.abs(su), v);
        if (!k) return null;
        const t = k === "cap" ? (su < 0 ? 0 : 1) : colorT(su);
        const tone = (i) => mix(COPPER[i], OXIDIZED[i], t);
        if (k === "wind") return ch(tone(3));
        if (k === "glow2") return ch(mix(BULB_GLOW[0][0], BULB_GLOW[1][0], t));
        if (k === "glow") return ch(mix(BULB_GLOW[0][1], BULB_GLOW[1][1], t));
        const lim = k === "cap" ? [-1.6, 2] : [-1.3, 1.5];
        return ch(tone(v < lim[0] ? 0 : v < lim[1] ? 1 : 2));
      });
      // 磁力線：左下の半分だけ点を打ち、y = x の線で鏡写しにする（色は鏡写しの先の位置で決める）
      for (const s of [1, -1]) {
        for (let i = 0; i <= 50; i++) {
          if (i % 16 > 4) continue;
          const tt = i / 100, u = -HALF - 4 + tt * (L + 8), vv = s * (6.2 + Math.sin(tt * Math.PI) * 6.0);
          const ix = Math.floor(16 + d[0] * u + n[0] * vv), iy = Math.floor(16 + d[1] * u + n[1] * vv);
          for (const [qx, qy, t] of [[ix, iy, tt], [iy, ix, 1 - tt]]) if (c.g[qy][qx] === ".") c.g[qy][qx] = ch(mix(FIELD_LINE[0], FIELD_LINE[1], t));
        }
      }
    },
  },
  cyclone_hookshot: {
    kind: "items",
    note: [
      "サイクロンフックショット（レシピ：ウィンドチャージ ×4・ソウルキャンプファイヤー）",
      "風の玉。3 本の渦の腕（w）のすき間は透けている（,）。外周は閉じて輪郭を丸く保つ。真ん中に青い魂の炎（S・s）",
    ],
    palette: { h: "#ffffff", a: "#e6f2ff", b: "#c4dcf4", c: "#a2c0e6", d: "#7a9ccc", e: "#56779e", w: "#ffffff", S: "#4fdcec", s: "#eaffff" },
    draw(c) {
      ball(c, (nx, ny) => {
        const rr = Math.hypot(nx, ny), a = Math.atan2(ny, nx);
        if (rr < 0.26) return rr < 0.12 ? "s" : "S";
        if (rr < 0.34) return "d";
        const per = (2 * Math.PI) / 3, ph = ((((a + rr * 7.5) % per) + per) % per) / per;
        if (ph < 0.32 && rr > 0.38 && rr < 0.86) return ",";
        if (ph < 0.39 && rr < 0.93) return "w";
        return null;
      });
    },
  },
  anti_gravity_hookshot: {
    kind: "items",
    note: [
      "反重力フックショット（レシピ：シュルカーの殻 ×4・エンダーアイ）",
      "エンダーアイ（T・G と瞳 P・p）を、上下左右 4 つのシュルカーの殻（U）が囲む。殻は凹の形で口を目に向け、同じ回りの向きに少しずつずれて風車のよう",
      "目から出る紫のオーラ（明るい順に 1〜5）は殻の口の中まで満ちるが、殻の外へは出ない（殻が閉じ込めている）。殻は縁にだけ模様（m・s）",
    ],
    palette: {
      U: "#c49ccc #a87aaa #8a5f8e", m: "#a27aa8", s: "#86608c",
      1: "#f6dcff", 2: "#e6a4ff", 3: "#c07ae8", 4: "#9a4fd0", 5: "#7432a8",
      T: "#5fb39a #3a8a72 #26604f", G: "#c8f08a #94cc4e #5f9a30", P: "#2f5a26", p: "#0e2410", h: "#e8ffd0",
    },
    draw(c) {
      // 殻 1 つ：外の端から板 3 段、その内側に口の深さ 3 段（壁の厚さ 4）。幅 16。frame で向きごとに (幅の向き a, 深さ b) に直す
      const frames = [
        (ix, iy) => [ix - 15.5, iy - 1], (ix, iy) => [15.5 - ix, 30 - iy],
        (ix, iy) => [15.5 - iy, ix - 1], (ix, iy) => [iy - 15.5, 30 - ix],
      ];
      for (const fr of frames) {
        c.paint((x, y, ix, iy) => {
          const [a0, b] = fr(ix, iy), a = a0 - 3; // 風車：同じ回りの向きに 3 ずらす
          if (b < 0 || b >= 6 || Math.abs(a) > 8) return null;
          return b < 3 || Math.abs(a) >= 4 ? "U" : b < 5 ? "q" : null; // q：殻の口の奥（後でオーラで満たす）
        });
      }
      // 縁にだけ模様：殻の縁から 1 段目は中間色と暗い色、2 段目はところどころ中間色（殻は板が薄いので、暗くしすぎない）。口の奥（q）に面した側は縁として数えない
      const shell = (x, y) => c.g[y]?.[x] === "U";
      const out = c.g.map((r) => [...r]);
      for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
        if (!shell(x, y)) continue;
        let d = 3;
        for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) if (!shell(x + dx, y + dy) && c.g[y + dy]?.[x + dx] !== "q") d = Math.min(d, Math.max(Math.abs(dx), Math.abs(dy)));
        const n = (x * 7 + y * 13) % 5;
        out[y][x] = d === 1 ? (n < 2 ? "s" : "m") : d === 2 ? (n === 0 ? "m" : "U") : "U";
      }
      c.g = out;
      // オーラ：目を中心に、殻の口の奥まで届く円。外ほど暗い。ところどころに光の粒、目のすぐまわりは明るく
      c.paint((x, y, ix, iy, cur) => {
        const f = Math.hypot(x - 16, y - 16) / 11.5;
        if (cur === "q" && f > 1) return "5"; // 口の奥は、円の外でもいちばん暗いオーラ
        if ((cur !== "." && cur !== "q") || f > 1) return null;
        return f < 0.45 ? (f < 0.4 ? "1" : "2") : f < 0.65 ? "3" : f < 0.85 ? "4" : "5";
      });
      for (const [x, y] of [[9, 10], [22, 9], [21, 22], [10, 21], [16, 8], [8, 16], [23, 16], [16, 24]]) if ("2345".includes(c.g[y][x])) c.g[y][x] = "1";
      // エンダーアイ（本家に寄せる）：角を落とした 8×8。青緑の輪、黄緑の虹彩、縦長の瞳、左上の光
      c.rect(13, 12, 18, 19, "T"); c.rect(12, 13, 19, 18, "T");
      c.rect(14, 13, 17, 18, "G"); c.rect(13, 14, 18, 17, "G");
      c.rect(15, 14, 16, 17, "P"); c.rect(15, 15, 16, 16, "p");
      c.rect(14, 13, 14, 14, "h");
    },
  },
};

// ---- 書き出す ----

function toText(name, spec) {
  const lines = spec.note.map((l) => `# ${l}`);
  lines.push(`# 形は src/dev/pixel-art/hookshot-shapes.mjs で計算した（pnpm icons:shapes ${name}）。直接直してもよいが、もう一度計算すると上書きされる`);
  if (MIRROR) lines.push("# 説明の「左」「右」は計算したときの向き。書き出すときに左右を反転したので、下の絵では逆になっている");
  if (spec.base) lines.push(`base: ${spec.base}`);
  if (spec.outline) lines.push(`outline: ${spec.outline}`);
  else if (!spec.base) lines.push(`outline: ${OUTLINE}`);
  const c = new Canvas();
  spec.draw(c); // 先に描く：マグネットは描きながら色に文字を割り当てるので、色の一覧は描いた後にそろう
  for (const [k, v] of Object.entries(spec.palette)) lines.push(`${k}: ${v}`);
  lines.push("---");
  lines.push(...c.rows().map((r) => (MIRROR ? [...r].reverse().join("") : r)));
  return lines.join("\n") + "\n";
}

const only = process.argv.slice(2);
const unknown = only.filter((n) => !(n in SHAPES));
if (unknown.length) {
  console.error(`知らない名前: ${unknown.join(", ")}（使える名前: ${Object.keys(SHAPES).join(", ")}）`);
  process.exit(1);
}
for (const [name, spec] of Object.entries(SHAPES)) {
  if (only.length && !only.includes(name)) continue;
  const file = path.join(ART, spec.kind, `${name}.txt`);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, toText(name, spec));
  console.log(`書き出した: ${path.relative(ROOT, file)}`);
}
