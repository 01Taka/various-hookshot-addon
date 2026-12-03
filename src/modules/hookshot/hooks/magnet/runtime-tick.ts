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
  resetFallDistance,
} from "../../../../lib/addon-utils";
import { EPSILON, PLAYER_CHEST_HEIGHT_OFFSET } from "../../constants";
import {
  isInputLockedBy,
  setInputLocked,
  unlockInput,
} from "../../system/input-lock";
import {
  MAGNET_HEAD_STICK_RADIUS,
  MAGNET_HOLD_RELEASE_RADIUS,
  MAGNET_JUMP_LOCK_OWNER,
  MAGNET_STICK_ALIGN_TIMEOUT_TICKS,
  MAGNET_STICK_DAMPING_SPEED_THRESHOLD,
  MAGNET_STICK_LOCK_RADIUS,
  MAGNET_STICK_RAY_EXTRA_DISTANCE,
  MAGNET_STICK_SOUND_ID,
  magnetHookshotConfig,
} from "./config";
import {
  endMagnetStick,
  magnetStickSettings,
  startMagnetStick,
} from "./hold-stick";
import { copyVector, magnetStickProbe } from "./stick-probe";
import {
  calculateMagnetEffectRatio,
  calculateMagnetFixedStickLocation,
  resolveMagnetContactAxis,
} from "./math";
import {
  MagnetForceMode,
  MagnetHookshotDefinition,
  MagnetHookshotState,
  MagnetSoundPlayer,
} from "./type";

function resolveDesiredMagnetMode(player: Player): MagnetForceMode {
  let jumpPressed = false;
  let sneakPressed = false;
  try {
    jumpPressed = isInputButtonPressed(player, "Jump") || player.isJumping;
    sneakPressed = isSneakButtonPressed(player);
  } catch {
    return "none";
  }

  if (jumpPressed && sneakPressed) return "none";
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
    try {
      const stickHit = player.dimension.getBlockFromRay(chestPos, contactDir, {
        maxDistance: surfaceDist + MAGNET_STICK_RAY_EXTRA_DISTANCE,
        includeLiquidBlocks: false,
        includePassableBlocks: false,
      });
      if (
        stickHit &&
        Math.floor(stickHit.block.x) === state.blockPos.x &&
        Math.floor(stickHit.block.y) === state.blockPos.y &&
        Math.floor(stickHit.block.z) === state.blockPos.z
      ) {
        canStick = true;
      }
    } catch {}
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

/** 計測へ、legacy の面寄せ・押し付けの tick を流す */
function emitLegacySample(player: Player): void {
  magnetStickProbe.emit({
    kind: "sample",
    player,
    location: copyVector(player.location),
    velocity: copyVector(player.getVelocity()),
    onGround: player.isOnGround,
  });
}

function clearMagnetStickState(
  player: Player,
  state: MagnetHookshotState,
  reason: string,
): void {
  if (state.isStuck) {
    endMagnetStick(player);
    if (magnetStickProbe.active) magnetStickProbe.emit({ kind: "end", player, reason });
  }
  state.isStuck = false;
  state.stuckPhase = undefined;
  state.stuckAlignTicks = 0;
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
    state.stuckAlignTicks = 0;
    playSound(player, MAGNET_STICK_SOUND_ID, 1.4);
    const { dir: contactDir } = resolveMagnetContactAxis(
      chestPos,
      state.anchor,
    );
    const mode = magnetStickSettings.mode;
    if (magnetStickProbe.active) {
      magnetStickProbe.emit({
        kind: "start",
        player,
        mode,
        anchor: copyVector(state.anchor),
        contactDir: copyVector(contactDir),
        fixedLocation: calculateMagnetFixedStickLocation(state.anchor, contactDir),
        velocity: copyVector(player.getVelocity()),
      });
      emitStuck(player);
    }
    if (mode === "center") {
      // 点保持：この tick から HoldController に任せる（最初の tick に 1 回だけ速度を 0 にする）
      state.stuckPhase = "holding";
      state.stuckContactDir = contactDir;
      state.stuckLocation = startMagnetStick(player, state.anchor, contactDir);
      return;
    }
    state.stuckPhase = "damping";
    state.stuckLocation = undefined;
    return;
  }

  if (magnetStickProbe.active) emitStuck(player);

  if (state.stuckPhase === "damping") {
    const speed = Vector3Utils.magnitude(player.getVelocity());
    if (speed <= MAGNET_STICK_DAMPING_SPEED_THRESHOLD) {
      const { dir: contactDir } = resolveMagnetContactAxis(
        chestPos,
        state.anchor,
      );
      state.stuckPhase = "aligning";
      state.stuckAlignTicks = 0;
      state.stuckContactDir = contactDir;
      state.stuckLocation = calculateMagnetFixedStickLocation(
        state.anchor,
        contactDir,
      );
    }
    return;
  }

  const distToTarget = state.stuckLocation
    ? Vector3Utils.distance(player.location, state.stuckLocation)
    : 0;

  if (state.stuckPhase === "holding") {
    // 目標から大きく離れ、くっつく条件も外れたら、通常の吸引へ戻す
    if (distToTarget > MAGNET_HOLD_RELEASE_RADIUS) {
      const { canStick } = canStickAtCurrentPosition(player, state, chestPos);
      if (!canStick) clearMagnetStickState(player, state, "away");
    }
    return;
  }

  if (state.stuckPhase === "aligning") {
    if (magnetStickProbe.active) emitLegacySample(player);
    state.stuckAlignTicks = (state.stuckAlignTicks ?? 0) + 1;
    if (
      distToTarget <= MAGNET_STICK_LOCK_RADIUS ||
      state.stuckAlignTicks >= MAGNET_STICK_ALIGN_TIMEOUT_TICKS
    ) {
      state.stuckPhase = "locked";
    }
    return;
  }

  if (magnetStickProbe.active) emitLegacySample(player);
  // locked: 目標位置から 0.2m 超えて離れ かつ 吸着条件を外れた場合は通常吸引へ戻す
  if (distToTarget > MAGNET_STICK_LOCK_RADIUS) {
    const { canStick } = canStickAtCurrentPosition(player, state, chestPos);
    if (!canStick) {
      clearMagnetStickState(player, state, "away");
    }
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
    let buttonPressed = false;
    try {
      buttonPressed = isInputButtonPressed(player, "Jump");
    } catch {}
    magnetStickProbe.emit({ kind: "jumpLock", player, buttonPressed });
  }

  const desiredMode = resolveDesiredMagnetMode(player);
  if (desiredMode !== "none") {
    state.canAutoDetachOnGround = true;
  } else if (state.canAutoDetachOnGround && player.isOnGround) {
    return false;
  }

  const prevMode = state.activeMode;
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

  const chestPos: Vector3 = {
    x: player.location.x,
    y: player.location.y + PLAYER_CHEST_HEIGHT_OFFSET,
    z: player.location.z,
  };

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
  unlockInput(player, MAGNET_JUMP_LOCK_OWNER, InputPermissionCategory.Jump);
  endMagnetStick(player);
  if (magnetStickProbe.active) magnetStickProbe.emit({ kind: "end", player, reason: "detach" });
}

export function onMagnetImpulseApplied(
  player: Player,
  state: MagnetHookshotState,
  impulse: Vector3,
): void {
  if (
    (impulse.x !== 0 || impulse.y !== 0 || impulse.z !== 0) &&
    state.activeMode === "repel" &&
    state.isModeEntryTick &&
    impulse.y >= magnetHookshotConfig.physics.repelSlowFallMinImpulseY
  ) {
    resetFallDistance(player);
  }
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
        ? state.stuckPhase === "holding"
          ? "吸着:保持(Jump)"
          : state.stuckPhase === "damping"
          ? "吸着S1:減速(Jump)"
          : state.stuckPhase === "aligning"
            ? "吸着S2:面寄せ(Jump)"
            : "吸着S3:固定(Jump)"
        : "吸引(Jump)"
      : state.activeMode === "repel"
        ? "反発(Shift)"
        : effectRatio <= 0
          ? "待機ゾーン"
          : "待機";
  return `${distance.toFixed(1)}m (効果 ${effectPercent}%) | ${modeText}`;
}
