import { BlockRaycastHit, Vector3 } from "@minecraft/server";

export interface BlockAabbHitResult {
  distance: number;
  normal: Vector3 | null;
}

export interface RaycastBlockOptions {
  /** 判定する最大直線距離（ユークリッド距離, blocks） */
  maxDistance: number;
  /** 密着すり抜け防止用の後退距離 (blocks, デフォルト: 0) */
  backOffset?: number;
  /** 短距離 DDA 不発防止用にエンジンへ渡す最小照射距離 (blocks, デフォルト: 1.2) */
  minRayDistance?: number;
  /** 長距離取りこぼし・未ロードチャンク境界の補間スキャンを行うか (デフォルト: false) */
  scanMissed?: boolean;
  includeLiquidBlocks?: boolean;
  includePassableBlocks?: boolean;
}

export interface BlockRaycastResult {
  hit: BlockRaycastHit;
  /** AABB 交差で算出した正確なワールド衝突座標 */
  point: Vector3;
  /** 進入面の単位法線ベクトル */
  normal: Vector3;
  /** origin からの正確な直線距離（backOffset 差し引き済み） */
  distance: number;
}

export interface MissedRayScanResult {
  /** ロード済みかつ障害物のない安全到達距離 */
  safeDist: number;
  /** 近距離再照射で回収できたヒット情報（あれば） */
  recoveredHit?: BlockRaycastHit;
}

export interface SafeDistanceRaycastResult {
  /** ヒットしたブロック情報（未到達時は undefined） */
  result?: BlockRaycastResult;
  /** 安全に到達できた距離（ヒット時は result.distance、未到達時は safeDist） */
  safeDistance: number;
  /** 到達終点座標（ヒット時は result.point、未到達時は origin + dir * safeDist） */
  endPoint: Vector3;
}
