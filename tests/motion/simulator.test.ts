// MotionCore をエンジンのシミュレーター（EngineSimulator）で何 tick も動かし、止まる・ずれない・制約を守ることを確かめる。
// 仕様：note/docs/hold-control/motion-system.md / note/docs/hold-control/physics.md
// 元：src/dev/verify-motion-system.ts の 3・4-5・4-6・4-9
import type { Vector3 } from "@minecraft/server";
import { describe, expect, it } from "vitest";
import { predictElytraStep } from "../../src/core/physics/glide-physics";
import type { PlayerMedium } from "../../src/core/physics/player-physics";
import { named, proportional } from "../../src/core/physics/motion/approach";
import { MotionCore } from "../../src/core/physics/motion/core";
import { EngineSimulator } from "../../src/core/physics/motion/engine-simulator";
import { motionOwner } from "../../src/core/physics/motion/types";
import { HOOKSHOT_AIR_DRAG_SPEC } from "../../src/modules/hookshot/constants";
import { GLIDE_BOOST_IMPULSE } from "../../src/modules/hookshot/system/glide-boost-state";
import { calculatePreciseNormalTarget } from "../../src/modules/hookshot/hooks/anti-gravity/hover-target";
import { diff, dot, fmt, len, scale, ZERO } from "../helpers";

/** sim を ticks 回進める。毎 tick のあとに onTick を呼ぶ */
function run<P>(sim: EngineSimulator, core: MotionCore<P>, player: P, ticks: number, onTick: (t: number) => void) {
  for (let t = 0; t < ticks; t++) {
    core.beginTick();
    const res = core.tickPlayer("p", player, sim.read(), () => sim.medium);
    sim.step(res.intervened ? res.impulse : ZERO);
    onTick(t);
  }
}

describe("点保持：(0, 10, 0) に留める（200 tick、後半 100 tick の最大のずれを見る）", () => {
  // 「古い読み取りでクライアントが進めない（staleModel: skip）」場合は 0.26 ほどずれる既知の限界なので、ここでは確かめない
  it.each<[string, { stale?: (t: number) => boolean; staleModel?: "skip" | "show"; medium?: PlayerMedium }, number]>([
    ["空中", {}, 1e-6],
    ["空中・4 tick に 1 回古い読み取り（クライアントは進める）", { stale: (t) => t % 4 === 2, staleModel: "show" }, 1e-6],
    ["水中", { medium: { inWater: true, slowFalling: false } }, 1e-2],
  ])("%s", (_name, sc, tolerance) => {
    const sim = new EngineSimulator({ position: { x: 1, y: 8, z: -1 }, velocity: { x: 0.3, y: 0.2, z: 0 }, ...sc });
    const core = new MotionCore<null>();
    const target = { x: 0, y: 10, z: 0 };
    core.register(motionOwner("hold"), { order: 0, contribute: (_p, _s, out) => out.target({ axes: "xyz", approach: proportional(target) }) });
    let maxLate = 0;
    run(sim, core, null, 200, (t) => {
      if (t >= 100) maxLate = Math.max(maxLate, diff(sim.position, target));
    });
    expect(maxLate, `点保持が目標に留まらない（最後の位置 ${fmt(sim.position)}）`).toBeLessThan(tolerance);
  });
});

it("precise ホバー：重力が下・床 y=0・高さ 2 で、高さ 2 に留まる", () => {
  const n = { x: 0, y: -1, z: 0 };
  const sim = new EngineSimulator({ position: { x: 0, y: 5, z: 0 }, velocity: { x: 0.2, y: 0, z: 0 }, floorY: 0 });
  const core = new MotionCore<null>();
  const gravity = { x: 0, y: -0.08, z: 0 };
  core.register(motionOwner("hover"), {
    order: 0,
    contribute: (_p, s, out) => {
      out.gravityDirection(n, "active");
      out.gravity({ value: 0.08, method: "override" }, "active");
      out.drag({ value: { x: 0.91, y: 0.98, z: 0.91 }, method: "override", worldAxis: true }, "active");
      out.target({
        axes: { dir: n },
        approach: named("preciseHover", (ctx) =>
          scale(
            n,
            calculatePreciseNormalTarget({
              normalSpeed: dot(ctx.velocity, n),
              distance: s.position.y,
              hoverHeight: 2,
              strength: 1,
              gravityN: dot(gravity, n),
              dragN: 0.98,
              maxAccel: 0.12,
              probeExtra: 1.5,
            }),
          ),
        ),
      });
    },
  });
  let maxLate = 0;
  run(sim, core, null, 200, (t) => {
    if (t >= 100) maxLate = Math.max(maxLate, Math.abs(sim.position.y - 2));
  });
  expect(maxLate, `ホバーの高さが 2 からずれる（最後の y ${sim.position.y.toFixed(5)}）`).toBeLessThan(1e-6);
});

describe("滑空中のフック", () => {
  it("フックの抗力（HOOKSHOT_AIR_DRAG_SPEC）を要求しても、空力を残したまま指定の抗力になる", () => {
    const medium: PlayerMedium = { inWater: false, slowFalling: false, gliding: { pitch: 30, yaw: 45 } };
    const sim = new EngineSimulator({ position: { x: 0, y: 100, z: 0 }, velocity: { x: 0, y: 0, z: 1.0 }, medium });
    const core = new MotionCore<{ id: string }>();
    core.register(motionOwner("hook-glide"), { order: 0, contribute: (_p, _s, out) => out.drag(HOOKSHOT_AIR_DRAG_SPEC, "ambient") });
    const glideVal = HOOKSHOT_AIR_DRAG_SPEC.situation?.gliding?.value;
    const expectedDrag = typeof glideVal === "number" ? { dragXZ: glideVal, dragY: glideVal } : {};
    let expectedVel: Vector3 = { x: 0, y: 0, z: 1.0 };
    let maxDiff = 0;
    run(sim, core, { id: "p1" }, 40, () => {
      expectedVel = predictElytraStep(expectedVel, 30, 45, expectedDrag);
      maxDiff = Math.max(maxDiff, diff(sim.velocity, expectedVel));
    });
    expect(maxDiff, "滑空の空力（predictElytraStep）とずれた").toBeLessThan(1e-9);
  });

  it("球の制約（sphereInside）は滑空中もワイヤーの長さを超えさせない", () => {
    const anchor = { x: 0, y: 50, z: 0 };
    const radius = 10;
    const medium: PlayerMedium = { inWater: false, slowFalling: false, gliding: { pitch: 15, yaw: 0 } };
    const sim = new EngineSimulator({ position: { x: 0, y: 50, z: 10 }, velocity: { x: 0, y: -0.2, z: 1.2 }, medium });
    const core = new MotionCore<{ id: string }>();
    core.register(motionOwner("sphere-glide"), {
      order: 0,
      contribute(_p, _s, out) {
        out.drag(HOOKSHOT_AIR_DRAG_SPEC, "ambient");
        out.constraint({ shape: { kind: "sphereInside", center: anchor, radius } });
      },
    });
    let maxOver = 0;
    run(sim, core, { id: "p1" }, 40, () => {
      maxOver = Math.max(maxOver, len({ x: sim.position.x - anchor.x, y: sim.position.y - anchor.y, z: sim.position.z - anchor.z }) - radius);
    });
    expect(maxOver, "アンカーからの距離が半径を超えた").toBeLessThan(1e-5);
  });

  it("滑空 W 加速（GLIDE_BOOST_IMPULSE）を続けると、速度が終端速度に落ち着く", () => {
    const medium: PlayerMedium = { inWater: false, slowFalling: false, gliding: { pitch: 0, yaw: 0 } };
    const sim = new EngineSimulator({ position: { x: 0, y: 500, z: 0 }, velocity: ZERO, medium });
    const core = new MotionCore<{ id: string }>();
    core.register(motionOwner("glide-boost-test"), {
      order: 0,
      contribute(_p, _s, out) {
        out.drag(HOOKSHOT_AIR_DRAG_SPEC, "ambient");
        out.addVelocity({ x: 0, y: 0, z: GLIDE_BOOST_IMPULSE });
      },
    });
    let prevZ = 0;
    run(sim, core, { id: "p1" }, 400, () => undefined);
    // 最後の 1 tick の変化を見るため、もう 1 tick 進める
    prevZ = sim.velocity.z;
    run(sim, core, { id: "p1" }, 1, () => undefined);
    const vz = sim.velocity.z;
    expect(Math.abs(vz - prevZ), `400 tick 後も加速し続けている（vz=${vz.toFixed(4)}）`).toBeLessThan(1e-3);
    // 調整値を変えると終端速度も変わるので、範囲だけを見る（意図して変えたときはこの範囲を見直す）
    expect(vz, "終端速度が想定の範囲（3.5〜4.5）を外れた").toBeGreaterThan(3.5);
    expect(vz).toBeLessThan(4.5);
  });
});

describe("接地中の剛体ワイヤー（球の制約）", () => {
  // 元：src/dev/verify-motion-system.ts の 4-10
  it.each([
    ["張ったまま", 0],
    ["たるみ 0.1", 0.1],
    ["たるみ 0.02", 0.02],
  ])("上のアンカーから張っても、地面に立つプレイヤーを持ち上げない（%s）", (_name, slack) => {
    // 重力の予測で外へ出る分を直して持ち上げない（地面が受け止める下向きの分は制約で直さない）
    const anchor = { x: 0, y: 10, z: 0 };
    const start = { x: 6, y: 0, z: 0 };
    const radius = len(diff3(start, anchor)) + slack;
    const medium: PlayerMedium = { inWater: false, slowFalling: false };
    const sim = new EngineSimulator({ position: start, velocity: ZERO, medium, floorY: 0 });
    const core = new MotionCore<{ id: string }>();
    core.register(motionOwner("rigid-ground"), {
      order: 0,
      contribute(_p, _s, out) {
        out.constraint({ shape: { kind: "sphereInside", center: anchor, radius }, strength: 0.18, velocityGain: 0.7 });
      },
    });
    let lift = 0;
    let airTicks = 0;
    run(sim, core, { id: "p1" }, 60, () => {
      lift = Math.max(lift, sim.position.y);
      if (!sim.onGround) airTicks++;
    });
    expect(lift, "球の制約が接地中のプレイヤーを持ち上げた").toBeLessThanOrEqual(1e-6);
    expect(airTicks, "球の制約で地面から離れた tick がある").toBe(0);
  });
});

function diff3(a: Vector3, b: Vector3): Vector3 {
  return { x: a.x - b.x, y: a.y - b.y, z: a.z - b.z };
}
