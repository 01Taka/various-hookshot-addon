import { Vector3Utils } from "@minecraft/math";
import { Vector3 } from "@minecraft/server";
import { EPSILON } from "../../constants";
import { CyclonePhysicsConfig } from "./type";

export interface CycloneFrame {
  /** アンカーから見た法線方向距離 */
  axialDist: number;
  /** 中心軸からの垂直距離（実際の回転半径） */
  perpDist: number;
  radialDir: Vector3;
  tangentDir: Vector3;
}

export interface CycloneColumn {
  /** 風柱が全力で働く法線方向距離 */
  fullHeight: number;
  /** 風柱の上限となる法線方向距離 */
  maxHeight: number;
  /** 現在位置での風柱の減衰係数 (1.0 -> 0.0) */
  heightFactor: number;
  /** 上限高度を超えた */
  isAbove: boolean;
  /** 減衰帯（全力高度〜上限高度）にいる */
  isInFade: boolean;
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
 * 現在のプレイヤー位置と中心軸 N から、法線方向距離・回転半径・動径/接線方向を評価します。
 */
export function evaluateCycloneFrame(
  playerPos: Vector3,
  anchor: Vector3,
  axisNormal: Vector3,
  spinSign: number,
  lastPerpDir: Vector3,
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

  return { axialDist, perpDist, radialDir, tangentDir };
}

/**
 * 目標半径から半径スケール（基本半径 / 目標半径 のべき）を計算します。
 * 絞るほど大きくなり、風柱の高さ・法線方向の加速度・最高速度に掛かります。
 */
export function calculateRadiusScale(
  targetRadius: number,
  physics: CyclonePhysicsConfig,
): number {
  const raw = Math.pow(
    physics.baseRadius / Math.max(EPSILON, targetRadius),
    physics.radiusScaleExponent,
  );
  return Math.max(physics.minRadiusScale, Math.min(physics.maxRadiusScale, raw));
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
 * 半径スケールで伸びた風柱と、現在位置での減衰状態を評価します。
 */
export function evaluateCycloneColumn(
  axialDist: number,
  radiusScale: number,
  physics: CyclonePhysicsConfig,
): CycloneColumn {
  const fullHeight = physics.columnFullHeight * radiusScale;
  const maxHeight = physics.columnMaxHeight * radiusScale;
  const heightFactor = calculateCycloneHeightFactor(
    axialDist,
    fullHeight,
    maxHeight,
  );
  const isAbove = axialDist >= maxHeight;
  const isInFade = !isAbove && axialDist > fullHeight;
  return { fullHeight, maxHeight, heightFactor, isAbove, isInFade };
}

/**
 * 角運動量と現在の回転半径から、接線速度と遠心加速度を計算します。
 */
export function calculateSwirlKinematics(
  angularMomentum: number,
  perpDist: number,
  physics: CyclonePhysicsConfig,
): { swirlSpeed: number; centrifugalAccel: number } {
  const r = Math.max(physics.minCalcRadius, perpDist);
  const swirlSpeed = angularMomentum / r;
  return { swirlSpeed, centrifugalAccel: (swirlSpeed * swirlSpeed) / r };
}

/**
 * 限界までの近さ（遠心加速度 / 保持力）を計算します。
 * 現在の半径に加え、先読み半径（絞っている間は目の半径、それ以外は目標半径）での値も見て、
 * 大きい方を返します。絞り切る前に「このエネルギーでは目まで持たない」ことが分かるようにするためです。
 */
export function calculateCycloneLimitRatio(
  angularMomentum: number,
  perpDist: number,
  targetRadius: number,
  isNarrowing: boolean,
  grip: number,
  physics: CyclonePhysicsConfig,
): number {
  const current = calculateSwirlKinematics(
    angularMomentum,
    perpDist,
    physics,
  ).centrifugalAccel;
  const ahead = calculateSwirlKinematics(
    angularMomentum,
    isNarrowing
      ? physics.eyeRadius
      : Math.max(targetRadius, physics.eyeRadius),
    physics,
  ).centrifugalAccel;
  return Math.max(current, ahead) / Math.max(EPSILON, grip);
}

/**
 * 段階A（旋回フェーズ）の1tick分のインパルスを計算します。
 * - 接線: 角運動量で決まる接線速度へ合わせる
 * - 半径: 目標半径へバネで引き寄せる（遠心力による飛び出しは別途しきい値で判定）
 * - 法線: 風の基本推進＋接線速度比例の推進へ加速（半径スケール倍）
 * いずれも風柱の減衰係数で弱まり、重力は打ち消さない。
 */
export function calculateCycloneSwirlImpulse(
  velocity: Vector3,
  axisNormal: Vector3,
  frame: CycloneFrame,
  angularMomentum: number,
  targetRadius: number,
  radiusScale: number,
  heightFactor: number,
  physics: CyclonePhysicsConfig,
): Vector3 {
  if (heightFactor <= EPSILON) return { x: 0, y: 0, z: 0 };

  const { swirlSpeed } = calculateSwirlKinematics(
    angularMomentum,
    frame.perpDist,
    physics,
  );

  const vSwirl = Vector3Utils.dot(velocity, frame.tangentDir);
  const nextSwirl = vSwirl + (swirlSpeed - vSwirl) * heightFactor;

  const vRadial = Vector3Utils.dot(velocity, frame.radialDir);
  const springRadial = Math.max(
    -physics.maxRadialSpeed,
    Math.min(
      physics.maxRadialSpeed,
      (targetRadius - frame.perpDist) * physics.radiusSpring,
    ),
  );
  // 1tick分の接線移動は半径を外側へ押し広げる（離散ステップのドリフト）ため、
  // 移動後の半径がバネの目標どおりになる半径方向速度を逆算する
  const goalRadius = Math.max(0, frame.perpDist + springRadial);
  const radialForGoal =
    Math.sqrt(Math.max(0, goalRadius * goalRadius - nextSwirl * nextSwirl)) -
    frame.perpDist;
  const nextRadial = vRadial + (radialForGoal - vRadial) * heightFactor;

  // 半径スケールは旋回（エネルギー）由来の推進にだけ掛かる。
  // 絞るだけでは速くならず、エネルギーを持ち込んだ分だけ強く押し上げる
  const maxAxialSpeed =
    heightFactor *
    Math.min(
      physics.axialSpeedCap * radiusScale,
      physics.axialBaseSpeed +
        radiusScale * Math.abs(swirlSpeed) * physics.axialSpeedRatio,
    );
  const axialAccel = heightFactor * radiusScale * physics.axialAccel;
  const excessDecay = physics.excessSpeedDecay * heightFactor;

  const vAxial = Vector3Utils.dot(velocity, axisNormal);
  const nextAxial =
    vAxial < maxAxialSpeed
      ? Math.min(maxAxialSpeed, vAxial + axialAccel)
      : maxAxialSpeed + (vAxial - maxAxialSpeed) * (1 - excessDecay);

  const targetVel = composeVelocity(
    frame,
    axisNormal,
    nextSwirl,
    nextRadial,
    nextAxial,
  );
  return Vector3Utils.subtract(targetVel, velocity);
}

/**
 * 段階B（大砲フェーズ）の1tick分のインパルスを計算します。
 * 確定直後の1tickは現在の速さをすべて法線方向へ変換し、以降は風柱の中で法線方向へ加速します。
 * 最高速度は確定時の速さに比例する（目まで持ち込んだエネルギーが大きいほど速い）。
 * 横方向の速度は打ち消し、軸と平行に飛ばします。
 */
export function calculateCycloneCannonImpulse(
  velocity: Vector3,
  axisNormal: Vector3,
  isFireTick: boolean,
  entrySpeed: number,
  radiusScale: number,
  heightFactor: number,
  physics: CyclonePhysicsConfig,
): Vector3 {
  const vAxial = Vector3Utils.dot(velocity, axisNormal);
  const maxSpeed = Math.min(
    physics.cannonSpeedCap,
    entrySpeed * physics.cannonSpeedMultiplier,
  );
  let nextAxial: number;
  if (isFireTick) {
    nextAxial = Math.min(maxSpeed, Math.max(vAxial, entrySpeed));
  } else if (heightFactor > EPSILON) {
    nextAxial = Math.min(
      Math.max(maxSpeed, vAxial),
      vAxial + physics.cannonAccel * radiusScale * heightFactor,
    );
  } else {
    return { x: 0, y: 0, z: 0 };
  }
  const targetVel = Vector3Utils.scale(axisNormal, nextAxial);
  return Vector3Utils.subtract(targetVel, velocity);
}

function composeVelocity(
  frame: CycloneFrame,
  axisNormal: Vector3,
  swirl: number,
  radial: number,
  axial: number,
): Vector3 {
  return {
    x:
      frame.tangentDir.x * swirl +
      frame.radialDir.x * radial +
      axisNormal.x * axial,
    y:
      frame.tangentDir.y * swirl +
      frame.radialDir.y * radial +
      axisNormal.y * axial,
    z:
      frame.tangentDir.z * swirl +
      frame.radialDir.z * radial +
      axisNormal.z * axial,
  };
}
