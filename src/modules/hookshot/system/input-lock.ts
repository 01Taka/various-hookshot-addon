import {
  InputPermissionCategory,
  Player,
  system,
  world,
} from "@minecraft/server";

/**
 * 入力の許可（InputPermissionCategory）の共通ロック。
 * どのフックショット・余韻エフェクトからでも、同じプレイヤーの同じ入力を安全に止められるようにする。
 *
 * - ロックは「持ち主（owner）× 入力の種類（category）」で数える。
 *   ある種類の入力は、それを止めている持ち主が1人でもいる間は止まったまま、全員が外したときだけ戻る。
 *   別のフックショットが外しても、まだ止めている持ち主の分は戻らない
 * - 最初に止めるとき、すでに他の仕組み（コマンド・他のアドオン）で止まっていた入力は、
 *   このシステムの物ではないので、全員が外しても戻さない
 * - 止めている種類をプレイヤーの動的プロパティに残す。ログアウト・スクリプトの読み込み直し（/reload）で
 *   誰が止めていたか分からなくなっても、次のスポーン（読み込み直しの直後も）で戻す
 * - 死亡・リスポーンでは、そのプレイヤーのロックをすべて外す（続けたい持ち主は次の tick に止め直す）
 * - 同じ状態への設定は何もしないので、毎 tick 呼んでよい
 */

/** ロックの持ち主の名前（フックショットの ID や余韻エフェクトの ID など、持ち主ごとに一意にする） */
export type InputLockOwner = string;

/** 止めている入力の種類を残す動的プロパティ（このシステムが実際に止めた種類の配列の JSON） */
const INPUT_LOCK_PROPERTY = "various_hookshot_addon:input_locks";

/** 共通化する前の反重力の印（残っていれば左右前後の移動の許可を戻す） */
const LEGACY_MOVEMENT_LOCK_PROPERTY = "various_hookshot_addon:ag_movement_locked";

interface CategoryLock {
  /** この種類を止めている持ち主 */
  owners: Set<InputLockOwner>;
  /** このシステムが許可を切ったか（すでに止まっていたなら false にして、外すときに戻さない） */
  applied: boolean;
}

/** playerId → 種類 → ロック */
const locks = new Map<string, Map<InputPermissionCategory, CategoryLock>>();
let isCleanupRegistered = false;

function toArray(
  categories: InputPermissionCategory | readonly InputPermissionCategory[],
): readonly InputPermissionCategory[] {
  return typeof categories === "number" ? [categories] : categories;
}

function setPermission(
  player: Player,
  category: InputPermissionCategory,
  enabled: boolean,
): void {
  try {
    player.inputPermissions.setPermissionCategory(category, enabled);
  } catch {}
}

function isPermissionEnabled(
  player: Player,
  category: InputPermissionCategory,
): boolean {
  try {
    return player.inputPermissions.isPermissionCategoryEnabled(category);
  } catch {
    return true;
  }
}

/** このシステムが許可を切っている種類を動的プロパティに残します */
function saveAppliedCategories(player: Player): void {
  const applied: InputPermissionCategory[] = [];
  for (const [category, lock] of locks.get(player.id) ?? []) {
    if (lock.applied) applied.push(category);
  }
  try {
    player.setDynamicProperty(
      INPUT_LOCK_PROPERTY,
      applied.length > 0 ? JSON.stringify(applied) : undefined,
    );
  } catch {}
}

function readSavedCategories(player: Player): InputPermissionCategory[] {
  const result: InputPermissionCategory[] = [];
  try {
    const raw = player.getDynamicProperty(INPUT_LOCK_PROPERTY);
    if (typeof raw === "string") {
      const parsed: unknown = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        for (const value of parsed) {
          if (typeof value === "number") result.push(value);
        }
      }
    }
  } catch {}
  try {
    if (player.getDynamicProperty(LEGACY_MOVEMENT_LOCK_PROPERTY) === true) {
      result.push(InputPermissionCategory.LateralMovement);
    }
  } catch {}
  return result;
}

/**
 * 持ち主 owner による入力 categories のロックを付ける・外します。
 * 同じ状態への設定は何もしないので、毎 tick 呼んでよい。
 */
export function setInputLocked(
  player: Player,
  owner: InputLockOwner,
  categories: InputPermissionCategory | readonly InputPermissionCategory[],
  locked: boolean,
): void {
  if (locked) {
    lockInput(player, owner, categories);
  } else {
    unlockInput(player, owner, categories);
  }
}

/** 持ち主 owner として入力 categories を止めます（すでに止めていれば何もしない） */
export function lockInput(
  player: Player,
  owner: InputLockOwner,
  categories: InputPermissionCategory | readonly InputPermissionCategory[],
): void {
  registerInputLockCleanup();
  let playerLocks = locks.get(player.id);
  let saved: InputPermissionCategory[] | undefined;
  let changed = false;
  for (const category of toArray(categories)) {
    if (!playerLocks) {
      playerLocks = new Map();
      locks.set(player.id, playerLocks);
    }
    let lock = playerLocks.get(category);
    if (!lock) {
      let applied: boolean;
      if (isPermissionEnabled(player, category)) {
        setPermission(player, category, false);
        applied = true;
      } else {
        // すでに止まっている: 読み込み直しの前にこのシステムが切った分なら自分の物として引き継ぎ、
        // 他の仕組みで止まっているなら触らない（外すときに戻さない）
        saved ??= readSavedCategories(player);
        applied = saved.includes(category);
      }
      lock = { owners: new Set(), applied };
      playerLocks.set(category, lock);
      changed = changed || applied;
    }
    lock.owners.add(owner);
  }
  if (changed) saveAppliedCategories(player);
}

/**
 * 持ち主 owner による入力 categories のロックを外します（categories を省くと owner の全部）。
 * ほかの持ち主がまだ止めている種類は止まったまま。
 */
export function unlockInput(
  player: Player,
  owner: InputLockOwner,
  categories?: InputPermissionCategory | readonly InputPermissionCategory[],
): void {
  const playerLocks = locks.get(player.id);
  if (!playerLocks) return;
  const targets = categories === undefined ? [...playerLocks.keys()] : toArray(categories);
  let changed = false;
  for (const category of targets) {
    const lock = playerLocks.get(category);
    if (!lock || !lock.owners.delete(owner) || lock.owners.size > 0) continue;
    playerLocks.delete(category);
    if (lock.applied) {
      setPermission(player, category, true);
      changed = true;
    }
  }
  if (playerLocks.size === 0) locks.delete(player.id);
  if (changed) saveAppliedCategories(player);
}

/** 持ち主 owner が入力 category（省くとどれか1つでも）を止めているか */
export function isInputLockedBy(
  player: Player,
  owner: InputLockOwner,
  category?: InputPermissionCategory,
): boolean {
  const playerLocks = locks.get(player.id);
  if (!playerLocks) return false;
  if (category !== undefined) {
    return playerLocks.get(category)?.owners.has(owner) ?? false;
  }
  for (const lock of playerLocks.values()) {
    if (lock.owners.has(owner)) return true;
  }
  return false;
}

/** 入力 category を誰かが止めているか */
export function isInputLocked(
  player: Player,
  category: InputPermissionCategory,
): boolean {
  return (locks.get(player.id)?.get(category)?.owners.size ?? 0) > 0;
}

/**
 * プレイヤーのロックを持ち主にかかわらずすべて外し、このシステムが切った許可を戻します。
 * 動的プロパティに残っている分（ログアウト・読み込み直しの前に切った分）も戻す。
 */
export function releaseAllInputLocks(player: Player): void {
  const categories = new Set<InputPermissionCategory>(readSavedCategories(player));
  for (const [category, lock] of locks.get(player.id) ?? []) {
    if (lock.applied) categories.add(category);
  }
  locks.delete(player.id);
  for (const category of categories) setPermission(player, category, true);
  try {
    player.setDynamicProperty(INPUT_LOCK_PROPERTY, undefined);
  } catch {}
  try {
    player.setDynamicProperty(LEGACY_MOVEMENT_LOCK_PROPERTY, undefined);
  } catch {}
}

function releaseIfNeeded(player: Player): void {
  if (!locks.has(player.id) && readSavedCategories(player).length === 0) return;
  releaseAllInputLocks(player);
}

/**
 * ログイン・リスポーン・死亡・ログアウトでのロックの後片付けを登録します（何度呼んでも1回だけ）。
 * スクリプトの読み込み直しで切ったまま分からなくなった場合に備え、登録した直後にも全員を戻す。
 */
export function registerInputLockCleanup(): void {
  if (isCleanupRegistered) return;
  isCleanupRegistered = true;
  world.afterEvents.playerSpawn.subscribe((event) => {
    releaseIfNeeded(event.player);
  });
  world.afterEvents.entityDie.subscribe(
    (event) => {
      const entity = event.deadEntity;
      if (entity instanceof Player) releaseIfNeeded(entity);
    },
    { entityTypes: ["minecraft:player"] },
  );
  // ログアウトでは許可を戻せないので記憶だけ消す（動的プロパティが残り、次のスポーンで戻す）
  world.afterEvents.playerLeave.subscribe((event) => {
    locks.delete(event.playerId);
  });
  system.run(() => {
    try {
      for (const player of world.getAllPlayers()) releaseIfNeeded(player);
    } catch {}
  });
}
