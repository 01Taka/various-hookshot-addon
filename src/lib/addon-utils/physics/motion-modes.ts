/**
 * MotionSystem への移行期間中、各機能の計算方式（"legacy" | "system"）を切り替えるストア。
 * ワールド全体で共通、リロードで既定（"legacy"）に戻る。
 */

export type MotionMode = "legacy" | "system";

export const MOTION_FEATURES = [
  "anti-gravity",
  "magnet",
  "rod",
  "bone",
  "rigid",
  "zipline",
  "bamboo",
  "spring",
  "elastic",
  "cyclone",
  "redstone",
  "inertia-flight",
  "burst-charge",
] as const;

export type MotionFeature = (typeof MOTION_FEATURES)[number];

const modes = new Map<MotionFeature, MotionMode>();

export function getMotionMode(feature: MotionFeature): MotionMode {
  return modes.get(feature) ?? "legacy";
}

export function setMotionMode(feature: MotionFeature, mode: MotionMode): void {
  modes.set(feature, mode);
}

export function isSystemMotionMode(feature: MotionFeature): boolean {
  return getMotionMode(feature) === "system";
}

export function toggleMotionMode(feature: MotionFeature): MotionMode {
  const next: MotionMode = getMotionMode(feature) === "system" ? "legacy" : "system";
  setMotionMode(feature, next);
  return next;
}

export function listMotionModes(): { feature: MotionFeature; mode: MotionMode }[] {
  return MOTION_FEATURES.map((feature) => ({ feature, mode: getMotionMode(feature) }));
}
