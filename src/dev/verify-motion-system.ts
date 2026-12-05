/**
 * MotionSystem の検証（ゲームの外で実行する。ビルドには含まれない）。
 *
 *   npx tsx src/dev/verify-motion-system.ts
 *
 * 1. 点保持：proportional の目標 = calculateHoldImpulse（同じインパルス）
 * 2. precise ホバー：床の向きの目標 + 体の重力・抗力・移動の加速度 = runtime.ts の precise と同じインパルス
 * 3. エンジンのシミュレーター：MotionCore で点保持・ホバーを動かし、止まるか・ずれるかを見る
 */
import { WATER_CONSECUTIVE_GAIN } from "../lib/addon-utils/physics/correction.constants";
import type { Vector3 } from "@minecraft/server";
import { calculateHoldImpulse } from "../lib/addon-utils/physics-legacy/hold";
import type { PlayerMedium } from "../lib/addon-utils/physics/player-physics";
import { named, proportional } from "../lib/addon-utils/physics/motion/approach";
import { MotionCore } from "../lib/addon-utils/physics/motion/core";
import { EngineSimulator } from "../lib/addon-utils/physics/motion/engine-simulator";
import { solveMotion } from "../lib/addon-utils/physics/motion/solver";
import { calculateAxisModelImpulse, getPlayerAxisModels } from "../lib/addon-utils/physics/player-axis-model";
import { emptyRequests, motionOwner, MotionSnapshot } from "../lib/addon-utils/physics/motion/types";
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
  return { position, velocity, predicted: false, staleRatio: 0, medium, onGround, lastImpulse };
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
        requests.gravity.push({ owner, order: 0, priority: "active", spec: { kind: "vector", value: gravity }, since: 0 });
        requests.drag.push({ owner, order: 1, priority: "active", spec: { kind: "constant", drag } });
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
      out.gravity({ kind: "vector", value: gravity }, "active");
      out.drag({ kind: "constant", drag }, "active");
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

if (failures > 0) {
  throw new Error(`${failures} check(s) failed`);
}
console.log("all equivalence checks passed");
