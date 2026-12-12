// 反重力フックの投げた装置（カウントダウン）と、円の外の TP の条件の性質。
// 仕様：note/ideas/3-promising/anti-gravity-straight-throw.md
import type { Vector3 } from "@minecraft/server";
import { describe, expect, it } from "vitest";
import { antiGravityHookshotConfig } from "../../src/modules/hookshot/hooks/anti-gravity/config";
import {
  getDeviceChargeProgress,
  getDeviceStage,
  isFieldAxisOutside,
} from "../../src/modules/hookshot/hooks/anti-gravity/math";
import { add, fmt, scale, seededRandom } from "../helpers";

const SIX_AXES: Vector3[] = [
  { x: 1, y: 0, z: 0 },
  { x: -1, y: 0, z: 0 },
  { x: 0, y: 1, z: 0 },
  { x: 0, y: -1, z: 0 },
  { x: 0, y: 0, z: 1 },
  { x: 0, y: 0, z: -1 },
];

/** 装置を投げてから展開するまでの tick 数（当たった tick を landedAt で与える。当たったら先は landedAt のまま） */
function ticksUntilDeploy(landedAt: number | undefined, config: { flightTicks: number; chargeTicks: number }): number {
  for (let t = 0; t < 1000; t++) {
    const landed = landedAt !== undefined && t >= landedAt ? landedAt : undefined;
    if (getDeviceStage(t, landed, config) === "deploy") return t;
  }
  return Infinity;
}

describe("投げた装置のカウントダウン", () => {
  const config = antiGravityHookshotConfig.device;

  it("段階は 飛翔猶予 → 効果音付き猶予 → 展開 の順で、戻らない", () => {
    const order = { flight: 0, charge: 1, deploy: 2 };
    for (const landedAt of [undefined, 0, 1, 3, config.flightTicks - 1, config.flightTicks + 2]) {
      let last = 0;
      for (let t = 0; t <= config.flightTicks + config.chargeTicks + 5; t++) {
        const landed = landedAt !== undefined && t >= landedAt ? landedAt : undefined;
        const stage = order[getDeviceStage(t, landed, config)];
        expect(stage >= last, `当たった tick ${landedAt}: ${t} tick 目に段階が戻った`).toBe(true);
        last = stage;
      }
      expect(last, `当たった tick ${landedAt}: 展開まで進まない`).toBe(2);
    }
  });

  it("当たらなければ、飛翔猶予と効果音付き猶予を合わせた時間で展開する", () => {
    expect(ticksUntilDeploy(undefined, config), "当たらないときの展開までの時間がずれている").toBe(
      config.flightTicks + config.chargeTicks,
    );
  });

  it("飛翔猶予のうちに当たると、残りを飛ばして、当たってから効果音付き猶予の長さで展開する", () => {
    for (let landedAt = 0; landedAt < config.flightTicks; landedAt++) {
      expect(ticksUntilDeploy(landedAt, config), `${landedAt} tick 目に当たったとき`).toBe(landedAt + config.chargeTicks);
    }
  });

  it("効果音付き猶予に入ってから当たっても、展開は遅れない（全体の時間を超えない）", () => {
    const total = config.flightTicks + config.chargeTicks;
    for (let landedAt = config.flightTicks; landedAt < total; landedAt++) {
      expect(ticksUntilDeploy(landedAt, config), `${landedAt} tick 目に当たったとき展開が遅れた`).toBe(total);
    }
  });

  it("チャージ音の進み具合は 0〜1 に収まり、効果音付き猶予の間は増えていく", () => {
    let last = -1;
    for (let t = config.flightTicks; t < config.flightTicks + config.chargeTicks; t++) {
      const p = getDeviceChargeProgress(t, undefined, config);
      expect(p >= 0 && p <= 1, `${t} tick 目の進み具合 ${p} が 0〜1 の外`).toBe(true);
      expect(p > last, `${t} tick 目に進み具合が増えていない`).toBe(true);
      last = p;
    }
  });
});

describe("円の外の TP の条件（前の重力場の範囲に、新しい重力場の軸が入っていない）", () => {
  const { rv, r } = seededRandom(7);

  it("軸が平行でなければ、どれだけ離れていても入っている（TP しない）", () => {
    for (let i = 0; i < 300; i++) {
      for (const a of SIX_AXES) {
        for (const b of SIX_AXES) {
          if (Math.abs(a.x * b.x + a.y * b.y + a.z * b.z) > 0.5) continue;
          const prev = { center: rv(-200, 200), gravityDir: a, radius: r(3, 50) };
          const next = { center: rv(-200, 200), gravityDir: b };
          expect(isFieldAxisOutside(prev, next), `前 ${fmt(a)}・新 ${fmt(b)} で、平行でないのに外と判定した`).toBe(false);
        }
      }
    }
  });

  it("平行な軸は、軸どうしの距離が前の半径より大きいときだけ外（向きが逆でも同じ）", () => {
    for (let i = 0; i < 300; i++) {
      for (const a of SIX_AXES) {
        const radius = r(3, 50);
        const prevCenter = rv(-100, 100);
        // 軸に垂直な向きへ distance だけずらし、軸の向きへも好きなだけずらす
        const side = SIX_AXES.find((s) => Math.abs(s.x * a.x + s.y * a.y + s.z * a.z) < 0.5)!;
        const distance = r(0, 100);
        const nextCenter = add(add(prevCenter, scale(side, distance)), scale(a, r(-300, 300)));
        for (const b of [a, scale(a, -1)]) {
          const outside = isFieldAxisOutside(
            { center: prevCenter, gravityDir: a, radius },
            { center: nextCenter, gravityDir: b },
          );
          expect(outside, `半径 ${radius.toFixed(2)}・軸どうしの距離 ${distance.toFixed(2)}・前 ${fmt(a)}・新 ${fmt(b)}`).toBe(
            distance > radius,
          );
        }
      }
    }
  });
});
