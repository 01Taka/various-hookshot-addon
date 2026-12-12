// クモの巣・粉雪（速度が毎 tick 0 に戻る媒質）での、加速度と重力の効き。
// 背景：反重力の自前の移動（addAcceleration）が、抗力 0 を掛けられて 0 になり、まったく動けなくなった（2026-12-13 に人が挙げた）。
// 守ること（仕様：src/core/physics/motion/resolve.ts の ResolvedDrag.forceScale・stuckForceScale、solver.ts の 2.）：
//   - 空気のバニラの抗力・重力を "relative" で渡し、加速度 a を足すと、その媒質のバニラにインパルス a を加えたのと同じ速度になる
//     （v' = 倍率 ×（a + 重力）。動ける）
//   - "immovable" は、クモの巣・粉雪でも止めたまま
//   - ほかの媒質では、加速度の効きは抗力のまま（これまでと同じ）
//   - 反重力の先読み（predictBodyNormalSpeed）は、どの媒質でも solver の次の速度と一致する
import type { Vector3 } from "@minecraft/server";
import { describe, expect, it } from "vitest";
import { resolveDrag, stuckForceScale } from "../../src/core/physics/motion/resolve";
import { solveMotion } from "../../src/core/physics/motion/solver";
import { emptyRequests, motionOwner, type CollectedRequests, type DragSpec } from "../../src/core/physics/motion/types";
import { getMotionSituation } from "../../src/core/physics/motion/resolve";
import { getPlayerStep, predictPlayerFreeVelocity, type PlayerMedium } from "../../src/core/physics/player-physics";
import { antiGravityHookshotConfig } from "../../src/modules/hookshot/hooks/anti-gravity/config";
import {
  bodyPhysicsInMedium,
  getBodyPhysics,
  predictBodyNormalSpeed,
} from "../../src/modules/hookshot/hooks/anti-gravity/math";
import { MEDIA, diff, dot, fmt, seededRandom, snapshot } from "../helpers";

const STUCK: [string, PlayerMedium][] = MEDIA.filter(([, m]) => m.surrounding === "cobweb" || m.surrounding === "powder_snow");
const NOT_STUCK: [string, PlayerMedium][] = MEDIA.filter(([, m]) => !STUCK.some(([, s]) => s === m));
const AIR_VANILLA_DRAG: DragSpec = { value: { x: 0.91, y: 0.98, z: 0.91 }, worldAxis: true };
const DIRS: Vector3[] = [
  { x: 0, y: -1, z: 0 },
  { x: 0, y: 1, z: 0 },
  { x: 1, y: 0, z: 0 },
  { x: -1, y: 0, z: 0 },
  { x: 0, y: 0, z: 1 },
  { x: 0, y: 0, z: -1 },
];
const POS: Vector3 = { x: 0, y: 100, z: 0 };

function airVanillaRequests(accel: Vector3): CollectedRequests {
  const owner = motionOwner("stuck-test");
  const req = emptyRequests();
  req.gravity.push({ owner, order: 0, priority: "active", since: 1, spec: { value: 0.08 } });
  req.drag.push({ owner, order: 0, priority: "active", spec: AIR_VANILLA_DRAG });
  req.acceleration.push({ owner, value: accel });
  return req;
}

describe("クモの巣・粉雪：空気のバニラ値＋加速度は、媒質のバニラにインパルスを加えたのと同じ", () => {
  it.each(STUCK)("%s", (name, medium) => {
    const { rv } = seededRandom(31);
    const step = getPlayerStep(medium, 0, false);
    for (let i = 0; i < 100; i++) {
      const v = rv(-0.5, 0.5);
      const a = rv(-0.1, 0.1);
      const res = solveMotion(snapshot(POS, v, medium), airVanillaRequests(a));
      const free = predictPlayerFreeVelocity(v, medium, false);
      const expected = {
        x: free.x + step.horizontal.efficiency * a.x,
        y: free.y + step.vertical.efficiency * a.y,
        z: free.z + step.horizontal.efficiency * a.z,
      };
      expect(
        diff(res.nextVelocity, expected),
        `${name}：v=${fmt(v)} a=${fmt(a)} で次の速度 ${fmt(res.nextVelocity)}（期待 ${fmt(expected)}）。加速度・重力に抗力 0 が掛かって動けなくなっていないか`,
      ).toBeLessThan(1e-12);
      expect(
        dot(res.nextVelocity, a) - dot(free, a),
        `${name}：加速度 ${fmt(a)} の向きに動かない（まったく動けなくなる不具合）`,
      ).toBeGreaterThan(0);
    }
  });
});

describe('クモの巣・粉雪："immovable" は止めたまま', () => {
  it.each(STUCK)("%s", (name, medium) => {
    const owner = motionOwner("stop");
    const req = emptyRequests();
    req.drag.push({ owner, order: 0, priority: "active", spec: { value: "immovable" } });
    const resolved = resolveDrag(req.drag, getMotionSituation(medium, false), medium, false, 0);
    expect(resolved.forceScale, `${name}：immovable なのに加速度が効く`).toEqual({ x: 0, y: 0, z: 0 });
  });
});

describe("ほかの媒質では、加速度の効きは抗力のまま", () => {
  it.each(NOT_STUCK)("%s", (name, medium) => {
    expect(stuckForceScale(medium), `${name}：0 に戻る媒質として扱われた`).toBeNull();
    const { rv } = seededRandom(5);
    for (const dir of DIRS) {
      for (let i = 0; i < 20; i++) {
        const owner = motionOwner("other");
        const req = emptyRequests();
        req.drag.push({ owner, order: 0, priority: "active", spec: { value: rv(0, 1), worldAxis: true } });
        const resolved = resolveDrag(req.drag, getMotionSituation(medium, false), medium, false, 0, dir);
        expect(diff(resolved.forceScale, resolved.drag), `${name}：効き ${fmt(resolved.forceScale)} が抗力 ${fmt(resolved.drag)} と違う`).toBe(0);
      }
      const none = resolveDrag([], getMotionSituation(medium, false), medium, false, 0, dir);
      expect(diff(none.forceScale, none.drag), `${name}：要求なしで効きが抗力と違う`).toBe(0);
    }
  });
});

describe("反重力の先読み（predictBodyNormalSpeed）は、solver の次の速度と一致する", () => {
  const body = antiGravityHookshotConfig.body;
  it.each(MEDIA.filter(([n]) => n !== "ice"))("%s", (name, medium) => {
    const { rv } = seededRandom(17);
    const situation = getMotionSituation(medium, false);
    for (const n of DIRS) {
      for (let i = 0; i < 20; i++) {
        const v = rv(-0.5, 0.5);
        const move = rv(-0.1, 0.1);
        const physics = getBodyPhysics(n, 1, body);
        const inMedium = bodyPhysicsInMedium(physics, medium, situation, body);
        const src = inMedium.fixed ? inMedium : physics;
        const method = inMedium.fixed ? "override" : "relative";
        const owner = motionOwner("ag");
        const req = emptyRequests();
        req.gravityDirections.push({ owner, order: 0, priority: "active", dir: n, since: 1 });
        req.gravity.push({ owner, order: 0, priority: "active", since: 1, spec: { value: Math.hypot(src.gravity.x, src.gravity.y, src.gravity.z), method } });
        req.drag.push({ owner, order: 0, priority: "active", spec: { value: src.drag, method, worldAxis: true } });
        req.acceleration.push({ owner, value: move });
        const res = solveMotion(snapshot(POS, v, medium), req);
        const got = predictBodyNormalSpeed(dot(v, n), move, n, inMedium, medium);
        expect(
          Math.abs(got - dot(res.nextVelocity, n)),
          `${name}・重力 ${fmt(n)}：先読み ${got} が solver ${dot(res.nextVelocity, n)} と違う（ブレーキ・速さの上限がずれる）`,
        ).toBeLessThan(1e-12);
      }
    }
  });
});
