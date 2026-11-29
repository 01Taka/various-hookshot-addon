import { Vector3Utils } from "@minecraft/math";
import { EntityDamageCause, Player, world } from "@minecraft/server";
import { HookshotSystem } from "../../hookshot-system";
import { HookshotContext, UnhookOptions } from "../../types";
import { antiGravityHookshotConfig } from "./config";
import { getAnchorBlockLocation, getGravityDirectionLabel } from "./math";
import {
  ANTI_GRAVITY_HOOKSHOT_ID,
  AntiGravityHookshotState,
} from "./type";

const DEFAULT_GRAVITY_DIR = { x: 0, y: -1, z: 0 };

let isFallProtectionInitialized = false;

/**
 * 接続中の落下ダメージを無効化する監視を初期化します。
 * 壁・床着弾時は「下向きの移動」がバニラの落下距離として蓄積され、スイング中の床接触で
 * ダメージを受けるため、反重力フックの接続中に限り落下ダメージをキャンセルします。
 * ※ slow_falling はエンジン側の重力を変えてしまいインパルス補正が狂うため使用しません。
 */
export function initAntiGravityFallProtection(): void {
  if (isFallProtectionInitialized) return;
  isFallProtectionInitialized = true;

  world.beforeEvents.entityHurt?.subscribe((event) => {
    if (event.damageSource.cause !== EntityDamageCause.fall) return;
    const entity = event.hurtEntity;
    if (!(entity instanceof Player)) return;
    const state = HookshotSystem.getActiveState(entity);
    if (
      state?.hookshotId === ANTI_GRAVITY_HOOKSHOT_ID &&
      HookshotSystem.isStateAnchored(state)
    ) {
      event.cancel = true;
    }
  });
}

export function getAntiGravityDir(state: AntiGravityHookshotState) {
  return state.gravityDir ?? state.normal ?? DEFAULT_GRAVITY_DIR;
}

export function onAntiGravityAttach(
  player: Player,
  state: AntiGravityHookshotState,
  ctx: HookshotContext,
): void {
  state.gravityDir = state.normal ?? DEFAULT_GRAVITY_DIR;
  state.currentLength = Math.max(
    antiGravityHookshotConfig.minRopeLength,
    state.currentLength,
  );
  state.indicatorTicks = 0;
  ctx.playSound(player, antiGravityHookshotConfig.gravityShiftSoundId);
}

/**
 * アンカーが刺さっているブロックが消えた（空気・液体になった）場合に解除します。
 * チャンク未ロード等でブロックを取得できない場合は接続を維持します。
 */
export function shouldAntiGravityDetach(
  player: Player,
  state: AntiGravityHookshotState,
): { detach: true; options?: UnhookOptions } | { detach: false } {
  if (!state.normal) return { detach: false };
  try {
    const block = player.dimension.getBlock(
      getAnchorBlockLocation(state.anchor, state.normal),
    );
    if (block && (block.isAir || block.isLiquid)) {
      return { detach: true };
    }
  } catch {}
  return { detach: false };
}

/**
 * 重力方向インジケーター（胸位置から重力方向へ並ぶ点）を描画します。
 */
export function onAntiGravityTick(
  player: Player,
  state: AntiGravityHookshotState,
  ctx: HookshotContext,
): void {
  if (!HookshotSystem.isStateAnchored(state)) return;
  const { indicator } = antiGravityHookshotConfig;
  const ticks = (state.indicatorTicks ?? 0) + 1;
  state.indicatorTicks = ticks >= indicator.intervalTicks ? 0 : ticks;
  ctx.setActiveState(player, state);
  if (ticks < indicator.intervalTicks) return;

  const gravityDir = getAntiGravityDir(state);
  const chest = Vector3Utils.add(player.location, { x: 0, y: 1, z: 0 });
  for (let i = 0; i < indicator.dotCount; i++) {
    const offset = indicator.startOffset + indicator.dotSpacing * i;
    try {
      player.dimension.spawnParticle(
        indicator.particleId,
        Vector3Utils.add(chest, Vector3Utils.scale(gravityDir, offset)),
      );
    } catch {}
  }
}

export function formatAntiGravityHudText(
  state: AntiGravityHookshotState,
  distance: number,
): string {
  const label = getGravityDirectionLabel(getAntiGravityDir(state));
  return `${distance.toFixed(1)}m / ${state.currentLength.toFixed(1)}m | 重力: ${label}`;
}
