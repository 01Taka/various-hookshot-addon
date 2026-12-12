// プレイヤーに直接インパルスを加えている場所を数える（MotionSystem に移す計画の「終わりの条件」のチェック）。
//   node src/dev/check-direct-impulse.mjs          … 残りを一覧にする（常に成功）
//   node src/dev/check-direct-impulse.mjs --strict … 1 か所でも残っていれば失敗（全部移した後に使う）
// 許すもの：motion-system.ts（ここだけが加える）、physics-debug（計測コマンドは比べる相手として直接加える）、src/dev。
// tests/rules/direct-impulse.test.ts は findDirectImpulses を直接呼ぶ（別の Node を起動すると、混んでいるときに時間切れになるため）。
// 計画：note/docs/hold-control/motion-migration-plan.md
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

/** src のフォルダ */
export const SRC_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const ALLOWED = ["core/physics/motion-system.ts", "modules/physics-debug/", "dev/"];
const PATTERN = /\.applyImpulse\s*\(/;

function walk(dir, out) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full, out);
    else if (entry.name.endsWith(".ts")) out.push(full);
  }
}

/**
 * 許された場所の外で、プレイヤーに直接 applyImpulse している行を返します（"相対パス:行" の一覧）。
 * @param {string} [root] 調べるフォルダ（既定は src）
 * @returns {string[]}
 */
export function findDirectImpulses(root = SRC_ROOT) {
  const files = [];
  walk(root, files);
  const hits = [];
  for (const file of files) {
    const rel = path.relative(root, file).split(path.sep).join("/");
    if (ALLOWED.some((a) => rel === a || rel.startsWith(a))) continue;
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
  const hits = findDirectImpulses();
  console.log(`直接の applyImpulse：${hits.length} か所`);
  for (const h of hits) console.log(`  ${h}`);
  if (process.argv.includes("--strict") && hits.length > 0) process.exitCode = 1;
}
