import { Vector3 } from "@minecraft/server";
import { BaseHookshotDefinition, BaseHookshotState } from "../../types";

export const ANTI_GRAVITY_HOOKSHOT_ID = "anti_gravity";

export interface AntiGravityFieldConfig {
  /**
   * 刺してから重力が切り替わるまでのラグ (ticks)。
   * クールダウンも同じ長さにし、クールダウン表示が消える瞬間に重力が切り替わるようにする。
   */
  lagTicks: number;
  /** 逆向き（今の重力と反対）になる角度の範囲 (度)。ほぼ真下に刺した場合だけ逆向きになる */
  reverseConeDeg: number;
  /** 最大の強さで効く円柱の半径 (blocks)。円柱の軸はアンカーブロック中心から重力の向きへ伸びる */
  cylinderRadius: number;
  /** 最大の強さで効く円柱の長さ (blocks) */
  cylinderLength: number;
  /** 円柱の表面から強さが 0 まで弱まる距離 (blocks) */
  fadeDistance: number;
  /** 重力の大きさ (blocks/tick²) */
  gravityMagnitude: number;
  /** 重力場の中での全軸共通の空気抵抗（強さに応じてバニラの水平抵抗と補間する） */
  drag: number;
}

export interface AntiGravityCooldownConfig {
  /** アイテムのクールダウンカテゴリ（アイテムの minecraft:cooldown と一致させる） */
  category: string;
}

export interface AntiGravityEffectsConfig {
  /** 軸の直線・胸の重力方向インジケーターに使うパーティクルID（短寿命） */
  particleId: string;
  /** 円柱の範囲を示す円に使うパーティクルID（描画間隔の間残る寿命） */
  ringParticleId: string;
  /** 軸の直線の粒子間隔 (blocks) */
  lineSpacing: number;
  /** 軸の直線の描画間隔 (ticks) */
  lineIntervalTicks: number;
  /** 円を置く軸方向の間隔 (blocks) */
  ringSpacing: number;
  /** 1つの円の粒子数 */
  ringPointCount: number;
  /** 円の描画間隔 (ticks) */
  ringIntervalTicks: number;
  /** ラグ中のチャージ音（ピッチを上げながら鳴らす） */
  chargeSoundId: string;
  /** チャージ音の再生間隔 (ticks) */
  chargeSoundIntervalTicks: number;
  /** チャージ音の開始・終了ピッチ */
  chargePitchFrom: number;
  chargePitchTo: number;
  /** 重力が切り替わった瞬間の効果音ID */
  switchSoundId: string;
  /** 胸位置から重力方向へ並べる点の数・間隔・開始距離・描画間隔 */
  indicatorDotCount: number;
  indicatorDotSpacing: number;
  indicatorStartOffset: number;
  indicatorIntervalTicks: number;
}

/** 重力場（切り替え待ち・適用中で共通） */
export interface AntiGravityField {
  dimensionId: string;
  /** アンカーブロックの中心（円柱の軸の始点） */
  center: Vector3;
  /** アンカーブロックの座標（消失検知用） */
  blockLocation: Vector3;
  /** 重力の向き（6方向のいずれかの単位ベクトル）。円柱の軸の向きでもある */
  gravityDir: Vector3;
}

/** プレイヤーごとの反重力状態（エンジンのアクティブ状態とは独立） */
export interface AntiGravityPlayerState {
  /** 適用中の重力場 */
  active?: AntiGravityField;
  /** ラグ中（切り替え待ち）の重力場 */
  pending?: AntiGravityField & { elapsedTicks: number };
  /** 演出の経過Tick */
  renderTicks: number;
}

/** エンジンのアクティブ状態は使わない（ワイヤー・ロッドなし）。型の整合のためだけに定義する */
export type AntiGravityHookshotState = BaseHookshotState<
  typeof ANTI_GRAVITY_HOOKSHOT_ID
>;

export interface AntiGravityHookshotDefinition
  extends BaseHookshotDefinition<
    typeof ANTI_GRAVITY_HOOKSHOT_ID,
    AntiGravityHookshotState
  > {
  /** 着弾時の効果音ID */
  hitSoundId: string;
  field: AntiGravityFieldConfig;
  cooldown: AntiGravityCooldownConfig;
  effects: AntiGravityEffectsConfig;
}
