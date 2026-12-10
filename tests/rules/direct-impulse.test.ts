// プレイヤーへのインパルスは MotionSystem（src/core/physics/motion-system.ts）だけが加える、というルール。
// 計画：note/docs/hold-control/motion-migration-plan.md
// チェックの中身は src/dev/check-direct-impulse.mjs（pnpm all でも使う）。ここではそれを --strict で呼ぶ。
import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

it("motion-system.ts 以外でプレイヤーに直接 applyImpulse していない", () => {
  const res = spawnSync(process.execPath, [path.join(ROOT, "src/dev/check-direct-impulse.mjs"), "--strict"], { encoding: "utf8" });
  expect(
    res.status,
    `直接の applyImpulse が見つかった。MotionCore に contribute を登録して、MotionSystem から加えるように直す:\n${res.stdout}${res.stderr}`,
  ).toBe(0);
});
