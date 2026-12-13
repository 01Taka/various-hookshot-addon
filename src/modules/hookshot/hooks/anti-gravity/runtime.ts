import { Vector3Utils } from "@minecraft/math";
import {
  Dimension,
  EntityComponentTypes,
  EntityDamageCause,
  EntityHurtBeforeEvent,
  EquipmentSlot,
  MolangVariableMap,
  Player,
  system,
  Vector3,
  world,
} from "@minecraft/server";
import {
  getMainhandItem,
  isInputButtonPressed,
  isSneakButtonPressed,
} from "../../../../lib/addon-utils";
import {
  MotionOutput,
  MotionSnapshot,
  type PlayerMedium,
  raycastBlock,
  resetFallDistance,
  TemporaryLevitationManager,
} from "../../../../core";
import {
  motionSystem,
} from "../../../../core";
import { MOTION_OWNERS } from "../../../../core/motion-owners";
import { EPSILON } from "../../constants";
import { HookshotSystem } from "../../hookshot-system";
import { playSoundSafe } from "../../system/active-state";
import { refreshMiningHaste as refreshSharedMiningHaste } from "../../system/mining-haste";
import { antiGravityHoverProbe } from "./hover-probe";
import { calculatePreciseNormalTarget } from "./hover-target";
import { BallisticLandTarget, HookshotContext } from "../../types";
import { ANTI_GRAVITY_ITEM_ID, antiGravityHookshotConfig } from "./config";
import {
  applyApproachBrake,
  calculateHoverAccel,
  bodyGravityInMedium,
  bodyPhysicsInMedium,
  predictBodyNormalSpeed,
  getBodyPhysics,
  getBodyStrength,
  getCylinderRadius,
  getPerpendicularBasis,
  getFloorFaceCenter,
  getProbeCenter,
  getProbeDirectionIndex,
  selectProbeDirectionsToCheck,
  resolveStepFloorDistance,
  getProbeOffsets,
  getProbePointOffsets,
  getSupportedProbes,
  nextProbeFaintTicks,
  stepProbeRadius,
  type ProbeHit,
  getProbeOrigins,
  isInsideCylinder,
  getDeviceChargeStart,
  getCountdownNotePitch,
  getDeviceStage,
  clampCellYToHeightRange,
  findHeightRangeExit,
  isWithinHeightRange,
  getCylinderPatchPoints,
  getDeviceLaunchVelocity,
  stepDeviceVelocity,
  rotateTowards,
  getTrajectoryGravityDir,
  stepDeviceAutopilot,
  chooseDeployGravityDir,
  extrapolateTurn,
  shouldResetPreviousDeployDir,
  getDeviceWobbleOffset,
  getTrailGradientColor,
  capFieldNormalSpeed,
  getWarpWarnBeat,
  stepWarpTimer,
  type RgbaColor,
  clampYToHeightRange,
  getBoundaryPointSize,
  getBoundaryPatchRadius,
  getLookaheadAlong,
  getPlaneShadowCloseness,
  getCylinderSideDistance,
  getPlanePatchPoints,
  type HeightRange,
  toDominantAxis,
  VANILLA_GRAVITY_DIR,
} from "./math";
import {
  isAntiGravityUseHeld,
  markActedThisPress,
  wasActedThisPress,
} from "./device-hold";
import {
  calculateCustomMovement,
  releaseVanillaMovementLock,
  setVanillaMovementLocked,
} from "./movement";
import {
  ANTI_GRAVITY_FIELD_EFFECT_ID,
  ANTI_GRAVITY_HOOKSHOT_ID,
  AntiGravityActiveField,
  AntiGravityBody,
  AntiGravityDevice,
  AntiGravityFieldEffectData,
  AntiGravityFieldPlacement,
} from "./type";

const ZERO: Vector3 = { x: 0, y: 0, z: 0 };

/** 床の面までの距離を測る線を、体の面より少し後ろから出す距離（面に触れていても測れるように） */
const PROBE_BACKOFF = 0.05;
/** アンカーの面に描くもの（自分の影）を、ブロックの中心から軸の向きへずらす距離（撃った面の少し外。ブロックに埋もれないように） */
const ANCHOR_RING_OFFSET = 0.55;

function getChestLocation(player: Player): Vector3 {
  return Vector3Utils.add(player.location, { x: 0, y: 1, z: 0 });
}

function spawnParticleSafe(
  player: Player,
  particleId: string,
  location: Vector3,
  molangVariables?: MolangVariableMap,
): void {
  try {
    player.dimension.spawnParticle(particleId, location, molangVariables);
  } catch {}
}

/** 他のフックショットに接続しているか（反重力は接続状態を作らないので、接続状態があれば他のフック） */
function isConnectedToOtherHook(player: Player): boolean {
  const state = HookshotSystem.getActiveState(player);
  return state !== null && HookshotSystem.isStateAnchored(state);
}

function getEffectData(player: Player): AntiGravityFieldEffectData | null {
  return HookshotSystem.getAfterEffect<AntiGravityFieldEffectData>(
    player,
    ANTI_GRAVITY_FIELD_EFFECT_ID,
  );
}

// ---------------------------------------------------------------------------
// 投げる・回収する
// ---------------------------------------------------------------------------

/** フックショットの共通操作（展開したときの耐久値の消費に使う）。右クリックのたびに受け取る */
let hookContext: HookshotContext | null = null;

/**
 * 右クリック（定義の customShot）。何が出ているかで動きが変わる:
 * - 投げてから、飛翔猶予と効果音付き猶予を合わせた時間はクールダウン（アイテムのクールダウン）で、右クリックは効かない
 *   （展開の途中で取り消せない。ブロックに当たって早く展開しても、クールダウンは早まらない）
 * - 重力場が展開している（回収中でない）: 回収する。装置はすぐ手元に戻り、重力場は dismissTicks の後に消える
 *   （その間も効いている。体の重力は残り、いつもどおり弱まる）
 * - どちらもない（回収中の重力場だけ残っている場合を含む）: 装置を投げる（直線で飛び、カウントダウンの後に展開する。
 *   今の重力場は展開するまで効いている。回収中の重力場は、新しい重力場が展開したらその場で消える）
 * 押しっぱなしの続きの右クリックでは何もしない（回収した直後に次を投げないように）。
 * 回収にはクールダウンを付けない（回収は即時で、すぐ次を投げられる）。
 */
export function shootAntiGravity(
  player: Player,
  ctx: HookshotContext,
): boolean {
  const config = antiGravityHookshotConfig;
  hookContext = ctx;
  if (wasActedThisPress(player)) return true;
  markActedThisPress(player);

  const existing = getEffectData(player);
  // 飛んでいる装置は取り消せない（ふつうはクールダウンで、ここまで来ない）
  if (existing?.device) return true;
  if (existing?.field && existing.field.dismissElapsedTicks === undefined) {
    existing.field.dismissElapsedTicks = 0;
    ctx.playSound(player, config.effects.retrieveSoundId);
    return true;
  }

  const launchPosition = player.getHeadLocation();
  // 効果が切れる最高高度の面以上では投げられない（重力場が効かず、パーティクルも出ないため）
  const range = getHeightRange(player.dimension);
  if (range && launchPosition.y >= range.max) {
    ctx.playSound(player, config.effects.throwBlockedSoundId);
    return true;
  }
  const direction = normalizeOr(
    player.getViewDirection(),
    VANILLA_GRAVITY_DIR,
  );
  const device: AntiGravityDevice = {
    position: launchPosition,
    path: [launchPosition],
    direction,
    previousDirection: direction,
    // 投げたときのプレイヤーの速度をのせる（飛んでいる間は、その後のプレイヤーの動きについて行かない）
    velocity: getDeviceLaunchVelocity(
      direction,
      config.device.speed,
      player.getVelocity(),
    ),
    elapsedTicks: 0,
    steering: config.device.steerWhileHeld,
    slotIndex: player.selectedSlotIndex,
    lastPlayerLocation: player.location,
  };
  if (existing) {
    existing.device = device;
  } else {
    HookshotSystem.startAfterEffect<AntiGravityFieldEffectData>(
      player,
      ANTI_GRAVITY_FIELD_EFFECT_ID,
      { device, renderTicks: 0 },
    );
  }
  // 展開の途中で取り消せないよう、カウントダウン全体の長さのクールダウンを付ける（早く当たっても縮めない）
  ctx.startCooldown(
    player,
    ANTI_GRAVITY_HOOKSHOT_ID,
    config.device.flightTicks + config.device.chargeTicks,
  );
  ctx.playSound(player, config.shotSoundId);
  return true;
}

/**
 * 発射タイプ ballistic の型のために置く（装置は山なりの発射を使わないので呼ばれない）。
 */
export function onAntiGravityBallisticLand(
  _player: Player,
  _target: BallisticLandTarget,
  _ctx: HookshotContext,
): boolean {
  return false;
}

function normalizeOr(v: Vector3, fallback: Vector3): Vector3 {
  const length = Vector3Utils.magnitude(v);
  return length > EPSILON ? Vector3Utils.scale(v, 1 / length) : fallback;
}

/** 重力場を消す */
function endField(data: AntiGravityFieldEffectData): void {
  data.field = undefined;
}

// ---------------------------------------------------------------------------
// 装置の見た目（山なり発射と同じ軌跡のパーティクル。手前から描かれて手前から消える）
// ---------------------------------------------------------------------------

function createTrailVars(
  size: number,
  lifetimeSeconds: number,
  color: { r: number; g: number; b: number; a: number },
): MolangVariableMap {
  const vars = new MolangVariableMap();
  vars.setFloat("variable.trail_size", size);
  vars.setFloat("variable.trail_life", lifetimeSeconds);
  vars.setFloat("variable.color_r", color.r);
  vars.setFloat("variable.color_g", color.g);
  vars.setFloat("variable.color_b", color.b);
  vars.setFloat("variable.color_a", color.a);
  return vars;
}

/**
 * 装置の先頭の色: 好きな向きに展開できる（前に展開した向きの記録がない。着地後など）ならいつもの色、
 * 同じ向きに続けて展開できない制限がある（記録がある）なら effects.deviceRestrictedColor。
 * 毎 tick 今の状態で決める（飛んでいる間にホバーして記録が消えたら、その先の軌跡はいつもの色になる）。
 */
function getDeviceColor(player: Player): {
  r: number;
  g: number;
  b: number;
  a: number;
} {
  return previousDeployDirs.has(player.id)
    ? antiGravityHookshotConfig.effects.deviceRestrictedColor
    : antiGravityHookshotConfig.ballistic.trail.color;
}

/** 目の近くの点は小さく描く（投げた直後の点が視界をふさがないように） */
function trailSizeScale(player: Player, location: Vector3): number {
  const near = antiGravityHookshotConfig.ballistic.trail.nearSize;
  if (!near) return 1;
  const distance = Vector3Utils.distance(player.getHeadLocation(), location);
  const span = Math.max(near.fullSizeDistance - near.nearDistance, EPSILON);
  const ratio = Math.min(1, Math.max(0, (distance - near.nearDistance) / span));
  const eased = ratio * ratio * (3 - 2 * ratio);
  return near.nearScale + (1 - near.nearScale) * eased;
}

/**
 * 装置が from から to へ進んだ軌跡を描く。色は装置の先頭と同じ（制限があれば青紫）。
 * 青紫で描いた部分は、その後 drawDeviceTrailGradient でいつもの紫へ描き直す
 */
function drawDeviceTrail(
  player: Player,
  from: Vector3,
  to: Vector3,
  color: RgbaColor = getDeviceColor(player),
): void {
  const trail = antiGravityHookshotConfig.ballistic.trail;
  const length = Vector3Utils.distance(from, to);
  const count = Math.max(1, Math.ceil(length / trail.pointSpacing));
  for (let i = 1; i <= count; i++) {
    const s = i / count;
    const location = {
      x: from.x + (to.x - from.x) * s,
      y: from.y + (to.y - from.y) * s,
      z: from.z + (to.z - from.z) * s,
    };
    spawnParticleSafe(
      player,
      trail.particleId,
      location,
      createTrailVars(
        trail.trailSize * trailSizeScale(player, location),
        trail.trailLifetimeSeconds,
        color,
      ),
    );
  }
}

/**
 * 向きに制限がある装置の、先頭の近くの軌跡を描き直す（毎 tick）。描いてから age tick たった部分を、
 * 青紫からいつもの紫へ deviceGradientTicks かけて近づけ、先頭から軌跡へのグラデーションにする。
 * 当たって止まった後も、残りの部分が紫になるまで続ける。
 */
function drawDeviceTrailGradient(
  player: Player,
  device: AntiGravityDevice,
): void {
  if (!previousDeployDirs.has(player.id)) return;
  const { effects, ballistic } = antiGravityHookshotConfig;
  const steps = effects.deviceGradientTicks;
  const path = device.path;
  // 当たって止まってからは軌跡が増えないので、止まってからの tick 数だけ古くなる
  const offset =
    device.landedAtTicks === undefined
      ? 0
      : device.elapsedTicks - device.landedAtTicks;
  for (let j = 0; j + 1 < path.length; j++) {
    const age = j + offset;
    if (age < 1) continue;
    if (age > steps) break;
    drawDeviceTrail(
      player,
      path[path.length - 2 - j],
      path[path.length - 1 - j],
      getTrailGradientColor(
        effects.deviceRestrictedColor,
        ballistic.trail.color,
        age,
        steps,
      ),
    );
  }
}

/** 装置の先頭（毎 tick） */
function drawDeviceHead(player: Player, location: Vector3): void {
  const trail = antiGravityHookshotConfig.ballistic.trail;
  spawnParticleSafe(
    player,
    trail.particleId,
    location,
    createTrailVars(
      trail.headSize * trailSizeScale(player, location),
      trail.headLifetimeSeconds,
      getDeviceColor(player),
    ),
  );
}

// ---------------------------------------------------------------------------
// 毎 tick の更新
// ---------------------------------------------------------------------------

/**
 * 効果音付き猶予のチャージ音（分散和音を低い順に）。効果音付き猶予に入ってからの tick で鳴らすので、
 * ブロックに当たったかどうか（当たった tick）で音は変わらない
 */
function playChargeSound(player: Player, device: AntiGravityDevice): void {
  const { device: deviceConfig, effects } = antiGravityHookshotConfig;
  const pitch = getCountdownNotePitch(
    device.elapsedTicks - getDeviceChargeStart(device.landedAtTicks, deviceConfig),
    effects.chargeSoundIntervalTicks,
    effects.chargeNoteSemitones,
    effects.chargeBaseSemitone,
  );
  if (pitch !== null) playSoundSafe(player, effects.chargeSoundId, pitch);
}

/** 回収してから重力場が消えるまでの音（チャージ音の分散和音を、展開のときと逆に高い順に） */
function playDismissSound(player: Player, elapsedTicks: number): void {
  const { effects } = antiGravityHookshotConfig;
  // elapsedTicks は回収した tick に 1
  const pitch = getCountdownNotePitch(
    elapsedTicks - 1,
    effects.chargeSoundIntervalTicks,
    [...effects.chargeNoteSemitones].reverse(),
    effects.chargeBaseSemitone,
  );
  if (pitch !== null) playSoundSafe(player, effects.chargeSoundId, pitch);
}

/**
 * 高さの範囲の面ちょうどに置くと、面の外として扱われる（パーティクルが出ない）ことがあるので、
 * 面の上に置くもの（平面の点・面で止まった装置の軸）は、この分だけ内側に寄せる (blocks)
 */
const HEIGHT_EDGE_MARGIN = 0.05;

/**
 * 重力場が効く高さの範囲: ディメンションの最低高度〜最高高度を、heightLimitInset ブロックずつ内側にしたもの。
 * 最高高度以上・最低高度未満にはパーティクルが出ないので、重力場はこの中だけで効かせ、装置はこの面で止め、
 * この面に平面のパーティクルを描く。読めなければ null（制限しない）。
 */
function getHeightRange(dimension: Dimension): HeightRange | null {
  try {
    const { min, max } = dimension.heightRange;
    const inset = antiGravityHookshotConfig.field.heightLimitInset;
    return { min: min + inset, max: max - inset };
  } catch {
    return null;
  }
}

/**
 * 1 tick にプレイヤーがこれより大きく動いたら、テレポート（ワープなど）とみなし、装置は当たり判定なしで同じだけずらす
 * （テレポートでは相対位置を丸ごと保つ。通り道のブロックには当たらない。はるか後ろに置いていかないように）
 */
const DEVICE_TELEPORT_DISTANCE = 8;

/**
 * 装置を 1 tick 進めます。押し続けている間は視点の向きへ向きを変える。
 * 投げたときのプレイヤーの速度がのった速度（getDeviceLaunchVelocity）で進み、飛ぶ向き以外の成分は空気抵抗で減る
 * （stepDeviceVelocity）。投げた後のプレイヤーの動きにはついて行かない。
 * 進む向きへ投げれば、その速さを保てば追い越さず（見失わない）、真横へ投げるとしばらくついてきてからだんだん遅れる
 * （別の向きの重力場へ乗り移るには、先へ投げて視線で曲げる）。
 * 展開の autopilotTicks tick 前からは自動操作（軸の向きへなめらかに曲げ、最後の tick で加速。stepDeviceAutopilot）。
 * ブロックに当たったらそこで止まり、その後はプレイヤーについて行かない（向きは当たる直前のまま）。
 * 最高高度・最低高度の面も天井・床のブロックと同じに扱い、そこで止まる（展開するマスは範囲の中のすぐ内側）。
 */
function moveDevice(player: Player, device: AntiGravityDevice): void {
  const { device: config } = antiGravityHookshotConfig;
  const playerLocation = player.location;
  const playerDelta = Vector3Utils.subtract(
    playerLocation,
    device.lastPlayerLocation,
  );
  device.lastPlayerLocation = playerLocation;
  // 当たった後は向きを変えない（展開の向きは当たる直前の向きで決める）
  if (device.landedAtTicks !== undefined) return;
  const totalTicks = config.flightTicks + config.chargeTicks;
  const remainingTicks = totalTicks - device.elapsedTicks + 1;
  if (remainingTicks <= config.autopilotTicks) {
    // 展開直前の自動操作: 入った瞬間に、装置の向きと曲がっている勢いで軸の向きを決めて固定し（getAutopilotHeading）、
    // 長押しは効かせず、軸の向きへ均等に曲げ、最後の tick で加速して軸と重なる直線を飛ぶ
    if (!device.autopilotAxis) {
      // 前に展開した向きと同じなら、別の向きへ強制で曲げる（同じ向きに続けて展開できない）
      const choice = chooseDeployGravityDir(
        device.path,
        device.direction,
        previousDeployDirs.get(player.id),
        getAutopilotHeading(device),
      );
      device.autopilotAxis = choice.gravityDir;
      if (choice.forced) {
        playSoundSafe(
          player,
          antiGravityHookshotConfig.effects.deployAxisForcedSoundId,
        );
      }
    }
    device.steering = false;
    const next = stepDeviceAutopilot(
      device.velocity,
      device.direction,
      device.autopilotAxis,
      remainingTicks,
      config.speed,
      config.autopilotFinalSpeed,
    );
    device.direction = next.direction;
    device.velocity = next.velocity;
  } else {
    steerDevice(player, device);
  }
  advanceDevice(player, device, playerDelta);
}

/**
 * 自動操作の軸を決める向き: 装置の向きに、曲がっている勢い（直前の tick に曲がった分）のまま
 * 自動操作の tick 数だけ曲がり続けた分を足した向き（extrapolateTurn）。視線は見ない
 */
function getAutopilotHeading(device: AntiGravityDevice): Vector3 {
  return extrapolateTurn(
    device.direction,
    device.previousDirection,
    antiGravityHookshotConfig.device.autopilotTicks,
  );
}

/** 自動操作の前: 押し続けている間は視点の向きへ曲げ、横向きの速度を空気抵抗で減らす */
function steerDevice(player: Player, device: AntiGravityDevice): void {
  const { device: config } = antiGravityHookshotConfig;
  let newDirection = device.direction;
  if (device.steering) {
    if (isAntiGravityUseHeld(player)) {
      // 視点の向きへ、1 tick に steerMaxDegPerTick までしか曲がらない
      newDirection = rotateTowards(
        device.direction,
        normalizeOr(player.getViewDirection(), device.direction),
        (config.steerMaxDegPerTick * Math.PI) / 180,
      );
    } else {
      device.steering = false;
    }
  }
  device.velocity = stepDeviceVelocity(
    device.velocity,
    device.direction,
    newDirection,
    config.speed,
    config.crossDrag,
  );
  device.previousDirection = device.direction;
  device.direction = newDirection;
}

/** 装置を今の速度で 1 tick 進める（テレポートのずらし・ブロック・高さの面で止まる） */
function advanceDevice(
  player: Player,
  device: AntiGravityDevice,
  playerDelta: Vector3,
): void {
  let from = device.position;
  const motion = device.velocity;
  if (Vector3Utils.magnitude(playerDelta) > DEVICE_TELEPORT_DISTANCE) {
    from = Vector3Utils.add(from, playerDelta);
    // 軌跡も同じだけずらす（テレポートで進んだ分を、展開の向きに数えない）
    device.path = device.path.map((p) => Vector3Utils.add(p, playerDelta));
  }
  const distance = Vector3Utils.magnitude(motion);
  const hit =
    distance > EPSILON
      ? raycastBlock(player.dimension, from, motion, {
          maxDistance: distance,
          scanMissed: true,
        })
      : null;
  const end = Vector3Utils.add(from, motion);
  const range = getHeightRange(player.dimension);
  const exit = range ? findHeightRangeExit(from, end, range) : undefined;
  if (
    range &&
    exit !== undefined &&
    (!hit || exit * distance < hit.distance)
  ) {
    const to = Vector3Utils.add(from, Vector3Utils.scale(motion, exit));
    drawDeviceTrail(player, from, to);
    device.position = to;
    recordDevicePath(device);
    device.landedAtTicks = device.elapsedTicks;
    device.landedBlock = {
      x: Math.floor(to.x),
      y: clampCellYToHeightRange(to.y, range),
      z: Math.floor(to.z),
    };
    playSoundSafe(player, antiGravityHookshotConfig.hitSoundId);
    return;
  }
  const to = hit ? hit.point : end;
  drawDeviceTrail(player, from, to);
  device.position = to;
  recordDevicePath(device);
  if (hit) {
    device.landedAtTicks = device.elapsedTicks;
    device.landedBlock = {
      x: Math.floor(hit.hit.block.x),
      y: Math.floor(hit.hit.block.y),
      z: Math.floor(hit.hit.block.z),
    };
    playSoundSafe(player, antiGravityHookshotConfig.hitSoundId);
  }
}

/**
 * プレイヤーごとの、前に展開した重力の向き。自動操作で同じ向きに続けて展開しないために使う。
 * 余韻エフェクトの外に持つ（体の重力が弱まりきって余韻エフェクトが消えても、空中にいる間は残す）。
 * 体の重力がない状態で地面に立つか、ホバー状態になるか、水に触れたら消す（subscribePreviousDeployDirReset）。
 * 自動操作の前に当たった装置は、同じ向きでもそのまま展開する（狙って当てるテクニック）。記録はする。
 */
const previousDeployDirs = new Map<string, Vector3>();

/** 前に展開した向きの記録を、地面に立つ・ホバーする・水に触れたら消す（毎 tick） */
function subscribePreviousDeployDirReset(): void {
  system.runInterval(() => {
    if (previousDeployDirs.size === 0) return;
    for (const player of world.getAllPlayers()) {
      if (!previousDeployDirs.has(player.id)) continue;
      const body = getEffectData(player)?.body;
      if (
        shouldResetPreviousDeployDir(
          !!body,
          !!body && isHovering(body),
          player.isOnGround,
          player.isInWater,
        )
      ) {
        previousDeployDirs.delete(player.id);
      }
    }
  }, 1);
  world.afterEvents.playerLeave.subscribe((event) => {
    previousDeployDirs.delete(event.playerId);
  });
}

/** 今の軌跡のまま展開すると、前に展開した向きと同じになるか（揺れの表現に使う。自動操作・当たった後は false） */
function isHeadingToPreviousDir(
  player: Player,
  device: AntiGravityDevice,
): boolean {
  const previous = previousDeployDirs.get(player.id);
  if (!previous || device.landedAtTicks !== undefined || device.autopilotAxis) {
    return false;
  }
  // 自動操作で軸を決めるのと同じ決め方（装置の向きと曲がっている勢い）
  const dir = chooseDeployGravityDir(
    device.path,
    device.direction,
    undefined,
    getAutopilotHeading(device),
  ).gravityDir;
  return dir.x === previous.x && dir.y === previous.y && dir.z === previous.z;
}

/** 装置の位置を軌跡に足し、最後の directionSampleTicks tick 分（位置は 1 つ多く）だけ残す */
function recordDevicePath(device: AntiGravityDevice): void {
  device.path.push(device.position);
  // 向きを決める最後の数 tick と、グラデーションに描き直す数 tick（区間の数 + 1 点）
  const config = antiGravityHookshotConfig;
  const keep =
    Math.max(
      config.device.directionSampleTicks,
      config.effects.deviceGradientTicks + 1,
    ) + 1;
  if (device.path.length > keep) device.path.splice(0, device.path.length - keep);
}

/**
 * 装置を展開する位置と向き: 軸は装置の今の位置（当たったら当たった点）を通る（グリッドにそろえない）。
 * 高さの範囲の端で止まったときは、範囲の内側へ少し寄せる。重力の向きは軌跡の最後の数 tick に進んだ向きに一番平行な軸。
 * ワープ用のアンカーは、当たったブロック、または今の位置を含むマス（グリッドのまま）。
 */
function getDevicePlacement(
  player: Player,
  device: AntiGravityDevice,
): AntiGravityFieldPlacement {
  const range = getHeightRange(player.dimension);
  const center = range
    ? {
        ...device.position,
        y: clampYToHeightRange(device.position.y, range, HEIGHT_EDGE_MARGIN),
      }
    : device.position;
  const block = device.landedBlock ?? {
    x: Math.floor(center.x),
    y: range ? clampCellYToHeightRange(center.y, range) : Math.floor(center.y),
    z: Math.floor(center.z),
  };
  return {
    center,
    warpAnchorCenter: { x: block.x + 0.5, y: block.y + 0.5, z: block.z + 0.5 },
    // 自動操作に入っていれば、入った瞬間に決めた向き。入る前に当たったら、当たるまでの軌跡で決める
    gravityDir:
      device.autopilotAxis ??
      getTrajectoryGravityDir(device.path, device.direction),
  };
}

/**
 * 装置を進め、カウントダウンが終わったら重力場を展開します（前の重力場と入れ替える）。
 * 軸は装置が展開した点を通り、重力の向きは軌跡の最後の数 tick に進んだ向きに一番平行な軸（getDevicePlacement）。
 * 同じ向きにも展開できる。耐久値は展開したときに 1 消費する。
 */
function stepDevice(player: Player, data: AntiGravityFieldEffectData): void {
  const device = data.device;
  if (!device) return;
  const config = antiGravityHookshotConfig;
  device.elapsedTicks += 1;
  moveDevice(player, device);
  const stage = getDeviceStage(
    device.elapsedTicks,
    device.landedAtTicks,
    config.device,
  );
  if (stage === "flight") return;
  if (stage === "charge") {
    playChargeSound(player, device);
    return;
  }

  const placement = getDevicePlacement(player, device);
  endField(data);
  previousDeployDirs.set(player.id, placement.gravityDir);
  data.field = {
    ...placement,
    elapsedTicks: 0,
    entered: false,
  };
  data.device = undefined;
  playSoundSafe(player, config.effects.switchSoundId);
  hookContext?.consumeDurability(player, config.itemTypeId, device.slotIndex);
}

/**
 * 胸位置が重力場の円柱の中にあるか。円柱は最高高度・最低高度の面で切る（その外にはパーティクルが出ず、
 * 範囲が見えないので、重力場も効かせない。上向きの重力場では最高高度が天井になる）。
 */
function isPlayerInsideField(
  player: Player,
  field: AntiGravityActiveField,
): boolean {
  const config = antiGravityHookshotConfig.field;
  const range = getHeightRange(player.dimension);
  if (range && !isWithinHeightRange(getChestLocation(player).y, range)) {
    return false;
  }
  return isInsideCylinder(
    getChestLocation(player),
    field.center,
    Vector3Utils.scale(field.gravityDir, -1),
    getCylinderRadius(field.elapsedTicks, config),
  );
}

/**
 * 重力場の消失を判定し、円柱の中にいれば体の重力を満タンにします（効果時間はない）。
 * 初めて入った瞬間は浮く高さを基準に戻し、展開してすぐなら反発します（反発するなら true）。
 */
function stepField(player: Player, data: AntiGravityFieldEffectData): boolean {
  const field = data.field;
  if (!field) return false;
  const config = antiGravityHookshotConfig;

  if (field.exitSoundCooldownTicks && field.exitSoundCooldownTicks > 0) {
    field.exitSoundCooldownTicks -= 1;
  }

  // 回収中: dismissTicks たったら消える（それまでは今までどおり効いている）
  if (field.dismissElapsedTicks !== undefined) {
    field.dismissElapsedTicks += 1;
    playDismissSound(player, field.dismissElapsedTicks);
    if (field.dismissElapsedTicks >= config.field.dismissTicks) {
      endField(data);
      playSoundSafe(player, config.effects.fieldExitSoundId);
      return false;
    }
  }

  // アンカーのブロックが空気になっても消えない（空中のアンカーとそろえる）
  if (!isPlayerInsideField(player, field)) {
    if (
      field.wasInside &&
      !(field.exitSoundCooldownTicks && field.exitSoundCooldownTicks > 0)
    ) {
      playSoundSafe(player, config.effects.fieldExitSoundId);
      field.exitSoundCooldownTicks = config.effects.fieldExitSoundCooldownTicks;
    }
    field.wasInside = false;
    // 広がりきった後に円柱の外にいれば、もう入ることはまずないので解除する（§5.1）
    if (field.elapsedTicks >= config.field.radiusGrowTicks) endField(data);
    return false;
  }
  field.wasInside = true;

  const firstEntry = !field.entered;
  field.entered = true;
  // 新しい重力場に乗り移ったら、ワープのタイマーを最初から数え直す（乗り移った直後にワープしないように）
  if (firstEntry) data.warpTimerTicks = 0;
  if (!data.body || firstEntry) {
    data.body = {
      gravityDir: field.gravityDir,
      elapsedTicks: 0,
      hoverHeight: config.hover.height,
      wasBraking: data.body?.wasBraking ?? false,
      anchorCenter: field.warpAnchorCenter,
    };
  } else {
    const dirChanged =
      data.body.gravityDir.x !== field.gravityDir.x ||
      data.body.gravityDir.y !== field.gravityDir.y ||
      data.body.gravityDir.z !== field.gravityDir.z;
    data.body.gravityDir = field.gravityDir;
    data.body.elapsedTicks = 0;
    data.body.anchorCenter = field.warpAnchorCenter;
    if (dirChanged) {
      data.body.stableFloorCoord = undefined;
      data.body.stepSwitchOrigin = undefined;
      data.body.stepSwitchTicks = undefined;
    }
  }

  if (
    !firstEntry ||
    getCylinderRadius(field.elapsedTicks, config.field) >
      config.field.redirectMaxRadius ||
    isConnectedToOtherHook(player) ||
    Vector3Utils.magnitude(player.getVelocity()) < EPSILON
  ) {
    return false;
  }
  playSoundSafe(player, config.effects.redirectSoundId);
  return true;
}

/**
 * ホバー中か: 前の tick に測った床の面が、浮く力の届く範囲（浮く高さ + probeExtra）にある（接地を含む）。
 */
function isHovering(body: AntiGravityBody): boolean {
  const distance = body.floorDistance;
  return (
    distance !== undefined &&
    distance <= body.hoverHeight + antiGravityHookshotConfig.hover.probeExtra
  );
}

function isWearingElytra(player: Player): boolean {
  try {
    const equip = player.getComponent(EntityComponentTypes.Equippable);
    return equip?.getEquipment(EquipmentSlot.Chest)?.typeId === "minecraft:elytra";
  } catch {
    return false;
  }
}

function effectiveHoverConfig(player: Player) {
  const { hover } = antiGravityHookshotConfig;
  if (!player.isGliding) return hover;
  return {
    ...hover,
    heightMax: hover.glidingHeightMax,
    heightStep: hover.glidingHeightStep,
    maxAccel: hover.glidingMaxAccel,
  };
}

/**
 * Jump・Shift で浮く高さを変えます（§6.4）。反重力フックショット、またはフックショット以外のアイテム（素手含む）を持ち、ホバー中のときに効く。
 * - Jump を押している間: heightMax まで上がる
 * - Shift を押している間: heightMin まで下がり、床までの距離を測る八角形が probeRadiusMin へ縮む
 *   （離すと probeRadiusMax へ戻る）。押し続けても解除はしない（解除は右クリックの回収だけ）
 * - どちらも押していない（またはホバー中でない・他のフックショットを持っている）: 基準の高さへ戻る
 */
function stepHoverInput(player: Player, body: AntiGravityBody): void {
  const hover = effectiveHoverConfig(player);
  const mainhandId = getMainhandItem(player)?.typeId;
  const isOtherHookshot =
    mainhandId !== undefined &&
    mainhandId !== ANTI_GRAVITY_ITEM_ID &&
    HookshotSystem.isHookshotItem(mainhandId);
  const active = !isOtherHookshot && isHovering(body);
  const jump =
    active && (isInputButtonPressed(player, "Jump") || player.isJumping);
  const sneak = active && !jump && isSneakButtonPressed(player);

  body.probeRadius = stepProbeRadius(
    body.probeRadius ?? hover.probeRadiusMax,
    sneak,
    hover,
  );
  if (jump) {
    body.hoverHeight = Math.min(
      hover.heightMax,
      body.hoverHeight + hover.heightStep,
    );
  } else if (sneak) {
    body.hoverHeight = Math.max(
      hover.heightMin,
      body.hoverHeight - hover.heightStep,
    );
  } else if (body.hoverHeight < hover.height) {
    body.hoverHeight = Math.min(
      hover.height,
      body.hoverHeight + hover.heightStep,
    );
  } else if (body.hoverHeight > hover.height) {
    body.hoverHeight = Math.max(
      hover.height,
      body.hoverHeight - hover.heightStep,
    );
  }
}

/**
 * 自前の移動（§6.9）を使うか: 体の重力がある間、クリエイティブ飛行していなければ使う
 * （浮いている・接地・滑空・他のフックショットに接続のどれでも。このときバニラの移動の許可を切る）。
 */
function shouldUseCustomMovement(player: Player): boolean {
  if (!antiGravityHookshotConfig.movement.disableVanillaMovement) return false;
  return !player.isFlying;
}

/** 同じ床面とみなす軸座標の誤差 (blocks) */
const SAME_FLOOR_EPSILON = 0.05;
/**
 * 八角形の中心 center から向き offset（外側の点へのずれ）へ、ブロックに遮られずに進める距離を返します
 * （offset の長さまでにブロックがなければ Infinity）。
 * 八角形は体より大きいので、点が壁のブロックの中や向こう側に入ることがある。そこから測ると
 * 壁をよじ登ってしまうので、この距離より先の点は使わない。同じ向きの内側の点もこの 1 本で判断する。
 * 床をかすめないよう、重力と逆の向きへ少し浮かせて調べる。
 */
function getProbeClearDistance(
  player: Player,
  center: Vector3,
  offset: Vector3,
  gravityDir: Vector3,
): number {
  const length = Vector3Utils.magnitude(offset);
  if (length <= EPSILON) return Infinity;
  const from = Vector3Utils.add(
    center,
    Vector3Utils.scale(gravityDir, -PROBE_BACKOFF),
  );
  const hit = raycastBlock(player.dimension, from, offset, {
    maxDistance: length,
  });
  return hit ? hit.distance : Infinity;
}

/**
 * 重力の向き N にある床の面までの距離 d を測ります（八角形の中心（getProbeCenter）のまわりの外側 8 点・内側 4 点から。一番近いもの）。
 * 八角形の半径は body.probeRadius（Shift で縮む）。
 * 先に全部の点から床までの線を飛ばし、ほかより近い床を見た点の向きだけ、遮られていないかを確かめて、
 * 遮られている点は使わない（selectProbeDirectionsToCheck）。平らな床では確かめる線はいらない。
 * maxDistance までに面がなければ Infinity。
 */
function measureFloorDistance(
  player: Player,
  gravityDir: Vector3,
  maxDistance: number,
  originBase: Vector3,
  body: AntiGravityBody,
): number {
  const { hover, effects } = antiGravityHookshotConfig;
  const radius = body.probeRadius ?? hover.probeRadiusMax;
  const center = getProbeCenter(originBase, gravityDir, radius);
  const offsets = getProbePointOffsets(gravityDir, radius);

  const rawHits = offsets.map((offset) =>
    raycastBlock(
      player.dimension,
      Vector3Utils.add(center, offset),
      gravityDir,
      { maxDistance, backOffset: PROBE_BACKOFF, minRayDistance: 1.2 },
    ),
  );

  // ほかより近い床を見た点の向きだけ、遮られずに進める距離を調べる（同じ向きの外側と内側の点で共有）
  const outer = getProbeOffsets(gravityDir, radius);
  const clearDistances = new Map<number, number>();
  for (const dir of selectProbeDirectionsToCheck(
    rawHits.map((hit) => hit?.distance),
    SAME_FLOOR_EPSILON,
  )) {
    clearDistances.set(
      dir,
      getProbeClearDistance(player, center, outer[dir], gravityDir),
    );
  }

  let nearest = Infinity;
  let nearestFloorCoord = Infinity;
  let prevDist = Infinity;
  const prevFloorCoord = body.stableFloorCoord;

  const probeHits: (ProbeHit | null)[] = [];
  for (let k = 0; k < offsets.length; k++) {
    const clear = clearDistances.get(getProbeDirectionIndex(k)) ?? Infinity;
    const hit =
      Vector3Utils.magnitude(offsets[k]) < clear ? rawHits[k] : null;
    probeHits.push(hit ? { point: hit.point } : null);
    if (!hit) continue;
    const distance = hit.distance;
    const floorCoord = Vector3Utils.dot(hit.point, gravityDir);
    if (distance < nearest) {
      nearest = distance;
      nearestFloorCoord = floorCoord;
    }
    if (
      prevFloorCoord !== undefined &&
      Math.abs(floorCoord - prevFloorCoord) <= SAME_FLOOR_EPSILON
    ) {
      prevDist = Math.min(prevDist, distance);
    }
  }

  const distance = resolveStepFloorDistance(
    body,
    originBase,
    gravityDir,
    nearest,
    nearestFloorCoord,
    prevDist,
    hover,
  );
  // 採用した床の面（stableFloorCoord）に乗っている点を、八角形の点の濃さに使う
  body.probeFaintTicks = nextProbeFaintTicks(
    body.probeFaintTicks,
    getSupportedProbes(
      probeHits,
      gravityDir,
      body.stableFloorCoord,
      SAME_FLOOR_EPSILON,
    ),
    effects.supportHoldTicks,
  );
  return distance;
}

/**
 * ホバー中のラグ対策。体の重力がかかっている間は常に短い浮遊効果を付け直し、
 * 古い読み取りで落ちすぎたり跳ねたりしないようにする（解除の時に消す）。
 */
const hoverLevitation = new TemporaryLevitationManager();

interface PendingAntiGravityMotionInput {
  tick: number;
  body: AntiGravityBody;
  strength: number;
  redirect: boolean;
  customMove: boolean;
}

const pendingSystemInputs = new Map<string, PendingAntiGravityMotionInput>();
const pendingHoverProbeSamples = new Map<
  string,
  {
    location: Vector3;
    velocity: Vector3;
    predicted: boolean;
    gravityDir: Vector3;
    hoverHeight: number;
    distance: number;
    normalSpeed: number;
    strength: number;
    onGround: boolean;
    additive: boolean;
    redirect: boolean;
    braking: boolean;
    staleRatio: number;
  }
>();

/** 各軸の空気抵抗 drag の、ワールド座標軸に沿った向き axis での値 */
function dragAlong(drag: Vector3, axis: Vector3): number {
  return (
    Math.abs(axis.x) * drag.x +
    Math.abs(axis.y) * drag.y +
    Math.abs(axis.z) * drag.z
  );
}

/** 重力を向きと大きさに分けます（大きさがほぼ 0 ならバニラの向き） */
function splitGravity(gravity: Vector3): { dir: Vector3; magnitude: number } {
  const magnitude = Vector3Utils.magnitude(gravity);
  const dir =
    magnitude > EPSILON
      ? Vector3Utils.scale(gravity, 1 / magnitude)
      : VANILLA_GRAVITY_DIR;
  return { dir, magnitude };
}

/**
 * 体の重力と空気抵抗を、反重力が主導する（active）要求として出します。
 * 空気抵抗は空中か、自前の移動を使うときだけ置き換える。
 * - 状況に fallSpeedScale があれば、bodyPhysicsInMedium の値をそのまま（method "override"）
 * - なければ空気中の値を出し、MotionSystem が媒質に合わせて換算する（method "relative"）
 */
function outputActiveBodyPhysics(
  out: MotionOutput,
  physics: { gravity: Vector3; drag: Vector3 },
  inMedium: { gravity: Vector3; drag: Vector3; fixed: boolean },
  onGround: boolean,
  customMove: boolean,
): void {
  const src = inMedium.fixed ? inMedium : physics;
  const method = inMedium.fixed ? "override" : "relative";
  const { dir, magnitude } = splitGravity(src.gravity);
  out.gravityDirection(dir, "active");
  out.gravity({ value: magnitude, method, gliding: "cancel" }, "active");
  if (!onGround || customMove) {
    out.drag({ value: src.drag, method, worldAxis: true, gliding: "cancel" }, "active");
  }
}

function contributeAntiGravityMotion(
  player: Player,
  snapshot: MotionSnapshot,
  out: MotionOutput,
): void {
  const input = pendingSystemInputs.get(player.id);
  if (!input || input.tick !== system.currentTick) return;
  pendingSystemInputs.delete(player.id);

  const { body, strength, redirect, customMove } = input;
  const config = antiGravityHookshotConfig;
  const g = config.body.gravityMagnitude;
  const n = body.gravityDir;
  if (strength <= 0) return;

  const physics = getBodyPhysics(n, strength, config.body);
  const mediumPhysics = bodyPhysicsInMedium(physics, snapshot.medium, snapshot.situation, config.body);
  const connected = isConnectedToOtherHook(player);
  const normalSpeed = Vector3Utils.dot(snapshot.velocity, n);
  const distance = measureFloorDistance(
    player,
    n,
    Math.max(
      body.hoverHeight + config.hover.probeExtra,
      config.brake.height + Math.max(0, normalSpeed),
    ),
    snapshot.position,
    body,
  );
  body.floorDistance = distance;
  let moveAccel = customMove ? calculateCustomMovement(player, body) : ZERO;

  let braking = false;
  hoverLevitation.apply(player);
  if (connected) {
    const hoverConfig = effectiveHoverConfig(player);
    const hoverAccel = calculateHoverAccel(
      distance,
      body.hoverHeight,
      normalSpeed,
      strength,
      // 今の状況での重力（MotionSystem に渡す値と同じ）を打ち消す
      bodyGravityInMedium(g, snapshot.medium, snapshot.situation, config.body),
      hoverConfig,
    );
    const { dir: gDir, magnitude: gLen } = splitGravity(mediumPhysics.fixed ? mediumPhysics.gravity : physics.gravity);
    out.gravityDirection(gDir, "ambient");
    out.gravity({ value: gLen, method: mediumPhysics.fixed ? "override" : "relative" }, "ambient");
    out.addAcceleration(
      Vector3Utils.add(moveAccel, Vector3Utils.scale(n, -hoverAccel)),
    );
  } else if (redirect) {
    outputActiveBodyPhysics(out, physics, mediumPhysics, snapshot.onGround, customMove);
    const speed = Vector3Utils.magnitude(snapshot.velocity);
    out.target({
      axes: "xyz",
      approach: () => Vector3Utils.scale(n, speed),
    });
  } else {
    const dragN = dragAlong(mediumPhysics.drag, n);
    const gravityN = Vector3Utils.dot(mediumPhysics.gravity, n);
    const hoverConfig = effectiveHoverConfig(player);
    const hovering =
      body.hoverHeight > 0 &&
      distance <= body.hoverHeight + hoverConfig.probeExtra;

    outputActiveBodyPhysics(out, physics, mediumPhysics, snapshot.onGround, customMove);

    if (customMove) out.addAcceleration(moveAccel);

    const hoverTargetN = calculatePreciseNormalTarget({
      normalSpeed,
      distance,
      hoverHeight: body.hoverHeight,
      strength,
      gravityN,
      dragN,
      maxAccel: hoverConfig.maxAccel,
      probeExtra: hoverConfig.probeExtra,
    });
    const predictedNormal = hovering
      ? hoverTargetN
      : predictBodyNormalSpeed(normalSpeed, moveAccel, n, mediumPhysics, snapshot.medium);
    const brakedNormal = applyApproachBrake(
      predictedNormal,
      distance,
      strength,
      config.brake,
    );
    // 重力場は warp.speedCap（しきい値より上）までしか加速させない（超えた分は空気抵抗で減るだけ）
    const cappedNormal = capFieldNormalSpeed(
      brakedNormal,
      normalSpeed,
      dragN,
      config.warp.speedCap,
    );
    braking = brakedNormal < predictedNormal;
    if (braking && !body.wasBraking) {
      playSoundSafe(
        player,
        config.effects.brakeSoundId,
        config.effects.brakeSoundPitch,
      );
    }
    body.wasBraking = braking;

    if (hovering || braking || cappedNormal < predictedNormal) {
      const targetN = hovering && !braking ? hoverTargetN : cappedNormal;
      out.target({
        axes: { dir: n },
        approach: () => Vector3Utils.scale(n, targetN),
      });
    }
  }

  if (antiGravityHoverProbe.active) {
    pendingHoverProbeSamples.set(player.id, {
      location: snapshot.position,
      velocity: snapshot.velocity,
      predicted: snapshot.predicted,
      gravityDir: n,
      hoverHeight: body.hoverHeight,
      distance,
      normalSpeed,
      strength,
      onGround: snapshot.onGround,
      additive: connected,
      redirect,
      braking,
      staleRatio: snapshot.staleRatio,
    });
  }
}

/**
 * 空中にいる間、採掘速度上昇を短く付け直し、空中での採掘速度の低下（1/5）を打ち消します。
 * 接地したら付け直しをやめ、効果は自然に切れる（removeEffect は他の採掘速度上昇まで消すので使わない）。
 */
function refreshMiningHaste(player: Player): void {
  const { mining } = antiGravityHookshotConfig;
  refreshSharedMiningHaste(
    player,
    mining.hasteAmplifier,
    mining.hasteDurationTicks,
  );
}

// ---------------------------------------------------------------------------
// 速度の上限（ワープ。§6.10）
// ---------------------------------------------------------------------------

/** ワープ先で、体を面から離す距離 (blocks) */
const WARP_FACE_GAP = 0.05;

/** 重力の向きの速さ v_N の、ワープのしきい値（warp.speed。エアロベストでは変えない）に対する割合（負なら 0） */
function getWarpRatio(player: Player, body: AntiGravityBody): number {
  const vN = Vector3Utils.dot(player.getVelocity(), body.gravityDir);
  return Math.max(0, vN / antiGravityHookshotConfig.warp.speed);
}

/**
 * 今の重力場の円柱の中にいるか。ワープと予告は円柱の中だけ（§6.10）。
 * 撃ってから新しい円柱に入るまで（展開待ち・円柱が広がって届くまで）は外。
 */
function isInsideCurrentField(
  player: Player,
  data: AntiGravityFieldEffectData,
): boolean {
  return !!data.field && isPlayerInsideField(player, data.field);
}

/**
 * ワープ先を、体がちょうど1列のマス（縦2マス）に収まる位置にそろえます（§6.10）。
 * 重力の軸以外の2軸だけをそろえる: 水平の軸はブロックの中心（整数 + 0.5）、横向きの重力での高さ（足元）は整数。
 * 重力の軸は、アンカーの面（ブロックの境目）からの WARP_FACE_GAP と 1 ブロック単位のずらしで、もともとそろっている。
 */
function snapToWarpGrid(feet: Vector3, gravityDir: Vector3): Vector3 {
  const center = (v: number) => Math.floor(v) + 0.5;
  if (Math.abs(gravityDir.y) > 0.5) {
    return { x: center(feet.x), y: feet.y, z: center(feet.z) };
  }
  if (Math.abs(gravityDir.x) > 0.5) {
    return { x: feet.x, y: Math.round(feet.y), z: center(feet.z) };
  }
  return { x: center(feet.x), y: Math.round(feet.y), z: feet.z };
}

/**
 * ワープ先（足元）を返します: 軸からのずれを保ったまま、重力の向きに沿って平行移動し、
 * 体の重力の向きを向いた面が、アンカーの面（中心から -N へ 0.5）の WARP_FACE_GAP 手前に来る位置を、
 * 体が1列のマスに収まるようにそろえたもの（snapToWarpGrid）。
 * 埋まるかどうかは確かめない（findWarpDestination で確かめる）。
 */
export function getWarpDestination(
  feet: Vector3,
  anchorCenter: Vector3,
  gravityDir: Vector3,
): Vector3 {
  const face = Vector3Utils.subtract(
    anchorCenter,
    Vector3Utils.scale(gravityDir, 0.5),
  );
  const extreme = getFloorFaceCenter(feet, gravityDir);
  const shift =
    Vector3Utils.dot(face, gravityDir) -
    WARP_FACE_GAP -
    Vector3Utils.dot(extreme, gravityDir);
  return snapToWarpGrid(
    Vector3Utils.add(feet, Vector3Utils.scale(gravityDir, shift)),
    gravityDir,
  );
}

/** 体が入っても埋まらないブロックか（空気・水。溶岩などほかの液体は除く） */
function isWarpSpaceBlock(dimension: Dimension, location: Vector3): boolean {
  try {
    const block = dimension.getBlock(location);
    if (!block) return false;
    return (
      block.isAir ||
      block.typeId === "minecraft:water" ||
      block.typeId === "minecraft:flowing_water"
    );
  } catch {
    return false;
  }
}

/**
 * 足元 feet に立ったとき、体が入る2マスが空いているか。
 * ワープ先は体がちょうど1列のマス（縦2マス）に収まる位置にそろえている（snapToWarpGrid）ので、
 * 足のマスとその上のマスだけを見ればよく、空いていれば埋まらずに出られる。
 */
function isStandingSpaceFree(dimension: Dimension, feet: Vector3): boolean {
  const x = Math.floor(feet.x);
  const y = Math.floor(feet.y + 0.01);
  const z = Math.floor(feet.z);
  return (
    isWarpSpaceBlock(dimension, { x, y, z }) &&
    isWarpSpaceBlock(dimension, { x, y: y + 1, z })
  );
}

/**
 * ワープ先の候補を、探す順に返します（§6.10）:
 * 軸からのずれを保ったアンカーの面 → 後ろ（重力の逆向き）へ 1〜searchBlocks → 前（重力の向き）へ 1〜searchBlocks。
 * 1 ブロック単位でずらすので、面からのすき間（WARP_FACE_GAP）はブロックの境目にそろったまま。
 */
export function getWarpCandidates(
  feet: Vector3,
  anchorCenter: Vector3,
  gravityDir: Vector3,
  searchBlocks: number,
): Vector3[] {
  const base = getWarpDestination(feet, anchorCenter, gravityDir);
  const candidates = [base];
  for (let k = 1; k <= searchBlocks; k++) {
    candidates.push(
      Vector3Utils.subtract(base, Vector3Utils.scale(gravityDir, k)),
    );
  }
  for (let k = 1; k <= searchBlocks; k++) {
    candidates.push(Vector3Utils.add(base, Vector3Utils.scale(gravityDir, k)));
  }
  return candidates;
}

/**
 * 候補がすべて埋まっていたときのワープ先（足元）: アンカーの手前（§6.10）。
 * 軸からのずれを 0 にし、体の床側の面をアンカーの面に合わせる（横向きなら足元をアンカーのブロックの下の面の高さに）。
 * 撃ったときの線が通った「面に接した手前の 1 マス」に、体の床側が入る。
 */
export function getWarpFallback(
  anchorCenter: Vector3,
  gravityDir: Vector3,
): Vector3 {
  const feetOnAxis = {
    x: anchorCenter.x,
    y: Math.abs(gravityDir.y) > 0.5 ? anchorCenter.y : anchorCenter.y - 0.5,
    z: anchorCenter.z,
  };
  return getWarpDestination(feetOnAxis, anchorCenter, gravityDir);
}

/**
 * ワープ先を決めます: 候補（getWarpCandidates）のうち最初に空いている位置。
 * どれも埋まっていれば、アンカーの手前へ強制的に移す（getWarpFallback）。
 */
function findWarpDestination(player: Player, body: AntiGravityBody): Vector3 {
  const candidates = getWarpCandidates(
    player.location,
    body.anchorCenter,
    body.gravityDir,
    antiGravityHookshotConfig.warp.searchBlocks,
  );
  for (const feet of candidates) {
    if (isStandingSpaceFree(player.dimension, feet)) return feet;
  }
  return getWarpFallback(body.anchorCenter, body.gravityDir);
}

/** ワープの音とパーティクルを出します */
function playWarpEffect(player: Player, feet: Vector3): void {
  const { warp } = antiGravityHookshotConfig;
  const center = Vector3Utils.add(feet, { x: 0, y: 1, z: 0 });
  try {
    player.dimension.playSound(warp.soundId, center);
  } catch {}
  for (let i = 0; i < 8; i++) {
    const angle = (i / 8) * Math.PI * 2;
    spawnParticleSafe(
      player,
      warp.particleId,
      Vector3Utils.add(center, {
        x: Math.cos(angle) * 0.5,
        y: (i % 3) * 0.4 - 0.4,
        z: Math.sin(angle) * 0.5,
      }),
    );
  }
}

/**
 * ワープします: 軸に沿ってアンカーの面へテレポートし（埋まっていれば前後に空きを探し、なければアンカーの手前）、
 * 速度を 0 にして落下距離を消し、
 * 重力場を解除する。体の重力は残し、経過時間を 0 に戻す（展開待ちはそのまま）。
 */
function warpToAnchor(
  player: Player,
  data: AntiGravityFieldEffectData,
  body: AntiGravityBody,
): void {
  const origin = player.location;
  const destination = findWarpDestination(player, body);
  data.warpTimerTicks = 0;
  playWarpEffect(player, origin);
  try {
    player.teleport(destination, { dimension: player.dimension });
    motionSystem.teleported(player, MOTION_OWNERS.antiGravity);
    hoverLevitation.clear(player);
    playWarpEffect(player, destination);
  } catch {}
  try {
    player.clearVelocity();
  } catch {}
  resetFallDistance(player);
  endField(data);
  body.elapsedTicks = 0;
  body.wasBraking = false;
}

/**
 * ワープの判定と予告。重力の向きの速さがしきい値以上のまま warp.holdTicks 続いたら（タイマー。下回るとリセット、
 * 新しい重力場に乗り移ってもリセット）、他のフックショットに接続しておらず、重力場の円柱の中なら、
 * その重力場のアンカーへワープして重力場を解除し、true（この tick は力を与えない）。
 * 円柱の外と、回収中の重力場の中ではワープしない。
 * 予告の音は、しきい値を超えてからの時間（タイマー）で、等間隔に warnBeats 回鳴らす（その次の拍でワープ）。
 * ワープしない場面（円柱の外・接続中）でも鳴らす。
 */
function stepWarp(
  player: Player,
  data: AntiGravityFieldEffectData,
  body: AntiGravityBody,
): boolean {
  const { warp } = antiGravityHookshotConfig;
  const ratio = getWarpRatio(player, body);
  const timer = stepWarpTimer(data.warpTimerTicks ?? 0, ratio);
  data.warpTimerTicks = timer;
  if (timer >= warp.holdTicks && !isConnectedToOtherHook(player)) {
    // 円柱の中だけ: その重力場のアンカーへワープして重力場を解除する（無限に落ち続けないように）。
    // 回収中の重力場の中ではワープしない（もうすぐ消えるので）
    if (
      isInsideCurrentField(player, data) &&
      data.field?.dismissElapsedTicks === undefined
    ) {
      warpToAnchor(player, data, body);
      return true;
    }
  }
  if (getWarpWarnBeat(timer, warp.holdTicks, warp.warnBeats) !== null) {
    playSoundSafe(player, warp.warnSoundId, warp.warnPitch);
  }
  return false;
}

/**
 * 余韻エフェクトの onTick: 飛んでいる装置 → 重力場（体の重力を満タンにする）→ ワープの判定 → 体の重力の力 → 時間を進める。
 * 何も残っていなければ false を返して終わる。
 */
export function tickAntiGravityField(
  player: Player,
  data: AntiGravityFieldEffectData,
): boolean {
  const config = antiGravityHookshotConfig;
  stepDevice(player, data);
  const redirect = stepField(player, data);

  const body = data.body;
  if (body) {
    const warped = stepWarp(player, data, body);
    stepHoverInput(player, body);
    const customMove = shouldUseCustomMovement(player);
    const allowJump = isWearingElytra(player) && !player.isGliding;
    setVanillaMovementLocked(player, customMove, allowJump);
    if (!warped) {
      pendingSystemInputs.set(player.id, {
        tick: system.currentTick,
        body,
        strength: getBodyStrength(body.elapsedTicks, config.body),
        redirect,
        customMove,
      });
    } else {
      pendingSystemInputs.delete(player.id);
      hoverLevitation.clear(player);
    }
    refreshMiningHaste(player);
    body.elapsedTicks += 1;
    if (getBodyStrength(body.elapsedTicks, config.body) <= 0) {
      data.body = undefined;
      pendingSystemInputs.delete(player.id);
      hoverLevitation.clear(player);
      // 体の重力があった間にためた落下距離を、消えた後の着地に持ち越さない
      resetFallDistance(player);
      releaseVanillaMovementLock(player);
    }
  } else {
    pendingSystemInputs.delete(player.id);
    hoverLevitation.clear(player);
  }
  if (data.field) data.field.elapsedTicks += 1;

  return !!(data.device || data.field || data.body);
}

/**
 * 体の重力の今の強さ（0〜1）を返します。体の重力がなければ null（HUD 表示用）。
 */
export function getAntiGravityStrength(player: Player): number | null {
  const body = getEffectData(player)?.body;
  if (!body) return null;
  return getBodyStrength(body.elapsedTicks, antiGravityHookshotConfig.body);
}

/**
 * 重力の向きの速さの、ワープのしきい値に対する割合（0〜）と、予告の割合を超えているかを返します。
 * 体の重力がなければ null（HUD 表示用。§10.5）。
 */
export function getAntiGravityWarpStatus(
  player: Player,
): { ratio: number; warning: boolean } | null {
  const body = getEffectData(player)?.body;
  if (!body) return null;
  const ratio = getWarpRatio(player, body);
  const data = getEffectData(player);
  return {
    ratio,
    // 予告を超えたか、しきい値を超えてタイマーが進んでいる
    warning:
      ratio >= antiGravityHookshotConfig.warp.warnRatio ||
      (data?.warpTimerTicks ?? 0) > 0,
  };
}

// ---------------------------------------------------------------------------
// 落下ダメージ
// ---------------------------------------------------------------------------

/**
 * 体の重力がある間の落下ダメージを取り消します（world.beforeEvents.entityHurt）。
 * このイベントが使えない版では何もしない。
 */
function subscribeFallDamageCancel(): void {
  const signal = (
    world.beforeEvents as {
      entityHurt?: typeof world.beforeEvents.entityHurt;
    }
  ).entityHurt;
  if (!signal) return;
  try {
    signal.subscribe(
      (event: EntityHurtBeforeEvent) => {
        const entity = event.hurtEntity;
        if (entity.typeId !== "minecraft:player") return;
        if (event.damageSource.cause !== EntityDamageCause.fall) return;
        if (getEffectData(entity as Player)?.body) event.cancel = true;
      },
      { allowedDamageCauses: [EntityDamageCause.fall] },
    );
  } catch {}
}

// ---------------------------------------------------------------------------
// 描画
// ---------------------------------------------------------------------------

/**
 * 軸の上での、プレイヤー（胸位置）の位置を返します（アンカーの中心からの、軸の向き A = -N への距離）。
 * 円柱は軸の向きに無限に続くので、直線と流れる円はこの位置の前後に描く。
 */
function getPlayerAlongAxis(
  player: Player,
  placement: AntiGravityFieldPlacement,
): number {
  return -Vector3Utils.dot(
    Vector3Utils.subtract(getChestLocation(player), placement.center),
    placement.gravityDir,
  );
}

/**
 * 軸の上の位置 along の点を返します（アンカーの中心から A = -N の向きへ along）。
 */
function getAxisPoint(
  placement: AntiGravityFieldPlacement,
  along: number,
): Vector3 {
  return Vector3Utils.subtract(
    placement.center,
    Vector3Utils.scale(placement.gravityDir, along),
  );
}

/**
 * 軸の直線・流れる円を描く範囲の中心（軸の上の位置）: プレイヤーの位置を、軸に沿った速さに応じて進む向きへずらしたもの
 * （getLookaheadAlong。進む先を早く見られるように）。half は範囲の長さの半分
 */
function getViewCenterAlong(
  player: Player,
  placement: AntiGravityFieldPlacement,
  half: number,
): number {
  const { effects } = antiGravityHookshotConfig;
  let axisSpeed = 0;
  try {
    // 軸の上の位置は A = -N の向きに増える
    axisSpeed = -Vector3Utils.dot(player.getVelocity(), placement.gravityDir);
  } catch {}
  return getLookaheadAlong(
    getPlayerAlongAxis(player, placement),
    axisSpeed,
    effects.axisLookaheadTicks,
    half,
    effects.axisLookaheadMaxRatio,
  );
}

/**
 * 軸の直線を、範囲の中心（getViewCenterAlong）の前後 lineLength / 2 ずつに描きます。
 * 粒子は軸の上の決まった位置（lineSpacing の倍数）に置くので、プレイヤーが動いてもちらつかない。
 */
function renderAxisLine(
  player: Player,
  placement: AntiGravityFieldPlacement,
): void {
  const { effects } = antiGravityHookshotConfig;
  const spacing = effects.lineSpacing;
  const half = effects.lineLength / 2;
  const center = getViewCenterAlong(player, placement, half);
  const from = Math.ceil((center - half) / spacing) * spacing;
  for (let along = from; along <= center + half; along += spacing) {
    spawnParticleSafe(
      player,
      effects.lineParticleId,
      getAxisPoint(placement, along),
    );
  }
}

/**
 * 円の粒子の大きさ: 半径が cylinderRadiusMin で ringParticleSizeMin、cylinderRadiusMax で
 * ringParticleSizeMax になるよう、半径に比例して大きくする（範囲の外は端の値）。
 */
function getRingParticleSize(radius: number): number {
  const { field, effects } = antiGravityHookshotConfig;
  const span = field.cylinderRadiusMax - field.cylinderRadiusMin;
  const t =
    span > 0
      ? Math.min(1, Math.max(0, (radius - field.cylinderRadiusMin) / span))
      : 1;
  return (
    effects.ringParticleSizeMin +
    (effects.ringParticleSizeMax - effects.ringParticleSizeMin) * t
  );
}

/**
 * 軸に垂直な面に、center を中心とする円を描きます。
 * 粒子の大きさは半径で決める（Molang: variable.ring_size）。
 */
function drawRing(
  player: Player,
  particleId: string,
  center: Vector3,
  basis: [Vector3, Vector3],
  radius: number,
): void {
  const pointCount = antiGravityHookshotConfig.effects.ringPointCount;
  const [u, v] = basis;
  const vars = new MolangVariableMap();
  vars.setFloat("variable.ring_size", getRingParticleSize(radius));
  for (let i = 0; i < pointCount; i++) {
    const angle = (i / pointCount) * Math.PI * 2;
    spawnParticleSafe(
      player,
      particleId,
      Vector3Utils.add(
        center,
        Vector3Utils.add(
          Vector3Utils.scale(u, Math.cos(angle) * radius),
          Vector3Utils.scale(v, Math.sin(angle) * radius),
        ),
      ),
      vars,
    );
  }
}

/**
 * 円柱の範囲を示す今の半径の円を描きます。
 * - 流れる円は、範囲の中心（getViewCenterAlong。プレイヤーの位置を進む向きへずらしたもの）の前後 ringLength / 2 ずつの
 *   範囲に、ringSpacing の間隔で並び、重力の向きへ流れる。範囲の端から出た円は、反対の端から入る（等間隔なので途切れない）。
 *   円の位置は軸の上で決まっているので、プレイヤーが動いても円は一緒に動かない
 */
function renderRings(
  player: Player,
  placement: AntiGravityFieldPlacement,
  radius: number,
  elapsedTicks: number,
): void {
  if (radius <= 0) return;
  const { effects } = antiGravityHookshotConfig;
  const axis = Vector3Utils.scale(placement.gravityDir, -1);
  const basis = getPerpendicularBasis(axis);
  const drawAt = (along: number) =>
    drawRing(player, effects.ringParticleId, getAxisPoint(placement, along), basis, radius);

  const spacing = effects.ringSpacing;
  const half = effects.ringLength / 2;
  const center = getViewCenterAlong(player, placement, half);
  // 重力の向き（along が減る向き）へ流れる: 円の位置は along ≡ phase (mod spacing)
  const flow = elapsedTicks * effects.ringFlowSpeed;
  const phase = ((-flow % spacing) + spacing) % spacing;
  const from = Math.ceil((center - half - phase) / spacing) * spacing + phase;
  for (let along = from; along < center + half; along += spacing) {
    // アンカーの面（TP の面）の上には描かない（面には自分の影だけを描く）
    if (Math.abs(along) < ANCHOR_RING_OFFSET) continue;
    drawAt(along);
  }
}

/**
 * アンカーの面（TP の面）に自分の影を落とします: 胸を軸に沿って面へ写した点（面から自分の側へ少し浮かせる）を中心に、
 * 面までの距離で大きさと色を変えた円を描く（近いほど小さく・明るく。getPlaneShadowCloseness）。
 * 面の上に点がまばらだと遠近感がつかめないので、自分との関係で距離を示す。円柱の中にいるときだけ描く
 */
function renderPlaneShadow(
  player: Player,
  placement: AntiGravityFieldPlacement,
  radius: number,
): void {
  const { effects } = antiGravityHookshotConfig;
  const along = getPlayerAlongAxis(player, placement);
  const chest = getChestLocation(player);
  // 胸を面へ写した点（軸からの横のずれはそのまま）
  const onPlane = Vector3Utils.add(chest, Vector3Utils.scale(placement.gravityDir, along));
  const offAxis = Vector3Utils.subtract(onPlane, placement.center);
  if (Vector3Utils.magnitude(offAxis) > radius) return;
  const axis = Vector3Utils.scale(placement.gravityDir, -1);
  const side = along < 0 ? -1 : 1;
  const center = Vector3Utils.add(onPlane, Vector3Utils.scale(axis, side * ANCHOR_RING_OFFSET));
  const closeness = getPlaneShadowCloseness(
    Math.abs(along) - ANCHOR_RING_OFFSET,
    effects.shadowNearDistance,
    effects.shadowFarDistance,
  );
  const ringRadius =
    effects.shadowRadiusFar + (effects.shadowRadiusNear - effects.shadowRadiusFar) * closeness;
  const [u, v] = getPerpendicularBasis(axis);
  const vars = new MolangVariableMap();
  vars.setFloat("variable.shadow_closeness", closeness);
  for (let i = 0; i < effects.shadowDotCount; i++) {
    const angle = (i / effects.shadowDotCount) * Math.PI * 2;
    spawnParticleSafe(
      player,
      effects.shadowParticleId,
      Vector3Utils.add(
        center,
        Vector3Utils.add(
          Vector3Utils.scale(u, Math.cos(angle) * ringRadius),
          Vector3Utils.scale(v, Math.sin(angle) * ringRadius),
        ),
      ),
      vars,
    );
  }
}

/** 重力の向き N に垂直な面に、center を中心とする半径 radius の小さな点の円を描きます */
function drawIndicatorRing(
  player: Player,
  center: Vector3,
  gravityDir: Vector3,
  radius: number,
): void {
  const { effects } = antiGravityHookshotConfig;
  const [u, v] = getPerpendicularBasis(gravityDir);
  for (let i = 0; i < effects.indicatorDotCount; i++) {
    const angle = (i / effects.indicatorDotCount) * Math.PI * 2;
    spawnParticleSafe(
      player,
      effects.indicatorParticleId,
      Vector3Utils.add(
        center,
        Vector3Utils.add(
          Vector3Utils.scale(u, Math.cos(angle) * radius),
          Vector3Utils.scale(v, Math.sin(angle) * radius),
        ),
      ),
    );
  }
}

/**
 * 体の円と床の面の点を描きます（§10.3）。
 * - 体の円: 重力の向きに垂直な面に、足元と腰の間を中心に描く。横向きの重力では、体に隠れないよう床の側へずらす
 * - 床の面の点: 床の面までの距離が測れていれば、その面の上（少し浮かせる）に、床までの距離を測る点
 *   （外側 8 点・内側 4 点）を描く。床に乗っていない点は薄く描く
 */
function renderGravityIndicator(player: Player, body: AntiGravityBody): void {
  const { effects } = antiGravityHookshotConfig;
  const n = body.gravityDir;
  const sideways = Math.abs(n.y) < 0.5;
  const bodyCenter = Vector3Utils.add(
    Vector3Utils.add(player.location, {
      x: 0,
      y: effects.indicatorHeight,
      z: 0,
    }),
    sideways ? Vector3Utils.scale(n, effects.indicatorSideOffset) : ZERO,
  );
  drawIndicatorRing(player, bodyCenter, n, effects.indicatorRadius);

  const distance = body.floorDistance;
  if (distance === undefined || !Number.isFinite(distance)) return;
  const radius =
    body.probeRadius ?? antiGravityHookshotConfig.hover.probeRadiusMax;
  const floorCenter = Vector3Utils.add(
    getProbeCenter(player.location, n, radius),
    Vector3Utils.scale(n, Math.max(0, distance - effects.floorIndicatorLift)),
  );
  renderProbePoints(player, body, floorCenter, radius);
}

/**
 * 床の面の上の floorCenter のまわりに、床までの距離を測る点（外側 8 点・内側 4 点。測る線と同じ位置）を描きます。
 * 床に乗っていない点（遮られていると分かって使わない点も含む）は薄く描く。
 */
function renderProbePoints(
  player: Player,
  body: AntiGravityBody,
  floorCenter: Vector3,
  probeRadius: number,
): void {
  const { effects } = antiGravityHookshotConfig;
  const faint = body.probeFaintTicks;
  getProbePointOffsets(body.gravityDir, probeRadius).forEach((offset, i) => {
    spawnParticleSafe(
      player,
      faint && faint[i] > 0
        ? effects.indicatorFaintParticleId
        : effects.indicatorParticleId,
      Vector3Utils.add(floorCenter, offset),
    );
  });
}

/**
 * 効果が切れる高さの面（getHeightRange の上下の面）に、平面のパーティクルを描きます。
 * プレイヤーの真上・真下の円の中に、ワールドの格子（heightLimitPlaneSpacing の倍数）にそろえた点を置く
 * （プレイヤーが動いてもちらつかない）。面までが遠いときは描かない。
 */
function renderHeightLimitPlanes(player: Player): void {
  const range = getHeightRange(player.dimension);
  if (!range) return;
  const points: Vector3[] = [];
  const { effects } = antiGravityHookshotConfig;
  const chest = getChestLocation(player);
  const spacing = effects.heightLimitPlaneSpacing;
  const radius = effects.heightLimitPlaneRadius;
  // 最高高度の面ちょうどの点は、面の外（max 以上）として描かれないことがあるので、少しだけ内側に置く
  const planes = [range.max - HEIGHT_EDGE_MARGIN, range.min + HEIGHT_EDGE_MARGIN];
  for (const y of planes) {
    if (Math.abs(y - chest.y) > effects.heightLimitPlaneShowDistance) continue;
    const fromX = Math.ceil((chest.x - radius) / spacing) * spacing;
    const fromZ = Math.ceil((chest.z - radius) / spacing) * spacing;
    for (let x = fromX; x <= chest.x + radius; x += spacing) {
      for (let z = fromZ; z <= chest.z + radius; z += spacing) {
        if ((x - chest.x) ** 2 + (z - chest.z) ** 2 > radius * radius) continue;
        points.push({ x, y, z });
      }
    }
  }
  if (points.length === 0) return;
  const vars = new MolangVariableMap();
  vars.setFloat("variable.boundary_size", effects.heightLimitPlaneSize);
  for (const point of points) {
    spawnParticleSafe(player, effects.boundaryDetailParticleId, point, vars);
  }
}

/**
 * 境界の近くの詳しい点: 重力場の円柱の側面と、効果が切れる高さの面のそれぞれについて、
 * 境界までが boundaryDetailShowDistance 以内なら、胸から境界へ垂直に伸ばした直線のまわりの範囲に格子の点を描きます。
 * 範囲の半径は、見え始めで 0、境界まで boundaryDetailFullDistance で boundaryDetailRadius になるよう広げる（効果の範囲の外に近づいたとき、どこで切れるか遠くから見えるようにする）。
 * 範囲の大きさは距離によらないので、近づいても点は増えない。点は目から遠いほど大きくする。
 * 円柱の側面は、広がりきる（radiusGrowTicks）までは描かず、効果が切れる高さの面の外の部分も描かない。
 */
function renderBoundaryDetail(
  player: Player,
  field: AntiGravityActiveField | undefined,
): void {
  const { effects } = antiGravityHookshotConfig;
  const chest = getChestLocation(player);
  const show = effects.boundaryDetailShowDistance;
  const spacing = effects.boundaryDetailSpacing;
  // 範囲の半径は境界までの距離で決める（近づくほど広がり、boundaryDetailFullDistance で最大）
  const patchRadiusAt = (distance: number) =>
    getBoundaryPatchRadius(
      distance,
      show,
      effects.boundaryDetailFullDistance,
      effects.boundaryDetailRadius,
    );
  const range = getHeightRange(player.dimension);
  const points: Vector3[] = [];
  // 円柱の側面は、広がりきるまで描かない（広がっている間は境界が動き続けるので）
  if (
    field &&
    field.elapsedTicks >= antiGravityHookshotConfig.field.radiusGrowTicks
  ) {
    const radius = getCylinderRadius(
      field.elapsedTicks,
      antiGravityHookshotConfig.field,
    );
    const cylinder = getCylinderPatchPoints(
      chest,
      field.center,
      field.gravityDir,
      radius,
      patchRadiusAt(
        getCylinderSideDistance(chest, field.center, field.gravityDir, radius),
      ),
      show,
      spacing,
    );
    for (const point of cylinder) {
      if (!range || isWithinHeightRange(point.y, range)) points.push(point);
    }
  }
  if (range) {
    for (const y of [
      range.max - HEIGHT_EDGE_MARGIN,
      range.min + HEIGHT_EDGE_MARGIN,
    ]) {
      points.push(
        ...getPlanePatchPoints(
          chest,
          y,
          patchRadiusAt(Math.abs(y - chest.y)),
          show,
          spacing,
        ),
      );
    }
  }
  if (points.length === 0) return;
  const eye = player.getHeadLocation();
  for (const point of points) {
    const vars = new MolangVariableMap();
    vars.setFloat(
      "variable.boundary_size",
      getBoundaryPointSize(
        Vector3Utils.distance(eye, point),
        show,
        effects.boundaryDetailSize,
        effects.boundaryDetailFarSize,
      ),
    );
    spawnParticleSafe(player, effects.boundaryDetailParticleId, point, vars);
  }
}

/**
 * 余韻エフェクトの render: アンカーブロックの輪郭・軸の直線・円・体の円・床の面の点。
 */
export function renderAntiGravityField(
  player: Player,
  data: AntiGravityFieldEffectData,
): void {
  const config = antiGravityHookshotConfig;
  const { effects } = config;
  const ticks = data.renderTicks;
  data.renderTicks += 1;

  // 効果音付き猶予の間も、展開する位置や向きの予告は描かない（展開した瞬間に、軌跡の先から軸が現れる）
  const device = data.device;
  if (device) {
    // 同じ向きに展開しそうなら、先頭をゆらゆら揺らして「向きが不安定」と見せる（見た目だけ。位置は揺らさない）
    const wobble = isHeadingToPreviousDir(player, device)
      ? getDeviceWobbleOffset(
          device.direction,
          system.currentTick,
          effects.deviceWobbleAmplitude,
          effects.deviceWobblePeriodTicks,
        )
      : undefined;
    drawDeviceHead(
      player,
      wobble ? Vector3Utils.add(device.position, wobble) : device.position,
    );
    drawDeviceTrailGradient(player, device);
  }

  const field = data.field;
  if (field) {
    // 展開した瞬間は、描く間隔を待たずにすぐ描く
    const first = !field.rendered;
    field.rendered = true;
    if (first || ticks % effects.lineIntervalTicks === 0) {
      renderAxisLine(player, field);
    }
    const radius = getCylinderRadius(field.elapsedTicks, config.field);
    if (first || ticks % effects.ringIntervalTicks === 0) {
      renderRings(player, field, radius, field.elapsedTicks);
    }
    renderPlaneShadow(player, field, radius);
  }

  if (data.body && ticks % effects.indicatorIntervalTicks === 0) {
    renderGravityIndicator(player, data.body);
  }
  // 速く動いても遅れが目立たないよう、短い間隔で描き直す（パーティクルの寿命もこの間隔にそろえている）
  if (ticks % effects.boundaryDetailIntervalTicks === 0) {
    renderHeightLimitPlanes(player);
    renderBoundaryDetail(player, data.field);
  }
}

// ---------------------------------------------------------------------------
// 登録
// ---------------------------------------------------------------------------

/** 重力場の余韻エフェクトと、落下ダメージの取り消しを登録します */
export function registerAntiGravityFieldEffect(): void {
  HookshotSystem.registerAfterEffect<AntiGravityFieldEffectData>({
    id: ANTI_GRAVITY_FIELD_EFFECT_ID,
    hookshotId: ANTI_GRAVITY_HOOKSHOT_ID,
    onTick: (player, data) => tickAntiGravityField(player, data),
    render: (player, data) => renderAntiGravityField(player, data),
    // ディメンション移動などで体の重力ごと消えたときも、落下距離を持ち越さない
    // バニラの移動の許可を切っていれば戻す
    onEnd: (player, data) => {
      pendingSystemInputs.delete(player.id);
      pendingHoverProbeSamples.delete(player.id);
      hoverLevitation.clear(player);
      if (data.body) resetFallDistance(player);
      releaseVanillaMovementLock(player);
    },
    endOn: { dimension: true },
    suppressesInertia: (_player, data) => !!data.body,
  });
  motionSystem.register(MOTION_OWNERS.antiGravity, {
    order: 10,
    contribute: contributeAntiGravityMotion,
  });
  motionSystem.probe.subscribe((sample) => {
    const pending = pendingHoverProbeSamples.get(sample.player.id);
    if (!pending) return;
    pendingHoverProbeSamples.delete(sample.player.id);
    if (!antiGravityHoverProbe.active) return;
    antiGravityHoverProbe.emit({
      player: sample.player,
      ...pending,
      method: "system",
      impulse: sample.result.impulse,
    });
  });
  subscribeFallDamageCancel();
  subscribePreviousDeployDirReset();
}
