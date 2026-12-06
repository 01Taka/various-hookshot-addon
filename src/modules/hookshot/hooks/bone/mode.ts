export type BoneLockRotateMode = "direct" | "roundtrip";

export const BONE_LOCK_ROTATE_MODES: readonly BoneLockRotateMode[] = [
  "direct",
  "roundtrip",
];

export type BoneLevitationMode = "off" | "1tick" | "6tick" | "auto";

export const BONE_LEVITATION_MODES: readonly BoneLevitationMode[] = [
  "off",
  "1tick",
  "6tick",
  "auto",
];

/**
 * 完全固定 (k=3) 中の関節回転モード。
 * - "direct": Jump で J2→J1→A を循環回転、Shift で即 k=2 へ解除
 * - "roundtrip": Jump で J2→J1→A、Shift で逆順 A→J1→J2 に追加回転してから k=2 へ解除
 */
export const boneHookshotSettings: {
  lockRotateMode: BoneLockRotateMode;
  levitationMode: BoneLevitationMode;
} = {
  lockRotateMode: "roundtrip",
  levitationMode: "1tick",
};
