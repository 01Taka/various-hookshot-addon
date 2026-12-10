import { BlockRaycastHit, Player, Vector3 } from "@minecraft/server";
import { raycastBlockFromView } from "../../../core";
import { AnchorPosition, HookshotDefinition } from "../types";
import { calculateAnchorPosition } from "./anchor";
import { resolveAnchorMode, shotMaxDistance } from "./hook-types";

/** 狙い先の判定に使う定義の項目 */
export type TargetingDefinition = Pick<
  HookshotDefinition,
  "maxDistance" | "shotType" | "placementType" | "anchorMode"
>;

/** 視線の先の狙い先 */
export interface ShotTarget {
  hit: BlockRaycastHit;
  /** 刺す位置（anchorMode に従う） */
  anchor: AnchorPosition;
  /** 当たったブロックの整数座標 */
  blockPos: Vector3;
}

/**
 * 視線方向のレイキャスト。失敗（例外）したら undefined を返します。
 */
export function raycastFromView(
  player: Player,
  maxDistance: number,
  scanMissed: boolean = false,
): BlockRaycastHit | undefined {
  return (
    raycastBlockFromView(player, {
      maxDistance,
      scanMissed,
    })?.hit ?? undefined
  );
}

/**
 * レイキャストの衝突結果から、設置タイプで決まる刺す位置（resolveAnchorMode）に従ってアンカーを求めます。
 * - surface: 視線とブロック表面の交点（calculateAnchorPosition）
 * - blockCenter: 当たったブロックの中心
 */
export function resolveAnchorFromHit(
  player: Player,
  def: TargetingDefinition,
  hit: BlockRaycastHit,
): AnchorPosition {
  if (resolveAnchorMode(def) === "blockCenter") {
    return {
      dimensionId: player.dimension.id,
      x: Math.floor(hit.block.x) + 0.5,
      y: Math.floor(hit.block.y) + 0.5,
      z: Math.floor(hit.block.z) + 0.5,
    };
  }
  return calculateAnchorPosition(
    player.dimension.id,
    player.getHeadLocation(),
    player.getViewDirection(),
    hit,
  );
}

/**
 * 視線の先から狙い先を求めます。即着弾の発射と HUD の距離表示で同じ判定を使います。
 * 何にも当たらなければ null。
 */
export function findShotTarget(
  player: Player,
  def: TargetingDefinition,
  maxDistance: number = shotMaxDistance(def),
  scanMissed: boolean = maxDistance > 45,
): ShotTarget | null {
  const hit = raycastFromView(player, maxDistance, scanMissed);
  if (!hit) return null;

  const anchor = resolveAnchorFromHit(player, def, hit);
  const blockPos = {
    x: Math.floor(hit.block.x),
    y: Math.floor(hit.block.y),
    z: Math.floor(hit.block.z),
  };
  return { hit, anchor, blockPos };
}

/**
 * HUD の距離表示用に、狙い先のアンカーを求めます（findShotTarget と同じ判定）。
 * 山なり（ballistic）は、視線の先と着弾点が一致しないので null（距離を出さない）。
 */
export function findPreviewAnchor(
  player: Player,
  def: TargetingDefinition,
  maxDistance: number,
): Vector3 | null {
  if (def.shotType === "ballistic") return null;
  return findShotTarget(player, def, maxDistance, false)?.anchor ?? null;
}
