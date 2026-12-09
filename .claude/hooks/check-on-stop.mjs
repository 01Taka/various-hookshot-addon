// Claude Code の Stop フック：AI が応答を終えるときに `pnpm check`（型チェック＋テスト）を回す。
// 失敗したら出力を AI に返して（exit 2）直させる。
// - コード・パック・設定に変更がないとき（質問に答えただけのときなど）は回さない
// - 同じセッションで続けて 3 回失敗したら、止めずにユーザーへ知らせる（直せない失敗で回り続けないように）
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const MAX_CONSECUTIVE_BLOCKS = 3;
const WATCHED = ["src", "tests", "packs", "package.json", "pnpm-lock.yaml", "tsconfig.json", "tsconfig.test.json", "vitest.config.ts", "vitest.slow.config.ts"];

let input = {};
try {
  input = JSON.parse(fs.readFileSync(0, "utf8") || "{}");
} catch {
  // 入力が読めなくても、チェックは回す
}
const root = process.env.CLAUDE_PROJECT_DIR || input.cwd || process.cwd();

const status = spawnSync("git", ["status", "--porcelain", "--", ...WATCHED], { cwd: root, encoding: "utf8" });
if (status.status === 0 && status.stdout.trim() === "") process.exit(0);

const counterFile = path.join(os.tmpdir(), `claude-check-on-stop-${String(input.session_id || "default").replace(/[^\w-]/g, "")}.txt`);
const blocks = input.stop_hook_active && fs.existsSync(counterFile) ? Number(fs.readFileSync(counterFile, "utf8")) || 0 : 0;

const res = spawnSync("pnpm", ["check"], { cwd: root, encoding: "utf8", shell: true });
if (res.status === 0) {
  fs.rmSync(counterFile, { force: true });
  process.exit(0);
}

const output = `${res.stdout ?? ""}${res.stderr ?? ""}`.split(/\r?\n/).slice(-80).join("\n");
if (blocks >= MAX_CONSECUTIVE_BLOCKS) {
  fs.rmSync(counterFile, { force: true });
  console.log(JSON.stringify({ systemMessage: `pnpm check が ${MAX_CONSECUTIVE_BLOCKS} 回続けて失敗したままです。確認してください。` }));
  process.exit(0);
}
fs.writeFileSync(counterFile, String(blocks + 1));
console.error(
  [
    "pnpm check（型チェックとテスト）が失敗しました。直してから終えてください。",
    "テストの期待値を変えてよいのは仕様が変わったときだけです（CLAUDE.md の「テスト」）。",
    "",
    output,
  ].join("\n"),
);
process.exit(2);
