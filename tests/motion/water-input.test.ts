// 水中のジャンプ・スニーク（PlayerMedium.verticalInput）。
// 背景：反重力で壁に張り付いて（重力が横）水中で Shift を押すと、バニラの水中の沈み（縦に −0.04 / tick）がモデルになく、
//       縦（目標のない軸）に漏れて急に落ちた。
// 守ること：
//   - 水中だけ、縦の offset に ±0.04 を足す（計測：note/docs/physics/air-movement-input-physics.md の 3-2）。溶岩・空中では足さない
//   - 抵抗・重力を指定しているとき、solver はこの入力を打ち消す（反重力の壁で、Shift で縦に流れない）
//   - 何も指定していないとき（バニラのまま）は打ち消さない（ほかのフックショットでは Shift で沈める）
import { describe, expect, it } from "vitest";
import { MEASURED_PLAYER_VERTICAL, MEASURED_WATER_VERTICAL_INPUT, getPlayerStep, type PlayerMedium } from "../../src/core/physics/player-physics";
import { solveMotion } from "../../src/core/physics/motion/solver";
import { emptyRequests, motionOwner } from "../../src/core/physics/motion/types";
import { snapshot } from "../helpers";

const WATER: PlayerMedium = { inWater: true, slowFalling: false };

describe("水中のジャンプ・スニークは、縦の offset に ±0.04 を足す", () => {
  it("水中", () => {
    for (const vy of [-0.3, 0, 0.3]) {
      const none = getPlayerStep(WATER, vy, false).vertical.offset;
      expect(none, "入力なしが計測値と違う").toBeCloseTo(MEASURED_PLAYER_VERTICAL.water.offset, 12);
      expect(getPlayerStep({ ...WATER, verticalInput: "down" }, vy, false).vertical.offset, "スニーク").toBeCloseTo(none - MEASURED_WATER_VERTICAL_INPUT, 12);
      expect(getPlayerStep({ ...WATER, verticalInput: "up" }, vy, false).vertical.offset, "ジャンプ").toBeCloseTo(none + MEASURED_WATER_VERTICAL_INPUT, 12);
    }
  });

  it("水中以外（空中・溶岩）では足さない", () => {
    for (const base of [
      { inWater: false, slowFalling: false },
      { inWater: false, slowFalling: false, surrounding: "lava" as const },
      { inWater: true, slowFalling: false, surrounding: "lava" as const },
    ]) {
      for (const input of ["up", "down"] as const) {
        expect(getPlayerStep({ ...base, verticalInput: input }, 0, false), `${JSON.stringify(base)}・${input}`).toEqual(getPlayerStep(base, 0, false));
      }
    }
  });
});

describe("solver とスニーク", () => {
  it("反重力の壁（重力 +x、抵抗・重力を媒質に換算）：Shift の沈みを打ち消して、縦の目標は 0.8·vy のまま", () => {
    const owner = motionOwner("wall");
    const req = emptyRequests();
    req.gravityDirections.push({ owner, order: 0, priority: "active", since: 1, dir: { x: 1, y: 0, z: 0 } });
    req.gravity.push({ owner, order: 0, priority: "active", since: 1, spec: { value: 0.08, gliding: "cancel" } });
    req.drag.push({ owner, order: 0, priority: "active", spec: { value: { x: 0.98, y: 0.91, z: 0.91 }, worldAxis: true, gliding: "cancel" } });
    const vy = -0.1;
    const res = solveMotion(snapshot({ x: 0, y: 64, z: 0 }, { x: 0, y: vy, z: 0 }, { ...WATER, verticalInput: "down" }), req);
    // 縦は重力の横の軸：水中では抗力 0.8、重力なし
    expect(res.nextVelocity.y, "縦の目標").toBeCloseTo(0.8 * vy, 9);
    const engineY = getPlayerStep({ ...WATER, verticalInput: "down" }, vy, false).vertical;
    expect(res.impulse.y, "スニークの沈みを打ち消すインパルスになっていない").toBeCloseTo(0.8 * vy - (engineY.drag * vy + engineY.offset), 9);
  });

  it("何も指定していないとき（バニラのまま）は打ち消さない", () => {
    const res = solveMotion(snapshot({ x: 0, y: 64, z: 0 }, { x: 0, y: -0.1, z: 0 }, { ...WATER, verticalInput: "down" }), emptyRequests());
    expect(res.intervened, "バニラのままなのに介入した").toBe(false);
  });
});
