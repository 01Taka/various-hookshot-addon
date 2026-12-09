// テキストで書いたドット絵を画像にする。書き方は art/README.md。
//   ヘッダー（base・outline・色）→ "---" → グリッド（1 文字 = 1 ドット）
//   "." 透明 / "," 透明（縁取りもしない。鎖の輪の穴など、奥が見える所）
//   "-" ベース（テンプレート）のドットをそのまま使う / それ以外の 1 文字 = ヘッダーで色を付けた部品
// ファイルを読む部分（loadArt）と、文字列から作る部分（parseArt・compileArt・renderArt）を分けてあり、テストは後者を直接使う。
import fs from "node:fs";
import path from "node:path";

export const TRANSPARENT = ".";
export const HOLE = ",";
export const INHERIT = "-";
const COLOR_RE = /^#[0-9a-fA-F]{6}$/;
const RESERVED = new Set([TRANSPARENT, HOLE, INHERIT, "#", ":", " "]);
const isEmpty = (c) => c === TRANSPARENT || c === HOLE;
/** outline: auto … 縁取りの色を、接している部品の色から決める */
export const AUTO = "auto";
/** auto の縁取りは、部品のいちばん暗い色をこの割合に暗くする（[部品の左上側, 右下側]） */
const AUTO_SHADE = [0.7, 0.45];

export class ArtError extends Error {}

/**
 * 1 ファイル分のテキストを読む。まだベースは見ない。
 * @param {string} text
 * @param {string} id 例 "items/rigid_hookshot"（エラーメッセージ用）
 */
export function parseArt(text, id) {
  const lines = text.replace(/^\uFEFF/, "").split(/\r?\n/);
  /** @type {Record<string, string[]>} */
  const palette = {};
  let base;
  let outline;
  let gridStart = -1;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    const where = `${id}.txt の ${i + 1} 行目`;
    if (line === "---") {
      gridStart = i + 1;
      break;
    }
    if (line === "" || line.startsWith("#")) continue;
    const colon = line.indexOf(":");
    if (colon < 0) throw new ArtError(`${where}：「名前: 値」の形になっていない（グリッドの前には "---" の行が要る）: ${line}`);
    const key = line.slice(0, colon).trim();
    const value = line.slice(colon + 1).trim();
    if (key === "base") {
      if (!value) throw new ArtError(`${where}：base にテンプレート名がない`);
      base = value;
    } else if (key === "outline") {
      if (value === "none") {
        outline = null;
      } else if (value === AUTO) {
        outline = AUTO;
      } else {
        const colors = value.split(/\s+/).filter(Boolean);
        if ((colors.length !== 1 && colors.length !== 2) || colors.some((c) => !COLOR_RE.test(c))) {
          throw new ArtError(`${where}：outline は 1 色（ベタ塗り）か 2 色（明・暗）の #rrggbb、auto（接する部品の色から決める）、none のどれか: ${value}`);
        }
        outline = colors;
      }
    } else if ([...key].length === 1) {
      if (RESERVED.has(key)) throw new ArtError(`${where}：「${key}」は記号として使っているので、部品の文字にできない`);
      const colors = value.split(/\s+/).filter(Boolean);
      if (colors.length !== 1 && colors.length !== 3) {
        throw new ArtError(`${where}：「${key}」の色は 1 つ（ベタ塗り）か 3 つ（明・中・暗）: ${value}`);
      }
      const bad = colors.find((c) => !COLOR_RE.test(c));
      if (bad) throw new ArtError(`${where}：色は #rrggbb で書く: ${bad}`);
      if (key in palette) throw new ArtError(`${where}：「${key}」の色が 2 回書いてある`);
      palette[key] = colors;
    } else {
      throw new ArtError(`${where}：知らない項目「${key}」（使えるのは base・outline・1 文字の部品名）`);
    }
  }

  /** @type {string[][] | null} */
  let grid = null;
  if (gridStart >= 0) {
    const rows = lines.slice(gridStart).map((r) => r.replace(/\s+$/, ""));
    while (rows.length && rows[rows.length - 1] === "") rows.pop();
    if (rows.length === 0) throw new ArtError(`${id}.txt："---" の後にグリッドがない（ベースのままなら "---" ごと消す）`);
    const width = [...rows[0]].length;
    grid = rows.map((r, y) => {
      const cells = [...r];
      if (cells.length !== width) {
        throw new ArtError(`${id}.txt：グリッドの ${y + 1} 行目が ${cells.length} 文字（1 行目は ${width} 文字。全部の行を同じ長さにする）`);
      }
      if (cells.includes(" ")) throw new ArtError(`${id}.txt：グリッドの ${y + 1} 行目に空白がある（透明は "."）`);
      return cells;
    });
  }
  return { id, base, outline, palette, grid };
}

/**
 * ベースをたどって、最終的な形と色を決める。
 * @param {string} id "items/xxx" か "templates/xxx"
 * @param {(id: string) => string | undefined} readSource ファイルの中身を返す（なければ undefined）
 */
export function compileArt(id, readSource, _chain = []) {
  if (_chain.includes(id)) throw new ArtError(`base がぐるぐる回っている: ${[..._chain, id].join(" → ")}`);
  const text = readSource(id);
  if (text === undefined) {
    const from = _chain.length ? `（${_chain[_chain.length - 1]}.txt の base）` : "";
    throw new ArtError(`art/${id}.txt がない${from}`);
  }
  const art = parseArt(text, id);
  let grid = art.grid;
  let palette = art.palette;
  let outline = art.outline;
  if (art.base) {
    const base = compileArt(`templates/${art.base}`, readSource, [..._chain, id]);
    palette = { ...base.palette, ...art.palette };
    if (outline === undefined) outline = base.outline;
    if (!grid) {
      grid = base.grid.map((r) => [...r]);
    } else {
      if (grid.length !== base.grid.length || grid[0].length !== base.grid[0].length) {
        throw new ArtError(
          `${id}.txt：グリッドが ${grid[0].length}×${grid.length} で、ベース（${art.base}）の ${base.grid[0].length}×${base.grid.length} と違う`,
        );
      }
      grid = grid.map((r, y) => r.map((c, x) => (c === INHERIT ? base.grid[y][x] : c)));
    }
  } else if (!grid) {
    throw new ArtError(`${id}.txt：base もグリッドもない`);
  } else {
    const at = findChar(grid, INHERIT);
    if (at) throw new ArtError(`${id}.txt：base がないのに「-」（ベースのまま）がある（${at}）`);
  }
  if (outline === undefined) outline = null;
  return { id, grid, palette, outline };
}

function findChar(grid, ch) {
  for (let y = 0; y < grid.length; y++) {
    const x = grid[y].indexOf(ch);
    if (x >= 0) return `${x + 1} 列 ${y + 1} 行`;
  }
  return null;
}

const hex = (s) => [parseInt(s.slice(1, 3), 16), parseInt(s.slice(3, 5), 16), parseInt(s.slice(5, 7), 16)];
/** 色を k の割合に暗くする */
const shade = (s, k) => "#" + hex(s).map((v) => Math.round(v * k).toString(16).padStart(2, "0")).join("");
const brightness = (s) => hex(s).reduce((a, b) => a + b, 0);

/**
 * 形と色から画像（RGBA）を作る。
 * 色が 3 つの部品は、上か左が別の部品なら明、下か右が別の部品なら暗、それ以外（両方・どちらでもない）は中。
 * outline があれば、部品に上下左右で接する透明のドット（"."）を outline の色で塗る。","は縁取りせず透明のまま。
 * outline が 2 色（明・暗）なら、右か下で部品に接する（部品の左上側の）縁取りは明、左か上で接する（右下側の）縁取りは暗。
 * 両方に接する所（くぼんだ角や細い隙間）は暗にする。
 * outline が auto なら、バニラのアイテムのように、接している部品ごとに色を変える：部品のいちばん暗い色を AUTO_SHADE の割合に暗くした 2 色（明・暗）。
 * 2 つ以上の部品に接する所は、暗くなるほうの部品に合わせる。
 * @param {{id:string, grid:string[][], palette:Record<string,string[]>, outline:string[]|"auto"|null}} art
 */
export function renderArt(art) {
  const { id, grid, palette, outline } = art;
  const h = grid.length, w = grid[0].length;
  const at = (x, y) => (x < 0 || y < 0 || x >= w || y >= h ? TRANSPARENT : grid[y][x]);
  const missing = new Map();
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const c = grid[y][x];
      if (!isEmpty(c) && !(c in palette) && !missing.has(c)) missing.set(c, `${x + 1} 列 ${y + 1} 行`);
    }
  }
  if (missing.size) {
    const list = [...missing].map(([c, pos]) => `「${c}」（${pos} など）`).join("、");
    throw new ArtError(`${id}.txt：色の決まっていない文字がある: ${list}。ヘッダーに「${[...missing.keys()][0]}: #rrggbb」を書く`);
  }
  const px = new Uint8Array(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const c = at(x, y);
      let color = null;
      if (c === HOLE) {
        color = null;
      } else if (c === TRANSPARENT) {
        const filled = (dx, dy) => !isEmpty(at(x + dx, y + dy));
        if (outline && (filled(1, 0) || filled(0, 1) || filled(-1, 0) || filled(0, -1))) {
          const onDarkSide = filled(-1, 0) || filled(0, -1);
          if (outline === AUTO) {
            const k = AUTO_SHADE[onDarkSide ? 1 : 0];
            const shades = [[1, 0], [0, 1], [-1, 0], [0, -1]]
              .map(([dx, dy]) => at(x + dx, y + dy))
              .filter((n) => !isEmpty(n))
              .map((n) => shade(palette[n][palette[n].length - 1], k));
            color = shades.reduce((a, b) => (brightness(b) < brightness(a) ? b : a));
          } else {
            color = outline.length === 1 || onDarkSide ? outline[outline.length - 1] : outline[0];
          }
        }
      } else {
        const tones = palette[c];
        if (tones.length === 1) color = tones[0];
        else {
          const other = (dx, dy) => at(x + dx, y + dy) !== c;
          const lit = other(0, -1) || other(-1, 0);
          const dark = other(0, 1) || other(1, 0);
          color = lit && !dark ? tones[0] : dark && !lit ? tones[2] : tones[1];
        }
      }
      if (color) {
        const [r, g, b] = hex(color);
        const o = (y * w + x) * 4;
        px[o] = r; px[o + 1] = g; px[o + 2] = b; px[o + 3] = 255;
      }
    }
  }
  return { w, h, px };
}

// ---- ファイルから読む ----

/** art フォルダの中の .txt を一覧にする（kind は "items" か "templates"） */
export function listArt(artDir, kind) {
  const dir = path.join(artDir, kind);
  if (!fs.existsSync(dir)) return [];
  return fs
    .readdirSync(dir)
    .filter((f) => f.endsWith(".txt"))
    .map((f) => f.slice(0, -4))
    .sort();
}

/** art フォルダのファイルを読む readSource を作る */
export function fileSource(artDir) {
  return (id) => {
    const file = path.join(artDir, `${id}.txt`);
    return fs.existsSync(file) ? fs.readFileSync(file, "utf8") : undefined;
  };
}

/** 1 つ読んで画像にする */
export function loadArt(artDir, id) {
  return renderArt(compileArt(id, fileSource(artDir)));
}

/** 確認用に拡大する（透明の所は市松模様にする） */
export function enlarge(image, scale) {
  const W = image.w * scale, H = image.h * scale;
  const px = new Uint8Array(W * H * 4);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const s = (Math.floor(y / scale) * image.w + Math.floor(x / scale)) * 4;
      const a = image.px[s + 3] / 255;
      const check = ((Math.floor(x / scale) + Math.floor(y / scale)) & 1) ? 139 : 120;
      const o = (y * W + x) * 4;
      for (let k = 0; k < 3; k++) px[o + k] = Math.round(image.px[s + k] * a + check * (1 - a));
      px[o + 3] = 255;
    }
  }
  return { w: W, h: H, px };
}

/** 画像を横に並べる（間は暗い灰色） */
export function sideBySide(images, gap = 8) {
  const H = Math.max(...images.map((i) => i.h)) + gap * 2;
  const W = images.reduce((s, i) => s + i.w + gap, gap);
  const px = new Uint8Array(W * H * 4);
  for (let i = 0; i < W * H; i++) { px[i * 4] = px[i * 4 + 1] = px[i * 4 + 2] = 40; px[i * 4 + 3] = 255; }
  let ox = gap;
  for (const img of images) {
    for (let y = 0; y < img.h; y++) {
      const src = img.px.subarray(y * img.w * 4, (y + 1) * img.w * 4);
      px.set(src, ((y + gap) * W + ox) * 4);
    }
    ox += img.w + gap;
  }
  return { w: W, h: H, px };
}
