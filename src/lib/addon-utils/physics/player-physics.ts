/**
 * 計測で確かめたプレイヤーの縦の物理（Bedrock）。
 *
 * インパルスを加えない自由落下で、1 tick の速度の変化は v' = drag·v + offset になる。
 * 計測コマンド /various_hookshot_addon:gravity で、どれも 2 回以上・残差 0.0001 以下で一致した
 * （詳細は note/docs/hold-control/README.md）。
 *
 * MINECRAFT_DRAG（physics.constants.ts）は計測前の仮の値なので、ここでは使わない。
 * 水平方向の抗力はまだ計測していない。
 */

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
