import { MINECRAFT_GRAVITY } from "../../../../lib/addon-utils";
import { ANTI_GRAVITY_WIRE_STYLE } from "../../../render";
import {
  ANTI_GRAVITY_HOOKSHOT_ID,
  AntiGravityHookshotDefinition,
} from "./type";

export const ANTI_GRAVITY_ITEM_ID =
  "various_hookshot_addon:anti_gravity_hookshot";

export const antiGravityHookshotConfig: Omit<
  AntiGravityHookshotDefinition,
  "calculateImpulse"
> = {
  id: ANTI_GRAVITY_HOOKSHOT_ID,
  anchorMode: "blockCenter",
  cooldownCategory: "anti_gravity_hookshot",
  cooldownTicks: 10,
  itemTypeId: ANTI_GRAVITY_ITEM_ID,
  maxDistance: 150,
  wireStyle: ANTI_GRAVITY_WIRE_STYLE,
  shotSoundId: "crossbow.shoot",
  hitSoundId: "place.chain",
  field: {
    lagTicks: 10,
    durationTicks: 120,
    cylinderRadiusMin: 3,
    cylinderRadiusMax: 50,
    // EaseOut（2乗）。最初は約 0.78m/tick で広がり、終わりに向けて 0 に近づく
    cylinderRadiusEasePower: 2,
    cylinderLength: 200,
    redirectWindowTicks: 20,
    // 今受けている体の重力と同じ向きを狙ったとき、これ以内なら弾かれる（それより外なら別の向きにする）
    bounceAngleDeg: 15,
  },
  body: {
    holdTicks: 10,
    fadeTicks: 20,
    gravityMagnitude: MINECRAFT_GRAVITY,
    dragAlongGravity: 0.98,
    dragAcrossGravity: 0.91,
  },
  hover: {
    height: 3,
    // 基準の高さから Jump で +2 まで上げられる
    heightMax: 5,
    heightStep: 0.1,
    spring: 0.05,
    damping: 0.3,
    maxAccel: MINECRAFT_GRAVITY * 2,
    probeExtra: 3,
    lookAheadDistance: 0.5,
  },
  mining: {
    // ゲーム内で調整した値（レベル 4）
    hasteAmplifier: 3,
    hasteDurationTicks: 3,
  },
  movement: {
    disableVanillaMovement: true,
    // バニラの空中のダッシュと同じ加速度。空気抵抗 0.91 で、最高速度は約 0.26 blocks/tick
    accel: 0.026,
    vanillaGroundFriction: 0.546,
    // ゲーム内で確かめる（左右が逆なら false にする）
    inputXIsLeft: true,
  },
  brake: {
    height: 6,
    speed: 0.6,
    ratio: 0.5,
  },
  effects: {
    // 軸の直線は動かないので、寿命の長い（5 tick）パーティクルで間隔を空けて描く
    lineParticleId: "various_hookshot_addon:wire_anti_gravity",
    // アンカーに残す同心円は動かないので、軸の直線と同じく寿命の長い（5 tick）パーティクルで間隔を空けて描く
    anchorRingParticleId: "various_hookshot_addon:anti_gravity_anchor_ring",
    // 円は高速に広がるので、寿命の短い（2 tick）パーティクルで頻繁に描く
    ringParticleId: "various_hookshot_addon:anti_gravity_ring",
    // 体の円・床の面の円はプレイヤーと一緒に動くので、専用の寿命 1 tick のパーティクルを毎 tick 描く
    indicatorParticleId: "various_hookshot_addon:anti_gravity_indicator",
    lineLength: 200,
    // 円はアンカーから円柱の長さ全体（0m から 25m ごとに 9 本）に描く
    ringLength: 200,
    lineSpacing: 2,
    lineIntervalTicks: 5,
    ringSpacing: 25,
    // 軸に沿った円は 1m/tick でアンカーの方へ流れ、届いたら 200m の端へ戻る
    ringFlowSpeed: 1,
    ringPointCount: 30,
    ringIntervalTicks: 2,
    // アンカーには、10m・20m・30m・40m を超えるごとに円を残し、今の円と合わせて最後は5重円
    anchorRingCount: 5,
    anchorRingIntervalTicks: 5,
    // 半径 3m で 0.12、50m で 1.0（約1ブロック）
    ringParticleSizeMin: 0.12,
    ringParticleSizeMax: 1.0,
    chargeSoundId: "note.pling",
    chargeSoundIntervalTicks: 2,
    chargePitchFrom: 0.6,
    chargePitchTo: 1.6,
    switchSoundId: "mob.shulker.shoot",
    redirectSoundId: "mob.shulker.bullet.hit",
    brakeSoundId: "mob.shulker.bullet.hit",
    brakeSoundPitch: 0.6,
    cancelSoundId: "mob.shulker.close",
    bounceSoundId: "item.shield.block",
    indicatorDotCount: 6,
    indicatorRadius: 0.6,
    indicatorIntervalTicks: 1,
    // 体の円は足元と腰の間（視界のじゃまにならないよう、腰より下）
    indicatorHeight: 0.45,
    // 重力が横向きのとき、体（幅 0.6）に隠れないよう床の側へずらす
    indicatorSideOffset: 0.4,
    floorIndicatorLift: 0.05,
  },
};
