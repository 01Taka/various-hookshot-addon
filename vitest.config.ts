import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

// pnpm test：数秒で終わるテストだけ（AI が編集のたびに回す）。
// 遅いテスト（*.slow.test.ts）は vitest.slow.config.ts（pnpm test:slow）で回す。
// @minecraft/server はゲームの外にないので、motiontest-sim のモックに差し替える。
export default defineConfig({
  // @minecraft/math の「ソースマップの元ファイルがない」警告で出力が埋もれないようにする（テストの失敗は出る）
  logLevel: "error",
  resolve: {
    alias: {
      "@minecraft/server": fileURLToPath(new URL("./src/dev/motiontest-sim/mock-server.cjs", import.meta.url)),
    },
  },
  test: {
    include: ["tests/**/*.test.ts"],
    exclude: ["tests/**/*.slow.test.ts"],
    // @minecraft/math は中で @minecraft/server を読み込む。node_modules のまま読むと上の差し替えが効かないので、取り込んで変換する
    server: { deps: { inline: ["@minecraft/math"] } },
  },
});
