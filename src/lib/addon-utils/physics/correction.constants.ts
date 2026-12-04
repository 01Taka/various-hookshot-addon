/**
 * 補助定数：バニラの物理（physics.constants.ts・player-physics.ts）の上にのせる、実機で測った補正と判定のしきい値。
 *
 * ここに置くもの：
 * - 実機の計測から決めた補正（続けて加えたときの損失など）
 * - 読み取り・計算のしきい値（古い読み取りの判定、ゼロとみなす量、インパルスの上限）
 * ここに置かないもの：
 * - バニラの物理の値（重力・抗力・効き）：physics.constants.ts・player-physics.ts
 * - 機能ごとの調整値（ホールドのゲインなど）：それぞれの設定の既定値
 *
 * 値を変えたら、理由と計測を note/docs/hold-control/motion-test-results.md に書く。
 */

// ---------------------------------------------------------------- 続けて加えたときの損失

/**
 * 空中で、前の tick にも縦へインパルスを加えていると、インパルスがこれだけ弱くなる（下向きの片寄りとして効く）。
 * physscan verify・rholdscan で約 0.003、motiontest 1-1 で 3.2（×1000）。
 * 止まっているときの重力の打ち消しが 0.0816（= 0.0784 + 0.0032）になる（hold.ts・player-axis-model.ts の holdGravityBias）。
 */
export const VERTICAL_CONSECUTIVE_LOSS = 0.0032;

/**
 * 空中で、前の tick にも同じ水平の軸へインパルスを加えていると、インパルスがこれだけ弱くなる（向きと逆）。
 * motiontest 1-1 で +2.2・+2.3（×1000）。振り子（2-1）の実機の減り方 ×0.843 は、理想のエンジンにこの損失を入れると
 * ちょうど同じになる（入れないと ×0.893）。solver が v1.0.471 から補正している。
 */
export const HORIZONTAL_CONSECUTIVE_LOSS = 0.0023;

// ---------------------------------------------------------------- 古い読み取り

/**
 * 速度の読み取りがこれより大きいのに位置が前の tick とまったく同じなら、古い読み取り（サーバーがクライアントの位置を
 * 受け取れなかった tick）とみなす (blocks/tick)。MotionSystem・HoldController・RobustHoldController・hover-precise・motiontest で共通。
 */
export const STALE_READING_MIN_SPEED = 0.001;

/** 古い読み取りを、前の tick に狙った速度で予測して置き換える最大の連続 tick 数（MotionSystem・hover-precise） */
export const STALE_PREDICT_MAX_TICKS = 5;

// ---------------------------------------------------------------- MotionSystem の計算

/** 1 tick に加えるインパルスの大きさの上限の既定値（MotionSolveOptions.maxImpulse の省略時） */
export const MOTION_MAX_IMPULSE = 10;

/** これ以下のインパルスは 0 とみなす（介入したか・前の tick に加えたかの判定） */
export const MOTION_IMPULSE_EPS = 1e-9;

/** 制約の計算で 0 とみなす量（球の中心からの距離・直す量） */
export const MOTION_CONSTRAINT_EPS = 1e-9;

/** これより短いベクトルは正規化せず 0 にする */
export const VECTOR_NORMALIZE_EPS = 1e-12;

/** 向き付きの抗力（along/across）で、軸の成分がこれより大きい世界の軸を「沿う向き」とみなす */
export const DRAG_ALONG_AXIS_MIN_COMPONENT = 0.5;

// ---------------------------------------------------------------- その他の読み取り・計算

/** 逆算で 0 で割らないための抗力の下限（calculateVelocityImpulse） */
export const MIN_DRAG_FACTOR = 0.0001;

/** 立っているブロックを調べるときに、足元からどれだけ下を見るか (blocks) */
export const FLOOR_PROBE_DEPTH = 0.01;
