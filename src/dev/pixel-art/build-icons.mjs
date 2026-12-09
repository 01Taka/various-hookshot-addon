// テキストのドット絵（art/）からアイテムの画像を作る。書き方は art/README.md。
//   pnpm icons           … art/items/*.txt → packs/RP/textures/items/*.png（同じ名前のファイルを上書き）
//   pnpm icons:preview   … パックには書かずに、8 倍に拡大した確認用の画像を output/art-preview/ に作る
//                          items/<名前>.png は「左：テキストから作った絵 / 右：今パックに入っている絵」
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { ArtError, enlarge, listArt, loadArt, sideBySide } from "./pixel-art.mjs";
import { readPng, writePng } from "./png.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const ART = path.join(ROOT, "art");
const ITEM_TEXTURES = path.join(ROOT, "packs/RP/textures/items");
const PREVIEW = path.join(ROOT, "output/art-preview");
const SCALE = 8;
const preview = process.argv.includes("--preview");

const errors = [];
function tryLoad(id) {
  try {
    return loadArt(ART, id);
  } catch (e) {
    if (!(e instanceof ArtError)) throw e;
    errors.push(e.message);
    return null;
  }
}

const templates = listArt(ART, "templates").map((name) => ({ name, image: tryLoad(`templates/${name}`) }));
const items = listArt(ART, "items").map((name) => ({ name, image: tryLoad(`items/${name}`) }));

if (preview) {
  fs.rmSync(PREVIEW, { recursive: true, force: true });
  fs.mkdirSync(path.join(PREVIEW, "templates"), { recursive: true });
  fs.mkdirSync(path.join(PREVIEW, "items"), { recursive: true });
  const ok = (list) => list.filter((a) => a.image);
  for (const { name, image } of ok(templates)) writePng(path.join(PREVIEW, "templates", `${name}.png`), enlarge(image, SCALE));
  for (const { name, image } of ok(items)) {
    const current = path.join(ITEM_TEXTURES, `${name}.png`);
    const pair = [enlarge(image, SCALE)];
    if (fs.existsSync(current)) pair.push(enlarge(readPng(current), SCALE));
    writePng(path.join(PREVIEW, "items", `${name}.png`), sideBySide(pair));
  }
  if (ok(templates).length) writePng(path.join(PREVIEW, "templates.png"), sideBySide(ok(templates).map((a) => enlarge(a.image, SCALE))));
  if (ok(items).length) writePng(path.join(PREVIEW, "items.png"), sideBySide(ok(items).map((a) => enlarge(a.image, SCALE))));
  console.log(`確認用の画像: ${path.relative(ROOT, PREVIEW)}`);
  if (ok(templates).length) console.log(`  templates.png の並び: ${ok(templates).map((a) => a.name).join(", ")}`);
  if (ok(items).length) console.log(`  items.png の並び: ${ok(items).map((a) => a.name).join(", ")}`);
} else {
  let written = 0;
  for (const { name, image } of items) {
    if (!image) continue;
    writePng(path.join(ITEM_TEXTURES, `${name}.png`), image);
    written++;
  }
  console.log(`アイテム画像を ${written} 個書き出した（${path.relative(ROOT, ITEM_TEXTURES)}）`);
}

if (errors.length) {
  console.error(`\n直すところ（${errors.length} 件）:`);
  for (const m of errors) console.error(`  - ${m}`);
  process.exit(1);
}
