// 反重力フックの、時間で決めるワープ（タイマー）・重力場の加速の上限・軌跡のグラデーションの性質。
// 仕様：note/docs/specs/anti-gravity-hookshot-spec-latest.md（§3 高速ワープ・§2 装置の色）
import { describe, expect, it } from "vitest";
import {
  capFieldNormalSpeed,
  getTrailGradientColor,
  getWarpWarnProgress,
  stepWarpTimer,
} from "../../src/modules/hookshot/hooks/anti-gravity/math";
import { seededRandom } from "../helpers";

describe("ワープのタイマー（しきい値以上の速さが続いた tick 数）", () => {
  const { r } = seededRandom(31);

  it("しきい値以上なら 1 ずつ増え、下回ったらすぐ 0 に戻る", () => {
    for (let i = 0; i < 500; i++) {
      const timer = Math.floor(r(0, 100));
      const ratio = r(0, 2);
      const next = stepWarpTimer(timer, ratio);
      expect(next, `タイマー ${timer}・速さの割合 ${ratio.toFixed(3)} で、次のタイマーが違う`).toBe(ratio >= 1 ? timer + 1 : 0);
    }
  });

  it("しきい値以上が続けば、holdTicks 回目でちょうど届く（途中で下回れば数え直す）", () => {
    for (let i = 0; i < 200; i++) {
      const hold = Math.floor(r(1, 60));
      let timer = 0;
      let reached = -1;
      for (let t = 1; t <= hold * 3; t++) {
        timer = stepWarpTimer(timer, r(1, 2));
        if (timer >= hold) {
          reached = t;
          break;
        }
      }
      expect(reached, `holdTicks ${hold} に届く tick が違う`).toBe(hold);
    }
  });
});

describe("ワープの予告の音の進み具合", () => {
  const { r } = seededRandom(32);

  it("0〜1 に収まり、warnRatio 未満でタイマーが 0 なら鳴らさない", () => {
    for (let i = 0; i < 1000; i++) {
      const warnRatio = r(0.1, 0.95);
      const hold = Math.floor(r(1, 60));
      const ratio = r(0, 2);
      const timer = r(0, 1) < 0.5 ? 0 : Math.floor(r(1, 100));
      const p = getWarpWarnProgress(ratio, timer, hold, warnRatio);
      if (timer === 0 && ratio < warnRatio) {
        expect(p, "予告の前なのに鳴らしている").toBeNull();
        continue;
      }
      expect(p !== null && p >= 0 && p <= 1, `進み具合 ${p} が 0〜1 の外`).toBe(true);
    }
  });

  it("速さが上がるほど・タイマーが進むほど高くなり、タイマーが動いていれば速さだけの予告より高い", () => {
    for (let i = 0; i < 300; i++) {
      const warnRatio = r(0.1, 0.95);
      const hold = Math.floor(r(2, 60));
      let last = -1;
      for (let k = 0; k <= 20; k++) {
        const ratio = warnRatio + ((1 - warnRatio) * k) / 20 - 1e-9;
        const p = getWarpWarnProgress(Math.max(warnRatio, ratio), 0, hold, warnRatio)!;
        expect(p >= last - 1e-9, "速さが上がったのに予告が下がった").toBe(true);
        last = p;
      }
      for (let t = 1; t <= hold + 5; t++) {
        const p = getWarpWarnProgress(1, t, hold, warnRatio)!;
        expect(p >= last - 1e-9, `タイマー ${t} で予告が下がった`).toBe(true);
        last = p;
      }
      expect(last, "タイマーが holdTicks に届いても、予告が一番高くならない").toBeCloseTo(1, 9);
    }
  });
});

describe("重力場の加速の上限", () => {
  const { r } = seededRandom(33);

  it("上限を超えて加速させない。上限以下ならそのまま", () => {
    for (let i = 0; i < 2000; i++) {
      const cap = r(0.5, 4);
      const dragN = r(0.8, 1);
      const normalSpeed = r(-2, 5);
      const predicted = r(-2, 6);
      const out = capFieldNormalSpeed(predicted, normalSpeed, dragN, cap);
      expect(out <= predicted + 1e-12, "上限で、予測より速くしている").toBe(true);
      if (predicted <= cap) {
        expect(out, "上限以下なのに変えている").toBe(predicted);
      } else {
        expect(out >= cap - 1e-12, "上限より下まで減速させている").toBe(true);
        expect(out <= Math.max(cap, normalSpeed * dragN) + 1e-12, "上限を超えて加速させている").toBe(true);
      }
    }
  });

  it("すでに上限を超えている分は減速させず、空気抵抗の分だけ減る", () => {
    for (let i = 0; i < 1000; i++) {
      const cap = r(0.5, 3);
      const dragN = r(0.8, 1);
      const normalSpeed = r(cap / dragN + 0.01, 8);
      const predicted = normalSpeed * dragN + r(0, 0.2);
      const out = capFieldNormalSpeed(predicted, normalSpeed, dragN, cap);
      expect(out, `今の速さ ${normalSpeed.toFixed(3)}・上限 ${cap.toFixed(3)} で、空気抵抗の分と違う`).toBeCloseTo(normalSpeed * dragN, 9);
    }
  });
});

describe("制限がある装置の軌跡のグラデーション", () => {
  const { r } = seededRandom(34);
  const color = () => ({ r: r(0, 1), g: r(0, 1), b: r(0, 1), a: r(0, 1) });

  it("描いた直後は先頭の色、steps 以上たてばいつもの色、その間は両端の間を一方向に動く", () => {
    for (let i = 0; i < 300; i++) {
      const from = color();
      const to = color();
      const steps = Math.floor(r(1, 8));
      expect(getTrailGradientColor(from, to, 0, steps), "描いた直後が先頭の色でない").toEqual(from);
      expect(getTrailGradientColor(from, to, steps + Math.floor(r(0, 5)), steps), "steps 以上たっても、いつもの色でない").toEqual(to);
      let lastDistance = Infinity;
      for (let age = 0; age <= steps; age++) {
        const c = getTrailGradientColor(from, to, age, steps);
        for (const key of ["r", "g", "b", "a"] as const) {
          const lo = Math.min(from[key], to[key]) - 1e-12;
          const hi = Math.max(from[key], to[key]) + 1e-12;
          expect(c[key] >= lo && c[key] <= hi, `${age} tick 目の ${key} が両端の外`).toBe(true);
        }
        const distance = Math.hypot(c.r - to.r, c.g - to.g, c.b - to.b, c.a - to.a);
        expect(distance <= lastDistance + 1e-12, `${age} tick 目で、いつもの色から遠ざかった`).toBe(true);
        lastDistance = distance;
      }
    }
  });
});
