import { Vector3Utils } from "@minecraft/math";
import { Vector3 } from "@minecraft/server";
import { MINECRAFT_DRAG } from "../../../../lib/addon-utils";
import { EPSILON } from "../../constants";
import { AntiGravityFieldConfig } from "./type";

/** バニラ重力の向き */
export const VANILLA_GRAVITY_DIR: Vector3 = { x: 0, y: -1, z: 0 };

/**
 * ベクトルを「縦（真上・真下）」か「水平（任意の方角）」の単位ベクトルにそろえます。
 * - 縦の成分が水平の成分以上なら真上か真下
 * - それ以外は水平成分の向き（東西南北に限らない）
 * ゼロベクトルの場合は fallback を返します。
 */
export function toVerticalOrHorizontal(v: Vector3, fallback: Vector3): Vector3 {
  const horizontal = Math.hypot(v.x, v.z);
  const vertical = Math.abs(v.y);
  if (Math.max(horizontal, vertical) < EPSILON) return fallback;
  if (vertical >= horizontal) return { x: 0, y: Math.sign(v.y), z: 0 };
  return { x: v.x / horizontal, y: 0, z: v.z / horizontal };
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
 * バニラ重力を打ち消す強さ (0〜1) を返します。
 * 円柱の内側は 1、円柱の表面から fadeDistance かけて 0 まで線形に弱まります。
 * （重力場の重力そのものは距離に関係なく効き、弱まるのは打ち消しだけ）
 */
export function calculateCancelStrength(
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
 * 実際の重力（blocks/tick²）を返します。
 * 重力場の重力 g·N はどこでも効き、バニラ重力は打ち消しの強さ s の分だけ打ち消されます。
 *   g_total = g·N + g·(1 - s)·(0, -1, 0)
 * 上向きの重力場の外（s = 0）では 0（無重力）になります。
 */
export function calculateTotalGravity(
  gravityDir: Vector3,
  cancelStrength: number,
  gravityMagnitude: number,
): Vector3 {
  return Vector3Utils.scale(
    Vector3Utils.add(
      gravityDir,
      Vector3Utils.scale(VANILLA_GRAVITY_DIR, 1 - cancelStrength),
    ),
    gravityMagnitude,
  );
}

/**
 * 反発で速度を曲げている途中の、k tick 目（1〜T）の速度を返します。
 * 曲げる前の速度から曲げ終わりの速度へ線形に変えます（真逆に曲がる場合は一度止まってから跳ね返る）。
 */
export function calculateRedirectVelocity(
  fromVelocity: Vector3,
  toVelocity: Vector3,
  tick: number,
  totalTicks: number,
): Vector3 {
  const t = Math.min(1, tick / Math.max(totalTicks, 1));
  return Vector3Utils.add(
    fromVelocity,
    Vector3Utils.scale(Vector3Utils.subtract(toVelocity, fromVelocity), t),
  );
}

/**
 * 刺した瞬間に、次の重力の向きを確定します（反発）。
 * - offset: プレイヤーの胸位置 − アンカーブロック中心
 * - currentDir: 今の重力の向き（適用中の重力場の向き。真上・真下・水平のいずれか）
 *
 * 1. offset が落下方向の正面（-currentDir）から reverseConeDeg 以内なら逆向き（-currentDir）
 * 2. それ以外は、offset から落下方向の正面へ向かう成分を除いたベクトルを、
 *    縦（真上・真下）か水平（ブロックから自分の方へまっすぐ）にそろえる
 *    （前方のブロックなら直角に曲がり、後方のブロックなら同じ向きか斜め前方）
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
  return toVerticalOrHorizontal(remaining, reverseDir);
}

/**
 * 空中で重力場の影響を受けているときの、次Tickの目標速度を計算します。
 * 重力は実際の重力 gravity を加え、空気抵抗は縦方向をバニラと同じにし、
 * 水平方向は打ち消しの強さに応じてバニラの水平抵抗から field.drag へ補間します。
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
