import { Vector3Utils } from "@minecraft/math";
import { Player, system, Vector3, world } from "@minecraft/server";
import {
  getMainhandItem,
  PlayerStateManager,
} from "../../../../lib/addon-utils";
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
  getPerpendicularBasis,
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

function isHoldingAntiGravityItem(player: Player): boolean {
  return (
    getMainhandItem(player)?.typeId === antiGravityHookshotConfig.itemTypeId
  );
}

/** 重力場の強さ（円柱の内側で 1、別ディメンションなら 0） */
function getFieldStrength(player: Player, field: AntiGravityField): number {
  if (player.dimension.id !== field.dimensionId) return 0;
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
 * 右クリックでアンカーを撃ちます（エンジンの customShot）。
 * 刺した瞬間に次の重力の向きを確定し、ラグの後に切り替えます。
 * クールダウンはラグと同じ長さで、クールダウン表示が消える瞬間に重力が切り替わります。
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
  state.renderTicks = 0;
  setState(player, state);

  try {
    player.startItemCooldown(config.cooldown.category, config.field.lagTicks);
  } catch {}
  ctx.playSound(player, config.shotSoundId);
  ctx.playSound(player, config.hitSoundId);
  ctx.consumeDurability(player, config.itemTypeId, player.selectedSlotIndex);
  return true;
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
 * ラグ中の演出: 直線を出し、円が半径 0 から円柱の半径まで広がっていく。チャージ音の高さが上がる。
 * 円が広がりきった瞬間に重力が切り替わる。
 */
function renderPending(
  player: Player,
  pending: NonNullable<AntiGravityPlayerState["pending"]>,
): void {
  const { field, effects } = antiGravityHookshotConfig;
  const progress = Math.min(
    1,
    pending.elapsedTicks / Math.max(field.lagTicks, 1),
  );
  if (pending.elapsedTicks % effects.lineIntervalTicks === 0) {
    renderAxisLine(player, pending);
    renderRings(player, pending, field.cylinderRadius * progress);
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

  // 持ち替えたら重力場（適用中・切り替え待ちとも）を消し、即座にバニラ重力へ戻す。
  // クールダウンはそのまま続く。
  if (!isHoldingAntiGravityItem(player)) {
    clearState(player);
    return;
  }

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
        state.active = {
          dimensionId: pending.dimensionId,
          center: pending.center,
          blockLocation: pending.blockLocation,
          gravityDir: pending.gravityDir,
        };
        state.pending = undefined;
        state.renderTicks = 0;
        try {
          player.playSound(effects.switchSoundId);
        } catch {}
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

      // 切り替え待ちの演出と重ならないよう、適用中の直線・円は次のアンカーがない間だけ描く
      const ticks = state.renderTicks;
      if (!state.pending) {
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
            blendGravityDir(active.gravityDir, strength),
            VANILLA_GRAVITY_DIR,
          ),
        );
      }
      state.renderTicks = ticks + 1;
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
