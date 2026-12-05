import { Vector3Utils } from "@minecraft/math";
import { Player } from "@minecraft/server";
import { isGroundedForHookshot } from "../../../../lib/addon-utils";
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

    const {
      speedFlexBonusFactorXZ,
      speedFlexBonusFactorY,
      maxSpeedFlexBonus,
      repeatAirHookBonusMultiplier,
    } = bambooHookshotConfig.airChainBonus;

    const rawBonus =
      inwardXZ * speedFlexBonusFactorXZ + inwardY * speedFlexBonusFactorY;
    if (rawBonus > 0) {
      let bonus = Math.min(rawBonus, maxSpeedFlexBonus);

      // 着地せずに2回目以降の着弾なら、回数によらず一律の倍率を掛ける
      if (airUses > 0) {
        bonus *= Math.max(0, Math.min(1, repeatAirHookBonusMultiplier));
      }

      // ボーナスで伸ばしても最大長（maxDistance）は超えない。
      // 超えると、伸長操作をしたときに最大長へ戻されて逆に縮んでしまうため
      if (bonus > EPSILON) {
        const maxLength = bambooHookshotConfig.maxDistance;
        state.currentLength = Math.max(
          state.currentLength,
          Math.min(state.currentLength + bonus, maxLength),
        );
      }
    }
  }

  state.taut = { hasCompressed: false, isTaut: false };
  state.vault = undefined;

  if (
    airUses === 0 &&
    isGroundedForHookshot(player) &&
    (state.normal?.y ?? 0) >= bambooHookshotConfig.vault.minAnchorNormalY &&
    dist > EPSILON
  ) {
    const inwardXZ = Math.max(
      0,
      (vel.x * (state.anchor.x - player.location.x) +
        vel.z * (state.anchor.z - player.location.z)) /
        dist,
    );
    const { vault } = bambooHookshotConfig;
    if (inwardXZ >= vault.minEntrySpeed) {
      const span = vault.fullEntrySpeed - vault.minEntrySpeed;
      const t =
        span > EPSILON
          ? Math.max(0, Math.min(1, (inwardXZ - vault.minEntrySpeed) / span))
          : 1;
      state.vault = {
        active: true,
        transferRatio:
          vault.minTransferRatio +
          (vault.maxTransferRatio - vault.minTransferRatio) * t,
        ticks: 0,
      };
    }
  }
}

/**
 * 地上1回目の棒高跳び（ヴォルト）状態の継続可否を毎Tick更新します。
 * 終了条件を満たしたら active = false にし、以後は通常挙動へ戻します。
 */
export function updateBambooVault(
  player: Player,
  state: BambooHookshotState,
): void {
  const vaultState = state.vault;
  if (!vaultState || !vaultState.active) return;

  if (state.taut?.isTaut) {
    vaultState.active = false;
    return;
  }

  const { vault } = bambooHookshotConfig;
  if (vaultState.ticks >= vault.maxTicks) {
    vaultState.active = false;
    return;
  }

  const diff = Vector3Utils.subtract(player.location, state.anchor);
  const dist = Vector3Utils.magnitude(diff);
  if (dist > EPSILON) {
    const endSin = Math.sin((vault.endElevationDeg * Math.PI) / 180);
    if (diff.y / dist > endSin) {
      vaultState.active = false;
      return;
    }
  }

  vaultState.ticks += 1;
}
