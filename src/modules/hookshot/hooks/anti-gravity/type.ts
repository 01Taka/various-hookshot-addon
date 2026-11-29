import { Vector3 } from "@minecraft/server";
import {
  BaseHookshotDefinition,
  BaseHookshotState,
  RaycastGraceCapable,
} from "../../types";

export const ANTI_GRAVITY_HOOKSHOT_ID = "anti_gravity";

export interface AntiGravityPhysicsConfig {
  /** カスタム重力の大きさ (blocks/tick²) */
  gravityMagnitude: number;
  /** ロープが張っているとみなす余裕 (blocks) */
  tautMargin: number;
  /** 外向き速度クランプの適用ゲイン (0〜1) */
  radialCorrectionGain: number;
}

export interface AntiGravityIndicatorConfig {
  /** 重力方向インジケーターのパーティクルID */
  particleId: string;
  /** 描画間隔 (ticks) */
  intervalTicks: number;
  /** 胸位置から重力方向へ並べる点の数 */
  dotCount: number;
  /** 点同士の間隔 (blocks) */
  dotSpacing: number;
  /** 最初の点を胸位置から離す距離 (blocks) */
  startOffset: number;
}

export interface AntiGravityHookshotState
  extends BaseHookshotState<typeof ANTI_GRAVITY_HOOKSHOT_ID> {
  /** 接続中の重力方向（着弾面の外向き法線、単位ベクトル） */
  gravityDir?: Vector3;
  /** インジケーター描画の経過Tick */
  indicatorTicks?: number;
}

export interface AntiGravityHookshotDefinition
  extends BaseHookshotDefinition<
      typeof ANTI_GRAVITY_HOOKSHOT_ID,
      AntiGravityHookshotState
    >,
    RaycastGraceCapable {
  /** 最小ロープ長 (blocks) */
  minRopeLength: number;
  /** 重力切り替え時の効果音ID */
  gravityShiftSoundId: string;
  physics: AntiGravityPhysicsConfig;
  indicator: AntiGravityIndicatorConfig;
}
