// プレイヤーへのインパルスは MotionSystem（src/core/physics/motion-system.ts）だけが加える、というルール。
// 計画：note/docs/hold-control/motion-migration-plan.md
// チェックの中身は src/dev/check-direct-impulse.mjs（pnpm all でもコマンドとして使う）。
// ここでは関数を直接呼ぶ。別の Node を起動すると、PC が混んでいるときに起動待ちで時間切れになるため。
import { expect, it } from "vitest";
import { findDirectImpulses } from "../../src/dev/check-direct-impulse.mjs";

it("motion-system.ts 以外でプレイヤーに直接 applyImpulse していない", () => {
  expect(
    findDirectImpulses(),
    "直接の applyImpulse が見つかった。MotionCore に contribute を登録して、MotionSystem から加えるように直す",
  ).toEqual([]);
});
