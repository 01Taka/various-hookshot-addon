/**
 * 物理演算に必要な定数：バニラの物理（physics.constants.ts・player-physics.ts）の上にのせる、実機で測った補正と、
 * 読み取り・計算を正しく行うためのしきい値。変えると、予測した動きと実機が合わなくなる（遊びやすさの調整には使わない）。
 *
 * ここに置くもの：
 * - 実機の計測から決めた補正（続けて加えたときの損失）
 * - 読み取りのしきい値（古い読み取りの判定、足元のブロックの見方）
 * - 計算で 0 とみなす量・0 で割らないための下限
 * ここに置かないもの：
 * - 安全・バランスのために決めた値（インパルスの上限・予測の長さ・点保持の強さなど）：tuning.constants.ts
 * - バニラの物理の値（重力・抗力・効き）：physics.constants.ts・player-physics.ts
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
 * ちょうど同じになる（入れないと ×0.893）。solver が v1.0.471 から補正し、v1.0.474 で実機 ×0.901（理想 ×0.894）になった。
 */
export const HORIZONTAL_CONSECUTIVE_LOSS = 0.0023;

// ---------------------------------------------------------------- 古い読み取り

/**
 * 速度の読み取りがこれより大きいのに位置が前の tick とまったく同じなら、古い読み取り（サーバーがクライアントの位置を
 * 受け取れなかった tick）とみなす (blocks/tick)。MotionSystem・HoldController・RobustHoldController・hover-precise・motiontest で共通。
 */
export const STALE_READING_MIN_SPEED = 0.001;

/**
 * 古い読み取りの tick に、クライアントで何が起きているかの見方。
 * - "skip"：クライアントはその tick の物理を進めていない。位置・速度は読んだまま（前の新しい読み取りのまま）で、
 *   その後に加えたインパルスは、次にクライアントが進める 1 tick にまとめて効く
 * - "show"：クライアントは進めていて、サーバーに届かなかっただけ。前の tick に狙った速度で動いたと予測する
 *
 * motiontest 2-6（v1.0.476・v1.0.477）：古い読み取りの後の tick だけ、予測した位置が上へ +78〜+100 ずれる
 * （予測なしの tick は −8〜−35）。ゲームの外のミニエンジンで「skip」の古い読み取りを作ると、同じ大きさ（+81〜+108）になり、
 * 2-4 の超え・2-1 の減り方の実機だけのずれも同じ形で出る。
 * v1.0.478 で実機で並べて比べ、3 つとも "skip"：予測した tick の後の位置の差 show 127.7・skip 6.5、次の速度の差 表示だけ 89.8・飛ばした 21.7、
 * 古い読み取りの後のずれは「古い tick に進まない」（23.8、見方なし 122.5）。v1.0.479 から "skip"
 * （MotionSolveOptions.staleReadingModel で切り替えられる。motiontest 2-4・2-6 は "show" も並べて回し続ける）。
 */
export const STALE_READING_MODEL: "skip" | "show" = "skip";

/**
 * 水中で、前の tick にも同じ軸へインパルスを加えていると、インパルスがこれだけ強くなる（向きと同じ。空中の損失と逆）。
 * motiontest 1-1 の水中（期待 − 実測、向きをそろえた値）：v1.0.476 縦 −3.1・横 −2.9、v1.0.477 −3.3・−3.1、v1.0.478 −2.0・−3.1
 * （標準誤差 0.4〜0.7）。solver が v1.0.479 から補正している。
 */
export const WATER_CONSECUTIVE_GAIN = 0.003;

// ---------------------------------------------------------------- 計算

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
