import { Vector3 } from "@minecraft/server";
import { BaseHookshotDefinition, BaseHookshotState } from "../../types";

export const ANTI_GRAVITY_HOOKSHOT_ID = "anti_gravity";

export interface AntiGravityFieldConfig {
  /** 刺してから重力が切り替わるまでのラグ (ticks) */
  lagTicks: number;
  /** 逆向き（今の重力と反対）になる角度の範囲 (度)。ほぼ真下に刺した場合だけ逆向きになる */
  reverseConeDeg: number;
  /** 一定の強さで効く範囲 (blocks, アンカーブロック中心からの距離) */
  fullStrengthRadius: number;
  /** そこから強さが 0 まで弱まる距離 (blocks) */
  fadeDistance: number;
  /** 重力の大きさ (blocks/tick²) */
  gravityMagnitude: number;
  /** 重力場の中での全軸共通の空気抵抗（強さに応じてバニラの水平抵抗と補間する） */
  drag: number;
}

export interface AntiGravityCooldownConfig {
  /** アイテムのクールダウンカテゴリ（アイテムの minecraft:cooldown と一致させる） */
  category: string;
  /** 撃つたびに課すクールダウン (ticks, lagTicks 以上にする) */
  ticks: number;
}

export interface AntiGravityEffectsConfig {
  /** アンカー・インジケーターに使うパーティクルID */
  particleId: string;
  /** ラグ中のチャージ音（ピッチを上げながら鳴らす） */
  chargeSoundId: string;
  /** チャージ音の再生間隔 (ticks) */
  chargeSoundIntervalTicks: number;
  /** チャージ音の開始・終了ピッチ */
  chargePitchFrom: number;
  chargePitchTo: number;
  /** 重力が切り替わった瞬間の効果音ID */
  switchSoundId: string;
  /** 切り替わった瞬間にはじける粒子の数 */
  switchBurstCount: number;
  /** 重力場の中心マーカー・重力方向インジケーターの描画間隔 (ticks) */
  fieldRenderIntervalTicks: number;
  /** 胸位置から重力方向へ並べる点の数・間隔・開始距離 */
  indicatorDotCount: number;
  indicatorDotSpacing: number;
  indicatorStartOffset: number;
}

/** 重力場（切り替え待ち・適用中で共通） */
export interface AntiGravityField {
  dimensionId: string;
  /** アンカーブロックの中心 */
  center: Vector3;
  /** アンカーブロックの座標（消失検知用） */
  blockLocation: Vector3;
  /** 重力の向き（6方向のいずれかの単位ベクトル） */
  gravityDir: Vector3;
}

/** プレイヤーごとの反重力状態（エンジンのアクティブ状態とは独立） */
export interface AntiGravityPlayerState {
  /** 適用中の重力場 */
  active?: AntiGravityField;
  /** ラグ中（切り替え待ち）の重力場 */
  pending?: AntiGravityField & { elapsedTicks: number };
  /** マーカー・インジケーター描画の経過Tick */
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
