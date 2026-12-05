import { Player, type Vector2 } from "@minecraft/server";
import type { AABB } from "../math/geometry.utils";
import { markSystemEffect } from "../physics/temporary-levitation";

/**
 * プレイヤーの物理ボタン入力状態を判定します。
 * 低バージョンや環境差異に対応し、安全に判定します。
 *
 * @param player 対象のプレイヤー
 * @param buttonName 判定したいボタン名 (例: "Sneak", "Jump", "Sprint")
 * @returns 物理キーが押下されている場合は true、それ以外は false
 */
export function isInputButtonPressed(
  player: Player,
  buttonName: string,
): boolean {
  if (!player.isValid) return false;

  try {
    const input = (player as any).inputInfo;
    if (input && typeof input.getButtonState === "function") {
      const state = input.getButtonState(buttonName);
      if (state === "Pressed" || state === 1) {
        return true;
      }
    }
  } catch {}

  // "Sneak" の場合のフォールバック判定
  if (buttonName === "Sneak") {
    return player.isSneaking;
  }

  return false;
}

/**
 * プレイヤーが物理的にスニーク（シフト）キーを押下しているかを判定します。
 * 1ブロック隙間への進入時や匍匐（クロール）時におけるゲームエンジンの自動スニークによる誤検知を防止します。
 *
 * @param player 対象のプレイヤー
 * @returns プレイヤー自身がスニークボタンを押している場合は true、それ以外は false
 */
export function isSneakButtonPressed(player: Player): boolean {
  return isInputButtonPressed(player, "Sneak");
}

/**
 * プレイヤーの移動入力が正面（前進方向）に対して何ラジアン傾いているかを返します。
 *
 * @param playerOrVector Player オブジェクト、または Vector2 ({ x, y })
 * @returns 前進方向を 0 とし、右回りを正(+)、左回りを負(-)としたラジアン値 (-π 〜 +π)。入力がない（静止状態）の場合は null
 */
export function getMovementInputAngle(
  playerOrVector: Player | Vector2,
): number | null {
  const vec: Vector2 =
    playerOrVector instanceof Player
      ? playerOrVector.inputInfo.getMovementVector()
      : playerOrVector;

  if (vec.x === 0 && vec.y === 0) {
    return null;
  }

  // Minecraft の raw.x は「左が正(+)、右が負(-)」のため、-vec.x で反転して「右を正(+)、左を負(-)」として計算
  return Math.atan2(-vec.x, vec.y);
}

/**
 * プレイヤーの現在のワールド座標系 AABB（バウンディングボックス）を取得します。
 * 通常立ち状態だけでなく、スニーク、水泳、エリトラ滑空などの姿勢変化に伴うヒットボックスの伸縮に対応しています。
 *
 * @param player 対象のプレイヤー
 * @returns 最小座標 (min) と最大座標 (max) を含む AABB
 */
export function getPlayerAABB(player: Player): AABB {
  const rawAABB = player.getAABB();
  const { center, extent } = rawAABB;
  return {
    min: {
      x: center.x - extent.x,
      y: center.y - extent.y,
      z: center.z - extent.z,
    },
    max: {
      x: center.x + extent.x,
      y: center.y + extent.y,
      z: center.z + extent.z,
    },
  };
}

/**
 * フックショットの「着地」とみなす状態かどうかを判定します（接地・水中・登攀中）。
 * 空中連続使用のリセットなど、フックショット共通の着地判定に使います。
 *
 * @param player 対象のプレイヤー
 * @returns 接地・水中・登攀中のいずれかなら true
 */
export function isGroundedForHookshot(player: Player): boolean {
  return player.isOnGround || player.isInWater || player.isClimbing;
}

/**
 * 低速落下を1tick付与して、落下ダメージの蓄積をリセットします。
 *
 * @param player 対象のプレイヤー
 * @param options 付与する効果の強さとパーティクル表示（省略時は amplifier: 0・パーティクルなし）
 */
export function resetFallDistance(
  player: Player,
  options: { amplifier?: number; showParticles?: boolean } = {},
): void {
  const amplifier = options.amplifier ?? 0;
  try {
    player.addEffect("slow_falling", 1, {
      amplifier,
      showParticles: options.showParticles ?? false,
    });
    markSystemEffect(player.id, "slow_falling", 1, amplifier);
  } catch {}
}
