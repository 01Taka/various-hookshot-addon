// solveMotion の個々の仕様（重力の向き・抗力・システム効果・滑空）と computeLagLevel。
// 仕様：note/docs/hold-control/motion-system.md / note/docs/physics/elytra-gliding-physics.md / note/docs/physics/status-effect-vertical-physics.md
// 元：src/dev/verify-motion-system.ts の 4-1〜4-4・4-7・4-8
import type { Vector3 } from "@minecraft/server";
import { describe, expect, it } from "vitest";
import { predictElytraStep } from "../../src/core/physics/glide-physics";
import type { PlayerMedium } from "../../src/core/physics/player-physics";
import { computeLagLevel } from "../../src/core/physics/motion/core";
import { EngineSimulator } from "../../src/core/physics/motion/engine-simulator";
import { solveMotion } from "../../src/core/physics/motion/solver";
import { emptyRequests, motionOwner, type MotionSnapshot } from "../../src/core/physics/motion/types";
import { diff, fmt, snapshot } from "../helpers";

const TOLERANCE = 1e-9;

const baseSnap: MotionSnapshot = snapshot({ x: 0, y: 10, z: 0 }, { x: 0.5, y: 0, z: 0 }, { inWater: false, slowFalling: false });

describe("solveMotion の仕様", () => {
  it("gravityDirection を横に向けると、既定（worldAxis: false）の重力と抗力も横向きに追従する", () => {
    const req = emptyRequests();
    req.gravityDirections.push({ owner: motionOwner("ag"), order: 0, priority: "active", dir: { x: 1, y: 0, z: 0 }, since: 1 });
    req.drag.push({ owner: motionOwner("ag"), order: 0, priority: "active", spec: { value: { y: 0.98, xz: 0.91 } } });
    const res = solveMotion(baseSnap, req);
    const msg = `重力・抗力が重力の向きに追従していない: gravity=${fmt(res.gravity)} drag=${fmt(res.drag)}`;
    expect(res.gravity.x, msg).toBeCloseTo(0.08, 9);
    expect(res.gravity.y, msg).toBeCloseTo(0, 9);
    expect(res.drag.x, `重力の向きの軸には縦の抗力 0.98 が付くはず。${msg}`).toBeCloseTo(0.98, 9);
    expect(res.drag.y, `重力と直交する軸には横の抗力 0.91 が付くはず。${msg}`).toBeCloseTo(0.91, 9);
  });

  it("systemEffects は既定で ignore：systemLevitation を打ち消して通常の空中自由落下にする", () => {
    const snap: MotionSnapshot = {
      ...baseSnap,
      velocity: { x: 0, y: 0, z: 0 },
      medium: { inWater: false, slowFalling: false, systemLevitation: 1 },
    };
    const req = emptyRequests();
    req.constraints.push({
      owner: motionOwner("rod"),
      request: { shape: { kind: "sphereInside", center: { x: 0, y: 20, z: 0 }, radius: 15 } },
    });
    const res = solveMotion(snap, req);
    expect(res.intervened, "制約があるので介入するはず").toBe(true);
    expect(res.nextVelocity.y, "システム浮遊を打ち消した次の縦速度は通常の自由落下 -0.0784 のはず").toBeCloseTo(-0.0784, 9);
    expect(res.impulse.y, "浮遊（0.784*v + 0.0098）を打ち消す負の縦インパルスが出るはず").toBeLessThan(-0.08);
  });

  it('抗力 "immovable" は速度を 0 にし、重力 method "scale" は通常重力を倍率で変える', () => {
    const req = emptyRequests();
    req.gravity.push({ owner: motionOwner("scale"), order: 0, priority: "active", spec: { value: 0.5, method: "scale" }, since: 1 });
    req.drag.push({ owner: motionOwner("stop"), order: 0, priority: "active", spec: { value: "immovable" } });
    const res = solveMotion(baseSnap, req);
    expect(res.drag.x, "immovable の抗力は 0").toBeCloseTo(0, 9);
    expect(res.drag.y, "immovable の抗力は 0").toBeCloseTo(0, 9);
    expect(res.gravity.y, "0.08 × 0.5 = 0.04 の下向き重力").toBeCloseTo(-0.04, 9);
  });

  describe("滑空中", () => {
    const v0: Vector3 = { x: 0.2, y: -0.1, z: 0.9 };
    const vUp: Vector3 = { x: 0.2, y: 0.3, z: 0.9 };
    const glide = (pitch: number, yaw: number, extra: Partial<PlayerMedium> = {}): PlayerMedium => ({
      inWater: false,
      slowFalling: false,
      gliding: { pitch, yaw },
      ...extra,
    });

    it("重力 scale（apply）は空力を残したまま重力だけ変える", () => {
      const req = emptyRequests();
      req.gravity.push({ owner: motionOwner("lowG"), order: 0, priority: "active", spec: { value: 0.5, method: "scale" }, since: 1 });
      const res = solveMotion(snapshot({ x: 0, y: 100, z: 0 }, v0, glide(15, 30)), req);
      const expected = predictElytraStep(v0, 15, 30, { gravity: 0.04 });
      expect(diff(res.nextVelocity, expected), `expected ${fmt(expected)} got ${fmt(res.nextVelocity)}`).toBeLessThan(TOLERANCE);
    });

    it("gliding: cancel ＋ 抗力 1 ＋ 重力 0 なら速度が変わらない", () => {
      const req = emptyRequests();
      req.drag.push({ owner: motionOwner("c"), order: 0, priority: "active", spec: { value: 1, method: "override", gliding: "cancel" } });
      req.gravity.push({
        owner: motionOwner("c"),
        order: 0,
        priority: "active",
        spec: { value: "zero", method: "override", gliding: "cancel" },
        since: 1,
      });
      const res = solveMotion(snapshot({ x: 0, y: 100, z: 0 }, v0, glide(15, 30)), req);
      expect(diff(res.nextVelocity, v0), `速度が変わった: ${fmt(res.nextVelocity)}`).toBeLessThan(TOLERANCE);
    });

    it.each<[string, PlayerMedium, Parameters<typeof predictElytraStep>]>([
      ["slow_falling（上昇中でも重力 0.01）", glide(-30, 0, { slowFalling: true }), [vUp, -30, 0, { gravity: 0.01 }]],
      ["levitation Lv2", glide(0, 45, { levitation: 2 }), [vUp, 0, 45, { levitationLevel: 2 }]],
      ["levitation Lv1 ＋ slow_falling（両方を合わせる）", glide(60, 0, { slowFalling: true, levitation: 1 }), [vUp, 60, 0, { gravity: 0.01, levitationLevel: 1 }]],
    ])("ステータス効果 %s は predictElytraStep と一致する", (_name, medium, args) => {
      const res = solveMotion(snapshot({ x: 0, y: 100, z: 0 }, vUp, medium), emptyRequests());
      const expected = predictElytraStep(...args);
      expect(diff(res.nextVelocity, expected), `expected ${fmt(expected)} got ${fmt(res.nextVelocity)}`).toBeLessThan(TOLERANCE);
    });

    it("systemLevitation は既定で無視され、通常の滑空に戻すインパルスが出る", () => {
      const medium = glide(0, 0, { systemLevitation: 1 });
      const sim = new EngineSimulator({ position: { x: 0, y: 100, z: 0 }, velocity: vUp, medium });
      const res = solveMotion(snapshot({ x: 0, y: 100, z: 0 }, vUp, medium), emptyRequests());
      sim.step(res.impulse);
      const expected = predictElytraStep(vUp, 0, 0);
      expect(diff(sim.velocity, expected), `expected ${fmt(expected)} got ${fmt(sim.velocity)}`).toBeLessThan(TOLERANCE);
    });
  });
});

describe("computeLagLevel（直近 60 tick の古い読み取りから段階 0〜4）", () => {
  const history = (trues: number[]) => {
    const arr = new Array<boolean>(60).fill(false);
    for (const i of trues) arr[i] = true;
    return arr;
  };
  it.each<[string, number, number[]]>([
    ["古い読み取りなし", 0, []],
    ["まばらに 2 回", 1, [0, 10]],
    ["まばらに 3 回", 2, [0, 10, 20]],
    ["直近に 1 回", 2, [55]],
    ["全体に 9 回", 3, [0, 5, 10, 15, 20, 25, 30, 35, 40]],
    ["直近に 3 回", 3, [51, 54, 58]],
    ["直近に 5 回", 4, [50, 52, 54, 56, 58]],
  ])("%s → 段階 %i", (_name, expected, trues) => {
    expect(computeLagLevel(history(trues))).toBe(expected);
  });
});
