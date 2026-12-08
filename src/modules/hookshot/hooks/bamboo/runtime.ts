import { Vector3Utils } from "@minecraft/math";
import { Player } from "@minecraft/server";
import { EPSILON } from "../../constants";
import { HookshotSystem } from "../../hookshot-system";
import { countAirAttaches } from "../../system/air-use";
import { bambooHookshotConfig } from "./config";
import { BAMBOO_HOOKSHOT_ID, BambooHookshotState } from "./type";

/**
 * 圧縮状態から伸び切り（ピンと張った状態）へ移行した瞬間にSEを再生します。
 */
export function updateBambooTautSound(
  player: Player,
  state: BambooHookshotState,
): void {
  const taut = state.taut;
  if (!taut) return;

  const dist = Vector3Utils.distance(player.location, state.anchor);
  if (dist < state.currentLength) {
    taut.hasCompressed = true;
    taut.isTaut = false;
    return;
  }

  if (taut.hasCompressed && !taut.isTaut) {
    taut.isTaut = true;
    const { soundId, volume, pitch } = bambooHookshotConfig.tautSound;
    if (soundId) {
      try {
        player.playSound(soundId, { volume, pitch });
      } catch {}
    }
  }
}

export function onBambooAttach(
  player: Player,
  state: BambooHookshotState,
): void {
  // 今回の着弾はまだ記録されていない（コアは onAttach の後に記録する）
  const airUses = countAirAttaches(
    HookshotSystem.getAirUse(player),
    BAMBOO_HOOKSHOT_ID,
  );
  const isFirstUse = airUses === 0;
  const airUseProfile = isFirstUse
    ? bambooHookshotConfig.airUse.first
    : bambooHookshotConfig.airUse.repeat;

  const vel = player.getVelocity();
  const toAnchor = Vector3Utils.subtract(state.anchor, player.location);
  const dist = Vector3Utils.magnitude(toAnchor);
  if (dist > EPSILON) {
    const dirToAnchor = Vector3Utils.scale(toAnchor, 1 / dist);

    const inwardXZ = Math.max(
      0,
      vel.x * dirToAnchor.x + vel.z * dirToAnchor.z,
    );
    const inwardY = Math.max(0, vel.y * dirToAnchor.y);

    const { factorXZ, factorY, maxBonus, maxDistanceRatio } =
      airUseProfile.speedFlexBonus;

    const rawBonus = inwardXZ * factorXZ + inwardY * factorY;
    if (rawBonus > 0) {
      const bonus = Math.min(rawBonus, maxBonus);

      // ボーナスで伸ばしても最大長（maxDistance および刺した距離 × maxDistanceRatio）は超えない。
      // 超えると、伸長操作をしたときに最大長へ戻されて逆に縮んでしまうため
      if (bonus > EPSILON) {
        const maxLength =
          maxDistanceRatio !== undefined
            ? Math.min(bambooHookshotConfig.maxDistance, dist * maxDistanceRatio)
            : bambooHookshotConfig.maxDistance;
        state.currentLength = Math.max(
          state.currentLength,
          Math.min(state.currentLength + bonus, maxLength),
        );
      }
    }
  }

  state.isFirstVault = isFirstUse;
  state.taut = { hasCompressed: false, isTaut: false };
}
