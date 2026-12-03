import type { Player, Vector3 } from "@minecraft/server";
import { createProbe } from "../../../../lib/addon-utils";
import type { MagnetStickMode } from "./hold-stick";

/**
 * マグネットの吸着で流す値。計測コマンド（magstick・magsettle）が受け取る。
 * マグネットの側は計測のことを知らず、聞いている計測があるときだけ値を流す（Probe を参照）。
 *
 * - start：くっついた tick（どの方式でも）。fixedLocation は今までの固定位置（面に触れる位置）
 * - stuck：吸着中の毎 tick（くっついた tick を含む。方式によらず状態の更新のときに流す）
 * - sample：center は HoldController でインパルスを計算した tick（hold にその結果）、
 *   legacy は面寄せ・押し付けの段階の tick（hold なし）
 * - jumpLock：吸着中にジャンプの入力を止めている tick。止めている間もボタンが押されていると読めたか
 * - end：吸着が終わったとき（release・away・detach）
 */
export type MagnetStickEvent =
  | {
      kind: "start";
      player: Player;
      mode: MagnetStickMode;
      anchor: Vector3;
      contactDir: Vector3;
      fixedLocation: Vector3;
      velocity: Vector3;
    }
  | { kind: "stuck"; player: Player; location: Vector3; velocity: Vector3 }
  | {
      kind: "sample";
      player: Player;
      location: Vector3;
      velocity: Vector3;
      onGround: boolean;
      hold?: { impulse: Vector3; predicted: boolean; guarded: boolean; contact: boolean };
    }
  | { kind: "jumpLock"; player: Player; buttonPressed: boolean }
  | { kind: "end"; player: Player; reason: string };

export const magnetStickProbe = createProbe<MagnetStickEvent>();

/** 位置・速度を、あとで変わらない値として写す */
export function copyVector(v: Vector3): Vector3 {
  return { x: v.x, y: v.y, z: v.z };
}
