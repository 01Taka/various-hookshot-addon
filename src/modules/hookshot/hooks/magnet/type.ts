import { Player, Vector3 } from "@minecraft/server";
import type { MotionSituation } from "../../../../core";
import { BaseHookshotDefinition, BaseHookshotState } from "../../types";

export const MAGNET_HOOKSHOT_ID = "magnet";

export type MagnetForceMode = "none" | "attract" | "repel";
export interface MagnetPhysicsConfig {
  fullEffectDistance: number;
  zeroEffectDistance: number;
  /**
   * 効果を起動したとみなす効果の割合のしきい値。
   * 吸引・反発の入力中に効果の割合がこれを超えたら（実際に効果を受けたら）起動し、以後その入力を離すと即時解除する
   */
  activationEffectRatio: number;
  attractInitialSpeed: number;
  attractAccel: number;
  attractMaxSpeed: number;
  /**
   * 状況（snapshot.situation。空中・水中・溶岩中・地面・滑空など）ごとの、吸引の速さの倍率。初速・加速・最高速度に掛ける。
   * 決め方は自由（状況ごとに書く、「空中以外は全部」など）。0 以上の有限の値を返す（外れた値は 1 とみなす）
   */
  attractSpeedScale: (situation: MotionSituation) => number;
  attractGravityCancelStart: number;
  attractGravityCancelRampTicks: number;
  repelBurstSpeed: number;
  repelSustainAccel: number;
  repelRefDistance: number;
  repelBurstCooldownTicks: number;
  repelSustainDelayTicks: number;
  repelSlowFallMinPostVelY: number;
}

export interface MagnetContactAxis {
  dir: Vector3;
  surfaceDist: number;
}

export interface MagnetHookshotState
  extends BaseHookshotState<typeof MAGNET_HOOKSHOT_ID> {
  blockPos: Vector3;
  activeMode: MagnetForceMode;
  isModeEntryTick?: boolean;
  /**
   * 効果範囲の外か（効果の割合が activationEffectRatio 以下）。範囲外では入力しても色を変えない（runtime-render）
   */
  isOutOfRange?: boolean;
  /**
   * Shift の先行入力（飛翔中にフックショットが1つも接続されていない間に Shift を押した）の残り tick。
   * この間は Shift を離していても反発を入れたことにする（初回インパルスを与え、その後に離していれば即時解除）
   */
  preInputRepelTicks?: number;
  /** 起動した効果（吸引・反発）。起動後にこの入力を離す・もう片方に変えると即時解除する。未起動なら undefined */
  activatedMode?: Exclude<MagnetForceMode, "none">;
  isStuck?: boolean;
  /** center の吸着の、今までの固定位置（面に触れる位置。離れたら吸着をやめる判定に使う） */
  stuckLocation?: Vector3;
  stuckContactDir?: Vector3;
  lastActiveSoundTick?: number;
  lastRepelBurstTick?: number;
  attractHoldTicks?: number;
  repelHoldTicks?: number;
}

export interface MagnetHookshotDefinition
  extends BaseHookshotDefinition<
    typeof MAGNET_HOOKSHOT_ID,
    MagnetHookshotState,
    "ballistic",
    "block"
  > {
  hitSoundId: string;
  missSoundId: string;
  /** 今のマグネットを解除したらアイテムが壊れるので、次のマグネットを撃てなかったときの効果音 */
  breakBlockedSoundId: string;
  /** 効果範囲の外で Shift・Jump を押したときの効果音（押した瞬間に1回） */
  outOfRangeSound: { soundId: string; pitch: number };
  /** Shift の先行入力で、着弾後に反発を入れたことにする tick 数（1 なら初回インパルスの直後に解除） */
  preInputRepelTicks: number;
  detachSoundId: string;
  activeSound: {
    soundId: string;
    intervalTicks: number;
  };
  physics: MagnetPhysicsConfig;
}

export type MagnetSoundPlayer = (
  player: Player,
  soundId: string,
  pitch?: number,
) => void;
