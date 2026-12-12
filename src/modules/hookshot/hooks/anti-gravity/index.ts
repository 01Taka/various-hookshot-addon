import { antiGravityHookshotConfig } from "./config";
import { subscribeAntiGravityUseHold } from "./device-hold";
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
 * 反重力フックショット（投げた装置が展開する重力場）の定義。
 * - 右クリックで装置を投げる。装置は直線で飛び、飛翔猶予と効果音付き猶予のカウントダウンの後、
 *   展開した点（ブロックに当たったら当たった点）を軸が通る重力場（時間で広がる円柱）を展開する。
 *   先にブロックに当たったら、飛翔猶予を飛ばして効果音付き猶予に入る。
 *   投げた右クリックを押し続けている間は、視点の向きへ飛ぶ向きを変える（展開直前は自動操作で軸の向きへ曲がる）。
 *   重力は6方向で、軌跡に進んだ向きに一番平行な軸。前に展開した向きと同じなら別の向きへ曲げる
 *   （地面に立つ・ホバーするまで、同じ向きに続けて展開できない）。前の重力場は展開するまで効いている
 * - 装置が出ている間の右クリックは取り消し、重力場が出ている間の右クリックは回収（体の重力は残る）
 * - 体の重力を持ったまま円柱の外で速さがしきい値を超えると、前の重力場と重ならない重力場の軸へ TP する（解除しない）
 * - 重力はプレイヤーの体に宿る（体の重力）。円柱の中では満タンに保たれ、外では保持時間の後に弱まる。
 *   体の重力は面から浮く力・接近ブレーキを持ち、ある間は落下ダメージを受けない
 * - 展開してすぐに初めて円柱に入った瞬間は、速度を重力の向きへ曲げる（反発）
 * - 展開待ち・重力場・体の重力は共通システムの余韻エフェクト antiGravity.field として持つ。
 *   接続状態は作らないので、持ち替えや他のフックショットの使用では消えない
 * - 体の重力で空中に浮いている間は、バニラの移動を止め、重力の向きを下とした軸で同じ移動を与える
 * - Jump・Shift は押している間だけ浮く高さを上げ下げし、離すと基準へ戻る。
 *   ホバー中に Shift で下げきってから長押しすると、装置・重力場・体の重力をすべて消す（空振りは何もしない）
 * - 重力場は、広がりきった後に円柱の外にいれば解除する。アンカーのブロックが空気になっても消えない
 * - 耐久値は重力場を展開したときに1消費する（取り消し・奈落は消費しない）
 */
export const antiGravityHookshotDefinition: AntiGravityHookshotDefinition = {
  ...antiGravityHookshotConfig,
  consumeDurabilityOnDetach: false,
  // 右クリックで投げる・取り消す・回収する（接続状態は作らない）
  customShot: (player, ctx) => shootAntiGravity(player, ctx),
  onBallisticLand: (player, target, ctx) =>
    onAntiGravityBallisticLand(player, target, ctx),
};

/** 反重力フックショットの余韻エフェクトを登録します（initHookshotSystem から呼ぶ） */
export function initAntiGravityHookshot(): void {
  registerAntiGravityFieldEffect();
  subscribeAntiGravityUseHold();
}
