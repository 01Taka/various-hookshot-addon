import type { PlayerMedium } from "../player-physics";
import { MEDIUM_SPEED_SCALE } from "../tuning.constants";
import { getMotionSituation } from "./resolve";
import type { MotionSituation } from "./types";

/**
 * 目標で引っ張るフックショットの速さの、媒質ごとの倍率（状況ごと。書いていない状況は既定の表、それもなければ 1）。
 * 設計：note/docs/hold-control/motion-system.md の「媒質ごとの目標の速さ」
 */
export type MediumSpeedScaleTable = Partial<Record<MotionSituation, number>>;

/**
 * 今の状況での、目標の速さの倍率を返します。状況は MotionSystem が抵抗・重力を選ぶのと同じ getMotionSituation で決める。
 * フックショットは、引っ張る速さの設定値（最高速度・加速など）にこれを掛ける。approach が返した速度に掛けてはいけない
 * （今の速度を引き継ぐ目標では、毎 tick 掛かって倍率どおりにならない）。位置を保つ目標（張り付き・追従）には使わない。
 * overrides で、そのフックショットだけ状況ごとの倍率を変えられる。
 */
export function mediumSpeedScale(
  snapshot: { medium: PlayerMedium; onGround: boolean },
  overrides?: MediumSpeedScaleTable,
): number {
  const situation = getMotionSituation(snapshot.medium, snapshot.onGround);
  const table: MediumSpeedScaleTable = MEDIUM_SPEED_SCALE;
  const k = overrides?.[situation] ?? table[situation] ?? 1;
  return Number.isFinite(k) ? Math.max(0, k) : 1;
}
