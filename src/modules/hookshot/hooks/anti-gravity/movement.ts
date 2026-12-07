import { Vector3Utils } from "@minecraft/math";
import { InputPermissionCategory, Player, Vector3 } from "@minecraft/server";
import { HookshotSystem } from "../../hookshot-system";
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

/** 共通の入力ロックでの持ち主の名前 */
const MOVEMENT_LOCK_OWNER = "antiGravity.movement";
const LOCKED_CATEGORIES = [
  InputPermissionCategory.LateralMovement,
  InputPermissionCategory.Jump,
] as const;

/**
 * バニラの移動（WASD）とジャンプの許可を切る・戻します（共通の入力ロック。毎 tick 呼んでよい）。
 * 死亡・リスポーン・ログアウト・読み込み直しでの戻しは共通の入力ロックが受け持つ。
 */
export function setVanillaMovementLocked(
  player: Player,
  locked: boolean,
  allowJump = false,
): void {
  if (!locked) {
    HookshotSystem.setInputLocked(
      player,
      MOVEMENT_LOCK_OWNER,
      LOCKED_CATEGORIES,
      false,
    );
    return;
  }
  HookshotSystem.setInputLocked(
    player,
    MOVEMENT_LOCK_OWNER,
    InputPermissionCategory.LateralMovement,
    true,
  );
  HookshotSystem.setInputLocked(
    player,
    MOVEMENT_LOCK_OWNER,
    InputPermissionCategory.Jump,
    !allowJump,
  );
}

/** 許可を切っていれば戻す（体の重力が消えたとき・余韻エフェクトの終了） */
export function releaseVanillaMovementLock(player: Player): void {
  setVanillaMovementLocked(player, false);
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
    forward = getMoveForward(camera.view, camera.yawForward, n);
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
