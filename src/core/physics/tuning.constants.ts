/**
 * システム要件の定数：物理を正しく計算するためではなく、安全・遊びやすさ・バランスのために決めた値。
 * 変えても物理の計算は正しいままで、動きの硬さ・追従の速さ・安全側への寄せ方が変わる。
 *
 * ここに置くもの：
 * - 安全のための上限（1 tick のインパルスの上限、予測を信じる長さ）
 * - 計算の回数（制約のくり返し）
 * - 既定の戻り方（点保持の強さ・速さ）
 * ここに置かないもの：
 * - 物理演算に必要な定数（実機で測った補正・読み取りのしきい値・計算の 0 とみなす量）：correction.constants.ts
 * - バニラの物理の値：physics.constants.ts・player-physics.ts
 * - 機能ごとの設定（フックショットの config.ts、HoldController・RobustHoldController の設定の既定値）：それぞれの設定
 */

// ---------------------------------------------------------------- 安全のための上限

/**
 * 1 tick に加えるインパルスの大きさの上限の既定値（MotionSolveOptions.maxImpulse の省略時）。
 * 目標や制約の計算が外れたときに、プレイヤーを遠くへ飛ばさないため。
 */
export const MOTION_MAX_IMPULSE = 10;

/**
 * 古い読み取りを、前の tick に狙った速度で予測して置き換える最大の連続 tick 数（MotionSystem・hover-precise）。
 * 長いほど同期の遅れに強いが、壁に押しつけて本当に止まっているときに予測がずれ続ける。
 */
export const STALE_PREDICT_MAX_TICKS = 5;

// ---------------------------------------------------------------- 計算の回数

/** 制約がいくつもあるときに、満たし合うまでくり返す回数の既定値（MotionSolveOptions.constraintIterations の省略時） */
export const CONSTRAINT_ITERATIONS = 3;

// ---------------------------------------------------------------- 既定の戻り方（点保持）

/** 位置の誤差 1 ブロックあたり、何ブロック/tick の速度で戻すか（proportional・DEFAULT_HOLD_CONFIG） */
export const HOLD_POSITION_GAIN = 0.2;

/** 戻る速度の上限 (blocks/tick)（proportional・DEFAULT_HOLD_CONFIG） */
export const HOLD_MAX_SPEED = 0.5;

/** 目標速度との差を 1 tick で詰める割合（proportional・DEFAULT_HOLD_CONFIG。1 で全部詰めると同期の遅れで揺れ続ける） */
export const HOLD_VELOCITY_GAIN = 0.5;

// ---------------------------------------------------------------- 媒質ごとの目標の速さ

/**
 * 目標で引っ張るフックショットの速さを、媒質ごとに何倍にするかの既定値（mediumSpeedScale）。
 * 書いていない状況（空気・地面・滑空・はしご・氷）は 1。遊びやすさで決めた値で、実機で調整する。
 * - 水・溶岩：抵抗の強い媒質らしく遅くする（溶岩は水より遅く）
 * - クモの巣・粉雪：バニラで速度に掛かる倍率（MEASURED_PLAYER_STUCK の水平）に合わせる
 */
export const MEDIUM_SPEED_SCALE = {
  water: 0.5,
  lava: 0.3,
  cobweb: 0.25,
  powder_snow: 0.9,
} as const;
