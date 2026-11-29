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
  const speed = Vector3Utils.magnitude(currentVelocity);

  // 重力軸によって減衰の効き方が変わらないよう、空気抵抗は全軸共通にする
  const vPred = predictTickPhysicsWithGravityVector({
    velocity: currentVelocity,
    gravity: Vector3Utils.scale(gravityDir, physics.gravityMagnitude),
    drag: getAirDrag(speed),
  });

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

/**
 * 着弾面の外向き法線から、アンカーが刺さっているブロックの座標を求めます。
 */
export function getAnchorBlockLocation(
  anchor: Vector3,
  normal: Vector3,
): Vector3 {
  return {
    x: Math.floor(anchor.x - normal.x * 0.5),
    y: Math.floor(anchor.y - normal.y * 0.5),
    z: Math.floor(anchor.z - normal.z * 0.5),
  };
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
