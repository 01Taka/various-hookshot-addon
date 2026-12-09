import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

// pnpm test：数秒で終わるテストだけ（AI が編集のたびに回す）。
// 遅いテスト（*.slow.test.ts）は vitest.slow.config.ts（pnpm test:slow）で回す。
// @minecraft/server はゲームの外にないので、motiontest-sim のモックに差し替える。
export default defineConfig({
  resolve: {
    alias: {
      "@minecraft/server": fileURLToPath(new URL("./src/dev/motiontest-sim/mock-server.cjs", import.meta.url)),
    },
  },
  test: {
    include: ["tests/**/*.test.ts"],
    exclude: ["tests/**/*.slow.test.ts"],
  },
});
