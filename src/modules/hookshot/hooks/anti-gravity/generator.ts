import { Vector3Utils } from "@minecraft/math";
import {
  EntityDamageCause,
  Player,
  system,
  Vector3,
  world,
} from "@minecraft/server";
import {
  getMainhandItem,
  PlayerStateManager,
} from "../../../../lib/addon-utils";
import { HookshotSystem } from "../../hookshot-system";
import { convertTargetVelocityToImpulse } from "../../math/physics-utils";
import {
  ANTI_GRAVITY_GENERATOR_KEY,
  antiGravityHookshotConfig,
} from "./config";

/** 落下ダメージ保護の対象だった最後の tick を保存するキー */
const FALL_PROTECT_TICK_KEY = "anti_gravity_fall_protect_tick";
/** 保護が切れた後もダメージをキャンセルする猶予 (ticks)。着地 tick に G が先に回収されても保護するため */
const FALL_PROTECT_GRACE_TICKS = 2;
import {
  calculateFreeFallVelocity,
  calculateResidualGravityDir,
} from "./math";
import {
  ANTI_GRAVITY_HOOKSHOT_ID,
  AntiGravityGeneratorState,
} from "./type";

/**
 * 反重力アンカー G の取得・保存・削除。
 * G はワイヤーアンカー W（フックショットのアクティブ状態）を外しても残るため、アクティブ状態の外に保存する。
 */
export function getGenerator(player: Player): AntiGravityGeneratorState | null {
  return PlayerStateManager.get<AntiGravityGeneratorState | null>(
    player.id,
    ANTI_GRAVITY_GENERATOR_KEY,
    null,
  );
}

export function setGenerator(
  player: Player,
  generator: AntiGravityGeneratorState,
): void {
  PlayerStateManager.set(player.id, ANTI_GRAVITY_GENERATOR_KEY, generator);
}

export function clearGenerator(player: Player): void {
  PlayerStateManager.delete(player.id, ANTI_GRAVITY_GENERATOR_KEY);
}

/** W が接続中かどうか */
export function isWireAttached(player: Player): boolean {
  const state = HookshotSystem.getActiveState(player);
  return (
    state?.hookshotId === ANTI_GRAVITY_HOOKSHOT_ID &&
    HookshotSystem.isStateAnchored(state)
  );
}

/** 反重力フックショットを手に持っているかどうか */
export function isHoldingAntiGravityItem(player: Player): boolean {
  return (
    getMainhandItem(player)?.typeId === antiGravityHookshotConfig.itemTypeId
  );
}

/**
 * 胸位置から重力方向へ点を並べて、現在の重力方向を示します。
 */
export function renderGravityIndicator(player: Player, gravityDir: Vector3): void {
  const { indicator } = antiGravityHookshotConfig;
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

/** G を置いたブロックが消えた（空気・液体になった）かどうか。取得できない場合は残っているとみなす */
function isGeneratorBlockGone(
  player: Player,
  generator: AntiGravityGeneratorState,
): boolean {
  try {
    const block = player.dimension.getBlock(generator.blockLocation);
    return !!block && (block.isAir || block.isLiquid);
  } catch {
    return false;
  }
}

/**
 * G の毎Tick処理（W 接続の有無を問わない）。
 * - 自動回収: 持ち替え・ディメンション移動・G のブロック消失・W なしでの着地（重力維持中の着地は除く）
 * - W 解除後の重力維持（残留エネルギー）
 * - G マーカー描画
 */
function processGenerator(player: Player): void {
  const generator = getGenerator(player);
  if (!generator) return;
  const config = antiGravityHookshotConfig.generator;
  const wireAttached = isWireAttached(player);

  if (wireAttached || generator.residual) {
    PlayerStateManager.set(player.id, FALL_PROTECT_TICK_KEY, system.currentTick);
  }

  if (
    !isHoldingAntiGravityItem(player) ||
    player.dimension.id !== generator.dimensionId ||
    isGeneratorBlockGone(player, generator) ||
    // 重力が完全に戻る前（維持中）の着地では回収しない
    (!wireAttached && !generator.residual && player.isOnGround)
  ) {
    clearGenerator(player);
    return;
  }

  // W 接続中は重力維持を行わない（接続中の重力はフック本体の物理で扱う）
  if (wireAttached && generator.residual) {
    generator.residual = undefined;
  }

  const residual = generator.residual;
  if (residual) {
    const gravityDir = calculateResidualGravityDir(
      residual.gravityDir,
      residual.elapsedTicks,
      config.residualHoldTicks,
      config.residualFadeTicks,
    );
    const target = calculateFreeFallVelocity(
      player.getVelocity(),
      Vector3Utils.scale(
        gravityDir,
        antiGravityHookshotConfig.physics.gravityMagnitude,
      ),
    );
    const impulse = convertTargetVelocityToImpulse(player, target);
    try {
      player.applyImpulse(impulse);
    } catch {}

    residual.elapsedTicks += 1;
    if (
      residual.elapsedTicks >=
      config.residualHoldTicks + config.residualFadeTicks
    ) {
      generator.residual = undefined;
    }
  }

  generator.renderTicks += 1;
  if (generator.renderTicks >= config.markerIntervalTicks) {
    generator.renderTicks = 0;
    try {
      player.dimension.spawnParticle(config.markerParticleId, generator.location);
    } catch {}
    if (residual) {
      renderGravityIndicator(player, residual.gravityDir);
    }
  }

  setGenerator(player, generator);
}

let isGeneratorTrackingInitialized = false;

/**
 * 反重力アンカー G の監視ループと、落下ダメージ保護を初期化します。
 */
export function initAntiGravityGeneratorTracking(): void {
  if (isGeneratorTrackingInitialized) return;
  isGeneratorTrackingInitialized = true;

  system.runInterval(() => {
    for (const player of world.getAllPlayers()) {
      if (!player.isValid) continue;
      processGenerator(player);
    }
  });

  world.afterEvents.entityDie.subscribe((event) => {
    const entity = event.deadEntity;
    if (entity instanceof Player) clearGenerator(entity);
  });

  // G がある状態での W 接続中と、W 解除後の重力維持中は落下ダメージを無効化する。
  // 壁・床方向の重力では「下向きの移動」がバニラの落下距離として蓄積され、
  // スイング中の床接触でダメージを受けるため。
  // ※ slow_falling はエンジン側の重力を変えてしまいインパルス補正が狂うため使用しない。
  world.beforeEvents.entityHurt?.subscribe((event) => {
    if (event.damageSource.cause !== EntityDamageCause.fall) return;
    const entity = event.hurtEntity;
    if (!(entity instanceof Player)) return;
    const lastTick = PlayerStateManager.get<number | null>(
      entity.id,
      FALL_PROTECT_TICK_KEY,
      null,
    );
    if (
      lastTick !== null &&
      system.currentTick - lastTick <= FALL_PROTECT_GRACE_TICKS
    ) {
      event.cancel = true;
    }
  });
}
