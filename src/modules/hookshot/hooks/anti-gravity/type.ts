import { Vector3 } from "@minecraft/server";
import type { MotionSituation } from "../../../../core/physics/motion/types";
import { BaseHookshotDefinition, BaseHookshotState } from "../../types";

export const ANTI_GRAVITY_HOOKSHOT_ID = "anti_gravity";

/** 飛んでいる装置・重力場・体の重力を持つ余韻エフェクトの種類ID */
export const ANTI_GRAVITY_FIELD_EFFECT_ID = "antiGravity.field";

export interface AntiGravityFieldConfig {
  /** 円柱が最大の半径まで広がる時間 (ticks)。広がりきっても解除はしない */
  radiusGrowTicks: number;
  /** 展開した瞬間の円柱の半径 (blocks) */
  cylinderRadiusMin: number;
  /** 効果時間の終わりの円柱の半径 (blocks) */
  cylinderRadiusMax: number;
  /**
   * 円柱の広がり方の EaseOut の強さ p。半径の進み具合を 1 − (1 − t/T)^p とする
   * （1 で線形、大きいほど最初に速く広がり、終わりに向けて遅くなる）
   */
  cylinderRadiusEasePower: number;
  /**
   * 重力場が効く高さの範囲を、最高高度・最低高度からこのブロック数だけ内側にする（整数）。
   * その面に平面のパーティクルを描いて、効果が切れる位置を見せる（最高高度以上・最低高度未満にはパーティクルが出ない）
   */
  heightLimitInset: number;
  /** 右クリックで回収してから重力場が消えるまで (ticks)。この間も重力場は効いている */
  dismissTicks: number;
  /** 初めて円柱に入ったときの円柱の半径がこれ以下なら反発する (blocks) */
  redirectMaxRadius: number;
}

/**
 * 投げた装置（直線で飛び、カウントダウンの後に展開する）
 */
export interface AntiGravityDeviceConfig {
  /** 飛ぶ速さ (blocks/tick) */
  speed: number;
  /** 飛翔猶予: 投げてから効果音付き猶予に入るまで (ticks)。先にブロックに当たったら、その時点で効果音付き猶予に入る */
  flightTicks: number;
  /** 効果音付き猶予: チャージ音を鳴らしてから展開するまで (ticks)。この間も（当たっていなければ）飛び続ける */
  chargeTicks: number;
  /**
   * 飛ぶ向き以外の速度の空気抵抗（0〜1）。投げたときにのったプレイヤーの速度のうち横向きの成分が、1 tick ごとに (1 − crossDrag) 倍になる。
   * 飛ぶ向きに沿った速さは減らない
   */
  crossDrag: number;
  /**
   * 展開直前の自動操作の tick 数。当たっていなければ、展開の autopilotTicks tick 前に、装置の向きと曲がっている勢い
   * （直前の tick に曲がった分のまま autopilotTicks tick 曲がり続けた向き。extrapolateTurn）で
   * 軸の向きを決め（前に展開した向きと同じなら、それを避けた向き）、長押しを効かせず、軸の向きへ均等に曲げて
   * 最後の tick を軸と同じ直線の上で飛ばす（曲がった分だけ、軸は狙いからずれる）
   */
  autopilotTicks: number;
  /** 自動操作の最後の tick の速さ (blocks/tick。飛ぶ向きの速さがこれより速ければそのまま) */
  autopilotFinalSpeed: number;
  /**
   * 自動操作に入る前に当たったとき、展開する重力の向きを決める軌跡の最後の tick 数
   * （この間に進んだ向きに一番平行な軸。投げてからの tick がこれより少なければ、あるだけ）
   */
  directionSampleTicks: number;
  /** 投げた右クリックを押し続けている間、視点の向きへ飛ぶ向きを変えるか */
  steerWhileHeld: boolean;
  /** 押し続けている間に、飛ぶ向きが 1 tick に曲がる最大の角度 (度)。視点の向きとの差がこれより大きければ、この角度ずつ近づく */
  steerMaxDegPerTick: number;
}

export interface AntiGravityBodyConfig {
  /** 円柱の外で、体の重力が 100% のまま保たれる時間 (ticks) */
  holdTicks: number;
  /** その後、体の重力がバニラ重力へ弱まる時間 (ticks) */
  fadeTicks: number;
  /** 重力の大きさ (blocks/tick²) */
  gravityMagnitude: number;
  /** 重力の軸の空気抵抗 */
  dragAlongGravity: number;
  /** 重力の軸以外の空気抵抗 */
  dragAcrossGravity: number;
  /**
   * 状況ごとの落ちる速さ（空中に対する倍率）。数を返すと、その状況では重力を空中の倍率倍にし、
   * 重力の軸の抵抗を空中のままにする（止まった所から落ちると、どの時点でも空中の倍率倍の速さになる）。
   * 重力の軸以外の抵抗は媒質に合わせる。undefined なら媒質に合わせて換算する（バニラの水中らしい重さと抵抗）。
   */
  fallSpeedScale: (situation: MotionSituation) => number | undefined;
}

export interface AntiGravityHoverConfig {
  /** 床の面から浮く基準の高さ (blocks)。床・天井・壁で共通 */
  height: number;
  /** Jump を押している間に上がる最大の高さ (blocks) */
  heightMax: number;
  /** エリトラ滑空中に Jump を押している間に上がる最大の高さ (blocks) */
  glidingHeightMax: number;
  /** Shift を押している間に下がる最小の高さ (blocks) */
  heightMin: number;
  /** Jump・Shift を押している間・離した後に、1 tick に変わる高さ (blocks) */
  heightStep: number;
  /** エリトラ滑空中の 1 tick あたりの高さ変化 (blocks) */
  glidingHeightStep: number;
  /** 高さのずれを戻す強さ k */
  spring: number;
  /** 揺れを止める強さ c */
  damping: number;
  /** 浮く力の上限 f_max (blocks/tick²) */
  maxAccel: number;
  /** エリトラ滑空中の浮く力の上限 f_max (blocks/tick²) */
  glidingMaxAccel: number;
  /** 浮く高さより先に面を探す距離 (blocks) */
  probeExtra: number;
  /** 段差付近で床面を切り替えるために必要な水平移動マージン (blocks) */
  stepMargin: number;
  /** 段差を見つけてから、動かなくても床面を切り替えるまでの tick 数（止まったままブロックを置いたとき用） */
  stepSwitchTicks: number;
  /** 床までの距離を測る正八角形の半径の最大・最小 (blocks)。Shift を押している間 min へ縮む */
  probeRadiusMax: number;
  probeRadiusMin: number;
  /** 八角形の半径が 1 tick に変わる量 (blocks) */
  probeRadiusStep: number;
}

/** 空中での採掘速度の低下（1/5）を打ち消す採掘速度上昇の効果 */
export interface AntiGravityMiningConfig {
  /** 採掘速度上昇の効果の強さ（amplifier。レベル − 1） */
  hasteAmplifier: number;
  /** 毎 tick 付け直す効果の長さ (ticks)。付け直しをやめると、この時間で自然に切れる */
  hasteDurationTicks: number;
}

/**
 * 自前の移動（体の重力で浮いている間、バニラの移動を軸だけ変えて置き換える）
 */
export interface AntiGravityMovementConfig {
  /** 体の重力がある間、バニラの移動（WASD）を止めて自前の移動に置き換えるか */
  disableVanillaMovement: boolean;
  /** 自前の移動の加速度 (blocks/tick²)。バニラの空中のダッシュ */
  accel: number;
  /** getMovementVector().x が左で +1 か */
  inputXIsLeft: boolean;
}

/**
 * 速度の上限（ワープ。v6 §6.10）: 重力の向きの速さがしきい値を超えたら、軸に沿ってアンカーの面へテレポートして重力場を解除する
 */
export interface AntiGravityWarpConfig {
  /** 重力の向きの速さ v_N がこれ以上の間、ワープのタイマーを進める (blocks/tick)。エアロベストでは変えない */
  speed: number;
  /** v_N がしきい値のこの割合を超えたら、HUD で予告する（音は鳴らさない。音はしきい値を超えてからのタイマーで鳴らす） */
  warnRatio: number;
  /**
   * v_N がしきい値以上のまま続いた tick 数がこれに達したらワープする。しきい値を下回るとリセットし、
   * 新しい重力場に初めて入ったときもリセットする
   */
  holdTicks: number;
  /**
   * 重力場が加速させる v_N の上限 (blocks/tick)。超えた分は減速させない（空気抵抗だけ）。
   * しきい値と同じだと、速度のぶれでタイマーがリセットされかねないので、しきい値より大きくする
   */
  speedCap: number;
  /** ワープ先が埋まっていたら、後ろ（重力の逆向き）→ 前（重力の向き）へこのブロック数まで空きを探す */
  searchBlocks: number;
  /**
   * 予告の音。しきい値を超えてからの時間（タイマー）で、holdTicks を (warnBeats + 1) 等分したタイミングに
   * warnBeats 回、等間隔で鳴らす。その次のタイミング（holdTicks）でワープする
   */
  warnSoundId: string;
  /** 予告の音の回数（ワープはその次の拍） */
  warnBeats: number;
  warnPitch: number;
  /** ワープの音・パーティクル（テレポート元と先で出す） */
  soundId: string;
  particleId: string;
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
  /** 体の円・床の面の点に使うパーティクルID（専用。寿命 1 tick で毎 tick 描く） */
  indicatorParticleId: string;
  /** 円柱の範囲を示す円に使うパーティクルID（描画間隔の間残る寿命） */
  ringParticleId: string;
  /** 軸の直線に使うパーティクルID（描画間隔の間残る寿命） */
  lineParticleId: string;
  /** 軸の直線を描く長さ (blocks)。範囲の中心（プレイヤーの位置を進む向きへずらしたもの）から前後に半分ずつ描く */
  lineLength: number;
  /** 流れる円を描く範囲の長さ (blocks)。範囲の中心（プレイヤーの位置を進む向きへずらしたもの）から前後に半分ずつ描く */
  ringLength: number;
  /**
   * 軸の直線・流れる円を描く範囲の中心を、プレイヤーの位置から、軸に沿った速さでこの tick 数進む分だけ進む向きへずらす
   * （getLookaheadAlong）
   */
  axisLookaheadTicks: number;
  /** ずらす量の上限（範囲の長さの半分に対する割合。1 未満で、プレイヤーは範囲の中に残る） */
  axisLookaheadMaxRatio: number;
  lineSpacing: number;
  lineIntervalTicks: number;
  ringSpacing: number;
  /** 軸に沿った円が重力の向き（アンカーの方）へ流れる速さ (blocks/tick) */
  ringFlowSpeed: number;
  /** 1つの円の粒子数 */
  ringPointCount: number;
  ringIntervalTicks: number;
  /**
   * アンカーの面（TP の面）に落とす自分の影: 胸を軸に沿って面へ写した点を中心に、shadowDotCount 点の円を毎 tick 描く。
   * 面までの距離で近さ（getPlaneShadowCloseness。shadowNearDistance で 1、shadowFarDistance で 0）を決め、
   * 円の半径を shadowRadiusFar（遠い）から shadowRadiusNear（近い）へ小さくし、色を遠い色から近い色へ変える
   * （パーティクルの Molang: variable.shadow_closeness）。円柱の中にいるときだけ描く
   */
  shadowParticleId: string;
  shadowDotCount: number;
  shadowRadiusNear: number;
  shadowRadiusFar: number;
  shadowNearDistance: number;
  shadowFarDistance: number;
  /**
   * 円の粒子の大きさ (blocks)。円の半径が cylinderRadiusMin で Min、cylinderRadiusMax で Max になり、
   * その間は半径に比例して大きくする（遠くからでも見えるように）
   */
  ringParticleSizeMin: number;
  ringParticleSizeMax: number;
  /**
   * 展開・回収の待ち時間の音。待ち時間が始まってから chargeSoundIntervalTicks ごとに、chargeNoteSemitones の音を
   * 1 つずつ鳴らす（展開は低い順、回収は高い順）。音の高さは chargeBaseSemitone からの半音の数（getCountdownNotePitch）
   */
  chargeSoundId: string;
  chargeSoundIntervalTicks: number;
  chargeBaseSemitone: number;
  chargeNoteSemitones: readonly number[];
  /** 展開した瞬間の効果音ID */
  switchSoundId: string;
  /** 反発の効果音ID */
  redirectSoundId: string;
  /** 接近ブレーキが働き始めた瞬間の効果音ID・ピッチ */
  brakeSoundId: string;
  brakeSoundPitch: number;
  /** 右クリックで回収・取り消ししたときの効果音ID */
  retrieveSoundId: string;
  /**
   * 同じ向きに続けて展開できない制限がある（前に展開した向きの記録がある）装置の、軌跡と先頭の色。
   * 制限がない（着地後など、好きな向きに展開できる）装置は ballistic.trail.color
   */
  deviceRestrictedColor: { r: number; g: number; b: number; a: number };
  /** 効果が切れる最高高度の面以上で投げようとしたときの効果音（投げられない） */
  throwBlockedSoundId: string;
  /** 自動操作で、前に展開した向きを避けて別の向きへ強制で曲げたときの効果音 */
  deployAxisForcedSoundId: string;
  /** 今の軌跡のまま展開すると前に展開した向きと同じになるとき、装置の先頭を揺らす大きさ (blocks) と周期 (ticks) */
  deviceWobbleAmplitude: number;
  deviceWobblePeriodTicks: number;
  /**
   * 向きに制限がある装置の、先頭の近くの軌跡を描き直す tick 数。描いた部分を毎 tick 描き直し、
   * 先頭の青紫からいつもの紫へ近づけて、グラデーションにする
   */
  deviceGradientTicks: number;
  /** 円柱（影響範囲）の外に出たときの効果音ID */
  fieldExitSoundId: string;
  /** 円柱外の効果音を連続で鳴らさないためのクールダウン (ticks) */
  fieldExitSoundCooldownTicks: number;
  /**
   * 効果が切れる高さの面（heightLimitInset）に描く平面。プレイヤーの真上・真下の、半径 heightLimitPlaneRadius の円の中に、
   * heightLimitPlaneSpacing ごとの格子の点を、境界の点と同じパーティクル・間隔（boundaryDetailIntervalTicks）で、大きさ heightLimitPlaneSize で描く。
   * プレイヤーの胸からその面までが heightLimitPlaneShowDistance 以内のときだけ描く
   */
  heightLimitPlaneRadius: number;
  heightLimitPlaneSpacing: number;
  heightLimitPlaneShowDistance: number;
  heightLimitPlaneSize: number;
  /**
   * 境界の近くの詳しい点: 重力場の円柱の側面・効果が切れる高さの面までの距離が boundaryDetailShowDistance 以内のとき、
   * 胸から境界へ垂直に伸ばした直線のまわり半径 boundaryDetailRadius（最大。boundaryDetailFullDistance を参照）の範囲
   * （その直線を軸にした円柱と境界の交わる面）に、
   * boundaryDetailSpacing ごとの格子の点を、boundaryDetailIntervalTicks ごとに描く。範囲の大きさは
   * boundaryDetailFullDistance より近ければ変わらないので、それより近づいても点は増えない。パーティクルは専用（寿命は描く間隔と同じ）で、大きさは目からの距離に応じて
   * boundaryDetailSize（近く）から boundaryDetailFarSize（boundaryDetailShowDistance）まで大きくする (blocks)
   */
  boundaryDetailParticleId: string;
  boundaryDetailRadius: number;
  boundaryDetailShowDistance: number;
  /**
   * 範囲の半径は、境界までの距離が boundaryDetailShowDistance で 0、boundaryDetailFullDistance で boundaryDetailRadius
   * になるよう広げる（近づくほど広がる。これより近ければ最大のまま）
   */
  boundaryDetailFullDistance: number;
  boundaryDetailSpacing: number;
  /** 境界の点・高さの面の平面を描き直す間隔 (ticks)。anti_gravity_boundary の寿命（max_lifetime）と同じにする */
  boundaryDetailIntervalTicks: number;
  boundaryDetailSize: number;
  boundaryDetailFarSize: number;
  /** 体の円の点の数・半径 (blocks)。描画間隔は体の円・床の面の点で共通 */
  indicatorDotCount: number;
  indicatorRadius: number;
  indicatorIntervalTicks: number;
  /** 体の円の中心の、足元からの高さ (blocks) */
  indicatorHeight: number;
  /** 重力が横向きのとき、体の円の中心を床の側（N の向き）へずらす距離 (blocks) */
  indicatorSideOffset: number;
  /** 床の面の点を、面から浮かせる距離 (blocks) */
  floorIndicatorLift: number;
  /** 八角形の、床に乗っていない点に使う薄いパーティクルID（寿命 1 tick で毎 tick 描く） */
  indicatorFaintParticleId: string;
  /** 点が床から外れてから、乗り直しても薄いまま保つ tick 数（縁ぎりぎりでのちらつき防止） */
  supportHoldTicks: number;
}

/** アンカーと、展開した瞬間に確定した重力の向き */
export interface AntiGravityFieldPlacement {
  /** 円柱の軸が通る点（装置が展開した位置。ブロックに当たったら当たった点。グリッドにそろえない） */
  center: Vector3;
  /**
   * ワープ用のアンカーのマスの中心（ブロックに当たったらそのブロック、空中なら展開した点を含むマス。空気になっても消えない）。
   * ワープ先の面はこのマスで決める（TP 後に埋まらないよう、ワープはグリッドに沿わせる）
   */
  warpAnchorCenter: Vector3;
  /** 重力の向き N（東西南北上下の6方向の単位ベクトル。アンカーブロックの方を向く） */
  gravityDir: Vector3;
}

/** 投げた装置（飛んでいる・当たってカウントダウン中） */
export interface AntiGravityDevice {
  /** 今の位置 */
  position: Vector3;
  /** 飛ぶ向き（単位ベクトル）。展開の向きはこれで決める。当たったら、当たる直前の向きのまま */
  direction: Vector3;
  /** 1 tick 前の飛ぶ向き。direction との差が、直前の tick に曲がった分（曲がっている勢い。自動操作の軸を決めるのに使う） */
  previousDirection: Vector3;
  /** 速度 (blocks/tick)。投げたときのプレイヤーの速度がのり、飛ぶ向き以外の成分は空気抵抗で減る */
  velocity: Vector3;
  /** 投げてからの経過 tick */
  elapsedTicks: number;
  /** ブロックに当たった tick（elapsedTicks の値）。当たっていなければ undefined */
  landedAtTicks?: number;
  /** 当たったブロックの座標（ワープ用のアンカーのマス） */
  landedBlock?: Vector3;
  /**
   * 最後の数 tick（device.directionSampleTicks）の位置（古い順。投げた位置を含む）。展開する重力の向きを、
   * この間に進んだ向きで決める（getTrajectoryGravityDir）。当たった後は増えない
   */
  path: Vector3[];
  /** 展開直前の自動操作に入った瞬間に決めた軸の向き（入っていなければ undefined）。展開の向きはこれ */
  autopilotAxis?: Vector3;
  /** 投げた右クリックを押し続けていて、向きを変えられる間 true（一度離したら false のまま） */
  steering: boolean;
  /** 投げたときのホットバーの位置（耐久値の消費に使う） */
  slotIndex: number;
  /** 前の tick のプレイヤーの位置（テレポートを見つけて、装置も同じだけずらす） */
  lastPlayerLocation: Vector3;
}

/** 展開した重力場（体の重力を満タンにする円柱） */
export interface AntiGravityActiveField extends AntiGravityFieldPlacement {
  /** 展開してからの経過 tick */
  elapsedTicks: number;
  /** この重力場に初めて入ったか（浮く高さを戻す・反発は初回だけ） */
  entered: boolean;
  /** 前の tick に円柱の中にいたか（外に出た瞬間の効果音判定用） */
  wasInside?: boolean;
  /** 円柱外効果音のクールダウン残り (ticks) */
  exitSoundCooldownTicks?: number;
  /** 一度でも描いたか（展開した瞬間は、描く間隔を待たずに軸と円を描く） */
  rendered?: boolean;
  /** 右クリックで回収してからの経過 tick（回収していなければ undefined）。dismissTicks で消える */
  dismissElapsedTicks?: number;
}

/** 体の重力（場所によらない。円柱の中では満タンに保たれる） */
export interface AntiGravityBody {
  /** 重力の向き N */
  gravityDir: Vector3;
  /** 円柱の外に出てからの経過 tick（円柱の中では 0） */
  elapsedTicks: number;
  /** 今の浮く高さ (blocks)。Jump・Shift で変わる */
  hoverHeight: number;
  /** 前の tick に接近ブレーキが働いていたか（効果音を働き始めの1回にするため） */
  wasBraking: boolean;
  /** 床までの距離を測る正八角形の今の半径 (blocks。なければ probeRadiusMax)。Shift で縮む */
  probeRadius?: number;
  /** 自前の移動で前の tick に使った「前」の向き（向きが決まらない tick に使う） */
  moveForward?: Vector3;
  /** この tick に測った床の面までの距離 (blocks。面がなければ Infinity)。床の面の点に使う */
  floorDistance?: number;
  /** 床までの距離を測る点（外側 8 点・内側 4 点）ごとの、薄く描く残り tick 数（0 なら床に乗っているので濃く描く） */
  probeFaintTicks?: number[];
  /** 体の重力を満タンにした重力場のワープ用のアンカーのマスの中心（ワープ先の面の位置。撃ち直しても変えない） */
  anchorCenter: Vector3;
  /** 段差付近でのぶれ防止用に現在採用している床面の軸座標 */
  stableFloorCoord?: number;
  /** 段差を検出してから stepMargin 以上移動したかを測る基準位置 */
  stepSwitchOrigin?: Vector3;
  /** 段差を検出してからの tick 数（stepSwitchTicks に達したら切り替える） */
  stepSwitchTicks?: number;
}

/** 余韻エフェクト antiGravity.field の data */
export interface AntiGravityFieldEffectData {
  device?: AntiGravityDevice;
  field?: AntiGravityActiveField;
  body?: AntiGravityBody;
  /** v_N がワープのしきい値以上のまま続いている tick 数（ワープのタイマー） */
  warpTimerTicks?: number;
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
    AntiGravityHookshotState,
    "ballistic",
    "custom"
  > {
  /** 着弾時の効果音ID */
  hitSoundId: string;
  device: AntiGravityDeviceConfig;
  field: AntiGravityFieldConfig;
  body: AntiGravityBodyConfig;
  hover: AntiGravityHoverConfig;
  brake: AntiGravityBrakeConfig;
  mining: AntiGravityMiningConfig;
  movement: AntiGravityMovementConfig;
  warp: AntiGravityWarpConfig;
  effects: AntiGravityEffectsConfig;
}
