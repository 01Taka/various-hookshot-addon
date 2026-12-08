import { ROD_WIRE_STYLE } from "../../../../core/render";
import { CYCLONE_HOOKSHOT_ID, CycloneHookshotDefinition } from "./type";

export const cycloneHookshotConfig: Omit<
  CycloneHookshotDefinition,
  | "customShot"
  | "onTick"
  | "render"
  | "formatHudText"
> = {
  id: CYCLONE_HOOKSHOT_ID,
  anchorMode: "blockCenter",
  cooldownCategory: "cyclone_hookshot",
  itemTypeId: "various_hookshot_addon:cyclone_hookshot",
  // フックブレースで持ち替え中: 持ち替え中は旋回を操作しない。Shift 長押しで解除
  brace: { input: { jump: false, sneak: false }, release: "sneakHold" },
  maxDistance: 80,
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
    startupBrakeMaxTicks: 10,
    startupStopSpeed: 0.05,
    startupSettleTicks: 3,
    startupSpinUpTicks: 10,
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

    columnMinHeight: 10,
    columnRadiusRatio: 1.25,
    heightSpring: 0.2,
    maxRiseSpeed: 0.6,
    maxSinkSpeed: 0.25,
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
    fallCatchSpeed: 1.0,
    // どこに撃っても、アンカーから高さ 50 までの間だけ減速する（以前の仕様で真下に撃った時と同じ）
    height: 50,
    // 止めるのに必要な距離（底+15 より上）: 2.0 b/t で約 7、3.0 b/t で約 15、終端速度（約 3.9 b/t）で約 25.5 ブロック
    decelPerTick: 0.3,
    // 底から 15 ブロック以下は 1 ブロックごとに 0 まで弱める（低い所で止まって無傷、を防ぐ）
    decelFadeHeight: 15,
    // 0.5 では境目のすぐ外側の失敗がほぼ止まりかけた速さで着地して違和感があったため 0.7 にした
    successSpeed: 0.7,
    lifetimeTicks: 60,
    cooldownTicks: 60,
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
    fizzleDecelTicks: 5,
    fizzleDecelRatio: 0.9,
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
