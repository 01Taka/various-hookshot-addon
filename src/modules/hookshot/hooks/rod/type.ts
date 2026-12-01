import {
  AirProbingCapable,
  AirProbingState,
  BaseHookshotDefinition,
  BaseHookshotState,
  ReelCapable,
  RetractCapable,
  StepReelState,
} from "../../types";

export const ROD_HOOKSHOT_ID = "rod";

export interface RodHookshotState
  extends BaseHookshotState<typeof ROD_HOOKSHOT_ID>,
    AirProbingState,
    StepReelState {}

export interface RodHookshotDefinition
  extends BaseHookshotDefinition<typeof ROD_HOOKSHOT_ID, RodHookshotState>,
    ReelCapable,
    AirProbingCapable,
    RetractCapable {}
