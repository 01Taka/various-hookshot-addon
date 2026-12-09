// motiontest をゲームの外（ミニエンジン）で最後まで走らせるスモークテスト。
// 値はミニエンジンのものなので判定しない。集計・表示のコードが例外なく最後まで動き、片付けまで済むことだけを見る。
// 走らせ方：src/dev/motiontest-sim/runner.ts（esbuild で @minecraft/server をモックに差し替えて 1 ファイルにする）
// 手順：note/docs/hold-control/motion-test-workflow.md
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { beforeAll, describe, expect, it } from "vitest";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
/** runner.ts が 1 回の実行を打ち切る tick 数（これに届いたら終わらなかったということ） */
const TICK_CAP = 60000;

let bundle = "";

function runSim(arg?: string) {
  const res = spawnSync(process.execPath, arg ? [bundle, arg] : [bundle], { encoding: "utf8", timeout: 60_000 });
  return { status: res.status, stdout: res.stdout ?? "", stderr: res.stderr ?? "" };
}

beforeAll(async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "motiontest-sim-"));
  bundle = path.join(dir, "sim.cjs");
  await build({
    entryPoints: [path.join(ROOT, "src/dev/motiontest-sim/runner.ts")],
    bundle: true,
    platform: "node",
    format: "cjs",
    outfile: bundle,
    alias: { "@minecraft/server": path.join(ROOT, "src/dev/motiontest-sim/mock-server.cjs") },
    logLevel: "error",
  });
});

describe("motiontest のミニエンジン実行", () => {
  it("テストを 1 つずつ：どれも例外なく最後まで走り、全ケースが終わり、置いたブロックを片付ける", () => {
    const { status, stdout, stderr } = runSim();
    expect(status, `ミニエンジンの実行が失敗した:\n${stderr}\n${stdout.slice(-3000)}`).toBe(0);

    const headers = [...stdout.matchAll(/^===== (\S+) \((\d+) ticks, blocks left (\d+)\)$/gm)].map((m) => ({
      id: m[1],
      ticks: Number(m[2]),
      blocksLeft: Number(m[3]),
    }));
    expect(headers.length, "テストが 1 つも走っていない").toBeGreaterThan(0);
    for (const h of headers) {
      expect(h.ticks, `${h.id} が ${TICK_CAP} tick で終わらなかった`).toBeLessThan(TICK_CAP);
      expect(h.blocksLeft, `${h.id} が置いたブロックを片付けていない`).toBe(0);
    }

    // プレイヤーへのメッセージの「完了（k/N ケース）」（§ の色指定がない行）
    const done = [...stdout.matchAll(/^\[MT ([^\]]+)\] 完了（(\d+)\/(\d+) ケース）$/gm)];
    expect(done.length, `完了の行の数がテストの数と違う（完了 ${done.length}、テスト ${headers.length}）`).toBe(headers.length);
    for (const m of done) expect(Number(m[2]), `[MT ${m[1]}] の途中で止まったケースがある`).toBe(Number(m[3]));
  });

  it("all（ゲーム内の motiontest all と同じ流れ）：まとめまで走る", () => {
    const { status, stdout, stderr } = runSim("all");
    expect(status, `ミニエンジンの実行が失敗した:\n${stderr}\n${stdout.slice(-3000)}`).toBe(0);
    expect(stdout, "まとめが出ていない").toMatch(/まとめ 完了/);
    const header = stdout.match(/^===== all \((\d+) ticks, blocks left (\d+)\)$/m);
    expect(header, "all が走っていない").not.toBeNull();
    expect(Number(header![1])).toBeLessThan(TICK_CAP);
    expect(Number(header![2])).toBe(0);
  });
});
