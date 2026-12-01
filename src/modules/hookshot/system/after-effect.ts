import { Player, system } from "@minecraft/server";
import { PlayerStateManager } from "../../../lib/addon-utils";
import {
  AfterEffectEndConditions,
  AfterEffectEndReason,
  AfterEffectType,
} from "../types";

const AFTER_EFFECTS_KEY = "hookshotAfterEffects";

/** プレイヤーが持つ余韻エフェクト1つ分 */
interface AfterEffectInstance {
  typeId: string;
  data: unknown;
  startTick: number;
  /** これまでに更新（onTick）した回数 */
  updates: number;
  dimensionId: string;
}

// 種類ごとに TData が違うため、登録簿では unknown として扱う
type AnyAfterEffectType = AfterEffectType<any>; // eslint-disable-line @typescript-eslint/no-explicit-any

const types = new Map<string, AnyAfterEffectType>();

/** 余韻エフェクトの種類を登録します。 */
export function registerAfterEffect<TData>(type: AfterEffectType<TData>): void {
  types.set(type.id, type as AnyAfterEffectType);
}

function getInstances(player: Player): AfterEffectInstance[] {
  return PlayerStateManager.get<AfterEffectInstance[]>(
    player.id,
    AFTER_EFFECTS_KEY,
    [],
  );
}

function saveInstances(player: Player, list: AfterEffectInstance[]): void {
  if (list.length === 0) {
    PlayerStateManager.delete(player.id, AFTER_EFFECTS_KEY);
  } else {
    PlayerStateManager.set(player.id, AFTER_EFFECTS_KEY, list);
  }
}

/** リストから取り除いて onEnd を呼びます。 */
function endInstance(
  player: Player,
  instance: AfterEffectInstance,
  reason: AfterEffectEndReason,
): void {
  const list = getInstances(player);
  const index = list.indexOf(instance);
  if (index < 0) return;
  list.splice(index, 1);
  saveInstances(player, list);
  try {
    types.get(instance.typeId)?.onEnd?.(player, instance.data, reason);
  } catch {}
}

/**
 * 余韻エフェクトを開始します。
 * 同じ種類がすでにあれば、onDuplicate に従って置き換える（"replace"）か、何もしない（"keep"）。
 * 開始した場合は true を返します。
 */
export function startAfterEffect<TData>(
  player: Player,
  typeId: string,
  data: TData,
): boolean {
  const type = types.get(typeId);
  if (!type) return false;

  const existing = getInstances(player).find((e) => e.typeId === typeId);
  if (existing) {
    if ((type.onDuplicate ?? "replace") === "keep") return false;
    endInstance(player, existing, "replaced");
  }

  const list = getInstances(player);
  list.push({
    typeId,
    data,
    startTick: system.currentTick,
    updates: 0,
    dimensionId: player.dimension.id,
  });
  saveInstances(player, list);
  return true;
}

/** 余韻エフェクトの data を取得します。なければ null。 */
export function getAfterEffect<TData>(
  player: Player,
  typeId: string,
): TData | null {
  const instance = getInstances(player).find((e) => e.typeId === typeId);
  return instance ? (instance.data as TData) : null;
}

/** 余韻エフェクトを終了します（省略時の理由は "manual"）。 */
export function endAfterEffect(
  player: Player,
  typeId: string,
  reason: AfterEffectEndReason = "manual",
): void {
  const instance = getInstances(player).find((e) => e.typeId === typeId);
  if (instance) endInstance(player, instance, reason);
}

/** すべての余韻エフェクトを終了します（死亡時など）。 */
export function endAllAfterEffects(
  player: Player,
  reason: AfterEffectEndReason,
): void {
  for (const instance of [...getInstances(player)]) {
    endInstance(player, instance, reason);
  }
}

/** 共通の終了条件を判定し、該当する理由を返します。 */
function findEndReason(
  player: Player,
  instance: AfterEffectInstance,
  endOn: AfterEffectEndConditions<unknown>,
  hasActiveHook: boolean,
): AfterEffectEndReason | null {
  const elapsed = instance.updates;

  if (endOn.dimension && player.dimension.id !== instance.dimensionId) {
    return "dimension";
  }
  if (endOn.timeoutTicks !== undefined && elapsed >= endOn.timeoutTicks) {
    return "timeout";
  }
  if (endOn.ground) {
    const armTicks =
      typeof endOn.ground === "object" ? (endOn.ground.armTicks ?? 0) : 0;
    if (elapsed >= armTicks && player.isOnGround) return "ground";
  }
  if (endOn.water && player.isInWater) return "water";
  if (endOn.climbing && player.isClimbing) return "climbing";
  if (endOn.gliding && player.isGliding) return "gliding";
  if (endOn.flying && player.isFlying) return "flying";
  if (endOn.newHook && hasActiveHook) {
    const ends =
      typeof endOn.newHook === "function"
        ? endOn.newHook(instance.data)
        : true;
    if (ends) return "newHook";
  }
  return null;
}

/**
 * 余韻エフェクトを1Tick進めます（アクティブなフックの更新の後に呼ぶ）。
 * 開始した順に、共通の終了条件の判定 → onTick → render を行います。
 * 開始したTickには更新せず、次のTickから更新します（移行前の各モジュールの独自ループと同じタイミング）。
 */
export function tickAfterEffects(player: Player, hasActiveHook: boolean): void {
  const snapshot = [...getInstances(player)];
  for (const instance of snapshot) {
    // 他のエフェクトの onTick・onEnd で終了していたら飛ばす
    if (!getInstances(player).includes(instance)) continue;
    if (instance.startTick === system.currentTick) continue;

    const type = types.get(instance.typeId);
    if (!type) {
      endInstance(player, instance, "manual");
      continue;
    }

    if (type.endOn) {
      const reason = findEndReason(player, instance, type.endOn, hasActiveHook);
      if (reason) {
        endInstance(player, instance, reason);
        continue;
      }
    }

    if (type.onTick) {
      let keep: boolean | void;
      try {
        keep = type.onTick(player, instance.data, {
          startTick: instance.startTick,
          elapsedTicks: instance.updates,
        });
      } catch {
        keep = false;
      }
      if (keep === false) {
        endInstance(player, instance, "completed");
        continue;
      }
    }

    if (!getInstances(player).includes(instance)) continue;
    instance.updates += 1;
    saveInstances(player, getInstances(player));

    try {
      type.render?.(player, instance.data);
    } catch {}
  }
}

/** blocksUse を持つ余韻エフェクトのどれかが使用を禁止しているか。 */
export function isUseBlockedByAfterEffects(player: Player): boolean {
  return getInstances(player).some((instance) => {
    const type = types.get(instance.typeId);
    return !!type?.blocksUse?.(player, instance.data);
  });
}

/** suppressesInertia を持つ余韻エフェクトのどれかが慣性飛行を止めているか。 */
export function isInertiaSuppressedByAfterEffects(player: Player): boolean {
  return getInstances(player).some((instance) => {
    const suppress = types.get(instance.typeId)?.suppressesInertia;
    return typeof suppress === "function"
      ? suppress(player, instance.data)
      : !!suppress;
  });
}
