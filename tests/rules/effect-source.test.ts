// 効果を「誰が付けたか」（PlayerMedium の effectSource）を読むのは resolve.ts だけ、というルール。
// 理由：note/docs/physics/bedrock-player-physics-lessons.md の 2-6（自分が付けた浮遊を「効果なし」と取り違えて、壁のホバーが沈んだ）。
// チェックの中身は src/dev/check-effect-source.mjs（pnpm all でもコマンドとして使う）。
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { expect, it } from "vitest";
import { findEffectSourceReads } from "../../src/dev/check-effect-source.mjs";

it("resolve.ts 以外で、効果を誰が付けたかを読んでいない", () => {
  expect(
    findEffectSourceReads(),
    "効果を誰が付けたか（effectSource など）を物理のコードで読んでいる。物理は medium.levitation・slowFalling（付けた主を問わない）だけを見て、" +
      "無視したいときは out.gravity / out.drag の systemEffects で resolve.ts に任せる",
  ).toEqual([]);
});

it("検査は、許された場所の外の読み取りを見つける（コメントは数えない）", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "effect-source-"));
  try {
    fs.mkdirSync(path.join(root, "modules"), { recursive: true });
    fs.writeFileSync(
      path.join(root, "modules", "bad.ts"),
      [
        "// effectSource はコメントなので数えない",
        "const external = medium.effectSource?.levitation !== \"system\";",
        "const old = medium.systemLevitation ?? 0;",
      ].join("\n"),
    );
    expect(findEffectSourceReads(root)).toEqual(["modules/bad.ts:2", "modules/bad.ts:3"]);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
