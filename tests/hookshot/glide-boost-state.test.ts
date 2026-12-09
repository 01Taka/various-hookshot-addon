// 滑空 W 加速の入り切り（10 tick のヒステリシス）。
// 元：src/dev/verify-motion-system.ts の 4-9
import { describe, expect, it } from "vitest";
import { createGlideBoostState, stepGlideBoostState } from "../../src/modules/hookshot/system/glide-boost-state";

const HYSTERESIS_TICKS = 10;

describe("stepGlideBoostState", () => {
  it("W を押し続けて 10 tick 目で有効になる", () => {
    const st = createGlideBoostState();
    for (let i = 1; i < HYSTERESIS_TICKS; i++) {
      expect(stepGlideBoostState(st, true, true), `${i} tick 目でもう有効になった`).toBe(false);
    }
    expect(stepGlideBoostState(st, true, true), "10 tick 目で有効になるはず").toBe(true);
  });

  it("有効のあと W を離して 10 tick 目で無効になる", () => {
    const st = createGlideBoostState();
    for (let i = 0; i < HYSTERESIS_TICKS; i++) stepGlideBoostState(st, true, true);
    for (let i = 1; i < HYSTERESIS_TICKS; i++) {
      expect(stepGlideBoostState(st, false, true), `離して ${i} tick 目でもう無効になった`).toBe(true);
    }
    expect(stepGlideBoostState(st, false, true), "離して 10 tick 目で無効になるはず").toBe(false);
  });

  it("滑空していなければすぐに無効に戻る", () => {
    const st = createGlideBoostState();
    for (let i = 0; i < HYSTERESIS_TICKS; i++) stepGlideBoostState(st, true, true);
    expect(st.active).toBe(true);
    expect(stepGlideBoostState(st, true, false), "滑空をやめたらすぐ無効になるはず").toBe(false);
  });
});
