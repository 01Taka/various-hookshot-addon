import { Vector3Utils } from "@minecraft/math";
import {
  InputPermissionCategory,
  Player,
  system,
  Vector3,
  world,
} from "@minecraft/server";
import { antiGravityHookshotConfig } from "./config";
import {
  getCameraBasis,
  getFallbackMoveForward,
  getMoveDirection,
  getMoveForward,
  getMoveRight,
} from "./math";
import { AntiGravityBody } from "./type";

/**
 * 自前の移動（v6 §6.9）。
 * 体の重力がある間、バニラの移動（WASD）の入力の許可を切り、
 * バニラの空中の移動を、重力の向き N を下とした軸に置き換えて与える。
 */

/** 許可を切っている間に付ける印（ログアウト・死亡で切ったまま残っても、次に入ったときに戻す） */
const MOVEMENT_LOCK_PROPERTY = "various_hookshot_addon:ag_movement_locked";

/** 今 tick 許可を切っているプレイヤー */
const lockedPlayers = new Set<string>();
let isCleanupSubscribed = false;

function setLateralMovement(player: Player, enabled: boolean): void {
  try {
    player.inputPermissions.setPermissionCategory(
      InputPermissionCategory.LateralMovement,
      enabled,
    );
  } catch {}
  try {
    player.setDynamicProperty(
      MOVEMENT_LOCK_PROPERTY,
      enabled ? undefined : true,
    );
  } catch {}
}

/** バニラの移動の許可を切る・戻す（変わるときだけ設定する） */
export function setVanillaMovementLocked(player: Player, locked: boolean): void {
  if (lockedPlayers.has(player.id) === locked) return;
  if (locked) {
    lockedPlayers.add(player.id);
  } else {
    lockedPlayers.delete(player.id);
  }
  setLateralMovement(player, !locked);
}

/** 許可を切っていれば戻す（体の重力が消えたとき・余韻エフェクトの終了） */
export function releaseVanillaMovementLock(player: Player): void {
  setVanillaMovementLocked(player, false);
}

/** 印のあるプレイヤーの許可を戻します */
function releaseIfMarked(player: Player): void {
  let marked = false;
  try {
    marked = player.getDynamicProperty(MOVEMENT_LOCK_PROPERTY) === true;
  } catch {}
  if (!marked && !lockedPlayers.has(player.id)) return;
  lockedPlayers.delete(player.id);
  setLateralMovement(player, true);
}

/**
 * ログイン・リスポーンのとき、印のあるプレイヤーの許可を戻します。
 * スクリプトの読み込み直し（/reload）で切ったまま分からなくなった場合に備え、読み込んだ直後にも戻す。
 */
export function subscribeMovementLockCleanup(): void {
  if (isCleanupSubscribed) return;
  isCleanupSubscribed = true;
  world.afterEvents.playerSpawn.subscribe((event) => {
    releaseIfMarked(event.player);
  });
  system.run(() => {
    try {
      for (const player of world.getAllPlayers()) releaseIfMarked(player);
    } catch {}
  });
}

/**
 * バニラの空中の移動を、重力の向き N を下とした軸で計算し、この tick の加速度を返します。
 * - どこにいても（浮いている・接地・他のフックショットに接続）、バニラの空中のダッシュと同じ加速度
 * - ダッシュの区別はしない
 */
export function calculateCustomMovement(
  player: Player,
  body: AntiGravityBody,
): Vector3 {
  const { movement } = antiGravityHookshotConfig;
  const n = body.gravityDir;

  let forward: Vector3 | null = null;
  let cameraRight: Vector3 | null = null;
  try {
    const camera = getCameraBasis(player.getRotation());
    forward = getMoveForward(camera.view, camera.up, n);
    cameraRight = camera.right;
  } catch {}
  if (!forward) forward = getFallbackMoveForward(body.moveForward, n);
  body.moveForward = forward;

  let input = { x: 0, y: 0 };
  try {
    input = player.inputInfo.getMovementVector();
  } catch {}
  if (input.x === 0 && input.y === 0) return { x: 0, y: 0, z: 0 };

  const direction = getMoveDirection(
    input,
    forward,
    getMoveRight(forward, n, cameraRight),
    movement.inputXIsLeft,
  );
  return Vector3Utils.scale(direction, movement.accel);
}
