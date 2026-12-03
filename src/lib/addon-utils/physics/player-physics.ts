/**
 * 計測で確かめたプレイヤーの縦の物理（Bedrock）。
 *
 * インパルスを加えない自由落下で、1 tick の速度の変化は v' = drag·v + offset になる。
 * 計測コマンド /various_hookshot_addon:gravity で、どれも 2 回以上・残差 0.0001 以下で一致した
 * （詳細は note/docs/hold-control/physics.md）。
 *
 * MINECRAFT_DRAG（physics.constants.ts）は計測前の仮の値なので、ここでは使わない。
 *
 * 水平の抗力とインパルスの効きは physscan で計測した（空中・空中＋低速落下・水中・水中＋低速落下、各 38 回）。
 * - 水平の抗力：空中 0.91（低速落下でも同じ）、水中 0.8。地面 0.546 はマグネットの吸着の MagTrace（十数組）
 * - インパルスの効き：どの状態でも、縦・水平とも 1（v' = drag·v + offset + I。各 77〜105 回のキックで 1.000 ±0.001）
 * （止まっているときの空中の重力の打ち消しは 0.0816 のほうが合う、という rholdscan の結果とは食い違う。
 * hold.ts の holdGravityBias を参照）
 */

import type { Vector3 } from "@minecraft/server";

/** 自由落下の 1 tick の更新 v' = drag·v + offset */
export interface VerticalStep {
  /** 抗力（1 tick で速度が何倍になるか） */
  drag: number;
  /** 重力による 1 tick あたりの速度変化（下向きが負） */
  offset: number;
}

/** プレイヤーがいる媒質と、重力に効く効果 */
export interface PlayerMedium {
  inWater: boolean;
  slowFalling: boolean;
}

export const MEASURED_PLAYER_VERTICAL = {
  /** 空中: 0.98 × (v − 0.08) */
  air: { drag: 0.98, offset: -0.0784 },
  /** 低速落下で、tick の開始時の速度が 0 以下のとき: 0.98 × (v − 0.01) */
  slowFallingDescending: { drag: 0.98, offset: -0.0098 },
  /** 水中: 0.8 × v − 0.005（上昇中・落下中とも。低速落下は効かない） */
  water: { drag: 0.8, offset: -0.005 },
} as const satisfies Record<string, VerticalStep>;

/**
 * その tick の縦の物理を返します。
 * 低速落下は、tick の開始時の速度 vy が 0 以下のときだけ効きます（上昇中は空中と同じ）。
 * vy がちょうど 0 のときの扱いは未確認で、ここでは落下中として扱います。
 */
export function getPlayerVerticalStep(
  medium: PlayerMedium,
  vy: number,
): VerticalStep {
  if (medium.inWater) return MEASURED_PLAYER_VERTICAL.water;
  if (medium.slowFalling && vy <= 0) {
    return MEASURED_PLAYER_VERTICAL.slowFallingDescending;
  }
  return MEASURED_PLAYER_VERTICAL.air;
}

/** 計測した水平の物理（水中以外） */
export const MEASURED_PLAYER_HORIZONTAL = {
  /** 空中の抗力 */
  airDrag: 0.91,
  /** 地面の抗力（摩擦 0.6 × 0.91）。どちらになるかは、動いた後に地面にいるかで決まるらしい */
  groundDrag: 0.546,
  /** 水中の抗力（低速落下でも同じ） */
  waterDrag: 0.8,
  /** インパルスの効き */
  impulseEfficiency: 1,
} as const;

/** 縦のインパルスの効き（どの状態でも 1） */
export const MEASURED_PLAYER_VERTICAL_IMPULSE_EFFICIENCY = 1;

/** 1 軸の 1 tick の更新 v' = drag·v + offset + efficiency·I */
export interface PlayerAxisStep {
  drag: number;
  offset: number;
  efficiency: number;
}

/** その tick の 1 tick の更新（水平と縦） */
export interface PlayerStep {
  horizontal: PlayerAxisStep;
  vertical: PlayerAxisStep;
}

/**
 * その tick の 1 tick の更新を返します。
 * @param vy tick の開始時の縦の速度（低速落下が効くかの判定に使う）
 * @param onGround 地面の摩擦にするか（ふつうは player.isOnGround。地面と空中が入れ替わる tick は外れることがある）
 */
export function getPlayerStep(
  medium: PlayerMedium,
  vy: number,
  onGround: boolean,
): PlayerStep {
  const v = getPlayerVerticalStep(medium, vy);
  const vertical = {
    drag: v.drag,
    offset: v.offset,
    efficiency: MEASURED_PLAYER_VERTICAL_IMPULSE_EFFICIENCY,
  };
  if (medium.inWater) {
    return {
      horizontal: {
        drag: MEASURED_PLAYER_HORIZONTAL.waterDrag,
        offset: 0,
        efficiency: MEASURED_PLAYER_HORIZONTAL.impulseEfficiency,
      },
      vertical,
    };
  }
  return {
    horizontal: {
      drag: onGround
        ? MEASURED_PLAYER_HORIZONTAL.groundDrag
        : MEASURED_PLAYER_HORIZONTAL.airDrag,
      offset: 0,
      efficiency: MEASURED_PLAYER_HORIZONTAL.impulseEfficiency,
    },
    vertical,
  };
}

/**
 * インパルスを加えないときの、次の tick の速度（抗力と重力だけ）を返します。
 */
export function predictPlayerFreeVelocity(
  velocity: Vector3,
  medium: PlayerMedium,
  onGround: boolean,
): Vector3 {
  const { horizontal: h, vertical: v } = getPlayerStep(medium, velocity.y, onGround);
  return {
    x: h.drag * velocity.x,
    y: v.drag * velocity.y + v.offset,
    z: h.drag * velocity.z,
  };
}
