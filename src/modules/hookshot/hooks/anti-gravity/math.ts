import { Vector3Utils } from "@minecraft/math";
import { Vector3 } from "@minecraft/server";
import { EPSILON } from "../../constants";
import {
  getAirDrag,
  getDirectionAndDistance,
  getNormalComponent,
  predictTickPhysicsWithGravityVector,
} from "../../math/physics-utils";
import { AntiGravityPhysicsConfig } from "./type";

/** バニラ重力の向き */
export const VANILLA_GRAVITY_DIR: Vector3 = { x: 0, y: -1, z: 0 };

/**
 * 重力アンカー G を置いた面の外向き法線から重力方向を求めます。
 * 重力は「G を置いた面に向かって」働く一方向の一様重力で、G の位置やプレイヤーの位置には依存しません
 * （G の平面を通り過ぎても反転しない）。
 */
export function getGravityDirFromFaceNormal(faceNormal: Vector3): Vector3 {
  return Vector3Utils.scale(faceNormal, -1);
}

/**
 * 重力方向ベクトルを HUD 表示用の方角ラベルに変換します。
 */
export function getGravityDirectionLabel(gravityDir: Vector3): string {
  const ax = Math.abs(gravityDir.x);
  const ay = Math.abs(gravityDir.y);
  const az = Math.abs(gravityDir.z);
  if (ay >= ax && ay >= az) return gravityDir.y > 0 ? "上" : "下";
  if (ax >= az) return gravityDir.x > 0 ? "東" : "西";
  return gravityDir.z > 0 ? "南" : "北";
}

/**
 * W 解除後の重力維持中の重力方向ベクトル（長さ 0〜1 の補間結果）を求めます。
 * 解除から holdTicks の間（elapsedTicks = 0〜hold-1）は解除時点の重力のまま維持し、その後 fadeTicks かけて
 * バニラ重力の向きへ線形に移り変わります。
 */
export function calculateResidualGravityDir(
  gravityDir: Vector3,
  elapsedTicks: number,
  holdTicks: number,
  fadeTicks: number,
): Vector3 {
  const s = Math.max(
    0,
    Math.min(1, (elapsedTicks - holdTicks + 1) / Math.max(fadeTicks, 1)),
  );
  return Vector3Utils.add(
    Vector3Utils.scale(gravityDir, 1 - s),
    Vector3Utils.scale(VANILLA_GRAVITY_DIR, s),
  );
}

/**
 * 任意方向の重力のもとでの自由運動の目標速度を計算します（拘束なし）。
 * 空気抵抗は重力軸によって効き方が変わらないよう全軸共通にします。
 */
export function calculateFreeFallVelocity(
  currentVelocity: Vector3,
  gravity: Vector3,
): Vector3 {
  return predictTickPhysicsWithGravityVector({
    velocity: currentVelocity,
    gravity,
    drag: getAirDrag(Vector3Utils.magnitude(currentVelocity)),
  });
}

export interface AntiGravityVelocityParams {
  playerLocation: Vector3;
  currentVelocity: Vector3;
  anchor: Vector3;
  ropeLength: number;
  /** 重力方向（単位ベクトル） */
  gravityDir: Vector3;
  baumgarteFactor: number;
  physics: AntiGravityPhysicsConfig;
}

/**
 * 任意方向の重力のもとで、伸びのない剛体ワイヤー拘束を満たす目標速度を計算します。
 * 加速機能（ステアリング・パンプ・巻き取り）は持たず、重力と空気抵抗による素直な振り子のみを扱います。
 * カスタム重力を常に適用する必要があるため、たるみ中も null ではなく自由運動の予測速度を返します。
 */
export function calculateAntiGravityVelocity({
  playerLocation,
  currentVelocity,
  anchor,
  ropeLength,
  gravityDir,
  baumgarteFactor,
  physics,
}: AntiGravityVelocityParams): Vector3 {
  const vPred = calculateFreeFallVelocity(
    currentVelocity,
    Vector3Utils.scale(gravityDir, physics.gravityMagnitude),
  );

  const { dir: radial, distance: r } = getDirectionAndDistance(
    anchor,
    playerLocation,
  );
  if (r < EPSILON) return vPred;

  // たるみ判定：次Tickの予測距離がロープ長以内であれば拘束不要（カスタム重力で自由落下）
  const vn = getNormalComponent(vPred, radial);
  if (r + vn <= ropeLength) return vPred;

  // 拘束適用：ロープ長を超える外向き成分のみをゲイン付きで削る（接線方向の勢いは維持）
  const penetration = Math.max(0, r - ropeLength);
  const maxOutwardSpeed =
    penetration > 0
      ? -penetration * baumgarteFactor
      : Math.max(0, ropeLength - r);
  const excess = Math.max(0, vn - maxOutwardSpeed);
  return excess > 0
    ? Vector3Utils.subtract(
        vPred,
        Vector3Utils.scale(radial, excess * physics.radialCorrectionGain),
      )
    : vPred;
}
