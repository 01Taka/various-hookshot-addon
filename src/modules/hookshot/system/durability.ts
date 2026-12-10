import {
  EntityComponentTypes,
  EquipmentSlot,
  GameMode,
  ItemComponentTypes,
  ItemStack,
  Player,
} from "@minecraft/server";
import { getMainhandItem } from "../../../lib/addon-utils";

type HookshotDurabilityListener = (player: Player, amount: number) => void;
const durabilityListeners: HookshotDurabilityListener[] = [];

/**
 * フックショットの耐久消費を監視するリスナーを登録します。
 */
export function registerHookshotDurabilityListener(
  listener: HookshotDurabilityListener,
): void {
  durabilityListeners.push(listener);
}

/**
 * アイテムを持ち替えたか（スロット変更、またはメインハンドのアイテムが別物に変化したか）を判定します。
 */
export function hasSwitchedItem(
  player: Player,
  expectedItemTypeId: string,
  slotIndex?: number,
): boolean {
  if (slotIndex !== undefined && player.selectedSlotIndex !== slotIndex) {
    return true;
  }
  const mainhandItem = getMainhandItem(player);
  return mainhandItem?.typeId !== expectedItemTypeId;
}

/**
 * 次に耐久値を1消費したら、そのフックショットアイテムが壊れるか（残り1回）を判定します。
 * 耐久力のエンチャントで消費されないこともあるが、壊れうるなら true（安全側）。
 * クリエイティブモード・アイテムがない・耐久値がないときは false。
 */
export function wouldBreakOnNextDurabilityUse(
  player: Player,
  expectedItemTypeId: string,
  slotIndex?: number,
): boolean {
  if (!player.isValid) return false;
  try {
    if (player.getGameMode() === GameMode.Creative) return false;
    let item: ItemStack | undefined;
    if (slotIndex === undefined || slotIndex === player.selectedSlotIndex) {
      item = player
        .getComponent(EntityComponentTypes.Equippable)
        ?.getEquipment(EquipmentSlot.Mainhand);
    } else {
      item = player
        .getComponent(EntityComponentTypes.Inventory)
        ?.container?.getItem(slotIndex);
    }
    if (!item || item.typeId !== expectedItemTypeId) return false;
    const durability = item.getComponent(ItemComponentTypes.Durability);
    if (!durability) return false;
    return durability.damage + 1 >= durability.maxDurability;
  } catch {
    return false;
  }
}

/**
 * 解除時に使用していたフックショットアイテムの耐久値を1消費します。
 * クリエイティブモードでは消費しません。
 */
export function consumeHookshotDurability(
  player: Player,
  expectedItemTypeId: string,
  slotIndex?: number,
): void {
  if (!player.isValid) return;
  if (player.getGameMode() === GameMode.Creative) return;

  const useMainhand =
    slotIndex === undefined || slotIndex === player.selectedSlotIndex;

  let item: ItemStack | undefined;
  let updateSlot: ((nextItem: ItemStack | undefined) => void) | undefined;

  if (useMainhand) {
    const equippable = player.getComponent(EntityComponentTypes.Equippable);
    if (!equippable) return;
    item = equippable.getEquipment(EquipmentSlot.Mainhand);
    updateSlot = (nextItem) =>
      equippable.setEquipment(EquipmentSlot.Mainhand, nextItem);
  } else {
    const inventory = player.getComponent(EntityComponentTypes.Inventory);
    const container = inventory?.container;
    if (!container || slotIndex < 0 || slotIndex >= container.size) return;
    item = container.getItem(slotIndex);
    updateSlot = (nextItem) => container.setItem(slotIndex, nextItem);
  }

  if (!item || item.typeId !== expectedItemTypeId) return;

  const durability = item.getComponent(ItemComponentTypes.Durability);
  if (!durability) return;

  const enchantable = item.getComponent(ItemComponentTypes.Enchantable);
  const unbreakingLevel =
    enchantable?.getEnchantment("unbreaking")?.level ?? 0;
  if (unbreakingLevel > 0 && Math.random() >= 1 / (unbreakingLevel + 1)) {
    return;
  }

  const nextDamage = durability.damage + 1;
  for (const listener of durabilityListeners) {
    listener(player, 1);
  }
  if (nextDamage >= durability.maxDurability) {
    updateSlot(undefined);
    try {
      player.dimension.playSound("random.break", player.location, {
        volume: 1.0,
        pitch: 1.0,
      });
    } catch {}
  } else {
    durability.damage = nextDamage;
    updateSlot(item);
  }
}
