export type BoneLockRotateMode = "direct" | "roundtrip";

export const BONE_LOCK_ROTATE_MODES: readonly BoneLockRotateMode[] = [
  "direct",
  "roundtrip",
];

/**
 * 完全固定 (k=3) 中の関節回転モード。
 * - "direct": Jump で J1→J2→A を循環回転、Shift で即 k=2 へ解除
 * - "roundtrip": Jump で J1→J2→A、Shift で逆順 A→J2→J1 に追加回転してから k=2 へ解除
 */
export const boneHookshotSettings: { lockRotateMode: BoneLockRotateMode } = {
  lockRotateMode: "roundtrip",
};
