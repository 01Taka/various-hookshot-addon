import { Vector3 } from "@minecraft/server";
import {
  BaseHookshotDefinition,
  BaseHookshotState,
  RaycastGraceCapable,
} from "../../types";

export const ANTI_GRAVITY_HOOKSHOT_ID = "anti_gravity";

export interface AntiGravityPhysicsConfig {
  /** カスタム重力の大きさ (blocks/tick², 距離による減衰なし) */
  gravityMagnitude: number;
  /** 外向き速度クランプの適用ゲイン (0〜1) */
  radialCorrectionGain: number;
}

export interface AntiGravityGeneratorConfig {
  /** 反重力アンカー G の射程 (blocks) */
  maxDistance: number;
  /** W 解除後、重力変化がそのまま残る時間 (ticks) */
  residualHoldTicks: number;
  /** 維持の後、バニラ重力へ線形に戻るまでの時間 (ticks) */
  residualFadeTicks: number;
  /** G を置けなかったときの効果音ID */
  missSoundId: string;
  /** G の位置に表示するマーカーのパーティクルID */
  markerParticleId: string;
  /** マーカーの描画間隔 (ticks) */
  markerIntervalTicks: number;
}

export interface AntiGravityExtendConfig {
  /** Shift 押下中にワイヤーを伸ばす速度 (blocks/tick) */
  speed: number;
  /** 伸ばせる最大の長さ (blocks, W の射程を超えてよい) */
  maxLength: number;
  /**
   * ワイヤー長が実距離をこの値以上上回っている間は伸ばさない (blocks)。
   * 落下より速く伸ばしてたるみ続けるのを防ぎ、重力方向への懸垂下降として制御させる。
   */
  maxSlack: number;
  /** 伸ばしている間の効果音ID */
  soundId: string;
  /** 効果音の再生間隔 (ticks) */
  soundIntervalTicks: number;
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

/**
 * 反重力アンカー G の状態。
 * W（フックショットのアクティブ状態）を外しても残るため、アクティブ状態の外にプレイヤーごとに保存する。
 */
export interface AntiGravityGeneratorState {
  location: Vector3;
  dimensionId: string;
  /** G を置いたブロックの座標（消失検知用） */
  blockLocation: Vector3;
  /** G が決める重力方向 = G を置いた面に向かう向き（面の外向き法線の逆、単位ベクトル） */
  gravityDir: Vector3;
  /** W 解除後の重力維持（残留エネルギー） */
  residual?: {
    /** 解除時点の重力方向（単位ベクトル） */
    gravityDir: Vector3;
    /** 解除からの経過 tick */
    elapsedTicks: number;
  };
  /** マーカー・インジケーター描画の経過Tick */
  renderTicks: number;
}

/** フックショットのアクティブ状態 = ワイヤーアンカー W の接続状態 */
export interface AntiGravityHookshotState
  extends BaseHookshotState<typeof ANTI_GRAVITY_HOOKSHOT_ID> {
  /** 前Tickに Jump が押されていたか（Space の立ち上がり検出用） */
  jumpHeld?: boolean;
  /** インジケーター描画の経過Tick */
  indicatorTicks?: number;
  /** ワイヤーを伸ばしている間の効果音の経過Tick */
  extendSoundTicks?: number;
}

export interface AntiGravityHookshotDefinition
  extends BaseHookshotDefinition<
      typeof ANTI_GRAVITY_HOOKSHOT_ID,
      AntiGravityHookshotState
    >,
    RaycastGraceCapable {
  /** 最小ロープ長 (blocks) */
  minRopeLength: number;
  /** G 設置・移動時の効果音ID */
  gravityShiftSoundId: string;
  physics: AntiGravityPhysicsConfig;
  extend: AntiGravityExtendConfig;
  generator: AntiGravityGeneratorConfig;
  indicator: AntiGravityIndicatorConfig;
}
