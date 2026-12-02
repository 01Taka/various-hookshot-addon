import { Vector3 } from "@minecraft/server";
import { BaseHookshotDefinition, BaseHookshotState } from "../../types";

export const ANTI_GRAVITY_HOOKSHOT_ID = "anti_gravity";

/** 重力場の一生（展開待ち → 重力場 → 残った重力）を持つ余韻エフェクトの種類ID */
export const ANTI_GRAVITY_FIELD_EFFECT_ID = "antiGravity.field";

export interface AntiGravityFieldConfig {
  /** 撃ってから重力場が展開するまで (ticks) */
  lagTicks: number;
  /** 展開してから解除まで (ticks)。円柱が最大の半径まで広がる時間 */
  durationTicks: number;
  /** 残った重力が 100% 効く時間 (ticks) */
  residualHoldTicks: number;
  /** 残った重力がバニラ重力へ弱まる時間 (ticks) */
  residualFadeTicks: number;
  /** 展開した瞬間の円柱の半径 (blocks) */
  cylinderRadiusMin: number;
  /** 効果時間の終わりの円柱の半径 (blocks) */
  cylinderRadiusMax: number;
  /** 円柱の長さ (blocks) */
  cylinderLength: number;
  /** 重力場の重力の大きさ (blocks/tick²) */
  gravityMagnitude: number;
  /** 円柱の中での、重力の軸の空気抵抗 */
  dragAlongGravity: number;
  /** 円柱の中での、重力の軸以外の空気抵抗 */
  dragAcrossGravity: number;
}

export interface AntiGravityHoverConfig {
  /** 床・天井から浮く高さ (blocks) */
  heightVertical: number;
  /** 壁から浮く高さ (blocks) */
  heightHorizontal: number;
  /** Jump で上げられる最大の高さ (blocks) */
  heightMax: number;
  /** Jump・Shift 長押しで1 tick に変わる高さ (blocks) */
  heightStep: number;
  /** 高さのずれを戻す強さ k */
  spring: number;
  /** 揺れを止める強さ c */
  damping: number;
  /** 浮く力の上限 f_max (blocks/tick²) */
  maxAccel: number;
  /** 浮く高さより先に面を探す距離 (blocks) */
  probeExtra: number;
  /** 移動している向きの少し先から測る距離 (blocks) */
  lookAheadDistance: number;
  /** 当たり判定の面の四隅から線を出す位置の内側への寄せ (blocks) */
  probeInset: number;
}

export interface AntiGravityRedirectConfig {
  /** 反発で速度を曲げる時間 (ticks) */
  ticks: number;
  /** 展開してから、反発が 100% で曲がる時間 (ticks) */
  holdTicks: number;
  /** その後、反発が 0% まで弱まる時間 (ticks) */
  fadeTicks: number;
}

export interface AntiGravityBrakeConfig {
  /** 減衰高度: 床の面までの距離がこれ以下で減速を始める (blocks) */
  height: number;
  /** 減衰速度: これを上回る v_N を、この速さまで落とす (blocks/tick) */
  speed: number;
  /** 減衰割合: 1 tick に減らす v_N の割合 */
  ratio: number;
}

export interface AntiGravityEffectsConfig {
  /** 軸の直線・胸の点に使うパーティクルID（短寿命） */
  particleId: string;
  /** 円柱の範囲を示す円に使うパーティクルID（描画間隔の間残る寿命） */
  ringParticleId: string;
  /** 軸の直線と円を描く長さ (blocks) */
  displayLength: number;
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
  chargeSoundIntervalTicks: number;
  chargePitchFrom: number;
  chargePitchTo: number;
  /** 展開した瞬間の効果音ID */
  switchSoundId: string;
  /** 反発の効果音ID */
  redirectSoundId: string;
  /** 接近ブレーキが働き始めた瞬間の効果音ID・ピッチ */
  brakeSoundId: string;
  brakeSoundPitch: number;
  /** 空振りで消したときの効果音ID */
  cancelSoundId: string;
  /** 胸位置から重力方向へ並べる点の数・間隔・開始距離・描画間隔 */
  indicatorDotCount: number;
  indicatorDotSpacing: number;
  indicatorStartOffset: number;
  indicatorIntervalTicks: number;
}

/** アンカーブロックと、撃った瞬間に確定した重力の向き */
export interface AntiGravityFieldPlacement {
  /** アンカーブロックの座標（消失検知・輪郭表示用） */
  blockLocation: Vector3;
  /** アンカーブロックの中心（円柱の軸の始点） */
  center: Vector3;
  /** 重力の向き N（東西南北上下の6方向の単位ベクトル。アンカーブロックの方を向く） */
  gravityDir: Vector3;
}

/** 展開待ち */
export interface AntiGravityPending extends AntiGravityFieldPlacement {
  /** 撃ってからの経過 tick */
  elapsedTicks: number;
}

/** 展開した重力場 */
export interface AntiGravityActiveField extends AntiGravityFieldPlacement {
  /** 展開してからの経過 tick */
  elapsedTicks: number;
  /** 今の浮く高さ (blocks)。Jump・Shift で変わる */
  hoverHeight: number;
  /** 前の tick に円柱の中にいたか */
  wasInside: boolean;
  /** この重力場の反発を使ったか */
  redirectUsed: boolean;
  /** 前の tick に接近ブレーキが働いていたか（効果音を働き始めの1回にするため） */
  wasBraking: boolean;
  /** 浮いたまま止まったときに落下距離を消したか（止まるたびに1回） */
  hoverSettledReset: boolean;
}

/** 反発（速度を重力の向きへ曲げる）の進行状態 */
export interface AntiGravityRedirect {
  fromVelocity: Vector3;
  toVelocity: Vector3;
  /** 適用済みの tick 数 */
  elapsedTicks: number;
}

/** 残った重力（場所によらない） */
export interface AntiGravityResidual {
  /** 記録した重力 G_r */
  gravity: Vector3;
  /** 記録した重力の向き（空気抵抗の軸） */
  gravityDir: Vector3;
  /** 記録してからの経過 tick */
  elapsedTicks: number;
}

/** 余韻エフェクト antiGravity.field の data */
export interface AntiGravityFieldEffectData {
  pending?: AntiGravityPending;
  field?: AntiGravityActiveField;
  redirect?: AntiGravityRedirect;
  residual?: AntiGravityResidual;
  /** 描画の経過 tick */
  renderTicks: number;
}

/**
 * 反重力フックショットは接続状態（アクティブ状態）を作らないが、定義の型のために状態の型を置く。
 */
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
  /** クールダウン (ticks)。ラグ・効果時間とは独立した固定値 */
  cooldownTicks: number;
  field: AntiGravityFieldConfig;
  hover: AntiGravityHoverConfig;
  redirect: AntiGravityRedirectConfig;
  brake: AntiGravityBrakeConfig;
  effects: AntiGravityEffectsConfig;
}
