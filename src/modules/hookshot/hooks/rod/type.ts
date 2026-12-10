import {
  AirProbingCapable,
  AirProbingState,
  BaseHookshotDefinition,
  BaseHookshotState,
  HookshotId,
  ReelCapable,
  RetractCapable,
  StepReelState,
} from "../../types";
import { PoleSnapConfig, PoleSnapState } from "../../system/pole-snap";

export const ROD_HOOKSHOT_ID = "rod";

export interface RodHookshotState<
  TId extends HookshotId = typeof ROD_HOOKSHOT_ID,
> extends BaseHookshotState<TId>,
    AirProbingState,
    StepReelState,
    PoleSnapState {}

export interface RodPhysicsConfig {
  /** 外側にはみ出した際に球面へ引き戻す拘束の強さ (sphereInside) */
  insideStrength: number;
  /** 内側に入り込んだ際に球面へ押し戻す拘束の強さ (sphereOutside) */
  outsideStrength: number;
  /** 静止摩擦のしきい値 (blocks/tick)。重力込みの接線速度がこれ以下なら回転を止める */
  staticFriction: number;
  /** 動摩擦 (blocks/tick)。回転中に毎tick差し引く一定の接線減速量 */
  kineticFriction: number;
}

export interface RodHookshotDefinition<
  TId extends HookshotId = typeof ROD_HOOKSHOT_ID,
> extends BaseHookshotDefinition<
      TId,
      RodHookshotState<TId>,
      "stance",
      "point"
    >,
    ReelCapable,
    AirProbingCapable,
    RetractCapable {
  cooldownCategory: string;
  /** 高速着弾で折れる設定 */
  snap: PoleSnapConfig;
  physics: RodPhysicsConfig;
}
