// motionfit の集計：見込みと実際のずれから、どこがずれているか（offset・インパルスの効き・抗力）を読み取れること。
// 仕様：src/modules/physics-debug/motionfit-stats.ts、note/docs/hold-control/commands.md の motionfit
import type { Vector3 } from "@minecraft/server";
import { describe, expect, it } from "vitest";
import { FitStats, fitKey } from "../../src/modules/physics-debug/motionfit-stats";
import { seededRandom } from "../helpers";

/** 本当のエンジン：v' = drag·v + offset + eff·I。見込み：v' = 0.8·v − 0.005 + I（水中のモデル） */
function run(truth: { drag: number; offset: number; eff: number }) {
  const { r } = seededRandom(3);
  const stats = new FitStats();
  for (let i = 0; i < 400; i++) {
    const vy = r(-0.3, 0.3);
    const iy = r(-0.1, 0.1);
    const expected: Vector3 = { x: 0, y: 0.8 * vy - 0.005 + iy, z: 0 };
    const actual: Vector3 = { x: 0, y: truth.drag * vy + truth.offset + truth.eff * iy, z: 0 };
    stats.add({ expected, actual, impulse: { x: 0, y: iy, z: 0 }, velocity: { x: 0, y: vy, z: 0 }, key: "water I" });
  }
  const [g] = stats.summarize();
  return g;
}

describe("motionfit の集計", () => {
  it("モデルどおりなら、ずれも傾きも 0", () => {
    const g = run({ drag: 0.8, offset: -0.005, eff: 1 });
    expect(Math.abs(g.mean.y), "平均のずれ").toBeLessThan(1e-12);
    expect(Math.abs(g.slopeI ?? 1), "インパルスの傾き").toBeLessThan(1e-9);
    expect(Math.abs(g.slopeV ?? 1), "速度の傾き").toBeLessThan(1e-9);
  });

  it("offset がずれると、平均のずれに出て、傾きは 0", () => {
    const g = run({ drag: 0.8, offset: -0.003, eff: 1 });
    expect(g.mean.y, "平均のずれが offset の差（+0.002）にならない").toBeCloseTo(0.002, 9);
    expect(Math.abs(g.slopeI ?? 1), "offset のずれがインパルスの傾きに出た").toBeLessThan(1e-9);
  });

  it("インパルスの効きがずれると、インパルスに対する傾き（効き − 1）に出る", () => {
    const g = run({ drag: 0.8, offset: -0.005, eff: 0.8 });
    expect(g.slopeI, "傾きが −0.2 にならない").toBeCloseTo(-0.2, 6);
  });

  it("抗力がずれると、速度に対する傾き（抗力の差）に出る", () => {
    const g = run({ drag: 0.64, offset: -0.005, eff: 1 });
    expect(g.slopeV, "傾きが −0.16 にならない").toBeCloseTo(-0.16, 6);
  });

  it("抗力と効きが同時にずれても、2 つの傾きを分けて求める", () => {
    const g = run({ drag: 0.7, offset: -0.005, eff: 0.9 });
    expect(g.collinear, "I と v は独立なのに区別できないとした").toBe(false);
    expect(g.slopeI, "効きの傾きが −0.1 にならない").toBeCloseTo(-0.1, 6);
    expect(g.slopeV, "抗力の傾きが −0.1 にならない").toBeCloseTo(-0.1, 6);
  });

  it("solver のように I が v で決まると、傾きを出さず区別できないとする", () => {
    const { r } = seededRandom(5);
    const stats = new FitStats();
    for (let i = 0; i < 300; i++) {
      const vy = r(-0.05, 0.01);
      const iy = 0.16 * vy - 0.012; // 介入した tick の I は v でほぼ決まる
      const expected: Vector3 = { x: 0, y: 0.8 * vy - 0.005, z: 0 };
      const actual: Vector3 = { x: 0, y: expected.y + 0.003 - 0.5 * vy, z: 0 };
      stats.add({ expected, actual, impulse: { x: 0, y: iy, z: 0 }, velocity: { x: 0, y: vy, z: 0 }, key: "water lev1s I" });
    }
    const [g] = stats.summarize();
    expect(g.collinear, "I と v が 1 次の関係なのに傾きを出した（見かけの傾きになる）").toBe(true);
    expect(g.slopeI, "区別できないのに効きの傾きを出した").toBeNull();
    expect(g.slopeV, "区別できないのに抗力の傾きを出した").toBeNull();
  });

  it("状態の名前に、状況・効果と付けた主・水中の入力・介入が入る", () => {
    expect(
      fitKey("water", { inWater: true, slowFalling: false, levitation: 2, effectSource: { levitation: "system" }, verticalInput: "down" }, true),
    ).toBe("water lev2s sneak I");
    expect(fitKey("air", { inWater: false, slowFalling: true }, false)).toBe("air slowe -");
  });
});
