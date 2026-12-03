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

export interface RodHookshotDefinition
  extends BaseHookshotDefinition<typeof ROD_HOOKSHOT_ID, RodHookshotState>,
    ReelCapable,
    AirProbingCapable,
    RetractCapable {
  cooldownCategory: string;
  /** 高速着弾で折れる設定 */
  snap: PoleSnapConfig;
}
