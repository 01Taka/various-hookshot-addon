// 効果を「誰が付けたか」（PlayerMedium の effectSource）を読んでいる場所を探す。
//   node src/dev/check-effect-source.mjs          … 一覧にする（許された場所の外に 1 か所でもあれば失敗）
// ルール：物理のコードは、浮遊・低速落下が「付いているか」（levitation・slowFalling）だけを見る。誰が付けたかで物理を変えると、
// 自分が付けた浮遊の中で空中用の補正が入り、壁のホバーが沈む・水中で超加速するなどが起きた
// （note/docs/physics/bedrock-player-physics-lessons.md の 2-6）。
// 誰が付けたかを使ってよいのは、目標の計算で効果を無視するか（systemEffects: "ignore"）を決める resolve.ts だけ。
// 書くのは readPlayerMedium（player-velocity.ts）、型は player-physics.ts。
// tests/rules/effect-source.test.ts は findEffectSourceReads を直接呼ぶ。pnpm all でもコマンドとして使う。
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

/** src のフォルダ */
export const SRC_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const ALLOWED = [
  "core/physics/motion/resolve.ts",
  "core/physics/player-velocity.ts",
  "core/physics/player-physics.ts",
  "dev/",
  // 計測のコマンドは、効果を誰が付けたかで結果を分けて出す（物理の計算には使わない）
  "modules/physics-debug/",
];
// effectSource・getSystemEffectLevel（誰が付けたかを調べる関数）と、前の書き方（systemLevitation・systemSlowFalling）
const PATTERN = /\beffectSource\b|\bgetSystemEffectLevel\b|\bsystemLevitation\b|\bsystemSlowFalling\b/;
// 誰が付けたかを記録する側（temporary-levitation.ts）は getSystemEffectLevel を定義しているので許す
const ALLOWED_DEFINITION = ["core/physics/temporary-levitation.ts"];

function walk(dir, out) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full, out);
    else if (entry.name.endsWith(".ts")) out.push(full);
  }
}

/**
 * 許された場所の外で、効果を誰が付けたかを読んでいる行を返します（"相対パス:行" の一覧）。
 * @param {string} [root] 調べるフォルダ（既定は src）
 * @returns {string[]}
 */
export function findEffectSourceReads(root = SRC_ROOT) {
  const files = [];
  walk(root, files);
  const hits = [];
  for (const file of files) {
    const rel = path.relative(root, file).split(path.sep).join("/");
    if ([...ALLOWED, ...ALLOWED_DEFINITION].some((a) => rel === a || rel.startsWith(a))) continue;
    fs.readFileSync(file, "utf8")
      .split(/\r?\n/)
      .forEach((line, i) => {
        if (/^\s*(\/\*|\*|\/\/)/.test(line)) return;
        if (PATTERN.test(line.replace(/\/\/.*$/, ""))) hits.push(`${rel}:${i + 1}`);
      });
  }
  return hits;
}

// コマンドとして実行されたときだけ一覧を出す（import されたときは何もしない）
if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const hits = findEffectSourceReads();
  console.log(`効果を誰が付けたかを読んでいる場所（resolve.ts 以外）：${hits.length} か所`);
  for (const h of hits) console.log(`  ${h}`);
  if (hits.length > 0) process.exitCode = 1;
}
