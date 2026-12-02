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
  withAcrossDrag,
} from "./math";
import { AntiGravityBody } from "./type";

/**
 * 自前の移動（v6 §6.9）。
 * 体の重力で浮いている間、バニラの移動（WASD）の入力の許可を切り、
 * バニラと同じ移動を、重力の向き N を下とした軸に置き換えて与える。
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

/** 自前の移動がこの tick に与える加速度と、床の面に沿った空気抵抗（摩擦） */
export interface CustomMovementResult {
  accel: Vector3;
  drag: Vector3;
}

/**
 * バニラの移動を、重力の向き N を下とした軸で計算します。
 * - 床の面までの距離が「浮く高さ + groundTolerance」以下なら、床の面に立っている扱い
 *   （摩擦 0.546 で止まりやすい）。それより遠ければ空中の扱い（空気抵抗はそのまま）。最高速度はどちらもバニラの歩き
 * - ダッシュ中は加速度を 1.3 倍
 * - 入力がない tick も、床の面に立っている扱いなら摩擦で止まる
 */
export function calculateCustomMovement(
  player: Player,
  body: AntiGravityBody,
  distance: number,
  baseDrag: Vector3,
): CustomMovementResult {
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

  const standing = distance <= body.hoverHeight + movement.groundTolerance;
  const drag = standing
    ? withAcrossDrag(baseDrag, n, movement.groundFriction)
    : baseDrag;

  let input = { x: 0, y: 0 };
  try {
    input = player.inputInfo.getMovementVector();
  } catch {}
  if (input.x === 0 && input.y === 0) return { accel: { x: 0, y: 0, z: 0 }, drag };

  const sprint = player.isSprinting ? movement.sprintMultiplier : 1;
  const accel = (standing ? movement.groundAccel : movement.airAccel) * sprint;
  const direction = getMoveDirection(
    input,
    forward,
    getMoveRight(forward, n, cameraRight),
    movement.inputXIsLeft,
  );
  return { accel: Vector3Utils.scale(direction, accel), drag };
}
