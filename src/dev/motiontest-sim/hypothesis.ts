// 仮説を確かめる小さなシミュレーション（理想のエンジン EngineSimulator で、MotionSystem の要求を回す）。
// 実機の結果の原因を考えるとき、ゲームを動かさずに「理想ならこうなる」を数秒で出すための雛形。
// 必要なケースだけ下の CASES に書き足して使う（使い終わったケースは消してよい）。
//   npx tsx src/dev/motiontest-sim/hypothesis.ts
import type { Vector3 } from "@minecraft/server";
import { MotionCore } from "../../lib/addon-utils/physics/motion/core";
import { EngineSimulator } from "../../lib/addon-utils/physics/motion/engine-simulator";
import { motionOwner, MotionOutput, MotionSnapshot } from "../../lib/addon-utils/physics/motion/types";

const AIR = { inWater: false, slowFalling: false };

interface Case {
  label: string;
  ticks: number;
  velocity?: Vector3;
  /** 毎 tick の要求（t は 0 から） */
  contribute: (t: number, snap: MotionSnapshot, out: MotionOutput) => void;
  /** tick ごとに見る値（最後に平均・最大・最小を出す） */
  measure: (t: number, position: Vector3, velocity: Vector3) => number;
}

/** フックショットの抗力（横 0.99、縦 0.98。速さ 2.4 までは getAirDrag と同じ） */
function hookDrag(out: MotionOutput): void {
  out.drag({ value: { y: 0.98, xz: 0.99 }, method: "override" }, "active");
}

const ANCHOR = { x: 0, y: 4, z: 0 };
const ropeError = (_t: number, p: Vector3) => Math.hypot(p.x - ANCHOR.x, p.y - ANCHOR.y, p.z - ANCHOR.z) - 4;

const movingCenter = (t: number) => ({ x: 0.6 * Math.min(t, 50), y: 4, z: 0 });

const CASES: Case[] = [
  {
    label: "例：sphereInside にぶら下がる（velocityGain 0.7）。長さの誤差",
    ticks: 60,
    contribute: (_t, _snap, out) => {
      hookDrag(out);
      out.constraint({ shape: { kind: "sphereInside", center: ANCHOR, radius: 4 }, strength: 0.18, velocityGain: 0.7 });
    },
    measure: ropeError,
  },
  {
    label: "例：sphereSurface の振り子（初速 0.5）。長さの誤差",
    ticks: 200,
    velocity: { x: 0.5, y: 0, z: 0 },
    contribute: (_t, _snap, out) => {
      hookDrag(out);
      out.constraint({ shape: { kind: "sphereSurface", center: ANCHOR, radius: 4 }, strength: 0.15 });
    },
    measure: ropeError,
  },
  {
    // 2-4：中心が 0.6 で 50 tick 動いて止まる。円弧のずれを見込む前は最大 +261（velocityGain 1 でも +151）
    label: "2-4：中心が 0.6 で動く sphereInside（velocityGain 0.7）。長さの誤差",
    ticks: 80,
    contribute: (t, _snap, out) => {
      hookDrag(out);
      out.constraint({
        shape: { kind: "sphereInside", center: movingCenter(t), radius: 4, velocity: { x: t < 50 ? 0.6 : 0, y: 0, z: 0 } },
        strength: 0.18,
        velocityGain: 0.7,
      });
    },
    measure: (t, p) => {
      const c = movingCenter(t + 1); // measure は step の後に呼ばれる
      return Math.hypot(p.x - c.x, p.y - c.y, p.z - c.z) - 4;
    },
  },
];

function run(c: Case): void {
  const core = new MotionCore<null>();
  let t = 0;
  core.register(motionOwner("hypothesis"), { order: 0, contribute: (_p, snap, out) => c.contribute(t, snap, out) });
  const sim = new EngineSimulator({ velocity: c.velocity, medium: AIR });
  const values: number[] = [];
  for (t = 0; t < c.ticks; t++) {
    core.beginTick();
    const r = core.tickPlayer("p", null, sim.read(), () => AIR);
    sim.step(r.intervened ? r.impulse : { x: 0, y: 0, z: 0 });
    values.push(c.measure(t, sim.position, sim.velocity));
  }
  const mean = values.reduce((a, b) => a + b, 0) / values.length;
  const k = (v: number) => (v * 1000).toFixed(1);
  console.log(`${c.label}: 平均 ${k(mean)} 最大 ${k(Math.max(...values))} 最小 ${k(Math.min(...values))}（×1000、${c.ticks} tick）`);
}

for (const c of CASES) run(c);
