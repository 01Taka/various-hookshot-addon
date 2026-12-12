// 水中で続けて加えたインパルスが強くなる分（WATER_CONSECUTIVE_GAIN）は、浮遊が付いていれば無い。
// 背景：反重力（システムが付けた浮遊）で水中に入ると、バニラの水中より遅く沈んだ。motionfit（2026-12-12）で、
//       solver の縦が見込みより +3.5（x1000）上にずれ、強くなる分の打ち消し（3）とほぼ同じだった。
// 守ること（仕様：src/core/physics/player-physics.ts の consecutiveLossFor）：
//   - 水中・浮遊なし・地面にいない：縦・水平とも strengthen（motiontest 1-1 で測った）
//   - 水中・浮遊あり：縦・水平ともずれなし（付けた主は問わない）
import { describe, expect, it } from "vitest";
import { getPlayerStep, type PlayerMedium } from "../../src/core/physics/player-physics";

describe("水中の続けて加えたときの強まりは、浮遊が付いていれば無い", () => {
  it("浮遊なしの水中では強くなる", () => {
    const step = getPlayerStep({ inWater: true, slowFalling: false }, -0.02, false);
    expect(step.vertical.consecutiveLoss?.kind, "浮遊なしの水中で縦の強まりが消えた").toBe("strengthen");
    expect(step.horizontal.consecutiveLoss?.kind, "浮遊なしの水中で水平の強まりが消えた").toBe("strengthen");
  });

  for (const source of ["system", "external"] as const) {
    it(`浮遊（${source}）の水中では、縦・水平ともずれなし`, () => {
      const medium: PlayerMedium = { inWater: true, slowFalling: false, levitation: 1, effectSource: { levitation: source } };
      const step = getPlayerStep(medium, -0.02, false);
      expect(step.vertical.consecutiveLoss, "浮遊の水中で縦に強まりが残っている（solver が弱めすぎて遅く沈む）").toBeUndefined();
      expect(step.horizontal.consecutiveLoss, "浮遊の水中で水平に強まりが残っている").toBeUndefined();
    });
  }
});
