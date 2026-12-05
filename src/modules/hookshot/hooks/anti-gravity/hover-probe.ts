import type { Player, Vector3 } from "@minecraft/server";
import { createProbe } from "../../../../lib/addon-utils";

/**
 * 反重力の体の重力で、毎 tick プレイヤーへ力を与えたときの値。計測コマンド（hoverstat）が受け取る。
 * 反重力の側は計測のことを知らず、聞いている計測があるときだけ値を流す（Probe を参照）。
 */
export interface AntiGravityHoverSample {
  player: Player;
  /** この tick に読んだ位置・速度（力の計算に使ったもの） */
  location: Vector3;
  velocity: Vector3;
  /** 浮く高さを保つ計算の方式（precise・legacy） */
  method: string;
  /** precise で、古い読み取りとみなして予測を使ったか */
  predicted: boolean;
  /** 体の重力の向き N（床の面へ向かう向き） */
  gravityDir: Vector3;
  /** 浮かせる高さ h（床の面からの距離の目標） */
  hoverHeight: number;
  /** 床の面までの距離 d（見つからなければ Infinity） */
  distance: number;
  /** 床の面へ向かう速度 v_N（正で近づいている） */
  normalSpeed: number;
  /** 体の重力の強さ s（1 で全部） */
  strength: number;
  onGround: boolean;
  /** 他のフックショットに接続中・接地中で、バニラとの差分だけを足したか */
  additive: boolean;
  /** 反発の tick か */
  redirect: boolean;
  /** 接近ブレーキをかけたか */
  braking: boolean;
  /** この tick に加えたインパルス */
  impulse: Vector3;
  /** 直近の古い読み取りの割合（0〜1） */
  staleRatio: number;
  /** 今のホバー制御モード */
  hoverMode: string;
  /** slow / effect モード中の上下フェーズ（通常時は null） */
  bobPhase: "up" | "down" | null;
  /** 段差解除（stepOut）が発動した tick か */
  stepOut: boolean;
}

export const antiGravityHoverProbe = createProbe<AntiGravityHoverSample>();
