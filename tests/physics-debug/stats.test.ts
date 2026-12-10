// 計測コマンドの集計（純粋関数）。作った値から、もとのパラメータを取り戻せることを確かめる。
// 仕様：note/docs/hold-control/physics.md / note/docs/physics/bedrock-player-physics-lessons.md
import type { Vector3 } from "@minecraft/server";
import { describe, expect, it } from "vitest";
import { fitFall } from "../../src/modules/physics-debug/gravity-stats";
import { computeHoldReport, type HoldSample, SETTLE_MARGIN_TICKS } from "../../src/modules/physics-debug/hold-stats";
import { axisStats } from "../../src/modules/physics-debug/jitter-stats";
import { estimateResidual } from "../../src/modules/physics-debug/zerog-analysis";
import { seededRandom } from "../helpers";

/** v' = drag·v − g で落ちる速度のペア */
function fallPairs(drag: number, gravity: number, v0: number, count: number): [number, number][] {
  const pairs: [number, number][] = [];
  let v = v0;
  for (let i = 0; i < count; i++) {
    const next = drag * v - gravity;
    pairs.push([v, next]);
    v = next;
  }
  return pairs;
}

describe("fitFall（自由落下の v' = a·v + b の当てはめ）", () => {
  it("きれいなデータから抗力と重力を取り戻す", () => {
    const fit = fitFall(fallPairs(0.98, 0.08, 0.5, 40))!;
    expect(fit.drag).toBeCloseTo(0.98, 9);
    expect(fit.gravityBedrock).toBeCloseTo(0.08, 9);
    expect(fit.terminalVelocity!).toBeCloseTo(-0.08 / 0.02, 6);
    expect(fit.outliers).toBe(0);
  });

  it("物理に乗らない tick が少し混ざっても、外れ値として除いて同じ値になる", () => {
    const pairs = fallPairs(0.98, 0.08, 0.5, 40);
    pairs[10] = [pairs[10][0], pairs[10][1] + 0.5];
    pairs[25] = [pairs[25][0], pairs[25][1] - 0.4];
    const fit = fitFall(pairs)!;
    expect(fit.outliers, "外れ値を 2 つ除くはず").toBe(2);
    expect(fit.drag).toBeCloseTo(0.98, 6);
    expect(fit.gravityBedrock).toBeCloseTo(0.08, 6);
  });

  it("速度がほとんど変わらない（終端速度付近）ときは抗力を 1 に固定する", () => {
    const fit = fitFall(fallPairs(0.98, 0.08, -4, 20))!;
    expect(fit.dragFixed).toBe(true);
    expect(fit.drag).toBe(1);
  });

  it("ペアがなければ null", () => {
    expect(fitFall([])).toBeNull();
  });
});

describe("axisStats", () => {
  it("平均・標準偏差・振れ幅", () => {
    const s = axisStats([1, 3, 1, 3]);
    expect(s.mean).toBe(2);
    expect(s.std).toBe(1);
    expect(s.peakToPeak).toBe(2);
  });

  it("周期 T の振動から周期 T を推定する", () => {
    for (const period of [4, 10, 20]) {
      const values = Array.from({ length: period * 10 }, (_, t) => Math.sin((2 * Math.PI * (t + 0.5)) / period));
      // 2n / 反転回数 で推定する。10 周期の反転は 19 回（最初の半周期は反転にならない）なので、少し長めに出る
      const estimated = axisStats(values).periodTicks!;
      expect(estimated, `周期 ${period}`).toBeGreaterThanOrEqual(period);
      expect(estimated, `周期 ${period}`).toBeLessThan(period * 1.1);
    }
  });

  it("ごく小さい揺れは振動として数えない", () => {
    const s = axisStats(Array.from({ length: 50 }, (_, t) => (t % 2 ? 1e-6 : -1e-6)));
    expect(s.signFlips).toBe(0);
    expect(s.periodTicks).toBeNull();
  });

  it("空なら全部 0", () => {
    expect(axisStats([])).toEqual({ mean: 0, std: 0, peakToPeak: 0, signFlips: 0, periodTicks: null });
  });
});

describe("estimateResidual（無重力の計測の 1 tick の残り）", () => {
  it("x' = d·x + ε を n tick 進めた値から ε を取り戻す", () => {
    const { r } = seededRandom();
    for (let i = 0; i < 100; i++) {
      const drag = r(0.5, 0.99);
      const eps = r(-0.01, 0.01);
      const a = r(-1, 1);
      const n = 1 + Math.floor(r(1, 20));
      let b = a;
      for (let k = 0; k < n; k++) b = drag * b + eps;
      expect(estimateResidual(a, b, n, drag), `drag=${drag.toFixed(3)} n=${n}`).toBeCloseTo(eps, 9);
    }
  });

  it("抗力 1 なら、増えた分を tick 数で割ったもの", () => {
    expect(estimateResidual(0.2, 0.5, 3, 1)).toBeCloseTo(0.1, 12);
  });
});

describe("computeHoldReport（点保持の計測）", () => {
  const target: Vector3 = { x: 0, y: 10, z: 0 };
  const sample = (tick: number, y: number, vy: number): HoldSample => ({
    tick,
    location: { x: 0, y, z: 0 },
    velocity: { x: 0, y: vy, z: 0 },
    impulse: { x: 0, y: 0.08, z: 0 },
    isOnGround: false,
    isInWater: false,
  });

  it("目標に近づいて止まる記録：届いた tick と、その後のずれを求める", () => {
    const samples: HoldSample[] = [];
    let y = 8;
    for (let t = 0; t < 100; t++) {
      const prev = y;
      y = y + (10.01 - y) * 0.3; // 目標の 0.01 上へ近づく
      samples.push(sample(t, y, y - prev));
    }
    const report = computeHoldReport(samples, target);
    expect(report.settleTick).not.toBeNull();
    expect(report.statsFromTick).toBe(report.settleTick! + SETTLE_MARGIN_TICKS);
    expect(report.error.y.mean, "止まった位置は目標の 0.01 上（誤差は負）").toBeCloseTo(-0.01, 4);
    expect(report.mismatchTicks, "速度と移動が一致している記録").toBe(0);
    expect(report.impulseYMean).toBeCloseTo(0.08, 12);
  });

  it("目標に届かない記録：後半だけで統計を取る", () => {
    const samples = Array.from({ length: 40 }, (_, t) => sample(t, 5, 0));
    const report = computeHoldReport(samples, target);
    expect(report.settleTick).toBeNull();
    expect(report.statsFromTick).toBe(20);
    expect(report.sampleCount).toBe(20);
  });
});
