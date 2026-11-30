import { Vector3Utils } from "@minecraft/math";
import { Vector3 } from "@minecraft/server";
import { MINECRAFT_DRAG } from "../../../../lib/addon-utils";
import { EPSILON } from "../../constants";
import { AntiGravityFieldConfig } from "./type";

/** バニラ重力の向き */
export const VANILLA_GRAVITY_DIR: Vector3 = { x: 0, y: -1, z: 0 };

/**
 * ベクトルの成分が最も大きい軸の単位ベクトルを返します（6方向のいずれか）。
 * ゼロベクトルの場合は fallback を返します。
 */
export function getDominantAxis(v: Vector3, fallback: Vector3): Vector3 {
  const ax = Math.abs(v.x);
  const ay = Math.abs(v.y);
  const az = Math.abs(v.z);
  const max = Math.max(ax, ay, az);
  if (max < EPSILON) return fallback;
  if (ay >= ax && ay >= az) return { x: 0, y: Math.sign(v.y), z: 0 };
  if (ax >= az) return { x: Math.sign(v.x), y: 0, z: 0 };
  return { x: 0, y: 0, z: Math.sign(v.z) };
}

/**
 * アンカーブロック中心からの距離に応じた重力場の強さ (0〜1) を返します。
 * fullStrengthRadius までは 1、そこから fadeDistance かけて 0 まで線形に弱まります。
 */
export function calculateFieldStrength(
  distance: number,
  config: AntiGravityFieldConfig,
): number {
  if (distance <= config.fullStrengthRadius) return 1;
  const t = (distance - config.fullStrengthRadius) / Math.max(config.fadeDistance, EPSILON);
  return Math.max(0, 1 - t);
}

/**
 * 重力場の強さ s に応じて、重力場の向きとバニラ重力の向きを混ぜた重力方向（長さ 0〜1）を返します。
 */
export function blendGravityDir(gravityDir: Vector3, strength: number): Vector3 {
  return Vector3Utils.add(
    Vector3Utils.scale(gravityDir, strength),
    Vector3Utils.scale(VANILLA_GRAVITY_DIR, 1 - strength),
  );
}

/**
 * 刺した瞬間に、次の重力の向きを確定します（反発）。
 * - offset: プレイヤーの胸位置 − アンカーブロック中心
 * - currentDir: 今の重力の向き（6方向）
 *
 * 1. offset が落下方向の正面（-currentDir）から reverseConeDeg 以内なら逆向き（-currentDir）
 * 2. それ以外は、offset から落下方向の正面へ向かう成分を除いたベクトルの最大成分の軸
 *    （前方のブロックなら横向きに曲がり、後方のブロックなら同じ向きか横向き）
 */
export function decideGravityDir(
  offset: Vector3,
  currentDir: Vector3,
  reverseConeDeg: number,
): Vector3 {
  const reverseDir = Vector3Utils.scale(currentDir, -1);
  const length = Vector3Utils.magnitude(offset);
  if (length < EPSILON) return reverseDir;

  const forward = Vector3Utils.dot(offset, reverseDir);
  const cosAngle = forward / length;
  if (cosAngle >= Math.cos((reverseConeDeg * Math.PI) / 180)) {
    return reverseDir;
  }

  const remaining = Vector3Utils.subtract(
    offset,
    Vector3Utils.scale(reverseDir, Math.max(0, forward)),
  );
  return getDominantAxis(remaining, reverseDir);
}

/**
 * 空中で重力場の中にいるときの、次Tickの目標速度を計算します。
 * 重力は gravity ベクトル（混ぜた後）を加え、空気抵抗は縦方向をバニラと同じにし、
 * 水平方向は強さに応じてバニラの水平抵抗から field.drag へ補間します。
 */
export function calculateFieldTargetVelocity(
  velocity: Vector3,
  gravity: Vector3,
  strength: number,
  config: AntiGravityFieldConfig,
): Vector3 {
  const dragXZ =
    MINECRAFT_DRAG.air.xz + (config.drag - MINECRAFT_DRAG.air.xz) * strength;
  const dragY = MINECRAFT_DRAG.air.y;
  return {
    x: (velocity.x + gravity.x) * dragXZ,
    y: (velocity.y + gravity.y) * dragY,
    z: (velocity.z + gravity.z) * dragXZ,
  };
}
