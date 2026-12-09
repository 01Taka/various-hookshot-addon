import { Player, Vector3 } from "@minecraft/server";
import { HookshotSystem } from "../../hookshot-system";
import { wouldBreakOnNextDurabilityUse } from "../../system/durability";
import { readHookInput } from "../../system/hook-input";
import {
  AnchorPosition,
  BallisticLandTarget,
  HookshotContext,
} from "../../types";
import { magnetHookshotConfig } from "./config";
import {
  MAGNET_HOOKSHOT_ID,
  MagnetHookshotState,
} from "./type";

/**
 * 着弾先（ブロックの中心のアンカーとブロック座標）からマグネットフックの初期状態を生成します。
 */
export function createMagnetState(
  player: Player,
  anchor: AnchorPosition,
  blockPos: Vector3,
  slotIndex: number = player.selectedSlotIndex,
): MagnetHookshotState {
  return {
    hookshotId: MAGNET_HOOKSHOT_ID,
    slotIndex,
    anchor,
    currentLength: 0,
    blockPos,
    activeMode: "none",
    isStuck: false,
  };
}

/** 接続中のマグネットを外し、手元へまっすぐ戻す（回収） */
function retrieveMagnet(player: Player, ctx: HookshotContext): void {
  const state = HookshotSystem.getActiveState(player);
  if (!state || state.hookshotId !== MAGNET_HOOKSHOT_ID) return;
  const from = { x: state.anchor.x, y: state.anchor.y, z: state.anchor.z };
  ctx.unhook(player, { reason: "manual" });
  HookshotSystem.startBallisticReturn(player, magnetHookshotConfig, from);
}

/**
 * Shift の先行入力を受けたプレイヤー。飛翔中に、フックショットが1つも接続されていない間に Shift を押したら記録し、
 * 着弾したときに反発の初回インパルスを与える（その後に離していれば即時解除）。発射のたびに消す
 */
const preInputRepelPlayers = new Set<string>();

/** 山なりに撃ったマグネットが飛んでいる間の毎 tick。Shift の先行入力を記録する */
export function onMagnetFlightTick(player: Player): void {
  if (HookshotSystem.getActiveState(player)) return;
  if (readHookInput(player, magnetHookshotConfig, player.selectedSlotIndex).sneak) {
    preInputRepelPlayers.add(player.id);
  }
}

function launchMagnet(
  player: Player,
  prediction?: ReturnType<typeof HookshotSystem.predictBallisticShot>,
): void {
  preInputRepelPlayers.delete(player.id);
  HookshotSystem.launchBallisticShot(player, magnetHookshotConfig, prediction);
}

/**
 * 接続していないときの発射。マグネットを山なりに撃つ（外れても軌道を見せる）。
 * 飛んでいる間はクールタイムで撃てない。
 */
export function onMagnetShot(player: Player, _ctx: HookshotContext): boolean {
  if (!player.isValid) return false;
  launchMagnet(player);
  return true;
}

/**
 * 接続中の再使用。
 * - 着弾できる軌道なら、新しいマグネットを撃つ。前のマグネットは、飛翔中に Shift も Jump も離したらその時点で、
 *   押し続けていたら着弾と同時に回収する（retrieveMagnetIfReleasedInFlight・onMagnetBallisticLand）
 * - 着弾できない軌道なら、撃たずに今のマグネットを回収する（何もない所へ再使用したら手動解除、という今までの操作）
 * - 今のマグネットを解除したら（耐久値の消費で）アイテムが壊れるときは、次のマグネットを撃たない
 *   （撃つと、前のマグネットの回収でアイテムが壊れ、次のマグネットが持ち主のないまま着弾するため）。回収だけはできる
 */
export function onMagnetToggleWhileActive(
  player: Player,
  state: MagnetHookshotState,
  ctx: HookshotContext,
): boolean {
  if (!player.isValid) return true;
  const prediction = HookshotSystem.predictBallisticShot(
    player,
    magnetHookshotConfig,
  );
  if (!prediction?.willLand) {
    retrieveMagnet(player, ctx);
    return true;
  }
  if (
    wouldBreakOnNextDurabilityUse(
      player,
      magnetHookshotConfig.itemTypeId,
      state.slotIndex ?? player.selectedSlotIndex,
    )
  ) {
    ctx.playSound(player, magnetHookshotConfig.breakBlockedSoundId);
    return true;
  }
  launchMagnet(player, prediction);
  return true;
}

/**
 * 次のマグネットが飛んでいる間の前のマグネット。
 * Shift も Jump も押していない（none）なら、その時点で回収する（押している間だけ効かせたまま残す）。
 * 接続中のマグネットの毎 tick の更新の最初に呼び、回収したら true を返す。
 */
export function retrieveMagnetIfReleasedInFlight(
  player: Player,
  state: MagnetHookshotState,
  ctx: HookshotContext,
): boolean {
  if (!HookshotSystem.isBallisticInFlight(player, MAGNET_HOOKSHOT_ID)) return false;
  if (isMagnetInputHeld(player, state.slotIndex ?? player.selectedSlotIndex)) {
    return false;
  }
  retrieveMagnet(player, ctx);
  return true;
}

/** Shift か Jump（吸引・反発の入力）を押しているか */
function isMagnetInputHeld(player: Player, slotIndex: number): boolean {
  const { jump, sneak } = readHookInput(player, magnetHookshotConfig, slotIndex);
  return jump || sneak;
}

/**
 * 山なりに撃ったマグネットの着弾。前のマグネットが残っていれば（飛翔中ずっと Shift か Jump を押していた）、
 * 着弾と同時に必ず回収して入れ替える。耐久値は、解除したときに消費する（前のマグネットの回収で1、外れは消費しない）。
 */
export function onMagnetBallisticLand(
  player: Player,
  target: BallisticLandTarget,
  ctx: HookshotContext,
): boolean {
  retrieveMagnet(player, ctx);

  const newState = createMagnetState(
    player,
    target.anchor,
    target.blockPos,
    target.slotIndex,
  );
  if (preInputRepelPlayers.delete(player.id)) {
    newState.preInputRepelTicks = magnetHookshotConfig.preInputRepelTicks;
  }
  ctx.setActiveState(player, newState);
  ctx.playSound(player, magnetHookshotConfig.hitSoundId);
  return true;
}
