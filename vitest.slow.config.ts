import { defineConfig } from "vitest/config";
import base from "./vitest.config.ts";

// pnpm test:slow：時間のかかるテスト（シミュレーションのスモークテストなど）。
// まとまった変更の後やコミットの前に回す。
// mergeConfig は include を足し合わせてしまうので使わず、test の設定だけを置き換える。
export default defineConfig({
  ...base,
  test: {
    include: ["tests/**/*.slow.test.ts"],
    testTimeout: 120_000,
    passWithNoTests: true,
  },
});
