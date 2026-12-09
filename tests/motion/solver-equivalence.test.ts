// MotionSystem（solveMotion）が、移行前の計算と同じインパルスを出すことを確かめる。
// 仕様：note/docs/hold-control/motion-system.md / note/docs/hold-control/motion-migration-plan.md
// 元：src/dev/verify-motion-system.ts の 1・2
import type { Vector3 } from "@minecraft/server";
import { describe, expect, it } from "vitest";
import { WATER_CONSECUTIVE_GAIN } from "../../src/core/physics/correction.constants";
import type { PlayerMedium } from "../../src/core/physics/player-physics";
import { calculateHoldImpulse } from "../../src/lib/addon-utils/physics-legacy/hold";
import { named, proportional } from "../../src/core/physics/motion/approach";
import { solveMotion } from "../../src/core/physics/motion/solver";
import { calculateAxisModelImpulse, getPlayerAxisModels } from "../../src/core/physics/player-axis-model";
import { emptyRequests, motionOwner } from "../../src/core/physics/motion/types";
import { calculatePreciseNormalTarget } from "../../src/modules/hookshot/hooks/anti-gravity/hover-target";
import { add, diff, dot, fmt, MEDIA, scale, seededRandom, snapshot } from "../helpers";

const TOLERANCE = 1e-9;
/** 前の tick に縦へ加えていた（続けて加えたときの損失の補正が入る状態） */
const PREV_IMPULSE: Vector3 = { x: 0, y: 0.1, z: 0 };

/**
 * 旧コードにない MotionSystem の補正：水中で前の tick にも縦へ加えていたら、強くなる分（WATER_CONSECUTIVE_GAIN）を引く。
 * 前の tick に縦だけ加えていたとするので、縦にだけ入れる
 */
function withWaterGain(expected: Vector3, medium: PlayerMedium, onGround: boolean): Vector3 {
  if (!medium.inWater || onGround || Math.abs(expected.y) <= 1e-9) return expected;
  return { ...expected, y: Math.sign(expected.y) * Math.max(0, Math.abs(expected.y) - WATER_CONSECUTIVE_GAIN) };
}

describe("solveMotion と旧計算の一致", () => {
  it.each(MEDIA)("点保持（%s）：proportional の目標は calculateHoldImpulse と同じインパルスになる", (name, medium) => {
    const { rv } = seededRandom();
    const owner = motionOwner("hold");
    for (const onGround of [false, true]) {
      for (let i = 0; i < 200; i++) {
        const position = rv(-5, 5);
        const target = rv(-5, 5);
        const velocity = rv(-1.5, 1.5);
        const expected = withWaterGain(calculateHoldImpulse({ position, velocity, target, medium, onGround }), medium, onGround);
        const requests = emptyRequests();
        requests.targets.push({ owner, order: 0, request: { axes: "xyz", approach: proportional(target) }, ticks: 0, state: {} });
        const got = solveMotion(snapshot(position, velocity, medium, onGround, PREV_IMPULSE), requests).impulse;
        expect(
          diff(expected, got),
          `点保持のインパルスが旧計算とずれた（${name} ground=${onGround}）: expected ${fmt(expected)} got ${fmt(got)}`,
        ).toBeLessThan(TOLERANCE);
      }
    }
  });

  it.each(MEDIA)("precise ホバー（%s）：床の向きの目標＋体の重力・抗力・移動は runtime の precise と同じインパルスになる", (name, medium) => {
    const { r, rv } = seededRandom();
    const owner = motionOwner("hover");
    const HOVER = { maxAccel: 0.12, probeExtra: 1.5 };
    const dirs: Vector3[] = [
      { x: 0, y: -1, z: 0 },
      { x: 0, y: 1, z: 0 },
      { x: 1, y: 0, z: 0 },
      { x: 0, y: 0, z: -1 },
    ];
    for (const onGround of [false, true]) {
      for (let i = 0; i < 200; i++) {
        const n = dirs[i % dirs.length];
        const strength = i % 7 === 0 ? 1 : r(0.2, 1);
        // 体の重力・抗力（getBodyPhysics の結果に相当する任意の値）
        const gravity = add(scale({ x: 0, y: -1, z: 0 }, 0.08 * (1 - strength)), scale(n, 0.08 * strength));
        const drag = { x: r(0.85, 0.99), y: r(0.85, 0.99), z: r(0.85, 0.99) };
        const moveAccel = rv(-0.05, 0.05);
        const velocity = rv(-1, 1);
        const position = rv(-3, 3);
        const distance = i % 5 === 0 ? Infinity : r(0, 5);
        const hoverHeight = r(0.5, 3);

        // 旧 runtime.ts の precise
        const step = (v: Vector3, a: Vector3) => ({ x: (v.x + a.x) * drag.x, y: (v.y + a.y) * drag.y, z: (v.z + a.z) * drag.z });
        const dragN = Math.abs(n.x) * drag.x + Math.abs(n.y) * drag.y + Math.abs(n.z) * drag.z;
        const normalTarget = (v: Vector3) =>
          calculatePreciseNormalTarget({
            normalSpeed: dot(v, n),
            distance,
            hoverHeight,
            strength,
            gravityN: dot(gravity, n),
            dragN,
            maxAccel: HOVER.maxAccel,
            probeExtra: HOVER.probeExtra,
          });
        const base = step(velocity, add(gravity, moveAccel));
        const preciseTarget = add(base, scale(n, normalTarget(velocity) - dot(base, n)));
        const expected = withWaterGain(
          calculateAxisModelImpulse(getPlayerAxisModels(medium, velocity.y, onGround), velocity, preciseTarget),
          medium,
          onGround,
        );

        // MotionSystem：体の重力（向き）・抗力（一定）・移動（加速度）・床の向きの目標
        const requests = emptyRequests();
        const gLen = Math.hypot(gravity.x, gravity.y, gravity.z);
        if (gLen > 0) {
          requests.gravityDirections.push({ owner, order: 0, priority: "active", dir: scale(gravity, 1 / gLen), since: 0 });
        }
        requests.gravity.push({ owner, order: 0, priority: "active", spec: { value: gLen, method: "override" }, since: 0 });
        requests.drag.push({ owner, order: 1, priority: "active", spec: { value: drag, method: "override", worldAxis: true } });
        requests.acceleration.push({ owner, value: moveAccel });
        requests.targets.push({
          owner,
          order: 2,
          request: { axes: { dir: n }, approach: named("preciseHover", (ctx) => scale(n, normalTarget(ctx.velocity))) },
          ticks: 0,
          state: {},
        });
        const got = solveMotion(snapshot(position, velocity, medium, onGround, PREV_IMPULSE), requests).impulse;
        expect(
          diff(expected, got),
          `precise ホバーのインパルスが旧計算とずれた（${name} ground=${onGround} n=${fmt(n)}）: expected ${fmt(expected)} got ${fmt(got)}`,
        ).toBeLessThan(TOLERANCE);
      }
    }
  });
});
