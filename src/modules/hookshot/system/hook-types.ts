import { HookshotAnchorMode, HookshotDefinition } from "../types";

/**
 * 発射タイプ（shotType）と設置タイプ（placementType）から決まる共通の振る舞いと、定義の整合性の確認。
 * 定義の項目の組み合わせから間接的に決めず、ここで2つのタイプから決める。
 */

/** 刺す位置。point は表面、block は中心、custom は定義の anchorMode（省略時は表面） */
export function resolveAnchorMode(
  def: Pick<HookshotDefinition, "placementType" | "anchorMode">,
): HookshotAnchorMode {
  switch (def.placementType) {
    case "point":
      return "surface";
    case "block":
      return "blockCenter";
    case "custom":
      return def.anchorMode ?? "surface";
  }
}

/**
 * 射程 (blocks)。山なり（ballistic）以外は型で必ずあるので、その値を返す。
 * 山なりは射程を持たない（飛んでいられる時間で決まる）ので 0 を返す（山なりでは呼ばない）。
 */
export function shotMaxDistance(
  def: Pick<HookshotDefinition, "maxDistance">,
): number {
  return def.maxDistance ?? 0;
}

/** アンカー点に接するブロックがすべてなくなったら、コアが reason: "anchorBroken" で解除するか（設置タイプ point） */
export function detachesOnAnchorBroken(
  def: Pick<HookshotDefinition, "placementType">,
): boolean {
  return def.placementType === "point";
}

/**
 * 発射タイプ・設置タイプと、それぞれに必要な項目がそろっているかを確かめます。組み合わせが合わなければ例外を投げる。
 * 組み合わせはふつう型で確かめる（BaseHookshotDefinition に発射タイプ・設置タイプを渡す）。これは、型の変換
 * （as unknown as など）で型の検査を通り抜けた定義を、テスト（tests/hookshot/shot-placement-types.test.ts）で見つけるためのもの。
 * ゲームの中では呼ばない（見落としがあってもアドオン全体が起動しなくならないように）。
 */
export function validateShotAndPlacement(def: HookshotDefinition): void {
  const fail = (message: string): never => {
    throw new Error(`[Hookshot] hookshot "${def.id}": ${message}`);
  };
  switch (def.shotType) {
    case "instant":
      if (def.customShot) fail('shotType "instant" cannot have customShot.');
      break;
    case "stance":
      if (!def.airProbing) fail('shotType "stance" needs airProbing.');
      if (def.customShot) fail('shotType "stance" cannot have customShot.');
      break;
    case "ballistic":
      if (!def.ballistic) fail('shotType "ballistic" needs ballistic.');
      if (!def.onBallisticLand) fail('shotType "ballistic" needs onBallisticLand.');
      break;
    case "custom":
      if (!def.customShot) fail('shotType "custom" needs customShot.');
      break;
    default:
      fail(`unknown shotType "${String(def.shotType)}".`);
  }
  if (def.shotType === "ballistic") {
    if (def.maxDistance !== undefined) fail('shotType "ballistic" has no maxDistance.');
  } else if (!(typeof def.maxDistance === "number" && def.maxDistance > 0)) {
    fail(`shotType "${def.shotType}" needs maxDistance.`);
  }
  if (def.shotType !== "stance" && def.airProbing) {
    fail("airProbing is only for shotType \"stance\".");
  }
  if (def.shotType !== "ballistic" && (def.ballistic || def.onBallisticLand)) {
    fail('ballistic / onBallisticLand are only for shotType "ballistic".');
  }
  if (
    (def.shotType === "stance" || def.shotType === "ballistic") &&
    def.holdRaycast
  ) {
    fail(`holdRaycast is not for shotType "${def.shotType}".`);
  }
  if (!["point", "block", "custom"].includes(def.placementType)) {
    fail(`unknown placementType "${String(def.placementType)}".`);
  }
  if (def.placementType !== "custom" && def.anchorMode !== undefined) {
    fail('anchorMode is only for placementType "custom".');
  }
}
