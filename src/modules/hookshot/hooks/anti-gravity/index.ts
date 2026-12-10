import { antiGravityHookshotConfig } from "./config";
import {
  onAntiGravityBallisticLand,
  registerAntiGravityFieldEffect,
  shootAntiGravity,
} from "./runtime";

export { getAntiGravityStrength, getAntiGravityWarpStatus } from "./runtime";
import { AntiGravityHookshotDefinition } from "./type";

export * from "./type";
export * from "./config";
export * from "./math";

/**
 * 反重力フックショット（v6 撃った面へ引く重力場）の定義。
 * - 山なりに撃ち、ブロックに着弾すると、ラグの後にそこへ重力場（時間で広がる円柱）が展開する。
 *   重力はブロックの方へ引く6方向で、撃ったときの視線で決める。前の重力場は着弾するまで効いている
 * - 重力はプレイヤーの体に宿る（体の重力）。円柱の中では満タンに保たれ、外では保持時間の後に弱まる。
 *   体の重力は面から浮く力・接近ブレーキを持ち、ある間は落下ダメージを受けない
 * - 展開してすぐに初めて円柱に入った瞬間は、速度を重力の向きへ曲げる（反発）
 * - 展開待ち・重力場・体の重力は共通システムの余韻エフェクト antiGravity.field として持つ。
 *   接続状態は作らないので、持ち替えや他のフックショットの使用では消えない
 * - 体の重力で空中に浮いている間は、バニラの移動を止め、重力の向きを下とした軸で同じ移動を与える
 * - Jump・Shift は押している間だけ浮く高さを上げ下げし、離すと基準へ戻る。
 *   ホバー中に Shift で下げきってから長押しすると、重力場・展開待ち・体の重力をすべて消す（空振りは何もしない）
 * - 重力場は、広がりきった後に円柱の外にいれば解除する
 * - 耐久値はブロックに着弾したときに1消費する（外れ・弾かれは消費しない）
 */
export const antiGravityHookshotDefinition: AntiGravityHookshotDefinition = {
  ...antiGravityHookshotConfig,
  consumeDurabilityOnDetach: false,
  // 山なりに発射し、着弾したら重力場の展開待ちを置く（接続状態は作らない）
  customShot: (player, ctx) => shootAntiGravity(player, ctx),
  onBallisticLand: (player, target, ctx) =>
    onAntiGravityBallisticLand(player, target, ctx),
};

/** 反重力フックショットの余韻エフェクトを登録します（initHookshotSystem から呼ぶ） */
export function initAntiGravityHookshot(): void {
  registerAntiGravityFieldEffect();
}
