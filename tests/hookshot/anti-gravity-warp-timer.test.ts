// 反重力フックの、時間で決めるワープ（タイマー）・重力場の加速の上限・軌跡のグラデーション・軸と円を描く範囲・TP の面の十字の性質。
// 仕様：note/docs/specs/anti-gravity-hookshot-spec-latest.md（§3 高速ワープ・§2 装置の色）
import { describe, expect, it } from "vitest";
import {
  capFieldNormalSpeed,
  getTrailGradientColor,
  getWarpWarnBeat,
  getLookaheadAlong,
  getRotatingCrossOffsets,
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

// 予告の音は、しきい値を超えてからの時間で、等間隔に決まった回数だけ鳴らし、その次の拍でワープする（2026-12-13 に人が決めた）。
describe("ワープの予告の音（等間隔の拍）", () => {
  const { r } = seededRandom(32);

  it("しきい値を超えていなければ鳴らさない。超えてからワープまでに、ちょうど beats 回、1 番目から順に鳴る", () => {
    for (let i = 0; i < 500; i++) {
      const beats = Math.floor(r(1, 6));
      const hold = Math.floor(r(beats + 1, 80));
      expect(getWarpWarnBeat(0, hold, beats), "しきい値を超えていないのに鳴らした").toBeNull();
      const rang: number[] = [];
      for (let t = 1; t < hold; t++) {
        const k = getWarpWarnBeat(t, hold, beats);
        if (k !== null) rang.push(k);
      }
      expect(rang, `holdTicks ${hold}・${beats} 回で、鳴った拍が 1〜${beats} の順でない`).toEqual(Array.from({ length: beats }, (_, j) => j + 1));
      for (let t = hold; t <= hold + 10; t++) {
        expect(getWarpWarnBeat(t, hold, beats), `ワープの tick（${t}）以降に鳴った`).toBeNull();
      }
    }
  });

  it("拍は等間隔で、最後の拍からワープまでも同じ間隔（4 拍目でワープ）", () => {
    for (let i = 0; i < 300; i++) {
      const beats = Math.floor(r(1, 6));
      const hold = (beats + 1) * Math.floor(r(1, 20));
      const at: number[] = [];
      for (let t = 1; t < hold; t++) if (getWarpWarnBeat(t, hold, beats) !== null) at.push(t);
      at.push(hold);
      const gap = hold / (beats + 1);
      at.forEach((t, j) => expect(t, `${j + 1} 拍目が ${t} tick（間隔 ${gap} で並んでいない）`).toBe(gap * (j + 1)));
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

// 軸の直線・流れる円を描く範囲を、軸に沿った速さに応じて進む向きへずらす（進む先を早く見られるように。2026-12-13）。
// 仕様：note/docs/specs/anti-gravity-hookshot-spec-latest.md の「空間エフェクト」、math.ts の getLookaheadAlong
describe("軸の直線・流れる円を描く範囲の中心", () => {
  const { r } = seededRandom(35);

  it("止まっていればプレイヤーの位置。動いていれば進む向きへずれ、速いほど大きくずれる", () => {
    for (let i = 0; i < 1000; i++) {
      const p = r(-500, 500);
      const half = r(10, 200);
      const ticks = r(1, 40);
      const ratio = r(0.1, 0.95);
      expect(getLookaheadAlong(p, 0, ticks, half, ratio), "止まっているのにずれた").toBe(p);
      const v1 = r(-4, 4);
      const v2 = v1 + Math.sign(v1 || 1) * r(0, 2);
      const s1 = getLookaheadAlong(p, v1, ticks, half, ratio) - p;
      const s2 = getLookaheadAlong(p, v2, ticks, half, ratio) - p;
      expect(Math.sign(s1) === Math.sign(v1) || s1 === 0, `速さ ${v1.toFixed(3)} で、進む向きと逆へずれた`).toBe(true);
      expect(Math.abs(s2) >= Math.abs(s1) - 1e-12, "速いのに、ずれが小さくなった").toBe(true);
    }
  });

  it("プレイヤーは描く範囲の中に残り（ずれは範囲の半分の上限の割合まで）、上限までは速さ × tick 数だけずれる", () => {
    for (let i = 0; i < 1000; i++) {
      const p = r(-500, 500);
      const half = r(10, 200);
      const ticks = r(1, 40);
      const ratio = r(0.1, 0.95);
      const v = r(-10, 10);
      const shift = getLookaheadAlong(p, v, ticks, half, ratio) - p;
      expect(Math.abs(shift) <= half * ratio + 1e-9, `ずれ ${shift.toFixed(2)} が上限 ${(half * ratio).toFixed(2)} を超えた`).toBe(true);
      expect(Math.abs(shift) < half, "プレイヤーが描く範囲の外に出た").toBe(true);
      if (Math.abs(v * ticks) <= half * ratio) {
        expect(shift, "上限より小さいのに、速さ × tick 数だけずれていない").toBeCloseTo(v * ticks, 9);
      }
    }
  });
});

// アンカーの面（TP の面）の、回転する十字の棒。同心円は遠くから遠近感がつかめなかったのでやめた（2026-12-13 に人が挙げた）。
// 仕様：note/docs/specs/anti-gravity-hookshot-spec-latest.md の「空間エフェクト」、math.ts の getRotatingCrossOffsets
describe("TP の面の、回転する十字の棒", () => {
  const { r } = seededRandom(36);

  it("点は中心を通る直交した 2 本の棒の上にあり、半径の円の中に収まり、両端は円の上にある", () => {
    for (let i = 0; i < 300; i++) {
      const angle = r(-10, 10);
      const radius = r(1, 50);
      const n = Math.floor(r(1, 20));
      const pts = getRotatingCrossOffsets(angle, radius, n);
      expect(pts.length, "点の数が 1 + 4 × 片側の点の数でない").toBe(1 + 4 * n);
      const dirs = [angle, angle + Math.PI / 2].map((a) => [Math.cos(a), Math.sin(a)]);
      let ends = 0;
      for (const [x, y] of pts) {
        const d = Math.hypot(x, y);
        expect(d <= radius + 1e-9, `点が半径 ${radius.toFixed(2)} の外（${d.toFixed(2)}）`).toBe(true);
        // どちらかの棒の上（棒の向きと垂直な成分が 0）
        const off = Math.min(...dirs.map(([c, s]) => Math.abs(-s * x + c * y)));
        expect(off, "点が 2 本の棒のどちらの上にもない").toBeLessThan(1e-9);
        if (Math.abs(d - radius) < 1e-9) ends++;
      }
      expect(ends, "棒の両端（4 つ）が円の上にない").toBe(4);
    }
  });

  it("角度を変えると、形はそのままで回る（中心からの距離の並びが変わらない）", () => {
    for (let i = 0; i < 200; i++) {
      const radius = r(1, 50);
      const n = Math.floor(r(1, 20));
      const a = r(-10, 10);
      const b = a + r(0.01, 3);
      const da = getRotatingCrossOffsets(a, radius, n).map(([x, y]) => Math.hypot(x, y)).sort((p, q) => p - q);
      const db = getRotatingCrossOffsets(b, radius, n).map(([x, y]) => Math.hypot(x, y)).sort((p, q) => p - q);
      da.forEach((d, k) => expect(db[k], "回すと点の中心からの距離が変わった").toBeCloseTo(d, 9));
      const [, first] = getRotatingCrossOffsets(b, radius, n);
      expect(Math.atan2(first[1], first[0]), "角度のとおりに回っていない").toBeCloseTo(Math.atan2(Math.sin(b), Math.cos(b)), 9);
    }
  });
});
