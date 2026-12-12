import { MAGNET_GUIDE_WIRE_STYLE } from "../../../../core/render";
import { MAGNET_HOOKSHOT_ID, MagnetHookshotDefinition } from "./type";

export const MAGNET_ITEM_ID = "various_hookshot_addon:magnet_hookshot";

export const MAGNET_STICK_RAY_EXTRA_DISTANCE = 0.25;
export const MAGNET_HEAD_STICK_RADIUS = 1.0;
/**
 * 吸着中にジャンプの入力を止めるときの、共通の入力ロックでの持ち主の名前。
 * 吸引のためにジャンプを押し続けるので、床に吸着すると着地のたびにジャンプして跳ねていた。
 */
export const MAGNET_JUMP_LOCK_OWNER = "magnet.stick";
/** 点保持（center）での吸着：誤差の基準の点からこれ以上離れ、くっつく条件も外れたら吸着をやめる (blocks) */
export const MAGNET_HOLD_RELEASE_RADIUS = 1.5;
export const MAGNET_ARRIVAL_STOP_OFFSET = 0.8;
export const MAGNET_ARRIVAL_MIN_SPEED = 0.5;
export const MAGNET_CHARGE_PARTICLE_ID = "various_hookshot_addon:magnet_charge";
export const MAGNET_CHARGE_INTERVAL_TICKS = 4;
export const MAGNET_STICK_SOUND_ID = "random.click";

export const magnetHookshotConfig: Omit<
  MagnetHookshotDefinition,
  "customShot" | "onBallisticLand"
> = {
  id: MAGNET_HOOKSHOT_ID,
  elytraJumpLock: "fixed",
  itemTypeId: MAGNET_ITEM_ID,
  cooldownCategory: "magnet_hookshot",
  // フックブレースで持ち替え中: 持ち替え中も吸引・反発を操作できる。Shift では解除しない
  brace: { input: { jump: true, sneak: true }, release: "none" },
  shotType: "ballistic",
  placementType: "block",
  // 耐久値は他のフックショットと同じく解除時に消費する（入力を離した・次のノードの着弾で回収した・空振りで回収したなど）
  consumeDurabilityOnDetach: true,
  wireStyle: MAGNET_GUIDE_WIRE_STYLE,
  shotSoundId: "crossbow.shoot",
  hitSoundId: "block.lodestone.place",
  missSoundId: "note.bass",
  breakBlockedSoundId: "random.break",
  outOfRangeSound: { soundId: "note.bass", pitch: 0.5 },
  // 飛翔中（何も接続していない間）に Shift を押していたら、着弾した次の tick に反発の初回インパルスを与え、
  // その直後（離していれば）に解除する
  preInputRepelTicks: 1,
  // 山なり発射。最初の 16m（2 tick）はまっすぐ飛び、その先から放物線になる。
  // 曲がり具合は R = 100m（v²/g）、速さ 8 blocks/tick（重力 0.64 blocks/tick²）。
  // 水平に撃つと 30m 先で約 1.0m、40m 先で約 2.9m、60m 先で約 9.7m 落ちる
  ballistic: {
    speed: 8,
    curvatureRange: 100,
    straightDistance: 16,
    // 軌道は放物線に沿った折れ線。本来の放物線から 0.25m より離れない範囲で、辺をできるだけ長くする
    // （45°に撃って約12本、水平に撃って約3本のレイキャストで着弾まで判定する）。
    // 折れ線は弧の内側（下側）を通るので、見た目では越えた壁の上の角に当たることがある。そのずれを 1/4 ブロック以内にする
    pathTolerance: 0.25,
    maxSegmentLength: 32,
    // 2秒（最大 320 blocks 分の軌道）。真上に撃っても約 30 tick で発射した高さまで戻るので、
    // 空へ撃っても、たいていは落ちた先の地面に着弾する。下へ撃てば平地より遠くまで届く
    maxFlightTicks: 40,
    missSoundId: "note.bass",
    returnSpeed: 6,
    maxReturnTicks: 8,
    trail: {
      particleId: "various_hookshot_addon:ballistic_trail",
      color: { r: 0.88, g: 0.52, b: 0.35, a: 0.9 },
      pointSpacing: 0.5,
      trailLifetimeSeconds: 1.2,
      trailSize: 0.1,
      headSize: 0.3,
      headLifetimeSeconds: 0.1,
      // 目から 2m 以内は 1/4 の大きさ、12m から先は等倍（発射直後の点で視界をふさがない）
      nearSize: { nearScale: 0.25, nearDistance: 2, fullSizeDistance: 12 },
    },
  },
  detachSoundId: "beacon.deactivate",
  activeSound: {
    soundId: "beacon.ambient",
    intervalTicks: 10,
  },
  physics: {
    fullEffectDistance: 50,
    zeroEffectDistance: 80,
    // 効果の割合が 5% を超えて（約 76m より近く）初めて、効果を起動したとみなす。
    // 起動後に入力を離す（もう片方に変えるのも含む）と即時解除する
    activationEffectRatio: 0.05,
    attractInitialSpeed: 1.6,
    attractAccel: 0.2,
    attractMaxSpeed: 3.0,
    // 水・溶岩の中は遅く引き寄せる（仮の値。実機で調整する）。クモの巣・粉雪はバニラで速度に掛かる倍率に合わせる
    attractSpeedScale: (situation) => {
      switch (situation) {
        case "water":
          return 0.5;
        case "lava":
          return 0.3;
        case "cobweb":
          return 0.25;
        case "powder_snow":
          return 0.9;
        default:
          return 1;
      }
    },
    attractGravityCancelStart: 0.35,
    attractGravityCancelRampTicks: 20,
    repelBurstSpeed: 2.2,
    repelSustainAccel: 0.2,
    repelRefDistance: 10.0,
    repelBurstCooldownTicks: 10,
    repelSustainDelayTicks: 5,
    repelSlowFallMinPostVelY: -0.1,
  },
};
