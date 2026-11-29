import { Vector3Utils } from "@minecraft/math";
import { Player, Vector3 } from "@minecraft/server";
import {
  getDirectionVector,
  isInputButtonPressed,
  isSneakButtonPressed,
} from "../../../../lib/addon-utils";
import { HookshotSystem } from "../../hookshot-system";
import { HookshotContext, UnhookOptions } from "../../types";
import { antiGravityHookshotConfig } from "./config";
import {
  clearGenerator,
  getGenerator,
  isHoldingAntiGravityItem,
  renderGravityIndicator,
  setGenerator,
} from "./generator";
import {
  getGravityDirectionLabel,
  getGravityDirFromFaceNormal,
  VANILLA_GRAVITY_DIR,
} from "./math";
import { AntiGravityHookshotState } from "./type";

function isJumpPressed(player: Player): boolean {
  return isInputButtonPressed(player, "Jump") || player.isJumping;
}

/**
 * 現在の重力方向を返します。G があれば G を置いた面に向かう向き、なければバニラ重力の向きです。
 * W の刺さった面は重力に関係しません。
 */
export function getAntiGravityDir(
  player: Player,
  state: AntiGravityHookshotState,
): Vector3 {
  const generator = getGenerator(player);
  return generator && generator.dimensionId === state.anchor.dimensionId
    ? generator.gravityDir
    : VANILLA_GRAVITY_DIR;
}

/**
 * W 接続時: ワイヤー長の下限を適用し、G があれば即座に反重力が発動します。
 */
export function onAntiGravityAttach(
  player: Player,
  state: AntiGravityHookshotState,
  ctx: HookshotContext,
): void {
  state.currentLength = Math.max(
    antiGravityHookshotConfig.minRopeLength,
    state.currentLength,
  );
  state.jumpHeld = isJumpPressed(player);
  state.indicatorTicks = 0;

  const generator = getGenerator(player);
  if (generator) {
    // 重力維持中に W を接続した場合は、維持を打ち切って新しい接続の重力に切り替える
    generator.residual = undefined;
    setGenerator(player, generator);
    ctx.playSound(player, antiGravityHookshotConfig.gravityShiftSoundId);
  }
}

/**
 * Space で G を設置・移動します（古い G の回収と新しい G の設置を同時に行う）。
 * 重力方向は G を置いた面で決まり、その面に向かって落ちるようになります。
 * 空振りの場合は古い G をそのまま残します。
 */
function placeGenerator(
  player: Player,
  state: AntiGravityHookshotState,
  ctx: HookshotContext,
): void {
  const config = antiGravityHookshotConfig.generator;
  const head = player.getHeadLocation();
  const viewDir = player.getViewDirection();
  const hit = player.getBlockFromViewDirection({
    maxDistance: config.maxDistance,
    includeLiquidBlocks: false,
    includePassableBlocks: false,
  });
  if (!hit) {
    ctx.playSound(player, config.missSoundId);
    return;
  }

  const location = HookshotSystem.calculateAnchorPosition(
    player.dimension.id,
    head,
    viewDir,
    hit,
  );

  setGenerator(player, {
    location: { x: location.x, y: location.y, z: location.z },
    dimensionId: player.dimension.id,
    blockLocation: hit.block.location,
    gravityDir: getGravityDirFromFaceNormal(getDirectionVector(hit.face)),
    renderTicks: 0,
  });
  ctx.playSound(player, antiGravityHookshotConfig.gravityShiftSoundId);
}

/**
 * Shift 押下中にワイヤーを伸ばします（縮める操作はない）。
 * W の射程を超えて最大長まで伸ばせる。ワイヤー長が実距離より maxSlack 以上長い間は伸ばさず、
 * 重力方向へ制御しながら降りていく懸垂下降になるようにします。
 */
function extendWire(
  player: Player,
  state: AntiGravityHookshotState,
  ctx: HookshotContext,
): void {
  const { extend } = antiGravityHookshotConfig;
  if (!isSneakButtonPressed(player)) {
    state.extendSoundTicks = undefined;
    return;
  }

  const distance = Vector3Utils.distance(player.location, state.anchor);
  if (
    state.currentLength >= extend.maxLength ||
    state.currentLength - distance >= extend.maxSlack
  ) {
    return;
  }

  state.currentLength = Math.min(
    extend.maxLength,
    state.currentLength + extend.speed,
  );

  const soundTicks = state.extendSoundTicks;
  if (soundTicks === undefined || soundTicks >= extend.soundIntervalTicks) {
    ctx.playSound(player, extend.soundId);
    state.extendSoundTicks = 1;
  } else {
    state.extendSoundTicks = soundTicks + 1;
  }
}

/**
 * W 接続中の毎Tick処理: Space の立ち上がりで G を設置・移動し、Shift でワイヤーを伸ばし、
 * G があれば重力方向を表示します。
 */
export function onAntiGravityTick(
  player: Player,
  state: AntiGravityHookshotState,
  ctx: HookshotContext,
): void {
  if (!HookshotSystem.isStateAnchored(state)) return;

  const jumpPressed = isJumpPressed(player);
  if (jumpPressed && !state.jumpHeld) {
    placeGenerator(player, state, ctx);
  }
  state.jumpHeld = jumpPressed;

  extendWire(player, state, ctx);

  const { indicator } = antiGravityHookshotConfig;
  const ticks = (state.indicatorTicks ?? 0) + 1;
  const shouldRender = ticks >= indicator.intervalTicks;
  state.indicatorTicks = shouldRender ? 0 : ticks;
  ctx.setActiveState(player, state);

  if (shouldRender && getGenerator(player)) {
    renderGravityIndicator(player, getAntiGravityDir(player, state));
  }
}

/**
 * W 解除時: G が残っていれば重力維持（残留エネルギー）を開始します。
 * 持ち替えやディメンション移動による解除では G ごと解除し、重力維持は行いません。
 */
export function onAntiGravityDetach(
  player: Player,
  state: AntiGravityHookshotState,
): void {
  const generator = getGenerator(player);
  if (!generator) return;

  if (
    !isHoldingAntiGravityItem(player) ||
    (state.slotIndex !== undefined &&
      player.selectedSlotIndex !== state.slotIndex) ||
    player.dimension.id !== state.anchor.dimensionId
  ) {
    clearGenerator(player);
    return;
  }

  generator.residual = {
    gravityDir: getAntiGravityDir(player, state),
    elapsedTicks: 0,
  };
  setGenerator(player, generator);
}

/**
 * W を刺したブロックが消えた（空気・液体になった）場合に解除します。
 * チャンク未ロード等でブロックを取得できない場合は接続を維持します。
 */
export function shouldAntiGravityDetach(
  player: Player,
  state: AntiGravityHookshotState,
): { detach: true; options?: UnhookOptions } | { detach: false } {
  if (!state.normal) return { detach: false };
  try {
    const block = player.dimension.getBlock({
      x: Math.floor(state.anchor.x - state.normal.x * 0.5),
      y: Math.floor(state.anchor.y - state.normal.y * 0.5),
      z: Math.floor(state.anchor.z - state.normal.z * 0.5),
    });
    if (block && (block.isAir || block.isLiquid)) {
      return { detach: true };
    }
  } catch {}
  return { detach: false };
}

export function formatAntiGravityHudText(
  player: Player,
  state: AntiGravityHookshotState,
  distance: number,
): string {
  const base = `${distance.toFixed(1)}m / ${state.currentLength.toFixed(1)}m`;
  if (!getGenerator(player)) return base;
  const label = getGravityDirectionLabel(getAntiGravityDir(player, state));
  return `${base} | 重力: ${label}`;
}
