import { Player } from "@minecraft/server";
import { HookshotDefinition, HookshotId, HookshotState } from "../types";

/**
 * フックショット全体の「使えるか・解除できるか・持ち替えで残すか」を制御するルール。
 * コア（格納中の使用禁止など）やサブアイテム（フックブレース等）が登録して利用します。
 */
export interface HookshotUsageRule {
  /** ルールの一意な識別子（同じ ID で再登録した場合は上書き） */
  readonly id: string;
  /** 指定フックショットを発射・使用してよいか（false を返すと使用禁止） */
  canUse?(player: Player, def: HookshotDefinition): boolean;
  /**
   * canUse が false を返したときにクールタイム表示へ設定する予想ロック時間 (ticks)。
   * 省略または undefined を返した場合は無期限ロック扱い（最大クールタイム）になります。
   */
  getLockDurationTicks?(
    player: Player,
    def: HookshotDefinition,
  ): number | undefined;
  /** 接続中に同じフックショットを右クリックしたとき手動解除・トグルしてよいか（false で禁止） */
  canManualRelease?(
    player: Player,
    state: HookshotState,
    def: HookshotDefinition,
  ): boolean;
  /** 持ち替えたときに接続を維持してよいか（いずれかのルールが true を返せば維持） */
  keepOnSwitch?(
    player: Player,
    state: HookshotState,
    def: HookshotDefinition,
  ): boolean;
}

const usageRules = new Map<string, HookshotUsageRule>();

/**
 * 使用可能状態の判定ルールを登録します。
 */
export function registerUsageRule(rule: HookshotUsageRule): void {
  usageRules.set(rule.id, rule);
}

/**
 * 指定フックショットを現在発射・使用できるかを判定します。
 */
export function canUseHookshot(
  player: Player,
  def: HookshotDefinition,
): boolean {
  for (const rule of usageRules.values()) {
    if (rule.canUse && !rule.canUse(player, def)) {
      return false;
    }
  }
  return true;
}

/**
 * canUseHookshot が false のとき、クールタイム表示に使う予想ロック時間 (ticks) を返します。
 * 無期限ロックのルールが1つでも含まれる場合は undefined を返します。
 */
export function getHookshotLockDurationTicks(
  player: Player,
  def: HookshotDefinition,
): number | undefined {
  let maxFiniteTicks: number | undefined;
  for (const rule of usageRules.values()) {
    if (rule.canUse && !rule.canUse(player, def)) {
      const duration = rule.getLockDurationTicks?.(player, def);
      if (duration === undefined) {
        return undefined;
      }
      maxFiniteTicks =
        maxFiniteTicks === undefined
          ? duration
          : Math.max(maxFiniteTicks, duration);
    }
  }
  return maxFiniteTicks;
}

/**
 * 登録済みフックショットのうち、現在プレイヤーが使用可能な ID の集合を返します。
 */
export function getUsableHookshotIds(
  player: Player,
  definitions: Iterable<HookshotDefinition>,
): ReadonlySet<HookshotId> {
  const usable = new Set<HookshotId>();
  for (const def of definitions) {
    if (canUseHookshot(player, def)) {
      usable.add(def.id);
    }
  }
  return usable;
}

/**
 * 接続中に同じフックショットを右クリックしたとき、手動解除・トグルしてよいかを判定します。
 */
export function canManualReleaseHookshot(
  player: Player,
  state: HookshotState,
  def: HookshotDefinition,
): boolean {
  for (const rule of usageRules.values()) {
    if (rule.canManualRelease && !rule.canManualRelease(player, state, def)) {
      return false;
    }
  }
  return true;
}

/**
 * アイテムを持ち替えたときに接続を維持すべきかを判定します。
 */
export function shouldKeepHookOnSwitch(
  player: Player,
  state: HookshotState,
  def: HookshotDefinition,
): boolean {
  for (const rule of usageRules.values()) {
    if (rule.keepOnSwitch?.(player, state, def)) {
      return true;
    }
  }
  return false;
}
