/**
 * MotionSystem の検証（ゲームの外で実行する。ビルドには含まれない）。
 *
 *   npx tsx src/dev/verify-motion-system.ts
 *
 * 1. 点保持：proportional の目標 = calculateHoldImpulse（同じインパルス）
 * 2. precise ホバー：床の向きの目標 + 体の重力・抗力・移動の加速度 = runtime.ts の precise と同じインパルス
 * 3. エンジンのシミュレーター：MotionCore で点保持・ホバーを動かし、止まるか・ずれるかを見る
 */
import { WATER_CONSECUTIVE_GAIN } from "../core/physics/correction.constants";
import type { Vector3 } from "@minecraft/server";
import { predictElytraStep } from "../core/physics/glide-physics";
import { calculateHoldImpulse } from "../lib/addon-utils/physics-legacy/hold";
import type { PlayerMedium } from "../core/physics/player-physics";
import { named, proportional } from "../core/physics/motion/approach";
import { computeLagLevel, MotionCore } from "../core/physics/motion/core";
import { EngineSimulator } from "../core/physics/motion/engine-simulator";
import { solveMotion } from "../core/physics/motion/solver";
import { calculateAxisModelImpulse, getPlayerAxisModels } from "../core/physics/player-axis-model";
import { emptyRequests, motionOwner, MotionSnapshot } from "../core/physics/motion/types";
import { HOOKSHOT_AIR_DRAG_SPEC } from "../modules/hookshot/constants";
import { createGlideBoostState, GLIDE_BOOST_IMPULSE, stepGlideBoostState } from "../modules/hookshot/system/glide-boost-state";
import { calculatePreciseNormalTarget } from "../modules/hookshot/hooks/anti-gravity/hover-target";

// ---- 小道具 ----
let seed = 12345;
function rand(): number {
  seed = (seed * 1103515245 + 12345) & 0x7fffffff;
  return seed / 0x7fffffff;
}
const r = (a: number, b: number) => a + (b - a) * rand();
const rv = (a: number, b: number): Vector3 => ({ x: r(a, b), y: r(a, b), z: r(a, b) });
const diff = (a: Vector3, b: Vector3) => Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y), Math.abs(a.z - b.z));
const dot = (a: Vector3, b: Vector3) => a.x * b.x + a.y * b.y + a.z * b.z;
const scale = (a: Vector3, k: number): Vector3 => ({ x: a.x * k, y: a.y * k, z: a.z * k });
const add = (a: Vector3, b: Vector3): Vector3 => ({ x: a.x + b.x, y: a.y + b.y, z: a.z + b.z });
const norm = (a: Vector3): Vector3 => scale(a, 1 / Math.hypot(a.x, a.y, a.z));
const fmt = (v: Vector3) => `(${v.x.toFixed(4)}, ${v.y.toFixed(4)}, ${v.z.toFixed(4)})`;

const MEDIA: [string, PlayerMedium][] = [
  ["air", { inWater: false, slowFalling: false }],
  ["water", { inWater: true, slowFalling: false }],
  ["slowFalling", { inWater: false, slowFalling: true }],
  ["levitation", { inWater: false, slowFalling: false, levitation: 2 }],
  ["lava", { inWater: false, slowFalling: false, surrounding: "lava" }],
  ["cobweb", { inWater: false, slowFalling: false, surrounding: "cobweb" }],
  ["powder_snow", { inWater: false, slowFalling: false, surrounding: "powder_snow" }],
  ["ladder", { inWater: false, slowFalling: false, surrounding: "ladder" }],
  ["ice", { inWater: false, slowFalling: false, floor: "ice" }],
];

let failures = 0;
function check(name: string, cases: number, worst: number, detail: string) {
  const ok = worst < 1e-9;
  if (!ok) failures++;
  console.log(`${ok ? "OK  " : "FAIL"} ${name}: ${cases} cases, max diff ${worst.toExponential(2)}${ok ? "" : `  ${detail}`}`);
}

function snapshot(position: Vector3, velocity: Vector3, medium: PlayerMedium, onGround: boolean, lastImpulse: Vector3): MotionSnapshot {
  return { position, velocity, predicted: false, staleRatio: 0, lagLevel: 0, medium, onGround, lastImpulse };
}

/**
 * 今のコードにない、MotionSystem の補正：水中で前の tick にも縦へ加えていたら、強くなる分（WATER_CONSECUTIVE_GAIN）を引く。
 * 下の比べでは前の tick に縦だけ加えていたとするので、縦にだけ入れる
 */
function withWaterGain(expected: Vector3, medium: PlayerMedium, onGround: boolean): Vector3 {
  if (!medium.inWater || onGround || Math.abs(expected.y) <= 1e-9) return expected;
  return { ...expected, y: Math.sign(expected.y) * Math.max(0, Math.abs(expected.y) - WATER_CONSECUTIVE_GAIN) };
}

// ---- 1. 点保持 ----
{
  const owner = motionOwner("hold");
  let worst = 0;
  let detail = "";
  let cases = 0;
  for (const [name, medium] of MEDIA) {
    for (const onGround of [false, true]) {
      for (let i = 0; i < 200; i++) {
        const position = rv(-5, 5);
        const target = rv(-5, 5);
        const velocity = rv(-1.5, 1.5);
        const expected = withWaterGain(calculateHoldImpulse({ position, velocity, target, medium, onGround }), medium, onGround);
        const requests = emptyRequests();
        requests.targets.push({ owner, order: 0, request: { axes: "xyz", approach: proportional(target) }, ticks: 0, state: {} });
        // 前の tick にも加えていた（続けて加えたときの損失の補正が入る）
        const got = solveMotion(snapshot(position, velocity, medium, onGround, { x: 0, y: 0.1, z: 0 }), requests).impulse;
        const d = diff(expected, got);
        cases++;
        if (d > worst) {
          worst = d;
          detail = `${name} ground=${onGround} expected ${fmt(expected)} got ${fmt(got)}`;
        }
      }
    }
  }
  check("hold = calculateHoldImpulse", cases, worst, detail);
}

// ---- 2. precise ホバー ----
{
  const owner = motionOwner("hover");
  const HOVER = { maxAccel: 0.12, probeExtra: 1.5 };
  let worst = 0;
  let detail = "";
  let cases = 0;
  const dirs: Vector3[] = [
    { x: 0, y: -1, z: 0 },
    { x: 0, y: 1, z: 0 },
    { x: 1, y: 0, z: 0 },
    { x: 0, y: 0, z: -1 },
  ];
  for (const [name, medium] of MEDIA) {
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

        // 今の runtime.ts の precise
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
        const t = normalTarget(velocity);
        const preciseTarget = add(base, scale(n, t - dot(base, n)));
        const expected = withWaterGain(
      calculateAxisModelImpulse(getPlayerAxisModels(medium, velocity.y, onGround), velocity, preciseTarget),
      medium,
      onGround,
    );

        // MotionSystem：体の重力（vector）・抗力（constant）・移動（加速度）・床の向きの目標
        const requests = emptyRequests();
        const gLen = Math.hypot(gravity.x, gravity.y, gravity.z);
        if (gLen > 0) {
          requests.gravityDirections.push({
            owner,
            order: 0,
            priority: "active",
            dir: { x: gravity.x / gLen, y: gravity.y / gLen, z: gravity.z / gLen },
            since: 0,
          });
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
        const got = solveMotion(snapshot(position, velocity, medium, onGround, { x: 0, y: 0.1, z: 0 }), requests).impulse;
        const d = diff(expected, got);
        cases++;
        if (d > worst) {
          worst = d;
          detail = `${name} ground=${onGround} n=${fmt(n)} expected ${fmt(expected)} got ${fmt(got)}`;
        }
      }
    }
  }
  check("hover = precise (convertPreciseTargetToImpulse)", cases, worst, detail);
}

// ---- 3. エンジンのシミュレーター ----
type Scenario = { name: string; stale?: (t: number) => boolean; staleModel?: "skip" | "show"; medium?: PlayerMedium };
const scenarios: Scenario[] = [
  { name: "air" },
  { name: "air, stale every 4th (client skips)", stale: (t) => t % 4 === 2, staleModel: "skip" },
  { name: "air, stale every 4th (client advances)", stale: (t) => t % 4 === 2, staleModel: "show" },
  { name: "water", medium: { inWater: true, slowFalling: false } },
];

for (const sc of scenarios) {
  // 点保持：(0, 10, 0) に留める
  const sim = new EngineSimulator({ position: { x: 1, y: 8, z: -1 }, velocity: { x: 0.3, y: 0.2, z: 0 }, medium: sc.medium, stale: sc.stale, staleModel: sc.staleModel });
  const core = new MotionCore<null>();
  const target = { x: 0, y: 10, z: 0 };
  core.register(motionOwner("hold"), {
    order: 0,
    contribute: (_p, _s, out) => out.target({ axes: "xyz", approach: proportional(target) }),
  });
  let maxLate = 0;
  for (let t = 0; t < 200; t++) {
    core.beginTick();
    const res = core.tickPlayer("p", null, sim.read(), () => sim.medium);
    sim.step(res.intervened ? res.impulse : { x: 0, y: 0, z: 0 });
    if (t >= 100) maxLate = Math.max(maxLate, diff(sim.position, target));
  }
  console.log(`SIM  hold ${sc.name}: final ${fmt(sim.position)}, max error after 100 ticks ${maxLate.toExponential(2)}`);
}

{
  // ホバー（重力が下・床 y=0・高さ 2）：precise と同じ目標を MotionSystem で
  const n = norm({ x: 0, y: -1, z: 0 });
  const sim = new EngineSimulator({ position: { x: 0, y: 5, z: 0 }, velocity: { x: 0.2, y: 0, z: 0 }, floorY: 0 });
  const core = new MotionCore<null>();
  const owner = motionOwner("hover");
  const drag = { x: 0.91, y: 0.98, z: 0.91 };
  const gravity = { x: 0, y: -0.08, z: 0 };
  core.register(owner, {
    order: 0,
    contribute: (_p, s, out) => {
      out.gravityDirection(n, "active");
      out.gravity({ value: 0.08, method: "override" }, "active");
      out.drag({ value: drag, method: "override", worldAxis: true }, "active");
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
  for (let t = 0; t < 200; t++) {
    core.beginTick();
    const res = core.tickPlayer("p", null, sim.read(), () => sim.medium);
    sim.step(res.intervened ? res.impulse : { x: 0, y: 0, z: 0 });
    if (t >= 100) maxLate = Math.max(maxLate, Math.abs(sim.position.y - 2));
  }
  console.log(`SIM  hover air: final y ${sim.position.y.toFixed(5)}, max |y−2| after 100 ticks ${maxLate.toExponential(2)}`);
}

{
  // 4. 新仕様の単体チェック（gravityDirection / worldAxis / systemEffects / effects / method）
  const baseSnap: MotionSnapshot = {
    position: { x: 0, y: 10, z: 0 },
    velocity: { x: 0.5, y: 0, z: 0 },
    predicted: false,
    staleRatio: 0,
    lagLevel: 0,
    medium: { inWater: false, slowFalling: false },
    onGround: false,
    lastImpulse: { x: 0, y: 0, z: 0 },
  };

  // 4-1. gravityDirection({ x: 1, y: 0, z: 0 }) のとき、既定（worldAxis: false）の重力・ドラッグが横向きに追従する
  {
    const req = emptyRequests();
    req.gravityDirections.push({
      owner: motionOwner("ag"),
      order: 0,
      priority: "active",
      dir: { x: 1, y: 0, z: 0 },
      since: 1,
    });
    req.drag.push({
      owner: motionOwner("ag"),
      order: 0,
      priority: "active",
      spec: { value: { y: 0.98, xz: 0.91 } },
    });
    const res = solveMotion(baseSnap, req);
    if (
      Math.abs(res.gravity.x - 0.08) > 1e-9 ||
      Math.abs(res.gravity.y) > 1e-9 ||
      Math.abs(res.drag.x - 0.98) > 1e-9 ||
      Math.abs(res.drag.y - 0.91) > 1e-9
    ) {
      failures++;
      console.log(`FAIL 4-1 gravityDirection follow: g=${JSON.stringify(res.gravity)} d=${JSON.stringify(res.drag)}`);
    } else {
      console.log("OK   4-1 gravityDirection follow (worldAxis=false)");
    }
  }

  // 4-2. systemEffects 既定 "ignore"：systemLevitation=1 が付いているとき自動で打ち消して通常重力になる
  {
    const snapSysLev: MotionSnapshot = {
      ...baseSnap,
      velocity: { x: 0, y: 0, z: 0 },
      medium: { inWater: false, slowFalling: false, systemLevitation: 1 },
    };
    const req = emptyRequests();
    req.constraints.push({
      owner: motionOwner("rod"),
      request: { shape: { kind: "sphereInside", center: { x: 0, y: 20, z: 0 }, radius: 15 } },
    });
    const res = solveMotion(snapSysLev, req);
    // システム浮遊(0.784*v + 0.0098)を打ち消して通常の空中自由落下(y = -0.0784)にするため、負の y インパルスが出る
    if (!res.intervened || Math.abs(res.nextVelocity.y - -0.0784) > 1e-9 || res.impulse.y >= -0.08) {
      failures++;
      console.log(`FAIL 4-2 systemEffects ignore: nextVy=${res.nextVelocity.y} iy=${res.impulse.y}`);
    } else {
      console.log("OK   4-2 systemEffects default ignore cancels systemLevitation");
    }
  }

  // 4-3. DragValue "immovable" と GravityMethod "scale"
  {
    const req = emptyRequests();
    req.gravity.push({
      owner: motionOwner("scale"),
      order: 0,
      priority: "active",
      spec: { value: 0.5, method: "scale" },
      since: 1,
    });
    req.drag.push({
      owner: motionOwner("stop"),
      order: 0,
      priority: "active",
      spec: { value: "immovable" },
    });
    const res = solveMotion(baseSnap, req);
    if (
      Math.abs(res.drag.x) > 1e-9 ||
      Math.abs(res.drag.y) > 1e-9 ||
      Math.abs(res.gravity.y - -0.04) > 1e-9
    ) {
      failures++;
      console.log(`FAIL 4-3 immovable/scale: g=${JSON.stringify(res.gravity)} d=${JSON.stringify(res.drag)}`);
    } else {
      console.log("OK   4-3 immovable drag & scale gravity");
    }
  }

  // 4-4. lagLevel の段階判定（0〜4）
  {
    const mk = (len: number, trues: number[]) => {
      const arr = new Array<boolean>(len).fill(false);
      for (const idx of trues) arr[idx] = true;
      return arr;
    };
    const checks: Array<[boolean[], number]> = [
      [mk(60, []), 0],
      [mk(60, [0, 10]), 1],
      [mk(60, [0, 10, 20]), 2],
      [mk(60, [55]), 2],
      [mk(60, [0, 5, 10, 15, 20, 25, 30, 35, 40]), 3],
      [mk(60, [51, 54, 58]), 3],
      [mk(60, [50, 52, 54, 56, 58]), 4],
    ];
    let bad = false;
    for (const [hist, expected] of checks) {
      const got = computeLagLevel(hist);
      if (got !== expected) {
        bad = true;
        failures++;
        console.log(`FAIL 4-4 lagLevel: expected=${expected}, got=${got}`);
      }
    }
    if (!bad) console.log("OK   4-4 lagLevel thresholds");
  }

  // 4-5. 滑空中にフックの抗力（HOOKSHOT_AIR_DRAG_SPEC）を要求したとき、空力を残したまま指定の抗力になる
  {
    const owner = motionOwner("hook-glide");
    const glideMedium: PlayerMedium = { inWater: false, slowFalling: false, gliding: { pitch: 30, yaw: 45 } };
    const simHook = new EngineSimulator({ position: { x: 0, y: 100, z: 0 }, velocity: { x: 0, y: 0, z: 1.0 }, medium: glideMedium });
    const core = new MotionCore<{ id: string }>();
    core.register(owner, {
      order: 0,
      contribute(_p, _snap, out) {
        out.drag(HOOKSHOT_AIR_DRAG_SPEC, "ambient");
      },
    });
    const glideVal = HOOKSHOT_AIR_DRAG_SPEC.situation?.gliding?.value;
    const expectedDrag = typeof glideVal === "number" ? { dragXZ: glideVal, dragY: glideVal } : {};
    const p = { id: "p1" };
    let expectedVel: Vector3 = { x: 0, y: 0, z: 1.0 };
    let maxDiff = 0;
    for (let t = 0; t < 40; t++) {
      core.beginTick();
      const r = simHook.read();
      const res = core.tickPlayer("p1", p, r, () => glideMedium);
      simHook.step(res.intervened ? res.impulse : { x: 0, y: 0, z: 0 });
      expectedVel = predictElytraStep(expectedVel, 30, 45, expectedDrag);
      maxDiff = Math.max(maxDiff, diff(simHook.velocity, expectedVel));
    }
    if (maxDiff > 1e-9) {
      failures++;
      console.log(`FAIL 4-5 gliding hook drag (aerodynamics preserved): maxDiff=${maxDiff.toExponential(2)}`);
    } else {
      console.log(`OK   4-5 gliding hook drag keeps aerodynamics (max diff ${maxDiff.toExponential(2)})`);
    }
  }

  // 4-6. 滑空中も球の制約が長さを保つ
  {
    const owner = motionOwner("sphere-glide");
    const anchor = { x: 0, y: 50, z: 0 };
    const maxRadius = 10;
    const glideMedium: PlayerMedium = { inWater: false, slowFalling: false, gliding: { pitch: 15, yaw: 0 } };
    const sim = new EngineSimulator({ position: { x: 0, y: 50, z: 10 }, velocity: { x: 0, y: -0.2, z: 1.2 }, medium: glideMedium });
    const core = new MotionCore<{ id: string }>();
    core.register(owner, {
      order: 0,
      contribute(_p, _snap, out) {
        out.drag(HOOKSHOT_AIR_DRAG_SPEC, "ambient");
        out.constraint({ shape: { kind: "sphereInside", center: anchor, radius: maxRadius } });
      },
    });
    const p = { id: "p1" };
    let maxOver = 0;
    for (let t = 0; t < 40; t++) {
      core.beginTick();
      const r = sim.read();
      const res = core.tickPlayer("p1", p, r, () => glideMedium);
      sim.step(res.intervened ? res.impulse : { x: 0, y: 0, z: 0 });
      const dist = Math.hypot(sim.position.x - anchor.x, sim.position.y - anchor.y, sim.position.z - anchor.z);
      maxOver = Math.max(maxOver, dist - maxRadius);
    }
    if (maxOver > 1e-5) {
      failures++;
      console.log(`FAIL 4-6 gliding sphere constraint: maxOver=${maxOver.toExponential(2)}`);
    } else {
      console.log(`OK   4-6 gliding sphere constraint keeps length (max over ${maxOver.toExponential(2)})`);
    }
  }

  // 4-7. 滑空中の重力スケール（apply）と空力打ち消し（cancel）
  {
    const glideMedium: PlayerMedium = { inWater: false, slowFalling: false, gliding: { pitch: 15, yaw: 30 } };
    const v0: Vector3 = { x: 0.2, y: -0.1, z: 0.9 };
    // apply: 0.5倍重力
    const reqApply = emptyRequests();
    reqApply.gravity.push({ owner: motionOwner("lowG"), order: 0, priority: "active", spec: { value: 0.5, method: "scale" }, since: 1 });
    const resApply = solveMotion(snapshot({ x: 0, y: 100, z: 0 }, v0, glideMedium, false, { x: 0, y: 0, z: 0 }), reqApply);
    const expApply = predictElytraStep(v0, 15, 30, { gravity: 0.04 });
    const diffApply = diff(resApply.nextVelocity, expApply);

    // cancel: 空力打ち消し + drag 1 + gravity 0
    const reqCancel = emptyRequests();
    reqCancel.drag.push({ owner: motionOwner("c"), order: 0, priority: "active", spec: { value: 1, method: "override", gliding: "cancel" } });
    reqCancel.gravity.push({ owner: motionOwner("c"), order: 0, priority: "active", spec: { value: "zero", method: "override", gliding: "cancel" }, since: 1 });
    const resCancel = solveMotion(snapshot({ x: 0, y: 100, z: 0 }, v0, glideMedium, false, { x: 0, y: 0, z: 0 }), reqCancel);
    const diffCancel = diff(resCancel.nextVelocity, v0);

    if (diffApply > 1e-9 || diffCancel > 1e-9) {
      failures++;
      console.log(`FAIL 4-7 gliding apply/cancel: diffApply=${diffApply.toExponential(2)}, diffCancel=${diffCancel.toExponential(2)}`);
    } else {
      console.log(`OK   4-7 gliding gravity scale (apply) & cancel`);
    }
  }

  // 4-8. 滑空中のステータス効果（slow_falling・levitation・同時付与・systemLevitation 無視）
  {
    const vUp: Vector3 = { x: 0.2, y: 0.3, z: 0.9 };
    // slow_falling 単体：vy > 0 でも gravity = 0.01
    const mSlow: PlayerMedium = { inWater: false, slowFalling: true, gliding: { pitch: -30, yaw: 0 } };
    const rSlow = solveMotion(snapshot({ x: 0, y: 100, z: 0 }, vUp, mSlow, false, { x: 0, y: 0, z: 0 }), emptyRequests());
    const dSlow = diff(rSlow.nextVelocity, predictElytraStep(vUp, -30, 0, { gravity: 0.01 }));

    // levitation Lv2 単体：0.8*vy + 0.01*2 + 0.08*(-1 + 0.75*cos^2 p)
    const mLev: PlayerMedium = { inWater: false, slowFalling: false, levitation: 2, gliding: { pitch: 0, yaw: 45 } };
    const rLev = solveMotion(snapshot({ x: 0, y: 100, z: 0 }, vUp, mLev, false, { x: 0, y: 0, z: 0 }), emptyRequests());
    const dLev = diff(rLev.nextVelocity, predictElytraStep(vUp, 0, 45, { levitationLevel: 2 }));

    // levitation Lv1 + slow_falling 同時付与：both_combine
    const mBoth: PlayerMedium = { inWater: false, slowFalling: true, levitation: 1, gliding: { pitch: 60, yaw: 0 } };
    const rBoth = solveMotion(snapshot({ x: 0, y: 100, z: 0 }, vUp, mBoth, false, { x: 0, y: 0, z: 0 }), emptyRequests());
    const dBoth = diff(rBoth.nextVelocity, predictElytraStep(vUp, 60, 0, { gravity: 0.01, levitationLevel: 1 }));

    // systemLevitation は既定で無視され、通常の滑空結果に戻すインパルスが出る
    const mSys: PlayerMedium = { inWater: false, slowFalling: false, systemLevitation: 1, gliding: { pitch: 0, yaw: 0 } };
    const simSys = new EngineSimulator({ position: { x: 0, y: 100, z: 0 }, velocity: vUp, medium: mSys });
    const rSys = solveMotion(snapshot({ x: 0, y: 100, z: 0 }, vUp, mSys, false, { x: 0, y: 0, z: 0 }), emptyRequests());
    simSys.step(rSys.impulse);
    const dSys = diff(simSys.velocity, predictElytraStep(vUp, 0, 0));

    if (dSlow > 1e-9 || dLev > 1e-9 || dBoth > 1e-9 || dSys > 1e-9) {
      failures++;
      console.log(
        `FAIL 4-8 gliding status effects: slow=${dSlow.toExponential(2)}, lev=${dLev.toExponential(2)}, both=${dBoth.toExponential(2)}, sys=${dSys.toExponential(2)}`,
      );
    } else {
      console.log(`OK   4-8 gliding status effects (slow_falling, levitation, both_combine, systemLevitation ignore)`);
    }
  }

  // 4-9. 滑空 W 加速の 10 tick ヒステリシスと空気抵抗（0.99）釣り合い
  {
    const st = createGlideBoostState();
    let ok = true;
    for (let i = 0; i < 9; i++) {
      if (stepGlideBoostState(st, true, true)) ok = false;
    }
    if (!stepGlideBoostState(st, true, true)) ok = false; // 10 tick 目で有効
    for (let i = 0; i < 9; i++) {
      if (!stepGlideBoostState(st, false, true)) ok = false;
    }
    if (stepGlideBoostState(st, false, true)) ok = false; // 10 tick 目で無効
    stepGlideBoostState(st, true, true);
    for (let i = 0; i < 9; i++) stepGlideBoostState(st, true, true);
    if (!st.active) ok = false;
    if (stepGlideBoostState(st, true, false)) ok = false; // 非滑空で即リセット

    // HOOKSHOT_AIR_DRAG_SPEC + GLIDE_BOOST_IMPULSE (+Z) で終端が 2.548 に近づく
    const glideMedium: PlayerMedium = { inWater: false, slowFalling: false, gliding: { pitch: 0, yaw: 0 } };
    const sim = new EngineSimulator({ position: { x: 0, y: 500, z: 0 }, velocity: { x: 0, y: 0, z: 0 }, medium: glideMedium });
    const core = new MotionCore<{ id: string }>();
    core.register(motionOwner("glide-boost-test"), {
      order: 0,
      contribute(_p, _snap, out) {
        out.drag(HOOKSHOT_AIR_DRAG_SPEC, "ambient");
        out.addVelocity({ x: 0, y: 0, z: GLIDE_BOOST_IMPULSE });
      },
    });
    const p = { id: "p1" };
    let prevZ = 0;
    for (let t = 0; t < 400; t++) {
      prevZ = sim.velocity.z;
      core.beginTick();
      const res = core.tickPlayer("p1", p, sim.read(), () => glideMedium);
      sim.step(res.intervened ? res.impulse : { x: 0, y: 0, z: 0 });
    }
    const dz = Math.abs(sim.velocity.z - prevZ);
    if (!ok || dz > 1e-3 || sim.velocity.z > 4.5 || sim.velocity.z < 3.5) {
      failures++;
      console.log(`FAIL 4-9 glide boost hysteresis/terminal: ok=${ok}, vz=${sim.velocity.z.toFixed(4)}, dz=${dz.toExponential(2)}`);
    } else {
      console.log(`OK   4-9 glide boost hysteresis & terminal equilibrium (vz=${sim.velocity.z.toFixed(3)}, dz=${dz.toExponential(2)})`);
    }
  }

  // 4-10. 接地中の球の制約（剛体ワイヤー）：上のアンカーから張ったまま地面に立っていても、重力の予測で外へ出る分を
  // 直して持ち上げない（地面が受け止める下向きの分は制約で直さない）
  {
    const owner = motionOwner("rigid-ground");
    const anchor = { x: 0, y: 10, z: 0 };
    const medium: PlayerMedium = { inWater: false, slowFalling: false };
    const cases: { name: string; slack: number }[] = [
      { name: "taut", slack: 0 },
      { name: "slack 0.1", slack: 0.1 },
      { name: "slack 0.02", slack: 0.02 },
    ];
    let worstLift = 0;
    let worstAir = 0;
    let detail = "";
    for (const c of cases) {
      const start = { x: 6, y: 0, z: 0 };
      const radius = Math.hypot(start.x - anchor.x, start.y - anchor.y, start.z - anchor.z) + c.slack;
      const sim = new EngineSimulator({ position: start, velocity: { x: 0, y: 0, z: 0 }, medium, floorY: 0 });
      const core = new MotionCore<{ id: string }>();
      core.register(owner, {
        order: 0,
        contribute(_p, _snap, out) {
          out.constraint({
            shape: { kind: "sphereInside", center: anchor, radius },
            strength: 0.18,
            velocityGain: 0.7,
          });
        },
      });
      const p = { id: "p1" };
      let lift = 0;
      let airTicks = 0;
      for (let t = 0; t < 60; t++) {
        core.beginTick();
        const res = core.tickPlayer("p1", p, sim.read(), () => medium);
        sim.step(res.intervened ? res.impulse : { x: 0, y: 0, z: 0 });
        lift = Math.max(lift, sim.position.y);
        if (!sim.onGround) airTicks++;
      }
      if (lift > worstLift || airTicks > worstAir) detail = `${c.name}: lift=${lift.toFixed(4)} airTicks=${airTicks}`;
      worstLift = Math.max(worstLift, lift);
      worstAir = Math.max(worstAir, airTicks);
    }
    if (worstLift > 1e-6 || worstAir > 0) {
      failures++;
      console.log(`FAIL 4-10 grounded rigid rope keeps player on ground: ${detail}`);
    } else {
      console.log("OK   4-10 grounded rigid rope keeps player on ground (no lift)");
    }
  }

  // 4-11. 接地中の球の制約のインパルス：実機では地面が止める下向きの分を上向きのインパルスで打ち消すと、その分だけ浮く
  // （シミュレーターは重力とまとめて地面で 0 にするので浮かない。log.md の「着地の tick に 43 cm 浮いた」）。
  // 立っているだけ・外へ歩いているときに、上向きのインパルスを出さず、外へ出る速さは水平に止める
  {
    const owner = motionOwner("rigid");
    const anchor = { x: 0, y: 10, z: 0 };
    const pos = { x: 6, y: 0, z: 0 };
    const radius = Math.hypot(pos.x - anchor.x, pos.y - anchor.y, pos.z - anchor.z);
    const n = norm({ x: pos.x - anchor.x, y: pos.y - anchor.y, z: pos.z - anchor.z });
    const medium: PlayerMedium = { inWater: false, slowFalling: false };
    const mk = (onGround: boolean, velocity: Vector3) => {
      const req = emptyRequests();
      req.constraints.push({
        owner,
        request: { shape: { kind: "sphereInside", center: anchor, radius }, strength: 0.18, velocityGain: 0.7 },
      });
      return solveMotion(snapshot(pos, velocity, medium, onGround, { x: 0, y: 0, z: 0 }), req);
    };
    const problems: string[] = [];
    const stand = mk(true, { x: 0, y: -0.0784, z: 0 });
    if (stand.intervened) problems.push(`standing intervened i=${fmt(stand.impulse)}`);
    const walk = mk(true, { x: 0.2, y: -0.0784, z: 0 });
    if (walk.impulse.y > 1e-9) problems.push(`walking outward lifts i=${fmt(walk.impulse)}`);
    const walkOut = dot({ ...walk.nextVelocity, y: Math.max(0, walk.nextVelocity.y) }, n);
    // velocityGain 0.7：初めから持っていた外向きの速さの 3 割までは残す（空中と同じ）
    const keepOut = (1 - 0.7) * 0.2 * n.x;
    if (!walk.intervened || walkOut > keepOut + 1e-9) {
      problems.push(`walking outward not stopped (v·n=${walkOut.toExponential(2)} > ${keepOut.toExponential(2)})`);
    }
    const air = mk(false, { x: 0, y: -0.0784, z: 0 });
    if (!(air.impulse.y > 0)) problems.push(`airborne should still be held by the rope i=${fmt(air.impulse)}`);
    if (problems.length > 0) {
      failures++;
      console.log(`FAIL 4-11 grounded rope impulse: ${problems.join("; ")}`);
    } else {
      console.log(`OK   4-11 grounded rope: no lift impulse (walk i=${fmt(walk.impulse)}), airborne unchanged`);
    }
  }
}

if (failures > 0) {
  throw new Error(`${failures} check(s) failed`);
}
console.log("all equivalence checks passed");
