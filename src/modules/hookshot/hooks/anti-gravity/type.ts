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
  /**
   * バニラ重力を完全に打ち消し、速度の反発が起きる円柱の半径 (blocks)。
   * 円柱の軸はアンカーブロック中心から重力の向きへ伸びる
   */
  cylinderRadius: number;
  /** 同じ円柱の長さ (blocks) */
  cylinderLength: number;
  /** 円柱の表面から、バニラ重力の打ち消しが 0 になるまでの距離 (blocks) */
  fadeDistance: number;
  /** 重力場の重力の大きさ (blocks/tick²)。距離に関係なくどこでも効く */
  gravityMagnitude: number;
  /** 円柱の中での全軸共通の空気抵抗（打ち消しの強さに応じてバニラの水平抵抗と補間する） */
  drag: number;
  /** 反発で速度を新しい重力の向きへ曲げるのにかける時間 (ticks)。0 で瞬時（1 tick） */
  redirectTicks: number;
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
  /** 反発で速度を曲げたときの効果音ID */
  redirectSoundId: string;
  /** 胸位置から重力方向へ並べる点の数・間隔・開始距離・描画間隔 */
  indicatorDotCount: number;
  indicatorDotSpacing: number;
  indicatorStartOffset: number;
  indicatorIntervalTicks: number;
}

/** 重力場（切り替え待ち・適用中で共通）。ディメンションはエンジンの状態の anchor が持つ */
export interface AntiGravityField {
  /** アンカーブロックの中心（円柱の軸の始点） */
  center: Vector3;
  /** アンカーブロックの座標（消失検知用） */
  blockLocation: Vector3;
  /** 重力の向き（真上・真下、または水平面上の任意の向きの単位ベクトル）。円柱の軸の向きでもある */
  gravityDir: Vector3;
}

/** 反発（切り替えの瞬間に速度を新しい重力の向きへ曲げる）の進行状態 */
export interface AntiGravityRedirect {
  /** 曲げ始める前の速度 */
  fromVelocity: Vector3;
  /** 曲げ終わったときの速度（速さはそのまま、向きは新しい重力の向き） */
  toVelocity: Vector3;
  /** 適用済みの tick 数 */
  elapsedTicks: number;
}

/**
 * エンジンのアクティブ状態として保持する反重力の状態。
 * anchor は最後に撃ったアンカーブロックの中心（HUD の距離表示・ディメンション判定に使う）。
 */
export interface AntiGravityHookshotState
  extends BaseHookshotState<typeof ANTI_GRAVITY_HOOKSHOT_ID> {
  /** 適用中の重力場 */
  active?: AntiGravityField;
  /** ラグ中（切り替え待ち）の重力場 */
  pending?: AntiGravityField & { elapsedTicks: number };
  /** 反発で速度を曲げている途中の状態 */
  redirect?: AntiGravityRedirect;
  /** 適用中の重力場の演出の経過Tick */
  renderTicks: number;
}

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
