// ボーンフック（関節のある骨）の計算の性質。骨を回しても長さが変わらないこと。
// 仕様：note/docs/specs/bone-hookshot-spec-latest.md
import type { Vector3 } from "@minecraft/server";
import { describe, expect, it } from "vitest";
import { BONE_CONFIG } from "../../src/modules/hookshot/hooks/bone/config";
import {
  applyJointRotationStep,
  getBonePivot,
  layOutStraightBones,
  rotateFreeBones,
  rotatePointAroundJoint,
  signedAngleToPoint,
  trySetLockCount,
} from "../../src/modules/hookshot/hooks/bone/math";
import type { BoneHookshotState } from "../../src/modules/hookshot/hooks/bone/type";
import { diff, fmt, len, scale, seededRandom } from "../helpers";

const sub = (a: Vector3, b: Vector3): Vector3 => ({ x: a.x - b.x, y: a.y - b.y, z: a.z - b.z });
const dist = (a: Vector3, b: Vector3) => len(sub(a, b));

/** 計算に使う項目だけを持つ状態（3 本の骨、長さ 4、まっすぐ +X に並べたところ） */
function straightState(boneCount = 3, boneLength = 4): BoneHookshotState {
  const state = {
    anchor: { x: 0, y: 10, z: 0 },
    boneCount,
    boneLength,
    deployedBones: boneCount,
    joints: new Array(boneCount - 1).fill(null).map(() => ({ x: 0, y: 0, z: 0 })),
    tip: { x: 0, y: 0, z: 0 },
    chord: 0,
    lockCount: 0,
  } as unknown as BoneHookshotState;
  layOutStraightBones(state, { x: 1, y: 0, z: 0 });
  return state;
}

/** 関節の並び（アンカー、J1…、先端）の、隣どうしの距離 */
function boneLengths(state: BoneHookshotState): number[] {
  const points = [state.anchor, ...state.joints, state.tip];
  return points.slice(1).map((p, i) => dist(p, points[i]));
}

describe("ボーンフックの計算", () => {
  it("layOutStraightBones：骨の長さがそろい、弦長は骨の長さ × 本数", () => {
    const state = straightState();
    for (const l of boneLengths(state)) expect(l).toBeCloseTo(4, 9);
    expect(state.chord).toBeCloseTo(12, 9);
  });

  it("rotateFreeBones：支点より先を回しても骨の長さが変わらず、先端は支点からプレイヤーの向きに弦長だけ離れる", () => {
    const { rv } = seededRandom();
    for (let lockCount = 0; lockCount < 3; lockCount++) {
      for (let i = 0; i < 50; i++) {
        const state = straightState();
        trySetLockCount(state, lockCount);
        const pivot = getBonePivot(state)!;
        const player = rv(-15, 15);
        const before = boneLengths(state);
        rotateFreeBones(state, player);
        const after = boneLengths(state);
        after.forEach((l, k) => expect(l, `骨 ${k} の長さが変わった（lock=${lockCount}, player ${fmt(player)}）`).toBeCloseTo(before[k], 6));
        expect(dist(state.tip, pivot), "先端と支点の距離が弦長でない").toBeCloseTo(state.chord, 9);
        const toPlayer = sub(player, pivot);
        const toTip = sub(state.tip, pivot);
        expect(diff(scale(toTip, 1 / len(toTip)), scale(toPlayer, 1 / len(toPlayer))), "先端がプレイヤーの向きにない").toBeLessThan(1e-9);
      }
    }
  });

  it("applyJointRotationStep：関節を回しても骨の長さが変わらず、その関節より手前は動かない", () => {
    const { r, rv } = seededRandom();
    for (let i = 0; i < 100; i++) {
      const state = straightState();
      const raw = rv(-1, 1);
      const axis = scale(raw, 1 / len(raw));
      const joint = i % 3;
      const fixed = [state.anchor, ...state.joints].slice(0, joint + 1).map((p) => ({ ...p }));
      const before = boneLengths(state);
      applyJointRotationStep(state, joint, axis, r(-Math.PI, Math.PI));
      boneLengths(state).forEach((l, k) => expect(l, `骨 ${k} の長さが変わった`).toBeCloseTo(before[k], 9));
      [state.anchor, ...state.joints].slice(0, joint + 1).forEach((p, k) => expect(diff(p, fixed[k]), `関節 ${k} が動いた`).toBeLessThan(1e-9));
    }
  });

  it("signedAngleToPoint で求めた角度だけ回すと、先端が目標の向きに来る", () => {
    const state = straightState();
    const axis = { x: 0, y: 1, z: 0 };
    const target = { x: 0, y: 10, z: 7 }; // アンカーから +Z
    const angle = signedAngleToPoint(state, 0, axis, target);
    expect(angle).not.toBeNull();
    const rotatedTip = rotatePointAroundJoint(state, 0, axis, angle!, state.tip);
    const dir = sub(rotatedTip, state.anchor);
    expect(diff(scale(dir, 1 / len(dir)), { x: 0, y: 0, z: 1 }), `回した先端 ${fmt(rotatedTip)}`).toBeLessThan(1e-9);
  });

  it("trySetLockCount：支点から先端までが最小弦長より短いなら固定数を変えない", () => {
    const state = straightState();
    // 先端を J2 のすぐそばへ動かす（J2〜先端が minChord 未満）
    state.tip = { ...state.joints[1], x: state.joints[1].x + BONE_CONFIG.minChord / 2 };
    expect(trySetLockCount(state, 2)).toBe(false);
    expect(state.lockCount).toBe(0);
    expect(trySetLockCount(state, 1)).toBe(true);
    expect(state.lockCount).toBe(1);
    expect(state.chord).toBeCloseTo(dist(state.joints[0], state.tip), 9);
  });
});
