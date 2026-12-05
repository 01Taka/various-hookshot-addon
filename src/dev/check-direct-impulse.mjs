// プレイヤーに直接インパルスを加えている場所を数える（MotionSystem に移す計画の「終わりの条件」のチェック）。
//   node src/dev/check-direct-impulse.mjs          … 残りを一覧にする（常に成功）
//   node src/dev/check-direct-impulse.mjs --strict … 1 か所でも残っていれば失敗（全部移した後に使う）
// 許すもの：motion-system.ts（ここだけが加える）、physics-debug（計測コマンドは比べる相手として直接加える）、src/dev。
// 計画：note/docs/hold-control/motion-migration-plan.md
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const ALLOWED = ["lib/addon-utils/physics/motion-system.ts", "modules/physics-debug/", "dev/"];
const PATTERN = /\.applyImpulse\s*\(/;

function walk(dir, out) {
  for (const name of fs.readdirSync(dir)) {
    const full = path.join(dir, name);
    if (fs.statSync(full).isDirectory()) walk(full, out);
    else if (name.endsWith(".ts")) out.push(full);
  }
}

const files = [];
walk(ROOT, files);
const hits = [];
for (const file of files) {
  const rel = path.relative(ROOT, file).split(path.sep).join("/");
  if (ALLOWED.some((a) => rel === a || rel.startsWith(a))) continue;
  fs.readFileSync(file, "utf8")
    .split(/\r?\n/)
    .forEach((line, i) => {
      if (/^\s*(\/\*|\*|\/\/)/.test(line)) return;
      if (PATTERN.test(line.replace(/\/\/.*$/, ""))) hits.push(`${rel}:${i + 1}`);
    });
}

console.log(`直接の applyImpulse：${hits.length} か所`);
for (const h of hits) console.log(`  ${h}`);
if (process.argv.includes("--strict") && hits.length > 0) process.exitCode = 1;
