import { Vector3Utils } from "@minecraft/math";
import { Player, system, world } from "@minecraft/server";
import {
  calculateVelocityImpulse,
  MINECRAFT_DRAG,
  MINECRAFT_GRAVITY,
  PlayerStateManager,
} from "addon-utils";
import { InertiaFlightSystem } from "../../../inertia-flight";
import { AeroVestSystem } from "../../../sub-items/aero-vest";
import { EPSILON } from "../../constants";
import { HookshotSystem } from "../../hookshot-system";
import { HookshotContext, UnhookOptions } from "../../types";
import { CYCLONE_POST_RELEASE_KEY, cycloneHookshotConfig } from "./config";
import { evaluateCycloneFrame } from "./math";
import { CycloneHookshotState, CyclonePostReleaseState } from "./type";

let isCycloneTrackingInitialized = false;

function getPostRelease(player: Player): CyclonePostReleaseState | null {
  return PlayerStateManager.get<CyclonePostReleaseState | null>(
    player.id,
    CYCLONE_POST_RELEASE_KEY,
    null,
  );
}

/**
 * 手動解除後の「風の余韻」（水平方向の空気抵抗軽減）の監視を初期化します。
 */
export function initCycloneHookshotTracking(): void {
  if (isCycloneTrackingInitialized) return;
  isCycloneTrackingInitialized = true;

  InertiaFlightSystem.init();
  InertiaFlightSystem.registerSuppressor((player) => {
    const post = getPostRelease(player);
    return post !== null && post.remainingTicks > 0;
  });

  system.runInterval(() => {
    for (const player of world.getAllPlayers()) {
      if (!player.isValid) continue;
      const post = getPostRelease(player);
      if (!post) continue;

      if (
        HookshotSystem.getActiveState(player) !== null ||
        player.isOnGround ||
        player.isInWater ||
        player.isClimbing ||
        player.isGliding ||
        player.isFlying ||
        post.remainingTicks <= 0
      ) {
        PlayerStateManager.delete(player.id, CYCLONE_POST_RELEASE_KEY);
        continue;
      }

      // 余韻は線形に弱まり、最後はバニラ（またはエアロベスト）の空気抵抗へ戻る
      const vestRetention =
        AeroVestSystem.getEquippedVestInfo(player)?.options.retentionXZ;
      const minRetention = Math.max(
        MINECRAFT_DRAG.air.xz,
        vestRetention ?? MINECRAFT_DRAG.air.xz,
      );
      const startRetention = Math.max(minRetention, post.initialRetentionXZ);
      const t = post.remainingTicks / Math.max(1, post.totalTicks);
      const targetRetention =
        minRetention + (startRetention - minRetention) * t;

      if (targetRetention > MINECRAFT_DRAG.air.xz + EPSILON) {
        const vel = player.getVelocity();
        const impulse = calculateVelocityImpulse({
          targetVelocity: {
            x: vel.x * targetRetention,
            y: null,
            z: vel.z * targetRetention,
          },
          currentVelocity: vel,
          dragXZ: MINECRAFT_DRAG.air.xz,
          dragY: MINECRAFT_DRAG.air.y,
          gravity: MINECRAFT_GRAVITY,
        });
        if (impulse.x !== 0 || impulse.z !== 0) {
          player.applyImpulse({ x: impulse.x, y: 0, z: impulse.z });
        }
      }

      post.remainingTicks -= 1;
      PlayerStateManager.set(player.id, CYCLONE_POST_RELEASE_KEY, post);
    }
  });
}

/**
 * 解除直前に呼ばれ、旋回フェーズ中の手動解除（アイテム再使用）かつ十分な旋回速度があれば
 * 旋回速度に比例した「風の余韻」を付与します（接線スリング）。
 * 遠心力による飛び出し・風柱離脱・支点破壊（overrideSoundId 付き）や持ち替えでは付与しません。
 */
export function onCycloneBeforeDetach(
  player: Player,
  state: CycloneHookshotState,
  options: UnhookOptions | undefined,
  ctx: HookshotContext,
): void {
  const { physics, sounds } = cycloneHookshotConfig;
  if (options?.overrideSoundId) return;
  if (player.selectedSlotIndex !== state.slotIndex) return;
  if (player.dimension.id !== state.anchor.dimensionId) return;
  // 大砲フェーズの手動解除は法線方向の勢いのまま飛ぶだけ（余韻なし）
  if (state.phase !== "swirl") return;

  const frame = evaluateCycloneFrame(
    player.location,
    state.anchor,
    state.axisNormal,
    state.spinSign,
    state.lastPerpDir,
  );
  const swirl = Math.abs(
    Vector3Utils.dot(player.getVelocity(), frame.tangentDir),
  );
  const ratio = Math.min(1, swirl / physics.slingRefSpeed);
  if (ratio < physics.slingMinSwirlRatio) return;

  const strength =
    (ratio - physics.slingMinSwirlRatio) /
    Math.max(EPSILON, 1 - physics.slingMinSwirlRatio);
  const totalTicks = Math.round(
    physics.slingMinTicks +
      (physics.slingMaxTicks - physics.slingMinTicks) * strength,
  );
  const initialRetentionXZ =
    MINECRAFT_DRAG.air.xz +
    (physics.slingMaxRetentionXZ - MINECRAFT_DRAG.air.xz) * strength;

  PlayerStateManager.set(player.id, CYCLONE_POST_RELEASE_KEY, {
    remainingTicks: totalTicks,
    totalTicks,
    initialRetentionXZ,
  } satisfies CyclonePostReleaseState);

  // 5.1: 余韻の強さを音の高さで知らせる
  ctx.playSound(player, sounds.slingReleaseSoundId, 0.8 + strength * 0.6);
}
