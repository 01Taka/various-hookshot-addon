import { RodHookshotDefinition, RodHookshotState } from "../rod/type";

export const ROD_TUTORIAL_HOOKSHOT_ID = "rod_tutorial";

export type RodTutorialHookshotState =
  RodHookshotState<typeof ROD_TUTORIAL_HOOKSHOT_ID>;

export type RodTutorialHookshotDefinition =
  RodHookshotDefinition<typeof ROD_TUTORIAL_HOOKSHOT_ID>;
