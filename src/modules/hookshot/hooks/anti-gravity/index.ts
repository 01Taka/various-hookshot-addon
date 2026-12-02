import { antiGravityHookshotConfig } from "./config";
import { initAntiGravityMovementDebug } from "./movement-debug";
import { registerAntiGravityFieldEffect, shootAntiGravity } from "./runtime";

export { getAntiGravityStrength } from "./runtime";
import { AntiGravityHookshotDefinition } from "./type";

export * from "./type";
export * from "./config";
export * from "./math";

/**
 * 反重力フックショット（v6 撃った面へ引く重力場）の定義。
 * - ブロックを撃つと、ラグの後にそこへ重力場（時間で広がる円柱）が展開する。重力はブロックの方へ引く6方向
 * - 重力はプレイヤーの体に宿る（体の重力）。円柱の中では満タンに保たれ、外では保持時間の後に弱まる。
 *   体の重力は面から浮く力・接近ブレーキを持ち、ある間は落下ダメージを受けない
 * - 展開してすぐに初めて円柱に入った瞬間は、速度を重力の向きへ曲げる（反発）
 * - 展開待ち・重力場・体の重力は共通システムの余韻エフェクト antiGravity.field として持つ。
 *   接続状態は作らないので、持ち替えや他のフックショットの使用では消えない
 * - 空振りで、重力場・展開待ち・残った重力をすべて消す
 * - 耐久値はブロックに着弾したときに1消費する
 */
export const antiGravityHookshotDefinition: AntiGravityHookshotDefinition = {
  ...antiGravityHookshotConfig,
  consumeDurabilityOnDetach: false,
  customShot: (player, ctx) => shootAntiGravity(player, ctx),
  // 接続状態を作らないので呼ばれない
  calculateImpulse: () => ({ x: 0, y: 0, z: 0 }),
};

/** 反重力フックショットの余韻エフェクトを登録します（initHookshotSystem から呼ぶ） */
export function initAntiGravityHookshot(): void {
  registerAntiGravityFieldEffect();
  // 一時的なデバッグ: 自前の移動（案A）が使えるかを確かめるコマンド
  initAntiGravityMovementDebug();
}
