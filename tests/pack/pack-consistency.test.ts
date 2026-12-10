// ビヘイビアパック（BP）・リソースパック（RP）・コードの間で、名前や参照が食い違っていないことを確かめる。
// アイテムを足したときに、翻訳・テクスチャ・レシピのどれかを忘れていないかを見つけるためのテスト。
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const BP = path.join(ROOT, "packs/BP");
const RP = path.join(ROOT, "packs/RP");
const NS = "various_hookshot_addon";
const LANGS = ["en_US", "ja_JP"];

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = any;

function readJson(file: string): Json {
  const text = fs.readFileSync(file, "utf8").replace(/^﻿/, "");
  try {
    return JSON.parse(text);
  } catch (e) {
    throw new Error(`${path.relative(ROOT, file)} が JSON として読めない: ${(e as Error).message}`);
  }
}

function jsonFiles(dir: string): string[] {
  if (!fs.existsSync(dir)) return [];
  return fs
    .readdirSync(dir, { recursive: true, encoding: "utf8" })
    .filter((f) => f.endsWith(".json"))
    .map((f) => path.join(dir, f));
}

function readLang(lang: string): Map<string, string> {
  const map = new Map<string, string>();
  const lines = fs.readFileSync(path.join(RP, "texts", `${lang}.lang`), "utf8").replace(/^﻿/, "").split(/\r?\n/);
  lines.forEach((line, i) => {
    if (!line.trim() || line.startsWith("##")) return;
    const eq = line.indexOf("=");
    if (eq < 0) throw new Error(`${lang}.lang の ${i + 1} 行目に「=」がない: ${line}`);
    const key = line.slice(0, eq);
    if (map.has(key)) throw new Error(`${lang}.lang でキーが重複している: ${key}`);
    map.set(key, line.slice(eq + 1));
  });
  return map;
}

/** RP の中でテクスチャのパス（拡張子なし）に対応する画像があるか */
const textureExists = (texturePath: string) => [".png", ".tga", ".jpg"].some((ext) => fs.existsSync(path.join(RP, texturePath + ext)));

const items = jsonFiles(path.join(BP, "items")).map((file) => {
  const json = readJson(file);
  return { file: path.relative(ROOT, file), id: json["minecraft:item"].description.identifier as string, components: json["minecraft:item"].components ?? {} };
});
const itemIds = new Set(items.map((i) => i.id));
const itemTextures = readJson(path.join(RP, "textures/item_texture.json")).texture_data as Record<string, { textures: string | string[] }>;
const particleIds = new Set(jsonFiles(path.join(RP, "particles")).map((f) => readJson(f).particle_effect.description.identifier as string));

describe("manifest.json", () => {
  const bp = readJson(path.join(BP, "manifest.json"));
  const rp = readJson(path.join(RP, "manifest.json"));

  it("BP は RP に、同じ uuid と version で依存している", () => {
    const dep = bp.dependencies.find((d: Json) => d.uuid === rp.header.uuid);
    expect(dep, "BP の dependencies に RP の header.uuid がない").toBeDefined();
    expect(dep.version, "BP が依存している RP の version が RP の header.version と違う").toEqual(rp.header.version);
  });

  it.each([
    ["BP", bp],
    ["RP", rp],
  ])("%s の modules の version は header.version と同じ", (_name, manifest) => {
    for (const m of manifest.modules) expect(m.version, `module ${m.uuid}`).toEqual(manifest.header.version);
  });

  it("uuid がすべて違う", () => {
    const uuids = [bp.header.uuid, ...bp.modules.map((m: Json) => m.uuid), rp.header.uuid, ...rp.modules.map((m: Json) => m.uuid)];
    expect(new Set(uuids).size, `uuid が重複している: ${uuids.join(", ")}`).toBe(uuids.length);
  });
});

describe("翻訳（.lang）", () => {
  const langs = Object.fromEntries(LANGS.map((l) => [l, readLang(l)]));

  it("languages.json に載っている言語と .lang ファイルが一致する", () => {
    expect(readJson(path.join(RP, "texts/languages.json")).sort()).toEqual([...LANGS].sort());
  });

  it("どの言語も同じキーを持つ", () => {
    const [base, ...others] = LANGS;
    for (const l of others) {
      const onlyBase = [...langs[base].keys()].filter((k) => !langs[l].has(k));
      const onlyThis = [...langs[l].keys()].filter((k) => !langs[base].has(k));
      expect({ [`${base} にだけある`]: onlyBase, [`${l} にだけある`]: onlyThis }, `${l}.lang と ${base}.lang でキーが違う`).toEqual({
        [`${base} にだけある`]: [],
        [`${l} にだけある`]: [],
      });
    }
  });

  it.each(items.map((i) => [i.id]))("アイテム %s の名前がどの言語にもある", (id) => {
    for (const l of LANGS) expect(langs[l].has(`item.${id}`), `${l}.lang に item.${id}= がない`).toBe(true);
  });
});

describe("アイテム（BP/items）", () => {
  it("identifier が重複せず、名前空間が " + NS, () => {
    expect(itemIds.size, "identifier が重複している").toBe(items.length);
    for (const i of items) expect(i.id.startsWith(`${NS}:`), `${i.file}: ${i.id}`).toBe(true);
  });

  it.each(items.map((i) => [i.id, i]))("%s の icon が item_texture.json にあり、画像ファイルもある", (_id, item) => {
    const icon = item.components["minecraft:icon"];
    const name = typeof icon === "string" ? icon : icon?.textures?.default ?? icon?.texture;
    expect(name, `${item.file} に minecraft:icon がない`).toBeTruthy();
    const entry = itemTextures[name];
    expect(entry, `RP/textures/item_texture.json に "${name}" がない（${item.file} の icon）`).toBeDefined();
    for (const t of [entry.textures].flat()) expect(textureExists(t), `画像 RP/${t}.png がない`).toBe(true);
  });

  it("item_texture.json のどの画像もファイルがある", () => {
    for (const [name, entry] of Object.entries(itemTextures)) {
      for (const t of [entry.textures].flat()) expect(textureExists(t), `${name}: 画像 RP/${t}.png がない`).toBe(true);
    }
  });
});

describe("レシピ（BP/recipes）", () => {
  const recipes = jsonFiles(path.join(BP, "recipes")).map((file) => {
    const json = readJson(file);
    const body = Object.values(json).find((v) => typeof v === "object" && v !== null && "description" in (v as object)) as Json;
    return { file: path.relative(ROOT, file), id: body.description.identifier as string, body };
  });

  it("レシピの identifier が重複しない", () => {
    const ids = recipes.map((r) => r.id);
    expect(ids.filter((id, i) => ids.indexOf(id) !== i), "重複しているレシピ").toEqual([]);
  });

  it.each(recipes.map((r) => [r.file, r]))("%s の材料と結果の自作アイテムが BP/items にある", (_file, recipe) => {
    const refs = JSON.stringify(recipe.body).match(new RegExp(`"${NS}:[a-z0-9_]+"`, "g")) ?? [];
    const missing = refs.map((s) => s.slice(1, -1)).filter((id) => id !== recipe.id && !itemIds.has(id));
    expect(missing, "BP/items にないアイテムを参照している").toEqual([]);
  });

  it("どのアイテムにもレシピがある", () => {
    const results = new Set(recipes.flatMap((r) => [r.body.result].flat().map((x: Json) => (typeof x === "string" ? x : x?.item))));
    expect([...itemIds].filter((id) => !results.has(id)), "レシピのないアイテム（わざとなら、このテストに除外を足す）").toEqual([]);
  });
});

describe("アタッチャブル（RP/attachables）", () => {
  it.each(jsonFiles(path.join(RP, "attachables")).map((f) => [path.relative(ROOT, f), f]))("%s はあるアイテムを指し、テクスチャがある", (_rel, file) => {
    const desc = readJson(file)["minecraft:attachable"].description;
    expect(itemIds.has(desc.identifier), `BP/items に ${desc.identifier} がない`).toBe(true);
    for (const [key, t] of Object.entries(desc.textures as Record<string, string>)) {
      if (t.startsWith("textures/misc/")) continue; // バニラのテクスチャ（エンチャントの光など）
      expect(textureExists(t), `textures.${key}: 画像 RP/${t}.png がない`).toBe(true);
    }
  });
});

describe("コードからの参照", () => {
  /** src の中の "various_hookshot_addon:xxx" という文字列と、その周りの行 */
  function codeRefs(): { where: string; id: string; context: string }[] {
    const out: { where: string; id: string; context: string }[] = [];
    const files = fs.readdirSync(path.join(ROOT, "src"), { recursive: true, encoding: "utf8" }).filter((f) => f.endsWith(".ts"));
    for (const f of files) {
      const lines = fs.readFileSync(path.join(ROOT, "src", f), "utf8").split(/\r?\n/);
      lines.forEach((line, i) => {
        if (/^\s*(\*|\/\/)/.test(line)) return; // コメント
        for (const m of line.matchAll(new RegExp(`["'\`](${NS}:[a-z0-9_]+)["'\`]`, "g"))) {
          out.push({ where: `src/${f.split(path.sep).join("/")}:${i + 1}`, id: m[1], context: lines.slice(Math.max(0, i - 2), i + 1).join("\n") });
        }
      });
    }
    return out;
  }
  const refs = codeRefs();

  it("パーティクルとして使っている ID が RP/particles にある", () => {
    const missing = refs.filter((r) => /particle/i.test(r.context) && !particleIds.has(r.id) && !itemIds.has(r.id));
    expect(missing.map((r) => `${r.where} ${r.id}`), "RP/particles にないパーティクル ID").toEqual([]);
  });

  it("アイテムとして使っている ID が BP/items にある", () => {
    const missing = refs.filter((r) => /item/i.test(r.context) && !itemIds.has(r.id) && !particleIds.has(r.id));
    expect(missing.map((r) => `${r.where} ${r.id}`), "BP/items にないアイテム ID").toEqual([]);
  });

  it("どのアイテムもコードから使われている", () => {
    const used = new Set(refs.map((r) => r.id));
    expect([...itemIds].filter((id) => !used.has(id)), "コードのどこからも参照されていないアイテム").toEqual([]);
  });
});
