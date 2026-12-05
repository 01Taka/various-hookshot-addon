import { Player, system } from "@minecraft/server";
import {
  isGroundedForHookshot,
} from "../../../lib/addon-utils";
import {
  PlayerStateManager,
} from "../../../core";
import {
  AIR_USE_GROUND_GRACE_TICKS,
  AIR_USE_MAX_ENTRIES,
} from "../constants";
import { AirUseEntry, AirUseRecord, HookshotId } from "../types";

type HookshotAttachListener = (player: Player, hookshotId: HookshotId) => void;
const attachListeners: HookshotAttachListener[] = [];

/**
 * フックショットの着弾を監視するリスナーを登録します。
 */
export function registerHookshotAttachListener(
  listener: HookshotAttachListener,
): void {
  attachListeners.push(listener);
}

const AIR_USE_KEY = "hookshotAirUseRecord";

/** 空中使用記録を取得します。着地中（記録なし）なら null。 */
export function getAirUse(player: Player): AirUseRecord | null {
  return PlayerStateManager.get<AirUseRecord | null>(
    player.id,
    AIR_USE_KEY,
    null,
  );
}

/** 空中使用記録を消します。 */
export function clearAirUse(player: Player): void {
  PlayerStateManager.delete(player.id, AIR_USE_KEY);
}

function pushAirUseEntry(player: Player, entry: AirUseEntry): void {
  const record = getAirUse(player) ?? {
    entries: [],
    hasBeenAirborne: false,
    dimensionId: player.dimension.id,
  };
  record.entries.push(entry);
  if (record.entries.length > AIR_USE_MAX_ENTRIES) {
    record.entries.splice(0, record.entries.length - AIR_USE_MAX_ENTRIES);
  }
  // 「最後に記録してから一度空中に出たか」なので、記録するたびに今の状態で初期化する
  record.hasBeenAirborne = !isGroundedForHookshot(player);
  PlayerStateManager.set(player.id, AIR_USE_KEY, record);
}

/** フックが刺さった記録を追加します（コアが着弾時に呼ぶ）。 */
export function recordAirAttach(player: Player, hookshotId: HookshotId): void {
  for (const listener of attachListeners) {
    listener(player, hookshotId);
  }
  pushAirUseEntry(player, {
    kind: "attach",
    hookshotId,
    tick: system.currentTick,
  });
}

/** 刺した記録とは別の出来事（elastic の解除時射出など）を記録します。 */
export function markAirEvent(
  player: Player,
  hookshotId: HookshotId,
  tag: string,
): void {
  pushAirUseEntry(player, {
    kind: "event",
    hookshotId,
    tag,
    tick: system.currentTick,
  });
}

/**
 * 空中使用記録を1Tick進めます（着地によるリセット）。
 * - 一度空中に出た後に着地したら消す。
 * - 空中に出ないまま、アクティブなフックがなく、最後の記録から猶予Tickが過ぎたら消す。
 * - ディメンションを移動したら消す。
 */
export function tickAirUse(player: Player, hasActiveHook: boolean): void {
  const record = getAirUse(player);
  if (!record) return;

  if (player.dimension.id !== record.dimensionId) {
    clearAirUse(player);
    return;
  }

  if (!isGroundedForHookshot(player)) {
    record.hasBeenAirborne = true;
    return;
  }

  if (record.hasBeenAirborne) {
    clearAirUse(player);
    return;
  }

  const last = record.entries[record.entries.length - 1];
  if (
    !hasActiveHook &&
    (!last || system.currentTick - last.tick >= AIR_USE_GROUND_GRACE_TICKS)
  ) {
    clearAirUse(player);
  }
}

/** 刺した回数。hookshotId を省略すると全フックショットの合計。 */
export function countAirAttaches(
  record: AirUseRecord | null,
  hookshotId?: HookshotId,
): number {
  if (!record) return 0;
  let count = 0;
  for (const entry of record.entries) {
    if (
      entry.kind === "attach" &&
      (hookshotId === undefined || entry.hookshotId === hookshotId)
    ) {
      count++;
    }
  }
  return count;
}

/**
 * 末尾から、同じフックショットが続けて刺さっている回数。
 * 出来事（event）は数えず、途切れさせもしない。別のフックショットの着弾で途切れる。
 */
export function getConsecutiveAttaches(
  record: AirUseRecord | null,
): { hookshotId: HookshotId; count: number } | null {
  if (!record) return null;
  let hookshotId: HookshotId | undefined;
  let count = 0;
  for (let i = record.entries.length - 1; i >= 0; i--) {
    const entry = record.entries[i];
    if (entry.kind !== "attach") continue;
    if (hookshotId === undefined) {
      hookshotId = entry.hookshotId;
    } else if (entry.hookshotId !== hookshotId) {
      break;
    }
    count++;
  }
  return hookshotId === undefined ? null : { hookshotId, count };
}

/** 出来事が記録されているか。 */
export function hasAirEvent(record: AirUseRecord | null, tag: string): boolean {
  return !!record?.entries.some(
    (entry) => entry.kind === "event" && entry.tag === tag,
  );
}
