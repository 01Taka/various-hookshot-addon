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
 * 反重力アンカー G とワイヤーアンカー W から重力方向（G→W の単位ベクトル）を求めます。
 * G がない、または G と W が重なっている場合はバニラ重力の向きを返します。
 */
export function resolveGravityDir(
  generator: Vector3 | undefined,
  wireAnchor: Vector3,
): Vector3 {
  if (!generator) return VANILLA_GRAVITY_DIR;
  const { dir, distance } = getDirectionAndDistance(generator, wireAnchor);
  return distance < EPSILON ? VANILLA_GRAVITY_DIR : dir;
}

/**
 * W 解除後の重力維持中の重力方向ベクトル（長さ 0〜1 の補間結果）を求めます。
 * 解除時点の重力方向からバニラ重力の向きへ、経過 tick に応じて線形に移り変わります。
 */
export function calculateResidualGravityDir(
  gravityDir: Vector3,
  remainingTicks: number,
  totalTicks: number,
): Vector3 {
  const s = 1 - Math.max(0, Math.min(1, remainingTicks / Math.max(totalTicks, 1)));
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
