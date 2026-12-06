import {
  AirProbingCapable,
  AirProbingState,
  BaseHookshotDefinition,
  BaseHookshotState,
  ReelCapable,
  RetractCapable,
  StepReelState,
} from "../../types";
import { PoleSnapConfig, PoleSnapState } from "../../system/pole-snap";

export const ROD_HOOKSHOT_ID = "rod";

export interface RodHookshotState
  extends BaseHookshotState<typeof ROD_HOOKSHOT_ID>,
    AirProbingState,
    StepReelState,
    PoleSnapState {}

export interface RodPhysicsConfig {
  /** 外側にはみ出した際に球面へ引き戻す拘束の強さ (sphereInside) */
  insideStrength: number;
  /** 内側に入り込んだ際に球面へ押し戻す拘束の強さ (sphereOutside) */
  outsideStrength: number;
  /** 根元（アンカーに対する接線方向）の回転抵抗 (0〜1, 1tickあたりの減衰率) */
  rotationalDamping: number;
  /** 垂直からこの角度 (deg) 以内にいる間、一時的な浮遊を付与する */
  levitationMaxAngleDeg: number;
}

export interface RodHookshotDefinition
  extends BaseHookshotDefinition<typeof ROD_HOOKSHOT_ID, RodHookshotState>,
    ReelCapable,
    AirProbingCapable,
    RetractCapable {
  cooldownCategory: string;
  /** 高速着弾で折れる設定 */
  snap: PoleSnapConfig;
  physics: RodPhysicsConfig;
}
