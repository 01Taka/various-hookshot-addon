import { Vector3Utils } from "@minecraft/math";
import {
  InputPermissionCategory,
  Player,
  system,
  Vector3,
} from "@minecraft/server";
import {
  isBlockGone,
  isInputButtonPressed,
  isSneakButtonPressed,
} from "../../../../lib/addon-utils";
import {
  MotionOutput,
  MotionSnapshot,
  motionSystem,
  raycastBlock,
  resetFallDistance,
} from "../../../../core";
import { MOTION_OWNERS } from "../../../../core/motion-owners";
import { readHookInput } from "../../system/hook-input";
import { EPSILON, PLAYER_CHEST_HEIGHT_OFFSET } from "../../constants";
import {
  isInputLockedBy,
  setInputLocked,
  unlockInput,
} from "../../../../core/input-lock";
import {
  MAGNET_HEAD_STICK_RADIUS,
  MAGNET_HOLD_RELEASE_RADIUS,
  MAGNET_JUMP_LOCK_OWNER,
  MAGNET_STICK_RAY_EXTRA_DISTANCE,
  MAGNET_STICK_SOUND_ID,
  magnetHookshotConfig,
} from "./config";
import { registerVanillaElytraCheck } from "../../system/glide-boost";
import { getActiveState, isStateAnchored } from "../../system/active-state";
import { MAGNET_HOOKSHOT_ID } from "./type";
import { contributeMagnetStick, endMagnetStick, startMagnetStick } from "./hold-stick";
import { copyVector, magnetStickProbe } from "./stick-probe";
import {
  calculateMagnetEffectRatio,
  calculateMagnetFixedStickLocation,
  contributeMagnetHookshotMotion,
  resolveMagnetContactAxis,
} from "./math";
import {
  MagnetForceMode,
  MagnetHookshotDefinition,
  MagnetHookshotState,
  MagnetPhysicsConfig,
  MagnetSoundPlayer,
} from "./type";

function resolveDesiredMagnetMode(
  player: Player,
  state: MagnetHookshotState,
): MagnetForceMode {
  const { jump: jumpPressed, sneak: sneakPressed } = readHookInput(
      player,
      magnetHookshotConfig,
      state.slotIndex,
    );

  // Shift+Jump は Jump（吸引）として扱う
  if (jumpPressed) return "attract";
  if (sneakPressed) return "repel";
  return "none";
}

function canStickAtCurrentPosition(
  player: Player,
  state: MagnetHookshotState,
  chestPos: Vector3,
): { canStick: boolean; contactDir: Vector3 } {
  const { dir: contactDir, surfaceDist } = resolveMagnetContactAxis(
    chestPos,
    state.anchor,
  );
  const headPos: Vector3 = {
    x: player.location.x,
    y: player.location.y + 1.62,
    z: player.location.z,
  };
  const headDist = Vector3Utils.distance(headPos, state.anchor);
  const feetDist = Vector3Utils.distance(player.location, state.anchor);

  let canStick =
    headDist <= MAGNET_HEAD_STICK_RADIUS ||
    feetDist <= MAGNET_HEAD_STICK_RADIUS;

  if (!canStick && Vector3Utils.magnitude(contactDir) > EPSILON) {
    const stickHit = raycastBlock(player.dimension, chestPos, contactDir, {
      maxDistance: surfaceDist + MAGNET_STICK_RAY_EXTRA_DISTANCE,
      minRayDistance: 1.2,
    })?.hit;
    if (
      stickHit &&
      Math.floor(stickHit.block.x) === state.blockPos.x &&
      Math.floor(stickHit.block.y) === state.blockPos.y &&
      Math.floor(stickHit.block.z) === state.blockPos.z
    ) {
      canStick = true;
    }
  }

  return { canStick, contactDir };
}

/** 計測へ、吸着中の tick を流す */
function emitStuck(player: Player): void {
  magnetStickProbe.emit({
    kind: "stuck",
    player,
    location: copyVector(player.location),
    velocity: copyVector(player.getVelocity()),
  });
}

function clearMagnetStickState(
  player: Player,
  state: MagnetHookshotState,
  reason: string,
): void {
  pendingStickSamples.delete(player.id);
  if (state.isStuck) {
    endMagnetStick(player);
    if (magnetStickProbe.active) magnetStickProbe.emit({ kind: "end", player, reason });
  }
  state.isStuck = false;
  state.stuckLocation = undefined;
  state.stuckContactDir = undefined;
}

function updateMagnetStickState(
  player: Player,
  state: MagnetHookshotState,
  chestPos: Vector3,
  playSound: MagnetSoundPlayer,
): void {
  if (state.activeMode !== "attract") {
    clearMagnetStickState(player, state, "release");
    return;
  }

  if (!state.isStuck) {
    const { canStick } = canStickAtCurrentPosition(player, state, chestPos);
    if (!canStick) return;

    state.isStuck = true;
    playSound(player, MAGNET_STICK_SOUND_ID, 1.4);
    const { dir: contactDir } = resolveMagnetContactAxis(
      chestPos,
      state.anchor,
    );
    state.stuckContactDir = contactDir;
    if (magnetStickProbe.active) {
      magnetStickProbe.emit({
        kind: "start",
        player,
        mode: "center",
        anchor: copyVector(state.anchor),
        contactDir: copyVector(contactDir),
        fixedLocation: calculateMagnetFixedStickLocation(state.anchor, contactDir),
        velocity: copyVector(player.getVelocity()),
      });
      emitStuck(player);
    }
    // 点保持（MotionSystem + 浮遊 I）：この tick から contributeMagnetStick に任せる
    state.stuckLocation = startMagnetStick(player, state.anchor, contactDir, {
      levitation: true,
    });
    return;
  }

  if (magnetStickProbe.active) emitStuck(player);

  // 目標から大きく離れ、くっつく条件も外れたら、通常の吸引へ戻す
  const distToTarget = state.stuckLocation
    ? Vector3Utils.distance(player.location, state.stuckLocation)
    : 0;
  if (distToTarget > MAGNET_HOLD_RELEASE_RADIUS) {
    const { canStick } = canStickAtCurrentPosition(player, state, chestPos);
    if (!canStick) clearMagnetStickState(player, state, "away");
  }
}

/**
 * マグネットフックの毎Tick状態更新（ブロック検証・入力・吸着固定・稼働音）を行います。
 */
export function stepMagnetState(
  player: Player,
  state: MagnetHookshotState,
  def: Omit<MagnetHookshotDefinition, "calculateImpulse">,
  playSound: MagnetSoundPlayer,
): boolean {
  if (state.anchor.dimensionId !== player.dimension.id) {
    return false;
  }
  if (isBlockGone(player.dimension, state.blockPos)) {
    return false;
  }

  // 吸着中はジャンプの入力を止めている。止めている間もボタンが押されていると読めるかを記録する
  // （読めないと吸引が切れて外れる）
  if (
    magnetStickProbe.active &&
    isInputLockedBy(player, MAGNET_JUMP_LOCK_OWNER, InputPermissionCategory.Jump)
  ) {
    const buttonPressed = readHookInput(
      player,
      magnetHookshotConfig,
      state.slotIndex,
    ).jump;
    magnetStickProbe.emit({ kind: "jumpLock", player, buttonPressed });
  }

  const chestPos: Vector3 = {
    x: player.location.x,
    y: player.location.y + PLAYER_CHEST_HEIGHT_OFFSET,
    z: player.location.z,
  };

  let desiredMode = resolveDesiredMagnetMode(player, state);
  // Shift の先行入力：離していても、決めた tick 数だけ反発を入れたことにする（初回インパルスを与える）
  if ((state.preInputRepelTicks ?? 0) > 0) {
    if (desiredMode === "none") desiredMode = "repel";
    state.preInputRepelTicks = (state.preInputRepelTicks ?? 0) - 1;
  }

  // 一度効果を起動したら、その入力を離す（もう片方の入力に変えるのも含む）と即時解除する。
  // 起動とみなすのは、吸引・反発の効果を実際に受けたときだけ（効果範囲の外でジャンプ・Shift を押しても起動しない）
  const effectRatio = calculateMagnetEffectRatio(
    Vector3Utils.distance(chestPos, state.anchor),
    def.physics,
  );
  state.isOutOfRange = effectRatio <= def.physics.activationEffectRatio;
  if (state.activatedMode) {
    if (desiredMode !== state.activatedMode) return false;
  } else if (desiredMode !== "none" && !state.isOutOfRange) {
    state.activatedMode = desiredMode;
  }

  const prevMode = state.activeMode;
  // 効果範囲の外で Shift・Jump を押したら、押した瞬間に効果音で知らせる
  if (desiredMode !== "none" && desiredMode !== prevMode && state.isOutOfRange) {
    playSound(player, def.outOfRangeSound.soundId, def.outOfRangeSound.pitch);
  }
  state.activeMode = desiredMode;
  if (desiredMode === "attract") {
    state.isModeEntryTick = prevMode !== "attract";
    state.attractHoldTicks =
      prevMode !== "attract" ? 0 : (state.attractHoldTicks ?? 0) + 1;
    state.repelHoldTicks = 0;
  } else if (desiredMode === "repel") {
    state.attractHoldTicks = 0;
    state.repelHoldTicks =
      prevMode !== "repel" ? 0 : (state.repelHoldTicks ?? 0) + 1;
    const cooldown = def.physics.repelBurstCooldownTicks;
    const lastBurst = state.lastRepelBurstTick ?? -cooldown;
    const canBurst =
      prevMode !== "repel" && system.currentTick - lastBurst >= cooldown;
    state.isModeEntryTick = canBurst;
    if (canBurst) {
      state.lastRepelBurstTick = system.currentTick;
    }
  } else {
    state.isModeEntryTick = false;
    state.attractHoldTicks = 0;
    state.repelHoldTicks = 0;
  }

  updateMagnetStickState(player, state, chestPos, playSound);
  // 吸着中はジャンプの入力を止める（床で着地のたびにジャンプして跳ねないように）。
  // 毎 tick 設定する（死亡などで共通の入力ロックが外したときも、次の tick に止め直す）
  setInputLocked(
    player,
    MAGNET_JUMP_LOCK_OWNER,
    InputPermissionCategory.Jump,
    !!state.isStuck,
  );

  if (state.activeMode !== "none") {
    const dist = Vector3Utils.distance(chestPos, state.anchor);
    const effectRatio = calculateMagnetEffectRatio(dist, def.physics);
    if (effectRatio > 0) {
      const lastTick =
        state.lastActiveSoundTick ?? -def.activeSound.intervalTicks;
      if (system.currentTick - lastTick >= def.activeSound.intervalTicks) {
        const pitch = state.activeMode === "attract" ? 1.15 : 0.85;
        playSound(player, def.activeSound.soundId, pitch);
        state.lastActiveSoundTick = system.currentTick;
      }
    }
  }

  return true;
}

/**
 * フック解除時の後片付け（吸着の計測を締めくくる）。
 */
export function onMagnetDetach(player: Player): void {
  pendingMagnetInputs.delete(player.id);
  pendingStickSamples.delete(player.id);
  unlockInput(player, MAGNET_JUMP_LOCK_OWNER, InputPermissionCategory.Jump);
  endMagnetStick(player);
  if (magnetStickProbe.active) magnetStickProbe.emit({ kind: "end", player, reason: "detach" });
}

interface PendingMagnetInput {
  tick: number;
  state: MagnetHookshotState;
  config: MagnetPhysicsConfig;
}

const pendingMagnetInputs = new Map<string, PendingMagnetInput>();
const pendingStickSamples = new Map<
  string,
  { location: Vector3; velocity: Vector3; onGround: boolean; predicted: boolean }
>();
const pendingRepelEntryPlayers = new Set<string>();

export function queueMagnetMotion(
  player: Player,
  state: MagnetHookshotState,
  config: MagnetPhysicsConfig,
): void {
  pendingMagnetInputs.set(player.id, {
    tick: system.currentTick,
    state,
    config,
  });
}

function contributeMagnetMotion(
  player: Player,
  snapshot: MotionSnapshot,
  out: MotionOutput,
): void {
  const input = pendingMagnetInputs.get(player.id);
  if (!input || input.tick !== system.currentTick) return;
  pendingMagnetInputs.delete(player.id);

  const { state, config } = input;
  if (state.activeMode === "repel" && state.isModeEntryTick) {
    pendingRepelEntryPlayers.add(player.id);
  }
  if (state.activeMode === "attract" && state.isStuck) {
    const sample = contributeMagnetStick(player, snapshot, out);
    if (sample) pendingStickSamples.set(player.id, sample);
    return;
  }
  contributeMagnetHookshotMotion(
    player,
    snapshot,
    out,
    state.activeMode,
    state.anchor,
    !!state.isModeEntryTick,
    state.attractHoldTicks ?? 0,
    state.repelHoldTicks ?? 0,
    config,
  );
}

let motionRegistered = false;

/** マグネットの MotionSystem への登録を行います */
export function registerMagnetMotion(): void {
  if (motionRegistered) return;
  motionRegistered = true;
  registerVanillaElytraCheck(MAGNET_HOOKSHOT_ID, (player, snapshot) => {
    const raw = getActiveState(player);
    if (
      !raw ||
      raw.hookshotId !== MAGNET_HOOKSHOT_ID ||
      !isStateAnchored(raw) ||
      player.dimension.id !== raw.anchor.dimensionId
    ) {
      return true;
    }
    const state = raw as MagnetHookshotState;
    if (state.isStuck) return false;
    const mode = resolveDesiredMagnetMode(player, state);
    if (mode === "none") return true;
    const chestPos = {
      x: snapshot.position.x,
      y: snapshot.position.y + PLAYER_CHEST_HEIGHT_OFFSET,
      z: snapshot.position.z,
    };
    const dist = Vector3Utils.magnitude(
      Vector3Utils.subtract(state.anchor, chestPos),
    );
    return calculateMagnetEffectRatio(dist, magnetHookshotConfig.physics) <= EPSILON;
  });
  motionSystem.register(MOTION_OWNERS.magnet, {
    order: 20,
    contribute: contributeMagnetMotion,
  });
  motionSystem.probe.subscribe((sample) => {
    if (pendingRepelEntryPlayers.delete(sample.player.id)) {
      if (sample.result.impulse.y >= magnetHookshotConfig.physics.repelSlowFallMinImpulseY) {
        resetFallDistance(sample.player);
      }
    }
    const pending = pendingStickSamples.get(sample.player.id);
    if (!pending) return;
    pendingStickSamples.delete(sample.player.id);
    if (!magnetStickProbe.active) return;
    magnetStickProbe.emit({
      kind: "sample",
      player: sample.player,
      location: pending.location,
      velocity: pending.velocity,
      onGround: pending.onGround,
      hold: {
        impulse: copyVector(sample.result.impulse),
        predicted: pending.predicted,
        guarded: false,
        contact: false,
      },
    });
  });
}

export function formatMagnetHudText(
  _player: Player,
  state: MagnetHookshotState,
  distance: number,
): string {
  const effectRatio = calculateMagnetEffectRatio(
    distance,
    magnetHookshotConfig.physics,
  );
  const effectPercent = Math.round(effectRatio * 100);
  const modeText =
    state.activeMode === "attract"
      ? state.isStuck
        ? "吸着:保持(Jump)"
        : "吸引(Jump)"
      : state.activeMode === "repel"
        ? "反発(Shift)"
        : effectRatio <= 0
          ? "待機ゾーン"
          : "待機";
  return `${distance.toFixed(1)}m (効果 ${effectPercent}%) | ${modeText}`;
}
