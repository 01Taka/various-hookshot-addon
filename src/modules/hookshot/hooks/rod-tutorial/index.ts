import { createRodHookshotDefinition } from "../rod";
import { rodTutorialHookshotConfig } from "./config";

export * from "./type";
export * from "./config";

/**
 * 説明付きロッドフック（various_hookshot_addon:rod_hookshot_tutorial）の定義
 * 挙動は rod と共通で、アイテム側のみエンチャント不可・説明付き。
 */
export const rodTutorialHookshotDefinition = createRodHookshotDefinition(
  rodTutorialHookshotConfig,
);
