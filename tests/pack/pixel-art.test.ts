// テキストのドット絵（art/）の仕組みと、パックの画像との食い違いを確かめる。
// 書き方：art/README.md　変換：src/dev/pixel-art/pixel-art.mjs
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  ArtError,
  compileArt,
  fileSource,
  listArt,
  loadArt,
  renderArt,
  type RGBAImage,
} from "../../src/dev/pixel-art/pixel-art.mjs";
import { decodePng, encodePng, readPng } from "../../src/dev/pixel-art/png.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const ART = path.join(ROOT, "art");
const ITEM_TEXTURES = path.join(ROOT, "packs/RP/textures/items");

/** 文字列から作る（ファイルを使わないテスト用） */
function build(sources: Record<string, string>, id: string) {
  return renderArt(compileArt(id, (k) => sources[k]));
}
function pixel(img: RGBAImage, x: number, y: number): string {
  const o = (y * img.w + x) * 4;
  if (img.px[o + 3] === 0) return "透明";
  return "#" + [0, 1, 2].map((k) => img.px[o + k].toString(16).padStart(2, "0")).join("");
}
function grid(...rows: string[]) {
  return rows.join("\n");
}

const LIGHT = "#ffffff", MID = "#888888", DARK = "#000000", RED = "#ff0000", OUT = "#111111";

describe("ドット絵の書き方", () => {
  it("文字ごとに色が付き、「.」は透明になる", () => {
    const img = build({ "items/a": `R: ${RED}\n---\n` + grid("R.", ".R") }, "items/a");
    expect([pixel(img, 0, 0), pixel(img, 1, 0), pixel(img, 1, 1)], "ベタ塗りの部品の色か透明が違う").toEqual([RED, "透明", RED]);
  });

  it("色を 3 つ書くと、上左の縁が明・下右の縁が暗・内側が中になる", () => {
    const img = build({ "items/a": `K: ${LIGHT} ${MID} ${DARK}\n---\n` + grid("KKK", "KKK", "KKK") }, "items/a");
    expect(
      [pixel(img, 0, 0), pixel(img, 1, 1), pixel(img, 2, 2), pixel(img, 2, 0)],
      "自動の陰影の向きが違う（左上=明・中=中・右下=暗・右上=上も右も縁なので中）",
    ).toEqual([LIGHT, MID, DARK, MID]);
  });

  it("outline があると、部品に接する透明のドットだけが縁取りになる", () => {
    const img = build({ "items/a": `outline: ${OUT}\nR: ${RED}\n---\n` + grid("...", ".R.", "...") }, "items/a");
    expect([pixel(img, 1, 0), pixel(img, 0, 0)], "縁取りは上下左右だけ（斜めは塗らない）").toEqual([OUT, "透明"]);
  });

  it("outline を 2 色（明・暗）書くと、部品の左上側の縁取りが明・右下側が暗になる", () => {
    const img = build({ "items/a": `outline: ${LIGHT} ${DARK}\nR: ${RED}\n---\n` + grid(".....", ".RR..", ".RR..", ".....") }, "items/a");
    expect(
      [pixel(img, 1, 0), pixel(img, 0, 1), pixel(img, 3, 1), pixel(img, 1, 3)],
      "縁取りの明暗の向きが違う（上・左＝明、右・下＝暗）",
    ).toEqual([LIGHT, LIGHT, DARK, DARK]);
  });

  it("outline: auto だと、縁取りが接する部品ごとに、その部品より暗い色になる（左上側より右下側が暗い）", () => {
    const BLUE = "#0000ff";
    const img = build({ "items/a": `outline: auto\nR: ${RED}\nB: ${BLUE}\n---\n` + grid("......", ".RRBB.", "......") }, "items/a");
    const top = (x: number) => pixel(img, x, 0), bottom = (x: number) => pixel(img, x, 2);
    const ch = (c: string, k: number) => parseInt(c.slice(1 + k * 2, 3 + k * 2), 16);
    expect([ch(top(1), 0), ch(top(1), 2), ch(top(3), 0), ch(top(3), 2)], "赤い部品の上は赤み・青い部品の上は青みの縁取りになっていない").toEqual([
      expect.any(Number), 0, 0, expect.any(Number),
    ]);
    expect(ch(top(1), 0) < 0xff && ch(top(1), 0) > 0, "縁取りが部品と同じ明るさか、真っ黒になった").toBe(true);
    expect(ch(bottom(1), 0) < ch(top(1), 0), "右下側（下）の縁取りが左上側（上）より暗くなっていない").toBe(true);
  });

  it("outline は 1 色か 2 色だけ書ける", () => {
    expect(() => build({ "items/a": `outline: ${LIGHT} ${MID} ${DARK}\nR: ${RED}\n---\n` + grid("R") }, "items/a"), "縁取りの色が 3 つでもエラーにならない").toThrow(ArtError);
  });

  it("「,」は透明のままで縁取りされず、まわりの部品は「,」を別の部品として陰影を付ける", () => {
    const img = build({ "items/a": `outline: ${OUT}\nK: ${LIGHT} ${MID} ${DARK}\n---\n` + grid("KKKKK", "KKKKK", "KK,KK", "KKKKK", "KKKKK") }, "items/a");
    expect(pixel(img, 2, 2), "「,」（輪の穴）が縁取りの色で埋まった").toBe("透明");
    expect([pixel(img, 2, 1), pixel(img, 1, 2)], "穴のすぐ上・すぐ左の部品は、穴に接する側なので暗になる").toEqual([DARK, DARK]);
  });

  it("テンプレートの形と色を引き継ぎ、「-」の所はベースのまま・書いた所だけ変わる", () => {
    const sources = {
      "templates/t": `outline: none\nK: ${RED}\nS: ${MID}\n---\n` + grid("KS", "SK"),
      "items/a": `base: t\nS: ${LIGHT}\nX: ${DARK}\n---\n` + grid("-X", ".-"),
    };
    const img = build(sources, "items/a");
    expect(
      [pixel(img, 0, 0), pixel(img, 1, 0), pixel(img, 0, 1), pixel(img, 1, 1)],
      "「-」=ベースのドット（色はベースの K）、X=足した部品、.=消した所、になっていない",
    ).toEqual([RED, DARK, "透明", RED]);
  });

  it("グリッドを書かなければ、テンプレートの形のまま色だけ変えられる", () => {
    const sources = {
      "templates/t": `K: ${RED}\n---\n` + grid("K.", ".K"),
      "items/a": `base: t\nK: ${LIGHT}`,
    };
    const img = build(sources, "items/a");
    expect([pixel(img, 0, 0), pixel(img, 1, 0)], "テンプレートの形に、アイテムの色が付いていない").toEqual([LIGHT, "透明"]);
  });

  it("テンプレートがテンプレートを base にできる", () => {
    const sources = {
      "templates/root": `K: ${RED}\n---\n` + grid("K."),
      "templates/mid": `base: root\n---\n` + grid("-K"),
      "items/a": `base: mid\nK: ${DARK}`,
    };
    const img = build(sources, "items/a");
    expect([pixel(img, 0, 0), pixel(img, 1, 0)], "2 段の base が反映されていない").toEqual([DARK, DARK]);
  });

  it.each([
    ["色のない文字", { "items/a": `---\n` + grid("Q") }, /色の決まっていない文字.*Q/],
    ["行の長さがそろっていない", { "items/a": `R: ${RED}\n---\n` + grid("RR", "R") }, /2 行目が 1 文字/],
    ["ないテンプレート", { "items/a": `base: nothing` }, /templates\/nothing\.txt がない/],
    ["base のぐるぐる", { "templates/x": `base: y`, "templates/y": `base: x`, "items/a": `base: x` }, /ぐるぐる/],
    ["base がないのに「-」", { "items/a": `R: ${RED}\n---\n` + grid("R-") }, /base がないのに/],
    ["ベースと大きさが違う", { "templates/t": `R: ${RED}\n---\n` + grid("RR"), "items/a": `base: t\n---\n` + grid("R") }, /ベース（t）/],
    ["色が 2 つ", { "items/a": `R: ${RED} ${DARK}\n---\n` + grid("R") }, /1 つ（ベタ塗り）か 3 つ/],
  ] as const)("書き間違い（%s）は、場所が分かるエラーになる", (_, sources, message) => {
    expect(() => build({ ...sources }, "items/a"), "書き間違いがエラーにならないか、メッセージが変わった").toThrow(ArtError);
    expect(() => build({ ...sources }, "items/a")).toThrow(message);
  });

  it("PNG に書いて読み戻すと同じ画像になる", () => {
    const img = build({ "items/a": `outline: ${OUT}\nK: ${LIGHT} ${MID} ${DARK}\n---\n` + grid("....", ".KK.", ".KK.", "....") }, "items/a");
    const back = decodePng(encodePng(img));
    expect([back.w, back.h], "PNG の大きさが変わった").toEqual([img.w, img.h]);
    expect(Buffer.from(back.px).equals(Buffer.from(img.px)), "PNG の書き出しか読み込みでドットが変わった").toBe(true);
  });
});

describe("art フォルダ", () => {
  const read = fileSource(ART);

  it.each(listArt(ART, "templates"))("テンプレート %s が画像にできる", (name) => {
    expect(() => compileArt(`templates/${name}`, read), `art/templates/${name}.txt に書き間違いがある`).not.toThrow();
    expect(() => loadArt(ART, `templates/${name}`)).not.toThrow();
  });

  const items = listArt(ART, "items");
  const textureJson = JSON.parse(fs.readFileSync(path.join(ROOT, "packs/RP/textures/item_texture.json"), "utf8").replace(/^﻿/, ""));
  const textures = new Set(
    Object.values(textureJson.texture_data as Record<string, { textures: string }>).map((t) => path.basename(t.textures)),
  );

  it.each(items)("art/items/%s.txt が 32×32 で、パックの画像と一致する", (name) => {
    expect(textures.has(name), `art/items/${name}.txt に対応する画像が item_texture.json にない（ファイル名の打ち間違い？）`).toBe(true);
    const made = loadArt(ART, `items/${name}`);
    expect([made.w, made.h], `art/items/${name}.txt は 32×32 にする（アイテムのアイコンの大きさ）`).toEqual([32, 32]);
    const file = path.join(ITEM_TEXTURES, `${name}.png`);
    expect(fs.existsSync(file), `${name}.png がない。pnpm icons で作る`).toBe(true);
    const current = readPng(file);
    expect(
      current.w === made.w && current.h === made.h && Buffer.from(current.px).equals(Buffer.from(made.px)),
      `packs/RP/textures/items/${name}.png が art/items/${name}.txt と違う。pnpm icons で作り直す（画像を手で直したなら、テキストの方も直す）`,
    ).toBe(true);
  });
});
