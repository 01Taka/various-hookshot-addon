// 抗力・重力の method "relative"（既定）：空気中での値を、今の媒質での値に換算する。
// 守ること：
//   - 空気中では value そのもの（エフェクト・接地・滑空があっても換算しない）
//   - 空気のバニラの値を渡すと、その媒質のバニラの値になる（水中なら水らしい重さと抵抗）
//   - 抵抗の弱い媒質はないので、換算で空気より速くならない（0〜1 に収まり、value を超えない）
//   - 重力を横に向けても、重力に沿った軸どうし・横の軸どうしで換算する
// 仕様：src/core/physics/motion/types.ts の DragMethod・GravityMethod、note/docs/hold-control/physics.md
import type { Vector3 } from "@minecraft/server";
import { describe, expect, it } from "vitest";
import {
  axisDragToVector,
  relativeDragFromAir,
  relativeGravityFromAir,
  resolveDrag,
  resolveGravity,
} from "../../src/core/physics/motion/resolve";
import { emptyRequests, motionOwner, type DragSpec, type GravitySpec } from "../../src/core/physics/motion/types";
import { getPlayerStep, type PlayerMedium } from "../../src/core/physics/player-physics";
import { MEDIA, diff, fmt, seededRandom } from "../helpers";

const AIR: PlayerMedium = { inWater: false, slowFalling: false };
const DOWN: Vector3 = { x: 0, y: -1, z: 0 };
const DIRS: [string, Vector3][] = [
  ["下", DOWN],
  ["+x", { x: 1, y: 0, z: 0 }],
  ["上", { x: 0, y: 1, z: 0 }],
  ["-z", { x: 0, y: 0, z: -1 }],
];

/** 換算に使う媒質（エフェクト・滑空・足元を外したもの）でのバニラの値 */
function vanillaFrame(medium: PlayerMedium): { along: number; across: number; gravity: number } {
  const m: PlayerMedium = { inWater: medium.inWater, slowFalling: false };
  if (medium.surrounding) m.surrounding = medium.surrounding;
  const { horizontal, vertical } = getPlayerStep(m, 0, false);
  return {
    along: vertical.drag,
    across: horizontal.drag,
    gravity: vertical.drag === 0 ? -vertical.offset : -(vertical.offset / vertical.drag),
  };
}
const AIR_FRAME = vanillaFrame(AIR);

/** 空気中と同じに換算される状態（媒質は空気のまま、エフェクト・接地・滑空だけ違う） */
const AIR_LIKE: [string, PlayerMedium][] = [
  ["air", AIR],
  ["levitation", { inWater: false, slowFalling: false, levitation: 2 }],
  ["slowFalling", { inWater: false, slowFalling: true }],
  ["ice", { inWater: false, slowFalling: false, floor: "ice" }],
  ["gliding", { inWater: false, slowFalling: false, gliding: { pitch: 10, yaw: 0 } }],
  ["system levitation", { inWater: false, slowFalling: false, levitation: 1, effectSource: { levitation: "system" } }],
];

const FLUIDS: [string, PlayerMedium][] = [
  ...MEDIA.filter(([name]) => !AIR_LIKE.some(([n]) => n === name)),
  ["water+levitation", { inWater: true, slowFalling: false, levitation: 1, effectSource: { levitation: "system" } }],
  ["water+ladder", { inWater: true, slowFalling: false, surrounding: "ladder" }],
];

describe('method "relative"：空気中では value そのもの', () => {
  it.each(AIR_LIKE)("%s", (_name, medium) => {
    const { rv, r } = seededRandom(7);
    for (const [dirName, dir] of DIRS) {
      for (let i = 0; i < 50; i++) {
        const d = rv(0, 1);
        expect(diff(relativeDragFromAir(d, medium, dir), d), `重力 ${dirName}：抗力 ${fmt(d)} が変わった`).toBe(0);
        const g = r(-0.2, 0.2);
        expect(relativeGravityFromAir(g, medium), `重力 ${g} が変わった`).toBe(g);
      }
    }
  });
});

describe('method "relative"：空気のバニラの値は、その媒質のバニラの値になる', () => {
  it.each(FLUIDS)("%s", (_name, medium) => {
    const cur = vanillaFrame(medium);
    for (const [dirName, dir] of DIRS) {
      const airVanilla = axisDragToVector({ y: AIR_FRAME.along, xz: AIR_FRAME.across }, dir);
      const expected = axisDragToVector({ y: cur.along, xz: cur.across }, dir);
      const got = relativeDragFromAir(airVanilla, medium, dir);
      expect(diff(got, expected), `重力 ${dirName}：${fmt(got)}（期待 ${fmt(expected)}）`).toBeLessThan(1e-12);
    }
    expect(
      Math.abs(relativeGravityFromAir(AIR_FRAME.gravity, medium) - cur.gravity),
      `重力：空気の重力が媒質の重力（${cur.gravity}）にならない`,
    ).toBeLessThan(1e-12);
  });
});

describe('method "relative"：換算で空気より速くならない', () => {
  it.each(FLUIDS)("%s", (_name, medium) => {
    const { rv } = seededRandom(11);
    for (const [dirName, dir] of DIRS) {
      for (let i = 0; i < 200; i++) {
        const d = rv(0, 1);
        const got = relativeDragFromAir(d, medium, dir);
        for (const axis of ["x", "y", "z"] as const) {
          expect(got[axis], `重力 ${dirName}・${axis}：0〜1 を外れた（${got[axis]}）`).toBeGreaterThanOrEqual(0);
          expect(got[axis], `重力 ${dirName}・${axis}：空気での値 ${d[axis]} より抵抗が弱くなった（${got[axis]}）`).toBeLessThanOrEqual(
            d[axis] + 1e-12,
          );
        }
      }
      // 抵抗なし（1）は、どの媒質でも抵抗なしのまま。止める（0）は止めるまま
      expect(relativeDragFromAir({ x: 1, y: 1, z: 1 }, medium, dir), `重力 ${dirName}：抵抗なしが変わった`).toEqual({ x: 1, y: 1, z: 1 });
      expect(relativeDragFromAir({ x: 0, y: 0, z: 0 }, medium, dir), `重力 ${dirName}：止めるが変わった`).toEqual({ x: 0, y: 0, z: 0 });
    }
  });
});

describe('method "relative"：重力を横に向けると、重力に沿った軸どうしで換算する', () => {
  it("反重力の横向き（x に沿って 0.98・ほか 0.91）は、水中で全軸が水の抗力になる", () => {
    const water: PlayerMedium = { inWater: true, slowFalling: false };
    const cur = vanillaFrame(water);
    const got = relativeDragFromAir({ x: 0.98, y: 0.91, z: 0.91 }, water, { x: 1, y: 0, z: 0 });
    const expected = { x: cur.along, y: cur.across, z: cur.across };
    expect(diff(got, expected), `${fmt(got)}（期待 ${fmt(expected)}）`).toBeLessThan(1e-12);
  });
});

describe('method を省略すると "relative" になる', () => {
  it.each([...AIR_LIKE, ...FLUIDS])("%s", (_name, medium) => {
    const owner = motionOwner("relative");
    for (const [dirName, dir] of DIRS) {
      const dragSpec: DragSpec = { value: { x: 0.95, y: 0.97, z: 0.9 }, worldAxis: true };
      const req = emptyRequests();
      req.drag.push({ owner, order: 0, priority: "active", spec: dragSpec });
      const resolved = resolveDrag(req.drag, "air", medium, false, 0, dir);
      const expected = relativeDragFromAir({ x: 0.95, y: 0.97, z: 0.9 }, medium, dir);
      expect(diff(resolved.drag, expected), `重力 ${dirName}：抗力 ${fmt(resolved.drag)}（期待 ${fmt(expected)}）`).toBeLessThan(1e-12);

      const gravitySpec: GravitySpec = { value: 0.08 };
      req.gravity.push({ owner, order: 0, priority: "active", since: 1, spec: gravitySpec });
      const g = resolveGravity(req.gravity, "air", medium, false, 0, resolved.drag, dir);
      const mag = Math.hypot(g.gravity.x, g.gravity.y, g.gravity.z);
      expect(Math.abs(mag - Math.abs(relativeGravityFromAir(0.08, medium))), `重力 ${dirName}：大きさ ${mag}`).toBeLessThan(1e-12);
    }
  });

  it('"override" と書けば、どの媒質でも value のまま', () => {
    const owner = motionOwner("override");
    for (const [name, medium] of FLUIDS) {
      const req = emptyRequests();
      req.drag.push({ owner, order: 0, priority: "active", spec: { value: { x: 0.95, y: 0.97, z: 0.9 }, method: "override", worldAxis: true } });
      const resolved = resolveDrag(req.drag, "air", medium, false, 0, DOWN);
      expect(diff(resolved.drag, { x: 0.95, y: 0.97, z: 0.9 }), `${name}：override の抗力が変わった ${fmt(resolved.drag)}`).toBe(0);
    }
  });
});
