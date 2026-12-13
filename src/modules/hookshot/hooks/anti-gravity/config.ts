import { ANTI_GRAVITY_WIRE_STYLE } from "../../../../core/render";
import {
  ANTI_GRAVITY_HOOKSHOT_ID,
  AntiGravityHookshotDefinition,
} from "./type";

/** バニラの標準重力加速度 (blocks/tick^2) */
const VANILLA_GRAVITY = 0.08;

export const ANTI_GRAVITY_ITEM_ID =
  "various_hookshot_addon:anti_gravity_hookshot";

export const antiGravityHookshotConfig: Omit<
  AntiGravityHookshotDefinition,
  "customShot" | "onBallisticLand"
> = {
  id: ANTI_GRAVITY_HOOKSHOT_ID,
  anchorMode: "blockCenter",
  cooldownCategory: "anti_gravity_hookshot",
  itemTypeId: ANTI_GRAVITY_ITEM_ID,
  // フックブレースで持ち替え中: 持ち替え中は操作しない。Shift 長押しで解除
  brace: { input: { jump: false, sneak: false }, release: "sneakHold" },
  shotType: "ballistic",
  placementType: "custom",
  // 装置は直線で飛ぶ（device）。ballistic は発射タイプの型のために残し、軌跡の見た目（trail）だけ使う
  ballistic: {
    speed: 8,
    curvatureRange: 100,
    straightDistance: 16,
    pathTolerance: 0.25,
    maxSegmentLength: 32,
    maxFlightTicks: 40,
    missSoundId: "note.bass",
    // 接続状態を作らず、持ち替えや他のフックショットと組み合わせても消えないので、着弾したときにそれらを外れにしない
    landRegardlessOfHookState: true,
    trail: {
      particleId: "various_hookshot_addon:ballistic_trail",
      color: { r: 0.72, g: 0.45, b: 1.0, a: 0.9 },
      pointSpacing: 0.5,
      trailLifetimeSeconds: 1.2,
      trailSize: 0.1,
      headSize: 0.3,
      headLifetimeSeconds: 0.1,
      nearSize: { nearScale: 0.25, nearDistance: 2, fullSizeDistance: 12 },
    },
  },
  wireStyle: ANTI_GRAVITY_WIRE_STYLE,
  shotSoundId: "crossbow.shoot",
  hitSoundId: "place.chain",
  device: {
    // 飛翔猶予と効果音付き猶予で合わせて 20 tick。止まって投げて当たらなければ約 50 ブロック先で展開する
    speed: 2.5,
    // 投げたときにのったプレイヤーの速度のうち、横向きの成分は 1 tick に 2 割減る（10 tick で約 1 割）。
    // 真横へ投げると、しばらくついてきてからだんだん遅れる
    crossDrag: 0.2,
    flightTicks: 12,
    chargeTicks: 8,
    // 軌跡の 3 tick に進んだ向きで、展開する重力の向きを決める（自動操作に入る前の 3 tick。展開の 8〜5 tick 前）
    directionSampleTicks: 3,
    // 展開の 5 tick 前から自動操作。5 tick で軸の向きへ均等に曲げ（3 tick だとカクカクする）、最後の tick だけ 7 まで加速する
    // （速さ 2.5 なら、55° 曲がると狙いから約 4.5 ブロック、同じ向きを避けて 90° 曲がると約 6.6 ブロックずれる）
    autopilotTicks: 5,
    autopilotFinalSpeed: 7,
    steerWhileHeld: true,
    // 1 tick に最大 6°（カウントダウンの 20 tick で最大 120°）
    steerMaxDegPerTick: 6,
  },
  field: {
    // 円柱が最大の半径まで広がる時間。広がりきっても解除はしない（効果時間はない）
    radiusGrowTicks: 120,
    cylinderRadiusMin: 3,
    cylinderRadiusMax: 50,
    // EaseOut（4乗）。最初は約 1.55m/tick で広がり、終わりに向けて 0 に近づく
    cylinderRadiusEasePower: 4,
    // 初めて入ったときの半径がこれ以下なら反発する（展開から約 20 tick 以内に入ったときと同じくらい）
    redirectMaxRadius: 27,
    // 最高高度・最低高度の 1 ブロック内側で効果を切る（その面に平面のパーティクルを描く）
    heightLimitInset: 1,
    // 右クリックで回収してから重力場が消えるまで（展開の効果音付き猶予と同じ長さ）
    dismissTicks: 8,
  },
  body: {
    holdTicks: 10,
    fadeTicks: 20,
    gravityMagnitude: VANILLA_GRAVITY,
    dragAlongGravity: 0.98,
    dragAcrossGravity: 0.91,
    // 空気以外の媒質では、空中に対する決まった割合の速さで落ちる（バニラの水中の沈み 終端 0.025 などは反重力には遅すぎる）。
    // 水は 2/3、ほか（溶岩・クモの巣・粉雪）は 1/3。地面・氷・はしご・滑空は空気なので換算のまま
    fallSpeedScale: (situation) => {
      switch (situation) {
        case "water":
          return 2 / 3;
        case "lava":
        case "cobweb":
        case "powder_snow":
          return 1 / 3;
        default:
          return undefined;
      }
    },
  },
  hover: {
    height: 1.5,
    // Jump を押している間は基準の +2.5 まで上がり、Shift を押している間は 0.5 まで下がる（離すと基準へ戻る）
    heightMax: 4,
    glidingHeightMax: 50,
    heightMin: 0.5,
    heightStep: 0.18,
    glidingHeightStep: 0.75,
    spring: 0.05,
    damping: 0.3,
    maxAccel: VANILLA_GRAVITY * 2,
    glidingMaxAccel: 0.6,
    probeExtra: 3,
    stepMargin: 0.1,
    // 段差を見つけてから、動かなくてもこの tick 数で床面を切り替える（点の下にブロックを置いたとき）
    stepSwitchTicks: 4,
    // 床までの距離を測る正八角形の半径。Shift を押している間 min へ縮む（穴に入りやすくなる）
    // max は、壁のとき体（幅 0.6・高さ 1.8）を全部包む 1.024 以上。包む最小より大きくした分だけ
    // 八角形が上へ伸び、ブロックの下の面に置きやすくなる。床でもこの距離まで縁の外に浮いていられる
    // min は体の幅（0.6）の半分。1 マスの穴に、バニラで体が落ちるのと同じずれまで入れる
    probeRadiusMax: 1.1,
    probeRadiusMin: 0.3,
    probeRadiusStep: 0.06,
  },
  mining: {
    // ゲーム内で調整した値（レベル 5）
    hasteAmplifier: 4,
    hasteDurationTicks: 5,
  },
  movement: {
    disableVanillaMovement: true,
    // ホバー・反重力移動の加速度（空気抵抗 0.91 で、最高速度は約 0.40 blocks/tick）
    accel: 0.04,
    // ゲーム内で確かめる（左右が逆なら false にする）
    inputXIsLeft: true,
  },
  warp: {
    // ワープのタイマーを数え始める速さ。止まった状態から抵抗のない空間を落ちると、約 36 tick・約 42 ブロックで届き、
    // そこから 20 tick 後（約 56 tick・約 89 ブロック）にワープする。エアロベストでは変えない
    speed: 2.0,
    // しきい値の 7 割から HUD で予告する（音はしきい値を超えてから）
    warnRatio: 0.7,
    // しきい値以上の速さが 20 tick（1 秒）続いたらワープする
    holdTicks: 20,
    // 重力場はこの速さまでしか加速させない（しきい値より上なので、速度のぶれでタイマーがリセットされない）
    speedCap: 2.8,
    // ワープ先が埋まっていたら、後ろ（重力の逆向き）→ 前（重力の向き）へこのブロック数まで空きを探す
    searchBlocks: 10,
    // 予告の音：holdTicks を (warnBeats + 1) 等分したタイミングで warnBeats 回鳴らし、次のタイミングでワープする
    // （5・10・15 tick 目に鳴らし、20 tick 目にワープ）
    warnSoundId: "note.chime",
    warnBeats: 3,
    warnPitch: 1.0,
    soundId: "mob.endermen.portal",
    particleId: "minecraft:portal_reverse_particle",
  },
  brake: {
    height: 6,
    speed: 0.6,
    ratio: 0.5,
  },
  effects: {
    // 軸の直線は動かないので、寿命の長い（5 tick）パーティクルで間隔を空けて描く
    // （円柱は軸の向きに無限に続くので、直線と流れる円はプレイヤーの位置から前後 100m ずつ描く）
    lineParticleId: "various_hookshot_addon:wire_anti_gravity",
    // アンカーの面の十字の棒は回るので、流れる円と同じく寿命の短い（2 tick）パーティクルで 2 tick ごとに描く
    anchorCrossParticleId: "various_hookshot_addon:anti_gravity_anchor_cross",
    // 円は高速に広がるので、寿命の短い（2 tick）パーティクルで頻繁に描く
    ringParticleId: "various_hookshot_addon:anti_gravity_ring",
    // 体の円・床の面の点はプレイヤーと一緒に動くので、専用の寿命 1 tick のパーティクルを毎 tick 描く
    indicatorParticleId: "various_hookshot_addon:anti_gravity_indicator",
    lineLength: 200,
    // 流れる円はプレイヤーの位置から前後 100m の範囲に 25m ごと（8 本）。アンカーの円は別に 1 本
    ringLength: 200,
    // 直線と流れる円の範囲を、軸に沿った速さで 20 tick（1 秒）進む分だけ進む向きへずらす（速さ 2 で 40m 先）。
    // ずらすのは範囲の半分の 8 割（80m）まで
    axisLookaheadTicks: 20,
    axisLookaheadMaxRatio: 0.8,
    lineSpacing: 2,
    lineIntervalTicks: 5,
    ringSpacing: 25,
    // 流れる円は 1m/tick で重力の向きへ流れ、範囲の端から出たら反対の端から入る
    ringFlowSpeed: 1,
    ringPointCount: 30,
    ringIntervalTicks: 2,
    // アンカーの面には、今の半径の円の直径に 2 本の棒を十字に描き、3 度/tick（6 秒で 1 周）で回す。
    // 1 本の棒の片側に 10 点（2 本で 41 点）
    anchorCrossDegPerTick: 3,
    anchorCrossPointsPerHalf: 10,
    anchorCrossIntervalTicks: 2,
    // 半径 3m で 0.12、50m で 1.0（約1ブロック）
    ringParticleSizeMin: 0.12,
    ringParticleSizeMax: 1.0,
    chargeSoundId: "note.pling",
    chargeSoundIntervalTicks: 2,
    // 長三和音の分散和音（ド・ミ・ソ・上のド）。待ち時間 8 tick に 2 tick ごとで 4 音。ピッチは約 0.79〜1.59
    chargeBaseSemitone: -4,
    chargeNoteSemitones: [0, 4, 7, 12],
    switchSoundId: "mob.shulker.shoot",
    redirectSoundId: "mob.shulker.bullet.hit",
    brakeSoundId: "mob.shulker.bullet.hit",
    brakeSoundPitch: 0.6,
    retrieveSoundId: "mob.shulker.close",
    // 同じ向きに続けて展開できない制限がある装置は、いつもの紫（色相 約 270°）の色相環で隣にある、
    // 強い青紫（色相 約 250°・彩度を上げる）で描く（不安定なイメージ）
    deviceRestrictedColor: { r: 0.35, g: 0.2, b: 1.0, a: 0.9 },
    deployAxisForcedSoundId: "note.bass",
    throwBlockedSoundId: "note.bass",
    // 同じ向きに展開しそうな装置の先頭を、半径 0.35 で 8 tick ごとにゆらゆら揺らす
    deviceWobbleAmplitude: 0.35,
    deviceWobblePeriodTicks: 8,
    // 先頭の近くの軌跡を 3 tick かけて、青紫からいつもの紫へ描き直す
    deviceGradientTicks: 3,
    fieldExitSoundId: "beacon.deactivate",
    fieldExitSoundCooldownTicks: 15,
    // 効果が切れる高さの面: 半径 12m の円に 2m ごとの格子（約 110 点）を、面まで 24m 以内のときだけ描く
    heightLimitPlaneRadius: 12,
    heightLimitPlaneSpacing: 2,
    heightLimitPlaneShowDistance: 24,
    // 軸の直線と同じ大きさ
    heightLimitPlaneSize: 0.16,
    // 境界の近くの詳しい点: 境界まで 16m 以内になったら、自分から境界へ垂直に伸ばした直線のまわりに 1m ごと。
    // 奥が見えるよう軸の直線（0.16）より小さい専用のパーティクルで描き、遠くの点だけ大きくして見えるようにする
    boundaryDetailParticleId: "various_hookshot_addon:anti_gravity_boundary",
    // 範囲の半径は、境界まで 16m で 0 から広がり始め、8m で最大の 5m（1 つの面につき約 80 点）
    boundaryDetailRadius: 5,
    boundaryDetailShowDistance: 16,
    boundaryDetailFullDistance: 8,
    boundaryDetailSpacing: 1,
    // 速く動いても遅れが目立たないよう 2 tick ごと（anti_gravity_boundary の寿命 0.1 秒と同じ）
    boundaryDetailIntervalTicks: 2,
    boundaryDetailSize: 0.06,
    boundaryDetailFarSize: 0.2,
    indicatorDotCount: 6,
    indicatorRadius: 0.6,
    indicatorIntervalTicks: 1,
    // 体の円は足元と腰の間（視界のじゃまにならないよう、腰より下）
    indicatorHeight: 0.45,
    // 重力が横向きのとき、体（幅 0.6）に隠れないよう床の側へずらす
    indicatorSideOffset: 0.4,
    floorIndicatorLift: 0.05,
    // 床の面に描く、床までの距離を測る点（八角形と中心）。床に乗っていない点は薄く描く
    indicatorFaintParticleId: "various_hookshot_addon:anti_gravity_indicator_faint",
    supportHoldTicks: 3,
  },
};
