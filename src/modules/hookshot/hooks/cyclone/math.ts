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
  /** 角度による減衰係数 (1.0 -> 0.0) */
  angleFactor: number;
  /** 風柱の高さ（法線方向距離）による減衰係数 (1.0 -> 0.0) */
  heightFactor: number;
  /** 実際に風へ掛かる総合減衰係数 (angleFactor * heightFactor) */
  windFactor: number;
  /** カットオフ角を超えて渦の外縁から外れた */
  isCutoff: boolean;
  /** 風柱の上限高度を超えた */
  isAboveColumn: boolean;
  /** 風柱の減衰帯（全力高度〜上限高度）にいる */
  isInColumnFade: boolean;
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
 * 風柱の法線方向距離に応じた減衰係数 (1.0 -> 0.0) を計算します。
 * 全力高度までは 1.0、そこから上限高度に向けて二次カーブで 0.0 へ落ちます。
 */
export function calculateCycloneHeightFactor(
  axialDist: number,
  fullHeight: number,
  maxHeight: number,
): number {
  if (axialDist <= fullHeight) return 1.0;
  if (axialDist >= maxHeight) return 0.0;
  const t = (axialDist - fullHeight) / Math.max(EPSILON, maxHeight - fullHeight);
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
  const angleFactor = calculateCycloneWindFactor(
    angleRad,
    physics.attenuationStartAngleRad,
    physics.cutoffAngleRad,
  );
  const heightFactor = calculateCycloneHeightFactor(
    axialDist,
    physics.columnFullHeight,
    physics.columnMaxHeight,
  );
  const isAboveColumn = axialDist >= physics.columnMaxHeight;
  const isInColumnFade = !isAboveColumn && axialDist > physics.columnFullHeight;
  const windFactor = angleFactor * heightFactor;

  return {
    axialDist,
    perpDist,
    radialDir,
    tangentDir,
    angleRad,
    angleFactor,
    heightFactor,
    windFactor,
    isCutoff,
    isAboveColumn,
    isInColumnFade,
  };
}

/**
 * ブレーキの浮力係数 (1.0 -> 0.0) を計算します。
 * 一定時間は全力で浮き、その後時間切れに向けて弱まり、渦の外縁（風が弱い所）でも弱まります。
 */
export function calculateCycloneHoverSupport(
  brakeTicks: number,
  windFactor: number,
  physics: CyclonePhysicsConfig,
): number {
  let timeSupport = 1.0;
  if (brakeTicks >= physics.hoverMaxTicks) {
    timeSupport = 0.0;
  } else if (brakeTicks > physics.hoverHoldTicks) {
    timeSupport =
      1 -
      (brakeTicks - physics.hoverHoldTicks) /
        Math.max(EPSILON, physics.hoverMaxTicks - physics.hoverHoldTicks);
  }
  const windSupport = Math.min(
    1,
    windFactor / Math.max(EPSILON, physics.hoverWindThreshold),
  );
  return timeSupport * windSupport;
}

/**
 * 渦の目の強さ (0.0 -> 1.0) を計算します。
 * 角度が目の外壁より内側に入るほど強くなり、さらに Jump で向心力をデフォルトより
 * 上げている割合に比例します（無入力では目は開かない）。
 */
export function calculateCycloneEyeFactor(
  angleRad: number,
  centripetalForce: number,
  physics: CyclonePhysicsConfig,
): number {
  if (angleRad >= physics.eyeOuterAngleRad) return 0.0;
  const angleT =
    angleRad <= physics.eyeCoreAngleRad
      ? 1.0
      : (physics.eyeOuterAngleRad - angleRad) /
        Math.max(EPSILON, physics.eyeOuterAngleRad - physics.eyeCoreAngleRad);
  const jumpT = Math.max(
    0,
    Math.min(
      1,
      (centripetalForce - physics.defaultCentripetal) /
        Math.max(EPSILON, physics.maxCentripetal - physics.defaultCentripetal),
    ),
  );
  return angleT * jumpT;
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
  brake?: { brakeTicks: number },
): Vector3 {
  if (frame.isCutoff || frame.isAboveColumn || frame.windFactor <= EPSILON) {
    return { x: 0, y: 0, z: 0 };
  }

  const effectiveAngle = Math.max(physics.minAngleGuardRad, frame.angleRad);
  const invAngle = 1 / effectiveAngle;

  // 3.5 渦の目: 旋回を法線方向の推進へ変換する（ブレーキ中は開かない）
  const eye = brake
    ? 0
    : calculateCycloneEyeFactor(frame.angleRad, centripetalForce, physics);
  // 風が弱い所ほど「風に対する空気抵抗」も弱く、勢いが残る
  const excessDecay = physics.excessSpeedDecay * frame.windFactor;

  // 3.1 旋回（角速度・接線方向）の最高速度と加速度
  // 4.3 ブレーキ中は旋回の最高速度を絞り、超過分は減衰で馴染ませる
  const swirlScale = brake
    ? physics.brakeSwirlScale
    : 1.0 - physics.eyeSwirlConversion * eye;
  const maxSwirlSpeed =
    swirlScale *
    frame.windFactor *
    Math.min(physics.maxSwirlSpeedCap, physics.swirlMaxSpeedGain * invAngle);
  const swirlAccel =
    frame.windFactor *
    Math.min(physics.maxSwirlAccelCap, physics.swirlAccelGain * invAngle);

  const vSwirl = Vector3Utils.dot(velocity, frame.tangentDir);
  const nextSwirl =
    vSwirl < maxSwirlSpeed
      ? Math.min(maxSwirlSpeed, vSwirl + swirlAccel)
      : maxSwirlSpeed + (vSwirl - maxSwirlSpeed) * (1 - excessDecay);

  // 3.1 法線方向（上昇・推進）の最高速度と加速度（現在の旋回速度に比例）
  //     渦の目では、削った旋回の勢いの代わりに上限・加速度が目の値へ近づく
  const refSwirl = Math.max(0, nextSwirl);
  const baseMaxAxial = Math.min(
    physics.maxAxialSpeedCap,
    refSwirl * physics.axialMaxSpeedRatio,
  );
  const baseAxialAccel = Math.min(
    physics.maxAxialAccelCap,
    refSwirl * physics.axialAccelRatio,
  );
  const maxAxialSpeed =
    frame.windFactor *
    (baseMaxAxial + (physics.eyeAxialSpeedCap - baseMaxAxial) * eye);
  const axialAccel =
    frame.windFactor *
    (baseAxialAccel + (physics.eyeAxialAccelCap - baseAxialAccel) * eye);

  const vAxial = Vector3Utils.dot(velocity, axisNormal);
  let nextAxial: number;
  if (brake) {
    // 4.3 ブレーキ: 法線方向速度を 0 へ減衰させつつ、軸方向の重力成分を浮力で打ち消す
    //     （浮力は時間切れ・渦の外縁で弱まり、尽きると沈み始める）
    const hover = calculateCycloneHoverSupport(
      brake.brakeTicks,
      frame.windFactor,
      physics,
    );
    const gravityComp = physics.gravityPerTick * axisNormal.y * hover;
    nextAxial = vAxial * (1 - physics.brakeAxialDecay) + gravityComp;
  } else {
    nextAxial =
      vAxial < maxAxialSpeed
        ? Math.min(maxAxialSpeed, vAxial + axialAccel)
        : maxAxialSpeed +
          (vAxial - maxAxialSpeed) * (1 - excessDecay);
  }

  // 4.1 向心力 vs 遠心力（急激な角度縮小による遠心力増大で外向きに吹っ飛ぶ）
  const vRadial = Vector3Utils.dot(velocity, frame.radialDir);
  const centrifugalAccel =
    (refSwirl * refSwirl) /
    Math.max(frame.perpDist, physics.minCentrifugalRadius);
  const netRadialAccel =
    frame.windFactor * (centrifugalAccel - centripetalForce);
  // 半径方向速度は風の中で減衰させ、際限なく蓄積して暴れないようにする
  const nextRadial =
    (vRadial + netRadialAccel) * (1 - physics.radialDamping * frame.windFactor);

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
