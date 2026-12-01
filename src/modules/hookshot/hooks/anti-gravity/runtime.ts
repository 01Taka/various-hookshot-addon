import { Vector3Utils } from "@minecraft/math";
import { Player, Vector3 } from "@minecraft/server";
import {
  isInputButtonPressed,
  isSneakButtonPressed,
} from "../../../../lib/addon-utils";
import { convertTargetVelocityToImpulse } from "../../math/physics-utils";
import { HookshotContext } from "../../types";
import { antiGravityHookshotConfig } from "./config";
import {
  blendGravityDir,
  calculateFieldStrength,
  calculateFieldTargetVelocity,
  decideGravityDir,
  getDominantAxis,
  getPerpendicularBasis,
  VANILLA_GRAVITY_DIR,
} from "./math";
import {
  ANTI_GRAVITY_HOOKSHOT_ID,
  AntiGravityField,
  AntiGravityHookshotState,
} from "./type";

const ZERO: Vector3 = { x: 0, y: 0, z: 0 };

function getChestLocation(player: Player): Vector3 {
  return Vector3Utils.add(player.location, { x: 0, y: 1, z: 0 });
}

/** 重力場の強さ（円柱の内側で 1）。ディメンションの一致はエンジンが保証する */
function getFieldStrength(player: Player, field: AntiGravityField): number {
  return calculateFieldStrength(
    getChestLocation(player),
    field.center,
    field.gravityDir,
    antiGravityHookshotConfig.field,
  );
}

/**
 * 今の重力の向き（重力場とバニラ重力を合わせたものの最大成分の軸）を返します。
 */
function getCurrentGravityDir(
  player: Player,
  state: AntiGravityHookshotState | null,
): Vector3 {
  const active = state?.active;
  if (!active) return VANILLA_GRAVITY_DIR;
  const strength = getFieldStrength(player, active);
  return getDominantAxis(
    blendGravityDir(active.gravityDir, strength),
    VANILLA_GRAVITY_DIR,
  );
}

function isOnCooldown(player: Player): boolean {
  try {
    return (
      player.getItemCooldown(antiGravityHookshotConfig.cooldown.category) > 0
    );
  } catch {
    return false;
  }
}

/** アンカーブロックが消えた（空気・液体になった）かどうか。取得できない場合は残っているとみなす */
function isAnchorBlockGone(player: Player, field: AntiGravityField): boolean {
  try {
    const block = player.dimension.getBlock(field.blockLocation);
    return !!block && (block.isAir || block.isLiquid);
  } catch {
    return false;
  }
}

function spawnParticleSafe(
  player: Player,
  particleId: string,
  location: Vector3,
): void {
  try {
    player.dimension.spawnParticle(particleId, location);
  } catch {}
}

/**
 * アンカーを撃ちます。刺した瞬間に次の重力の向きを確定し、ラグの後に切り替えます。
 * クールダウンはラグと同じ長さで、クールダウン表示が消える瞬間に重力が切り替わります。
 * - state が null（未接続）: 新しいアクティブ状態を作る（エンジンの customShot）
 * - state あり（接続中）: 同じ状態に次のアンカーを追加する（エンジンの onToggleWhileActive）
 */
export function shootAntiGravityAnchor(
  player: Player,
  current: AntiGravityHookshotState | null,
  ctx: HookshotContext,
): boolean {
  const config = antiGravityHookshotConfig;
  if (isOnCooldown(player)) return false;

  const hit = player.getBlockFromViewDirection({
    maxDistance: config.maxDistance,
    includeLiquidBlocks: false,
    includePassableBlocks: false,
  });
  if (!hit) return false;

  const blockLocation = hit.block.location;
  const center = {
    x: blockLocation.x + 0.5,
    y: blockLocation.y + 0.5,
    z: blockLocation.z + 0.5,
  };
  const gravityDir = decideGravityDir(
    Vector3Utils.subtract(getChestLocation(player), center),
    getCurrentGravityDir(player, current),
    config.field.reverseConeDeg,
  );

  const state: AntiGravityHookshotState = current ?? {
    hookshotId: ANTI_GRAVITY_HOOKSHOT_ID,
    slotIndex: player.selectedSlotIndex,
    anchor: { dimensionId: player.dimension.id, ...center },
    currentLength: 0,
    jumpConsumed: isInputButtonPressed(player, "Jump") || player.isJumping,
    sneakConsumed: isSneakButtonPressed(player),
    renderTicks: 0,
  };
  state.anchor = { dimensionId: player.dimension.id, ...center };
  state.pending = {
    center,
    blockLocation: {
      x: blockLocation.x,
      y: blockLocation.y,
      z: blockLocation.z,
    },
    gravityDir,
    elapsedTicks: 0,
  };
  ctx.setActiveState(player, state);

  try {
    player.startItemCooldown(config.cooldown.category, config.field.lagTicks);
  } catch {}
  ctx.playSound(player, config.shotSoundId);
  ctx.playSound(player, config.hitSoundId);
  ctx.consumeDurability(player, config.itemTypeId, player.selectedSlotIndex);
  return true;
}

/**
 * 毎Tickの状態更新（エンジンの onTick）: ラグ → 切り替え → 重力場の消滅判定。
 * 重力場が1つも残らなければ false を返し、呼び出し側で解除します。
 */
export function stepAntiGravityState(
  player: Player,
  state: AntiGravityHookshotState,
): boolean {
  const { field, effects } = antiGravityHookshotConfig;

  if (state.active) state.renderTicks += 1;

  // ラグ中: 今の重力場を維持したまま、時間が来たら切り替える
  const pending = state.pending;
  if (pending) {
    if (isAnchorBlockGone(player, pending)) {
      state.pending = undefined;
    } else {
      pending.elapsedTicks += 1;
      playChargeSound(player, pending.elapsedTicks);
      if (pending.elapsedTicks >= field.lagTicks) {
        state.active = {
          center: pending.center,
          blockLocation: pending.blockLocation,
          gravityDir: pending.gravityDir,
        };
        state.renderTicks = 0;
        try {
          player.playSound(effects.switchSoundId);
        } catch {}
      }
    }
  }

  const active = state.active;
  if (
    active &&
    (getFieldStrength(player, active) <= 0 || isAnchorBlockGone(player, active))
  ) {
    state.active = undefined;
  }

  return !!state.active || !!state.pending;
}

/** ラグ中のチャージ音（ピッチを上げながら鳴らす） */
function playChargeSound(player: Player, elapsedTicks: number): void {
  const { field, effects } = antiGravityHookshotConfig;
  if (elapsedTicks % effects.chargeSoundIntervalTicks !== 0) return;
  const progress = Math.min(1, elapsedTicks / Math.max(field.lagTicks, 1));
  const pitch =
    effects.chargePitchFrom +
    (effects.chargePitchTo - effects.chargePitchFrom) * progress;
  try {
    player.playSound(effects.chargeSoundId, { pitch });
  } catch {}
}

/**
 * ラグ中の状態を、切り替えが終わったら外します（描画の後に呼ぶ）。
 * 切り替えの瞬間のTickでも、広がりきった円を描けるようにするため。
 */
function finishSwitchedPending(state: AntiGravityHookshotState): void {
  const pending = state.pending;
  if (
    pending &&
    pending.elapsedTicks >= antiGravityHookshotConfig.field.lagTicks
  ) {
    state.pending = undefined;
  }
}

/**
 * 重力場の中にいるプレイヤーへ与えるインパルス（エンジンの calculateImpulse）。
 * 重力場とバニラ重力を混ぜた重力を与えます。
 * - 空中: 目標速度との差をインパルスで与える
 * - 地上: 地面の摩擦をバニラのまま残すため、バニラ重力との差分だけを加える
 */
export function calculateAntiGravityImpulse(
  player: Player,
  state: AntiGravityHookshotState,
): Vector3 {
  const field = state.active;
  if (!field) return ZERO;
  const strength = getFieldStrength(player, field);
  if (strength <= 0) return ZERO;

  const config = antiGravityHookshotConfig.field;
  if (player.isOnGround) {
    return Vector3Utils.scale(
      Vector3Utils.subtract(field.gravityDir, VANILLA_GRAVITY_DIR),
      config.gravityMagnitude * strength,
    );
  }
  const gravity = Vector3Utils.scale(
    blendGravityDir(field.gravityDir, strength),
    config.gravityMagnitude,
  );
  const target = calculateFieldTargetVelocity(
    player.getVelocity(),
    gravity,
    strength,
    config,
  );
  return convertTargetVelocityToImpulse(player, target);
}

/**
 * アンカーブロックから重力の向きへ、円柱の長さまで直線を描きます。
 * 刺した瞬間に向きは確定しているため、予告ではなく確定した結果の表示です。
 */
function renderAxisLine(player: Player, field: AntiGravityField): void {
  const { field: fieldConfig, effects } = antiGravityHookshotConfig;
  const count = Math.floor(fieldConfig.cylinderLength / effects.lineSpacing);
  for (let i = 0; i <= count; i++) {
    spawnParticleSafe(
      player,
      effects.particleId,
      Vector3Utils.add(
        field.center,
        Vector3Utils.scale(field.gravityDir, i * effects.lineSpacing),
      ),
    );
  }
}

/**
 * 軸に沿って一定間隔で、最大の強さで効く円柱の範囲を示す円を描きます。
 */
function renderRings(
  player: Player,
  field: AntiGravityField,
  radius: number,
): void {
  if (radius <= 0) return;
  const { field: fieldConfig, effects } = antiGravityHookshotConfig;
  const [u, v] = getPerpendicularBasis(field.gravityDir);
  for (
    let along = effects.ringSpacing;
    along <= fieldConfig.cylinderLength + 0.001;
    along += effects.ringSpacing
  ) {
    const ringCenter = Vector3Utils.add(
      field.center,
      Vector3Utils.scale(field.gravityDir, along),
    );
    for (let i = 0; i < effects.ringPointCount; i++) {
      const angle = (i / effects.ringPointCount) * Math.PI * 2;
      const offset = Vector3Utils.add(
        Vector3Utils.scale(u, Math.cos(angle) * radius),
        Vector3Utils.scale(v, Math.sin(angle) * radius),
      );
      spawnParticleSafe(
        player,
        effects.ringParticleId,
        Vector3Utils.add(ringCenter, offset),
      );
    }
  }
}

/** 胸位置から今の重力の向きへ点を並べます */
function renderGravityIndicator(player: Player, gravityDir: Vector3): void {
  const { effects } = antiGravityHookshotConfig;
  const chest = getChestLocation(player);
  for (let i = 0; i < effects.indicatorDotCount; i++) {
    const offset =
      effects.indicatorStartOffset + effects.indicatorDotSpacing * i;
    spawnParticleSafe(
      player,
      effects.particleId,
      Vector3Utils.add(chest, Vector3Utils.scale(gravityDir, offset)),
    );
  }
}

/**
 * 描画（エンジンの render）。ワイヤーの代わりに重力場を描きます。
 * - ラグ中: 直線を出し、円が半径 0 から円柱の半径まで広がっていく。広がりきった瞬間に重力が切り替わる
 * - 適用中: 直線と円柱の範囲の円（次のアンカーのラグ中は、その演出と重ならないよう描かない）
 * - 適用中は胸位置に今の重力の向きを示す点を出す
 */
export function renderAntiGravity(
  player: Player,
  state: AntiGravityHookshotState,
): void {
  const { field, effects } = antiGravityHookshotConfig;
  const pending = state.pending;
  if (pending) {
    if (pending.elapsedTicks % effects.lineIntervalTicks === 0) {
      const progress = Math.min(
        1,
        pending.elapsedTicks / Math.max(field.lagTicks, 1),
      );
      renderAxisLine(player, pending);
      renderRings(player, pending, field.cylinderRadius * progress);
    }
    finishSwitchedPending(state);
  }

  const active = state.active;
  if (!active) return;
  const ticks = state.renderTicks;
  if (!pending) {
    if (ticks % effects.lineIntervalTicks === 0) {
      renderAxisLine(player, active);
    }
    if (ticks % effects.ringIntervalTicks === 0) {
      renderRings(player, active, field.cylinderRadius);
    }
  }
  if (ticks % effects.indicatorIntervalTicks === 0) {
    renderGravityIndicator(
      player,
      getDominantAxis(
        blendGravityDir(active.gravityDir, getFieldStrength(player, active)),
        VANILLA_GRAVITY_DIR,
      ),
    );
  }
}

/** アクションバーの表示（他のフックショットと同じく、最後に撃ったアンカーまでの距離） */
export function formatAntiGravityHudText(distance: number): string {
  return `${distance.toFixed(1)}m`;
}
