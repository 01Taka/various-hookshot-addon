import { BlockRaycastHit, Player, Vector3 } from "@minecraft/server";
import { getDirectionVector, isBlockGone } from "../../../lib/addon-utils";
import { ANCHOR_CONTACT_EPSILON } from "../constants";
import { AnchorPosition } from "../types";

/**
 * レイキャスト衝突結果からアンカー座標（ブロック表面上の点）を計算します。
 */
export function calculateAnchorPosition(
  dimensionId: string,
  origin: Vector3,
  direction: Vector3,
  hit: BlockRaycastHit,
  normal: Vector3 = getDirectionVector(hit.face),
): AnchorPosition {
  const faceCenterX = hit.block.x + 0.5 + normal.x * 0.5;
  const faceCenterY = hit.block.y + 0.5 + normal.y * 0.5;
  const faceCenterZ = hit.block.z + 0.5 + normal.z * 0.5;

  const dot =
    normal.x * direction.x + normal.y * direction.y + normal.z * direction.z;
  let anchorX = faceCenterX;
  let anchorY = faceCenterY;
  let anchorZ = faceCenterZ;

  if (Math.abs(dot) > 0.0001) {
    const t =
      (normal.x * (faceCenterX - origin.x) +
        normal.y * (faceCenterY - origin.y) +
        normal.z * (faceCenterZ - origin.z)) /
      dot;

    if (t > 0) {
      anchorX = Math.max(
        hit.block.x,
        Math.min(hit.block.x + 1, origin.x + direction.x * t),
      );
      anchorY = Math.max(
        hit.block.y,
        Math.min(hit.block.y + 1, origin.y + direction.y * t),
      );
      anchorZ = Math.max(
        hit.block.z,
        Math.min(hit.block.z + 1, origin.z + direction.z * t),
      );
    }
  }

  return {
    dimensionId,
    x: anchorX,
    y: anchorY,
    z: anchorZ,
  };
}

/**
 * アンカー点に接するブロック（点を境界または内部に含むブロック。面上で1つ、辺で2つ以上、角で最大8つ）
 * のうち、空気・液体でないものが1つでも残っているかを判定します。
 * どのブロックに刺さっているかを1つに決めず、「点にまだ何か触れているか」で判断します。
 * ブロックを取得できない（チャンク未読み込みなど）場合は残っているとみなします。
 */
export function isAnchorSupported(player: Player, anchor: Vector3): boolean {
  const axisCandidates = (value: number): number[] => {
    const base = Math.floor(value);
    if (value - base <= ANCHOR_CONTACT_EPSILON) return [base, base - 1];
    if (base + 1 - value <= ANCHOR_CONTACT_EPSILON) return [base, base + 1];
    return [base];
  };

  for (const x of axisCandidates(anchor.x)) {
    for (const y of axisCandidates(anchor.y)) {
      for (const z of axisCandidates(anchor.z)) {
        if (!isBlockGone(player.dimension, { x, y, z })) return true;
      }
    }
  }
  return false;
}
