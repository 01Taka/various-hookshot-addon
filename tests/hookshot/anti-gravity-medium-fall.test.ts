// 反重力の体の重力・抵抗を、状況ごとの落ちる速さ（fallSpeedScale）で変える。
// 背景：水中のバニラの沈み（終端 0.025 / tick）は反重力には遅すぎるので、空気以外の媒質では空中の決まった割合の速さで落としたい（2026-12-13 に人が挙げた。今は 1/3）。
// 守ること（仕様：src/modules/hookshot/hooks/anti-gravity/math.ts の bodyPhysicsInMedium、type.ts の fallSpeedScale）：
//   - 倍率のある状況：重力は空中の k 倍、重力の軸の抵抗は空中のまま、ほかの軸は媒質の抵抗（"relative" と同じ）
//   - 止まった所から落ちると、どの tick でも空中のほぼ k 倍の速さ（MotionCore＋シミュレーターで、水中・空中を比べる。真下は 2% ずれる）
//   - 倍率のない状況・不正な値：MotionSystem の "relative" と同じ換算
import type { Vector3 } from "@minecraft/server";
import { describe, expect, it } from "vitest";
import { MotionCore } from "../../src/core/physics/motion/core";
import { EngineSimulator } from "../../src/core/physics/motion/engine-simulator";
import { relativeDragFromAir, relativeGravityFromAir } from "../../src/core/physics/motion/resolve";
import { motionOwner, type MotionSituation } from "../../src/core/physics/motion/types";
import type { PlayerMedium } from "../../src/core/physics/player-physics";
import { antiGravityHookshotConfig } from "../../src/modules/hookshot/hooks/anti-gravity/config";
import { bodyPhysicsInMedium, getBodyPhysics } from "../../src/modules/hookshot/hooks/anti-gravity/math";
import { fmt, len, scale, ZERO } from "../helpers";

const AIR: PlayerMedium = { inWater: false, slowFalling: false };
const WATER: PlayerMedium = { inWater: true, slowFalling: false };
const body = antiGravityHookshotConfig.body;
const DIRS: Vector3[] = [
  { x: 0, y: -1, z: 0 },
  { x: 0, y: 1, z: 0 },
  { x: 1, y: 0, z: 0 },
  { x: 0, y: 0, z: -1 },
];
const withScale = (k: number | undefined) => ({ fallSpeedScale: (s: MotionSituation) => (s === "water" ? k : undefined) });

describe("bodyPhysicsInMedium", () => {
  for (const dir of DIRS) {
    it(`倍率のある状況（重力 ${fmt(dir)}）：重力は空中の k 倍、重力の軸の抵抗は空中、ほかは媒質`, () => {
      const physics = getBodyPhysics(dir, 1, body);
      const k = 0.6;
      const r = bodyPhysicsInMedium(physics, WATER, "water", withScale(k));
      expect(r.fixed, "倍率があるのに override で渡さない").toBe(true);
      expect(len({ x: r.gravity.x - physics.gravity.x * k, y: r.gravity.y - physics.gravity.y * k, z: r.gravity.z - physics.gravity.z * k }), "重力が空中の k 倍でない").toBeLessThan(1e-12);
      const rel = relativeDragFromAir(physics.drag, WATER, dir);
      for (const a of ["x", "y", "z"] as const) {
        const want = Math.abs(dir[a]) > 0.5 ? physics.drag[a] : rel[a];
        expect(r.drag[a], `${a} 軸の抵抗が違う（重力の軸は空中、ほかは媒質）`).toBeCloseTo(want, 12);
      }
    });
  }

  it("倍率のない状況・不正な値は、MotionSystem の relative と同じ", () => {
    const dir = { x: 1, y: 0, z: 0 };
    const physics = getBodyPhysics(dir, 1, body);
    for (const cfg of [withScale(undefined), withScale(NaN), withScale(-1), withScale(Infinity)]) {
      const r = bodyPhysicsInMedium(physics, WATER, "water", cfg);
      expect(r.fixed, "倍率が無い・不正なのに override にした").toBe(false);
      expect(r.gravity.x, "重力が relative の換算と違う").toBeCloseTo(relativeGravityFromAir(len(physics.gravity), WATER), 12);
      const rel = relativeDragFromAir(physics.drag, WATER, dir);
      expect(len({ x: r.drag.x - rel.x, y: r.drag.y - rel.y, z: r.drag.z - rel.z }), "抵抗が relative の換算と違う").toBeLessThan(1e-12);
    }
  });

  it("設定：空気以外の媒質では倍率を持ち、空中では持たない（空中の値はそのまま）", () => {
    const physics = getBodyPhysics({ x: 0, y: -1, z: 0 }, 1, body);
    const air = bodyPhysicsInMedium(physics, AIR, "air", body);
    expect(air.fixed, "空中で override にした").toBe(false);
    expect(len({ x: air.gravity.x - physics.gravity.x, y: air.gravity.y - physics.gravity.y, z: air.gravity.z - physics.gravity.z }), "空中の重力が変わった").toBeLessThan(1e-12);
    for (const s of ["water", "lava", "cobweb", "powder_snow"] as const) {
      const k = body.fallSpeedScale(s);
      expect(typeof k === "number" && k > 0 && k < 1, `${s} の倍率が 0〜1 の数でない（空中より遅く、バニラの媒質より速くしたい）`).toBe(true);
    }
  });
});

/** 止まった所から、体の重力で ticks tick 落ちたときの、重力の向きの速さの列 */
function fallSpeeds(medium: PlayerMedium, situation: MotionSituation, dir: Vector3, ticks: number): number[] {
  const sim = new EngineSimulator({ position: { x: 0, y: 50, z: 0 }, velocity: { ...ZERO }, medium });
  const core = new MotionCore<null>();
  const physics = getBodyPhysics(dir, 1, body);
  core.register(motionOwner("antiGravity"), {
    order: 0,
    contribute: (_p, s, out) => {
      expect(s.situation, "シミュレーターの状況が想定と違う").toBe(situation);
      const m = bodyPhysicsInMedium(physics, s.medium, s.situation, body);
      const src = m.fixed ? m : physics;
      const method = m.fixed ? "override" : "relative";
      out.gravityDirection(dir, "active");
      out.gravity({ value: len(src.gravity), method }, "active");
      out.drag({ value: src.drag, method, worldAxis: true }, "active");
    },
  });
  const speeds: number[] = [];
  for (let t = 0; t < ticks; t++) {
    core.beginTick();
    const res = core.tickPlayer("p", null, sim.read(), () => sim.medium);
    sim.step(res.intervened ? res.impulse : ZERO);
    const v = sim.read().velocity;
    speeds.push(v.x * dir.x + v.y * dir.y + v.z * dir.z);
  }
  return speeds;
}

// クモの巣・粉雪は、インパルスを効きで割らない安全策（player-axis-model.ts の calculateDragControlImpulse）で倍率倍に届かないので、ここでは見ない
const LAVA: PlayerMedium = { inWater: false, slowFalling: false, surrounding: "lava" };
describe("水中・溶岩中では、止まった所から落ちると空中の倍率倍の速さになる（MotionCore＋シミュレーター）", () => {
  for (const [situation, medium] of [["water", WATER], ["lava", LAVA]] as const)
  for (const dir of [{ x: 0, y: -1, z: 0 }, { x: 1, y: 0, z: 0 }]) {
    it(`${situation}・重力 ${fmt(dir)}`, () => {
      const k = body.fallSpeedScale(situation)!;
      const air = fallSpeeds(AIR, "air", dir, 40);
      const water = fallSpeeds(medium, situation, dir, 40);
      // 真下の重力の空中は、バニラの順（0.98·(v − 0.08)、1 tick に 0.0784）で進むので、override の 0.08 より 2% 遅い。
      // 「空中の倍率倍ぐらい」なので、比の相対の誤差 3% まで許す
      for (const t of [5, 20, 39]) {
        const ratio = water[t] / air[t];
        expect(Math.abs(ratio / k - 1), `${situation}：${t} tick 目の媒質/空中の速さの比 ${ratio.toFixed(3)} が倍率 ${k.toFixed(3)} から離れている（媒質 ${water[t].toFixed(4)}・空中 ${air[t].toFixed(4)}）`).toBeLessThan(0.03);
      }
    });
  }
});
