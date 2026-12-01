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
 * 最大の強さで効く円柱（軸はアンカーブロック中心 center から axisDir へ長さ length）の
 * 外側にある点 point について、円柱の表面からの距離を返します。円柱の内側なら 0 です。
 */
export function distanceOutsideCylinder(
  point: Vector3,
  center: Vector3,
  axisDir: Vector3,
  radius: number,
  length: number,
): number {
  const rel = Vector3Utils.subtract(point, center);
  const along = Vector3Utils.dot(rel, axisDir);
  const radial = Vector3Utils.magnitude(
    Vector3Utils.subtract(rel, Vector3Utils.scale(axisDir, along)),
  );
  const outRadial = Math.max(0, radial - radius);
  const outAxial = along < 0 ? -along : Math.max(0, along - length);
  return Math.hypot(outRadial, outAxial);
}

/**
 * 重力場の強さ (0〜1) を返します。
 * 円柱の内側は 1、円柱の表面から fadeDistance かけて 0 まで線形に弱まります。
 */
export function calculateFieldStrength(
  point: Vector3,
  center: Vector3,
  axisDir: Vector3,
  config: AntiGravityFieldConfig,
): number {
  const outside = distanceOutsideCylinder(
    point,
    center,
    axisDir,
    config.cylinderRadius,
    config.cylinderLength,
  );
  if (outside <= 0) return 1;
  return Math.max(0, 1 - outside / Math.max(config.fadeDistance, EPSILON));
}

/**
 * 軸 axisDir に垂直な単位ベクトル2本（円を描くための基底）を返します。
 */
export function getPerpendicularBasis(axisDir: Vector3): [Vector3, Vector3] {
  const helper =
    Math.abs(axisDir.y) < 0.9 ? { x: 0, y: 1, z: 0 } : { x: 1, y: 0, z: 0 };
  const u = Vector3Utils.normalize(Vector3Utils.cross(axisDir, helper));
  const v = Vector3Utils.normalize(Vector3Utils.cross(axisDir, u));
  return [u, v];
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
