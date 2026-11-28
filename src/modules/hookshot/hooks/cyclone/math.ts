import { Vector3Utils } from "@minecraft/math";
import { Vector3 } from "@minecraft/server";
import { EPSILON } from "../../constants";
import { CyclonePhysicsConfig } from "./type";

export interface CycloneFrame {
  axialDist: number;
  perpDist: number;
  radialDir: Vector3;
  tangentDir: Vector3;
  angleRad: number;
  windFactor: number;
  isCutoff: boolean;
}

/**
 * 中心軸 N に直交する任意の基準単位ベクトルを1つ生成します。
 */
export function getFallbackPerpDir(axisNormal: Vector3): Vector3 {
  const ref =
    Math.abs(axisNormal.y) < 0.9 ? { x: 0, y: 1, z: 0 } : { x: 1, y: 0, z: 0 };
  return Vector3Utils.normalize(Vector3Utils.cross(axisNormal, ref));
}

/**
 * 突入時の速度（または視線方向）から中心軸 N まわりの回転方向符号 (+1 / -1) を決定します。
 */
export function resolveCycloneSpinSign(
  axisNormal: Vector3,
  radialDir: Vector3,
  velocity: Vector3,
  viewDir: Vector3,
  deadzone: number,
): number {
  const baseTangent = Vector3Utils.normalize(
    Vector3Utils.cross(axisNormal, radialDir),
  );
  const velSwirl = Vector3Utils.dot(velocity, baseTangent);
  if (Math.abs(velSwirl) > deadzone) {
    return velSwirl >= 0 ? 1 : -1;
  }
  const viewSwirl = Vector3Utils.dot(viewDir, baseTangent);
  if (Math.abs(viewSwirl) > EPSILON) {
    return viewSwirl >= 0 ? 1 : -1;
  }
  return 1;
}

/**
 * 中心軸からの角度 theta に応じた風の減衰係数 (1.0 -> 0.0) を計算します。
 */
export function calculateCycloneWindFactor(
  angleRad: number,
  startAngleRad: number,
  cutoffAngleRad: number,
): number {
  if (angleRad <= startAngleRad) return 1.0;
  if (angleRad >= cutoffAngleRad) return 0.0;
  const t =
    (angleRad - startAngleRad) / Math.max(EPSILON, cutoffAngleRad - startAngleRad);
  const remain = 1 - t;
  return remain * remain;
}

/**
 * 現在のプレイヤー位置と中心軸 N から、軸方向距離・垂直距離・角度・風の減衰係数を評価します。
 */
export function evaluateCycloneFrame(
  playerPos: Vector3,
  anchor: Vector3,
  axisNormal: Vector3,
  spinSign: number,
  lastPerpDir: Vector3,
  physics: CyclonePhysicsConfig,
): CycloneFrame {
  const rel = Vector3Utils.subtract(playerPos, anchor);
  const axialDist = Vector3Utils.dot(rel, axisNormal);
  const perpVec = Vector3Utils.subtract(
    rel,
    Vector3Utils.scale(axisNormal, axialDist),
  );
  const perpDist = Vector3Utils.magnitude(perpVec);

  const radialDir =
    perpDist > EPSILON
      ? Vector3Utils.scale(perpVec, 1 / perpDist)
      : Vector3Utils.normalize(lastPerpDir);

  const rawTangent = Vector3Utils.cross(axisNormal, radialDir);
  const tangentMag = Vector3Utils.magnitude(rawTangent);
  const tangentDir =
    tangentMag > EPSILON
      ? Vector3Utils.scale(rawTangent, spinSign / tangentMag)
      : getFallbackPerpDir(axisNormal);

  const angleRad = Math.atan2(perpDist, axialDist);
  const isCutoff = angleRad >= physics.cutoffAngleRad;
  const windFactor = calculateCycloneWindFactor(
    angleRad,
    physics.attenuationStartAngleRad,
    physics.cutoffAngleRad,
  );

  return {
    axialDist,
    perpDist,
    radialDir,
    tangentDir,
    angleRad,
    windFactor,
    isCutoff,
  };
}

/**
 * 加速度＋最高速度モデルに基づき、1 tick 分の風の推進インパルス（重力は打ち消さない）を計算します。
 */
export function calculateCycloneWindImpulseWithAxis(
  velocity: Vector3,
  axisNormal: Vector3,
  frame: CycloneFrame,
  centripetalForce: number,
  physics: CyclonePhysicsConfig,
): Vector3 {
  if (frame.isCutoff || frame.windFactor <= EPSILON) {
    return { x: 0, y: 0, z: 0 };
  }

  const effectiveAngle = Math.max(physics.minAngleGuardRad, frame.angleRad);
  const invAngle = 1 / effectiveAngle;

  // 3.1 旋回（角速度・接線方向）の最高速度と加速度
  const maxSwirlSpeed =
    frame.windFactor *
    Math.min(physics.maxSwirlSpeedCap, physics.swirlMaxSpeedGain * invAngle);
  const swirlAccel =
    frame.windFactor *
    Math.min(physics.maxSwirlAccelCap, physics.swirlAccelGain * invAngle);

  const vSwirl = Vector3Utils.dot(velocity, frame.tangentDir);
  const nextSwirl =
    vSwirl < maxSwirlSpeed
      ? Math.min(maxSwirlSpeed, vSwirl + swirlAccel)
      : maxSwirlSpeed + (vSwirl - maxSwirlSpeed) * (1 - physics.excessSpeedDecay);

  // 3.1 法線方向（上昇・推進）の最高速度と加速度（現在の旋回速度に比例）
  const refSwirl = Math.max(0, nextSwirl);
  const maxAxialSpeed =
    frame.windFactor *
    Math.min(physics.maxAxialSpeedCap, refSwirl * physics.axialMaxSpeedRatio);
  const axialAccel =
    frame.windFactor *
    Math.min(physics.maxAxialAccelCap, refSwirl * physics.axialAccelRatio);

  const vAxial = Vector3Utils.dot(velocity, axisNormal);
  const nextAxial =
    vAxial < maxAxialSpeed
      ? Math.min(maxAxialSpeed, vAxial + axialAccel)
      : maxAxialSpeed + (vAxial - maxAxialSpeed) * (1 - physics.excessSpeedDecay);

  // 4.1 向心力 vs 遠心力（急激な角度縮小による遠心力増大で外向きに吹っ飛ぶ）
  const vRadial = Vector3Utils.dot(velocity, frame.radialDir);
  const centrifugalAccel =
    (refSwirl * refSwirl) /
    Math.max(frame.perpDist, physics.minCentrifugalRadius);
  const netRadialAccel =
    frame.windFactor * (centrifugalAccel - centripetalForce);
  const nextRadial = vRadial + netRadialAccel;

  const targetVel: Vector3 = {
    x:
      frame.tangentDir.x * nextSwirl +
      axisNormal.x * nextAxial +
      frame.radialDir.x * nextRadial,
    y:
      frame.tangentDir.y * nextSwirl +
      axisNormal.y * nextAxial +
      frame.radialDir.y * nextRadial,
    z:
      frame.tangentDir.z * nextSwirl +
      axisNormal.z * nextAxial +
      frame.radialDir.z * nextRadial,
  };

  // 重力成分は打ち消さず、速度差分だけをインパルスとして加算する
  return Vector3Utils.subtract(targetVel, velocity);
}
