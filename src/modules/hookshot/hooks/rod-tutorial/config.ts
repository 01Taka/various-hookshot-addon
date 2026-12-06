import { createRodHookshotConfig } from "../rod/config";
import {
  ROD_TUTORIAL_HOOKSHOT_ID,
  RodTutorialHookshotDefinition,
} from "./type";

export const ROD_TUTORIAL_ITEM_ID =
  "various_hookshot_addon:rod_hookshot_tutorial";

export const rodTutorialHookshotConfig: RodTutorialHookshotDefinition =
  createRodHookshotConfig(ROD_TUTORIAL_HOOKSHOT_ID, ROD_TUTORIAL_ITEM_ID);
