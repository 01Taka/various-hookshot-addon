import { ROD_WIRE_STYLE } from "../../../../core/render";
import { CYCLONE_HOOKSHOT_ID, CycloneHookshotDefinition } from "./type";

/**
 * 落下を止めたとみなす速さ（b/t）。受け止めサイクロン（fallBrake.successSpeed）と、
 * 通常の起動の y 方向の減速（physics.startupFallStopSpeed）で同じ値を使う
 */
const CYCLONE_FALL_STOP_SPEED = 0.7;

export const cycloneHookshotConfig: Omit<
  CycloneHookshotDefinition,
  | "customShot"
  | "onTick"
  | "render"
  | "formatHudText"
> = {
  id: CYCLONE_HOOKSHOT_ID,
  elytraJumpLock: "fixed",
  anchorMode: "blockCenter",
  cooldownCategory: "cyclone_hookshot",
  itemTypeId: "various_hookshot_addon:cyclone_hookshot",
  // フックブレースで持ち替え中: 持ち替え中は旋回を操作しない。Shift 長押しで解除
  brace: { input: { jump: false, sneak: false }, release: "sneakHold" },
  // 山なり発射（ballistic）では使わない。射程は ballistic.maxFlightTicks で決まる
  maxDistance: 60,
  // 山なり発射。飛び方は magnet と同じ（最初の 16m はまっすぐ、その先は R = 100m の放物線、最大 2 秒）。
  // 底面半径（physics.captureMaxRadius）の外に着弾したら、外れ（着弾と同時に外れの音を鳴らして消える）
  ballistic: {
    speed: 8,
    curvatureRange: 100,
    straightDistance: 16,
    pathTolerance: 0.25,
    maxSegmentLength: 32,
    maxFlightTicks: 40,
    missSoundId: "mob.breeze.deflect",
    // cyclone は設置と回収が分かれていて、手元へ戻す回収は使わない
    returnSpeed: 6,
    maxReturnTicks: 8,
    trail: {
      particleId: "various_hookshot_addon:ballistic_trail",
      color: { r: 0.78, g: 0.95, b: 0.86, a: 0.9 },
      pointSpacing: 0.5,
      trailLifetimeSeconds: 1.2,
      trailSize: 0.1,
      headSize: 0.3,
      headLifetimeSeconds: 0.1,
      nearSize: { nearScale: 0.25, nearDistance: 2, fullSizeDistance: 12 },
    },
  },
  wireStyle: ROD_WIRE_STYLE,
  shotSoundId: "mob.breeze.shoot",
  detachSoundId: "mob.breeze.slide",
  consumeDurabilityOnDetach: true,
  physics: {
    captureMaxRadius: 80,
    tangentSpinDeadzone: 0.04,
    strafeSpinDeadzone: 0.3,

    initialSpeedMin: 1.05,
    entrySpeedGain: 0.7,
    initialSpeedMax: 2.45,

    startupBrakeRatio: 0.25,
    startupBrakeFixed: 0.25,
    startupBrakeMaxTicks: 8,
    startupStopSpeed: 0.05,
    // 落ちながら起動したら、y 方向の速さを毎tick 11% ずつ落とし、受け止めサイクロンと同じ 0.7 b/t 以下で止まったとみなす。
    // startupBrakeMaxTicks（8 tick）以内に届くのは 1.78 b/t まで = 静止から約 30m 落ちた速さまで。
    // それより高い所から落ちてからでは止めきれずに解除する（受け止めサイクロンと同じクールタイム）。
    // 止めるまでに沈む距離：10m 落下で約 4m、20m 落下で約 7m、限界の約 30m で約 8.7m（待ちの間を含めて約 10.4m）
    startupFallBrakeRatio: 0.11,
    startupFallStopSpeed: CYCLONE_FALL_STOP_SPEED,
    startupSettleTicks: 3,
    startupSpinUpTicks: 10,
    // 回転を起動したら、目標高度（起動した瞬間の高さ + autoLiftHeight）まで 0.5 b/t で上げる。
    // 減速と待ちの間に沈んだ分も戻す（限界の約 30m 落下で受け止めると約 10.4m 沈む → 計 13.4m を約 27 tick + 加速 3 tick）。
    // 上がりきるまで Jump／Shift を受け付けず、回転の起動から 45 tick 以内に上がりきらなければ解除する
    startupRiseSpeed: 0.5,
    startupRiseTolerance: 0.3,
    startupRiseMaxTicks: 45,
    autoShrinkRatio: 0.9,
    autoShrinkMaxPerTick: 0.3,
    autoLiftHeight: 3,

    critSpeed: 3.5,
    eyeRatio: 0.1,
    eyeMinRadius: 1.5,
    eyeMaxRadius: 3.0,
    minRadius: 0.5,
    eyeEntryTolerance: 1.5,

    shrinkRatio: 0.02,
    relaxRatio: 0.01,
    jumpLiftRate: 0.25,
    radiusSpring: 0.25,
    radiusIntegralGain: 0.02,
    radiusIntegralLeak: 0.98,
    radiusIntegralMaxSpeed: 0.8,
    maxRadialSpeed: 1.5,

    bottomBreachDepth: 2,

    maxOmega: 0.6,

    launchExponent: 1.5,
    launchSpeedCap: 5.0,
    sizeRefRadius: 15,
    sizeCapRadius: 30,
    sizeExponent: 0.2,
    sizeMinFactor: 0.75,
    cannonHoldTicks: 25,
    cannonSpinFadeTicks: 5,
    antiGravityHoldTicks: 0,
    antiGravityDecayTicks: 5,
    antiDragXZHoldTicks: 10,
    antiDragXZDecayTicks: 25,
    antiDragYHoldTicks: 0,
    antiDragYDecayTicks: 5,
    cannonCollisionRatio: 0.5,
    // 大砲のクールタイム。第1段階（cannonHoldTicks）と同じ長さ。壁に当たって第1段階が早く終わっても、この時間は残る
    cannonCooldownTicks: 25,

    columnMinHeight: 10,
    columnRadiusRatio: 1.25,
    heightSpring: 0.2,
    maxRiseSpeed: 0.6,
    maxSinkSpeed: 0.25,
    // 目標高度より下で安定してしまうずれを、半径と同じく蓄積で打ち消す（旋回中だけ）
    heightIntegralGain: 0.02,
    heightIntegralLeak: 0.98,
    heightIntegralMaxSpeed: 0.3,
    axialAccel: 0.15,
    swirlImpulseGain: 0.1,

    wallContactRatio: 0.6,
    wallDrainRate: 0.15,
    wallDetachSpeed: 0.3,

    slingRefSpeed: 2.5,
    slingMinSwirlRatio: 0.4,
    slingMaxTicks: 24,
    slingMinTicks: 6,
    slingMaxRetentionXZ: 0.985,
  },
  fallBrake: {
    // アンカーの真上寄り（仰角 60°以上）で起動したら、縦向きの台風にする（この角度では渦の軸がほぼ横倒しになるため）
    minElevationDeg: 60,
    // 足元に撃った（足の高さ > アンカー − 0.1、かつアンカーまで 1m 以下）ときも縦向きの台風にする。
    // 足元のブロックの上なら端に立っていても約 0.87m、足と同じ高さの隣のブロックはアンカーの方が 0.5 高いので含まない
    footMaxDistance: 1,
    footMaxBelow: 0.1,
    // どこに撃っても、アンカーから高さ 50 までの間だけ減速する（以前の仕様で真下に撃った時と同じ）
    height: 50,
    // 止めるのに必要な距離（底+15 より上）: 2.0 b/t で約 7、3.0 b/t で約 15、終端速度（約 3.9 b/t）で約 25.5 ブロック
    decelPerTick: 0.3,
    // 底から 15 ブロック以下は 1 ブロックごとに 0 まで弱める（低い所で止まって無傷、を防ぐ）
    decelFadeHeight: 15,
    // 0.5 では境目のすぐ外側の失敗がほぼ止まりかけた速さで着地して違和感があったため 0.7 にした
    successSpeed: CYCLONE_FALL_STOP_SPEED,
    lifetimeTicks: 60,
    cooldownTicks: 60,
    // 止まっている・ゆっくり落ちている（下向き 1.2 b/t 以下。約 10m 落下まで）ときは、減速の代わりに上昇気流で
    // 真上へ持ち上げる。高さは「今の高さ + 4m」と「真下の地面 + 7m」の高い方（地面で使えば 7m 上がる。落ちたらダメージあり）。
    // 落下距離は発動した直後にリセットする。クールタイムは 1 秒、地面に着かずに空中で続けて使ったら 3 秒
    updraftMaxFallSpeed: 1.2,
    updraftMinHeight: 4,
    updraftGroundHeight: 7,
    updraftCooldownTicks: 20,
    updraftChainCooldownTicks: 60,
    updraftSpeed: 0.5,
    updraftAccel: 0.3,
    updraftTolerance: 0.2,
    updraftMaxTicks: 30,
    updraftSoundId: "mob.breeze.jump",
    funnelTopRadius: 2.5,
    // 真下に撃って見下ろした時に、アンカーの1点へ吸い込まれて見えるよう細くする
    funnelBottomRadius: 0.1,
    funnelBlocksPerTurn: 5,
    funnelPointsPerTurn: 8,
    funnelMaxPoints: 96,
    // 上に撃った場合は、起動したことだけ伝えるために、すぼめずに展開しきった平たい台風を一瞬出す。
    // 撃った距離に合わせて広げると下から見て螺旋の間隔が広すぎたので、半径は固定にする
    fizzleRadius: 15,
    fizzleFunnelHeight: 2,
    fizzleTicks: 8,
    // 通常時の漏斗の「水色」（vortexColorStops の ratio 0.4）
    color: { r: 0.22, g: 0.85, b: 1.0, a: 0.9 },
    // 底から 15 以下で減速が弱まる所を、白っぽい水色へ近づけて示す（底で減速 0）
    fadeColor: { r: 0.85, g: 0.97, b: 1.0, a: 0.9 },
    catchFailSoundId: "mob.breeze.deflect",
    spawnSoundId: "mob.breeze.shoot",
    enterSoundId: "mob.breeze.whirl",
    successSoundId: "wind_charge.burst",
  },
  cycloneRender: {
    vortexParticleId: "various_hookshot_addon:cyclone_vortex",
    // 閾値までの近さ（HUD の閾値%）: 余裕（灰）→ 通常（水色）→ 注意（黄）→ 吹き飛ぶ直前（赤）
    vortexColorStops: [
      { ratio: 0.0, r: 0.7, g: 0.8, b: 0.85, a: 0.45 },
      { ratio: 0.4, r: 0.22, g: 0.85, b: 1.0, a: 0.9 },
      { ratio: 0.8, r: 1.0, g: 0.85, b: 0.25, a: 0.9 },
      { ratio: 1.0, r: 1.0, g: 0.35, b: 0.2, a: 0.95 },
    ],
    weakSpeedRatio: 0.4,
    spiralTurns: 2.5,
    maxPointsPerTurn: 24,
    minPointsPerTurn: 6,
    pointsPerBlock: 0.25,
    funnelFlowSpeed: 0.025,
    vortexTopFlare: 1.3,
    columnTopParticleId: "various_hookshot_addon:cyclone_column_top",
  },
  debug: {
    fallBrakeReadout: false,
  },
  sounds: {
    hitSoundId: "mob.breeze.inhale",
    missSoundId: "mob.breeze.deflect",
    flingSoundId: "wind_charge.burst",
    wallDrainSoundId: "mob.breeze.land",
    bottomBreachSoundId: "mob.breeze.deflect",
    startupFailSoundId: "mob.breeze.deflect",
    blockBrokenSoundId: "wind_charge.burst",
    whirlSoundId: "mob.breeze.whirl",
    whirlSlowIntervalTicks: 10,
    whirlFastIntervalTicks: 3,
    whirlMinPitch: 0.7,
    whirlMaxPitch: 1.8,
    whirlMinVolume: 0.35,
    whirlMaxVolume: 1.0,
    cannonFireSoundId: "breeze_wind_charge.burst",
    slingReleaseSoundId: "mob.breeze.jump",
  },
};
