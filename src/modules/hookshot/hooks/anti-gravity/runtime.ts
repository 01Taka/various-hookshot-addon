import { Vector3Utils } from "@minecraft/math";
import { Player, system, Vector3, world } from "@minecraft/server";
import { PlayerStateManager } from "../../../../lib/addon-utils";
import { HookshotSystem } from "../../hookshot-system";
import { convertTargetVelocityToImpulse } from "../../math/physics-utils";
import { HookshotContext } from "../../types";
import { ANTI_GRAVITY_STATE_KEY, antiGravityHookshotConfig } from "./config";
import {
  blendGravityDir,
  calculateFieldStrength,
  calculateFieldTargetVelocity,
  decideGravityDir,
  getDominantAxis,
  VANILLA_GRAVITY_DIR,
} from "./math";
import { AntiGravityField, AntiGravityPlayerState } from "./type";

function getState(player: Player): AntiGravityPlayerState | null {
  return PlayerStateManager.get<AntiGravityPlayerState | null>(
    player.id,
    ANTI_GRAVITY_STATE_KEY,
    null,
  );
}

function setState(player: Player, state: AntiGravityPlayerState): void {
  PlayerStateManager.set(player.id, ANTI_GRAVITY_STATE_KEY, state);
}

function clearState(player: Player): void {
  PlayerStateManager.delete(player.id, ANTI_GRAVITY_STATE_KEY);
}

function getChestLocation(player: Player): Vector3 {
  return Vector3Utils.add(player.location, { x: 0, y: 1, z: 0 });
}

/** 重力場の強さ（別ディメンションなら 0） */
function getFieldStrength(player: Player, field: AntiGravityField): number {
  if (player.dimension.id !== field.dimensionId) return 0;
  const distance = Vector3Utils.distance(getChestLocation(player), field.center);
  return calculateFieldStrength(distance, antiGravityHookshotConfig.field);
}

/**
 * 今の重力の向き（重力場とバニラ重力を合わせたものの最大成分の軸）を返します。
 */
function getCurrentGravityDir(
  player: Player,
  state: AntiGravityPlayerState | null,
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
  if (player.dimension.id !== field.dimensionId) return false;
  try {
    const block = player.dimension.getBlock(field.blockLocation);
    return !!block && (block.isAir || block.isLiquid);
  } catch {
    return false;
  }
}

function spawnParticleSafe(player: Player, location: Vector3): void {
  try {
    player.dimension.spawnParticle(
      antiGravityHookshotConfig.effects.particleId,
      location,
    );
  } catch {}
}

/**
 * 右クリックでアンカーを撃ちます（エンジンの customShot）。
 * 刺した瞬間に次の重力の向きを確定し、ラグの後に切り替えます。
 * アクティブ状態（ワイヤー・ロッド）は作りません。
 */
export function shootAntiGravityAnchor(
  player: Player,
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
  const state = getState(player) ?? { renderTicks: 0 };
  const gravityDir = decideGravityDir(
    Vector3Utils.subtract(getChestLocation(player), center),
    getCurrentGravityDir(player, state),
    config.field.reverseConeDeg,
  );

  state.pending = {
    dimensionId: player.dimension.id,
    center,
    blockLocation: {
      x: blockLocation.x,
      y: blockLocation.y,
      z: blockLocation.z,
    },
    gravityDir,
    elapsedTicks: 0,
  };
  setState(player, state);

  try {
    player.startItemCooldown(config.cooldown.category, config.cooldown.ticks);
  } catch {}
  ctx.playSound(player, config.shotSoundId);
  ctx.playSound(player, config.hitSoundId);
  ctx.consumeDurability(player, config.itemTypeId, player.selectedSlotIndex);
  return true;
}

/** ラグ中の演出（粒子が増え、音の高さが上がっていく） */
function renderPending(
  player: Player,
  pending: NonNullable<AntiGravityPlayerState["pending"]>,
): void {
  const { field, effects } = antiGravityHookshotConfig;
  const progress = Math.min(
    1,
    pending.elapsedTicks / Math.max(field.lagTicks, 1),
  );
  const count = 1 + Math.floor(progress * 4);
  for (let i = 0; i < count; i++) {
    spawnParticleSafe(player, {
      x: pending.center.x + (Math.random() - 0.5) * 1.2,
      y: pending.center.y + (Math.random() - 0.5) * 1.2,
      z: pending.center.z + (Math.random() - 0.5) * 1.2,
    });
  }
  if (pending.elapsedTicks % effects.chargeSoundIntervalTicks === 0) {
    const pitch =
      effects.chargePitchFrom +
      (effects.chargePitchTo - effects.chargePitchFrom) * progress;
    try {
      player.playSound(effects.chargeSoundId, { pitch });
    } catch {}
  }
}

/** 切り替わった瞬間の演出（粒子がはじける） */
function renderSwitch(player: Player, field: AntiGravityField): void {
  const { effects } = antiGravityHookshotConfig;
  for (let i = 0; i < effects.switchBurstCount; i++) {
    const dir = Vector3Utils.normalize({
      x: Math.random() - 0.5,
      y: Math.random() - 0.5,
      z: Math.random() - 0.5,
    });
    spawnParticleSafe(
      player,
      Vector3Utils.add(
        field.center,
        Vector3Utils.scale(dir, 0.8 + Math.random()),
      ),
    );
  }
  try {
    player.playSound(effects.switchSoundId);
  } catch {}
}

/** 重力場の中心マーカーと、胸位置から今の重力の向きへ並べる点 */
function renderActive(
  player: Player,
  field: AntiGravityField,
  gravityDir: Vector3,
): void {
  const { effects } = antiGravityHookshotConfig;
  spawnParticleSafe(player, field.center);
  const chest = getChestLocation(player);
  for (let i = 0; i < effects.indicatorDotCount; i++) {
    const offset =
      effects.indicatorStartOffset + effects.indicatorDotSpacing * i;
    spawnParticleSafe(
      player,
      Vector3Utils.add(chest, Vector3Utils.scale(gravityDir, offset)),
    );
  }
}

/**
 * 重力場の中にいるプレイヤーへ、重力場とバニラ重力を混ぜた重力を適用します。
 * - 空中: 目標速度との差をインパルスで与える
 * - 地上: 地面の摩擦をバニラのまま残すため、バニラ重力との差分だけを加える
 */
function applyFieldGravity(
  player: Player,
  field: AntiGravityField,
  strength: number,
): void {
  const config = antiGravityHookshotConfig.field;
  let impulse: Vector3;
  if (player.isOnGround) {
    impulse = Vector3Utils.scale(
      Vector3Utils.subtract(field.gravityDir, VANILLA_GRAVITY_DIR),
      config.gravityMagnitude * strength,
    );
  } else {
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
    impulse = convertTargetVelocityToImpulse(player, target);
  }
  if (impulse.x !== 0 || impulse.y !== 0 || impulse.z !== 0) {
    try {
      player.applyImpulse(impulse);
    } catch {}
  }
}

/**
 * プレイヤーごとの反重力の毎Tick処理（ラグ → 切り替え → 重力場の適用・消滅）。
 */
function processPlayer(player: Player): void {
  const state = getState(player);
  if (!state) return;
  const { field, effects } = antiGravityHookshotConfig;

  // ラグ中: 今の重力場を維持したまま、時間が来たら切り替える
  const pending = state.pending;
  if (pending) {
    if (
      player.dimension.id !== pending.dimensionId ||
      isAnchorBlockGone(player, pending)
    ) {
      state.pending = undefined;
    } else {
      pending.elapsedTicks += 1;
      renderPending(player, pending);
      if (pending.elapsedTicks >= field.lagTicks) {
        const next: AntiGravityField = {
          dimensionId: pending.dimensionId,
          center: pending.center,
          blockLocation: pending.blockLocation,
          gravityDir: pending.gravityDir,
        };
        state.active = next;
        state.pending = undefined;
        state.renderTicks = 0;
        renderSwitch(player, next);
      }
    }
  }

  const active = state.active;
  if (active) {
    const strength = getFieldStrength(player, active);
    if (strength <= 0 || isAnchorBlockGone(player, active)) {
      state.active = undefined;
    } else {
      // 別のフックショットに接続している間は、その物理と重ならないよう重力場を適用しない
      if (HookshotSystem.getActiveState(player) === null) {
        applyFieldGravity(player, active, strength);
      }
      state.renderTicks += 1;
      if (state.renderTicks >= effects.fieldRenderIntervalTicks) {
        state.renderTicks = 0;
        renderActive(
          player,
          active,
          getDominantAxis(
            blendGravityDir(active.gravityDir, strength),
            VANILLA_GRAVITY_DIR,
          ),
        );
      }
    }
  }

  if (!state.active && !state.pending) {
    clearState(player);
    return;
  }
  setState(player, state);
}

let isTrackingInitialized = false;

/**
 * 反重力の重力場の監視ループを初期化します。
 */
export function initAntiGravityFieldTracking(): void {
  if (isTrackingInitialized) return;
  isTrackingInitialized = true;

  system.runInterval(() => {
    for (const player of world.getAllPlayers()) {
      if (!player.isValid) continue;
      processPlayer(player);
    }
  });

  world.afterEvents.entityDie.subscribe((event) => {
    const entity = event.deadEntity;
    if (entity instanceof Player) clearState(entity);
  });
}
