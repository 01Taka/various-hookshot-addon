// フックショットの発射タイプ（shotType）・設置タイプ（placementType）と、それぞれに必要な定義の項目がそろっているか。
// 仕様：src/modules/hookshot/README.md「発射・設置・解除」
import { describe, expect, it } from "vitest";
import { antiGravityHookshotDefinition } from "../../src/modules/hookshot/hooks/anti-gravity";
import { bambooHookshotDefinition } from "../../src/modules/hookshot/hooks/bamboo";
import { boneHookshotDefinition } from "../../src/modules/hookshot/hooks/bone";
import { cycloneHookshotDefinition } from "../../src/modules/hookshot/hooks/cyclone";
import { elasticHookshotDefinition } from "../../src/modules/hookshot/hooks/elastic";
import { magnetHookshotDefinition } from "../../src/modules/hookshot/hooks/magnet";
import { redstoneHookshotDefinition } from "../../src/modules/hookshot/hooks/redstone";
import { rigidHookshotDefinition } from "../../src/modules/hookshot/hooks/rigid";
import { rodHookshotDefinition } from "../../src/modules/hookshot/hooks/rod";
import { rodTutorialHookshotDefinition } from "../../src/modules/hookshot/hooks/rod-tutorial";
import { springHookshotDefinition } from "../../src/modules/hookshot/hooks/spring";
import { ziplineHookshotDefinition } from "../../src/modules/hookshot/hooks/zipline";
import {
  detachesOnAnchorBroken,
  resolveAnchorMode,
  validateShotAndPlacement,
} from "../../src/modules/hookshot/system/hook-types";
import type { HookshotDefinition } from "../../src/modules/hookshot/types";

const definitions = [
  antiGravityHookshotDefinition,
  bambooHookshotDefinition,
  boneHookshotDefinition,
  cycloneHookshotDefinition,
  elasticHookshotDefinition,
  magnetHookshotDefinition,
  redstoneHookshotDefinition,
  rigidHookshotDefinition,
  rodHookshotDefinition,
  rodTutorialHookshotDefinition,
  springHookshotDefinition,
  ziplineHookshotDefinition,
] as unknown as HookshotDefinition[];

describe("発射タイプ・設置タイプ", () => {
  it("すべてのフックショットで、タイプに必要な項目がそろい、不要な項目がない", () => {
    for (const def of definitions) {
      expect(
        () => validateShotAndPlacement(def),
        `${def.id}: shotType "${def.shotType}" / placementType "${def.placementType}" と定義の項目が合わない（起動時の登録で例外になる）`,
      ).not.toThrow();
    }
  });

  it("設置タイプ point は表面に刺してアンカー消失で解除、block は中心に刺す", () => {
    for (const def of definitions) {
      if (def.placementType === "point") {
        expect(resolveAnchorMode(def), `${def.id}: point は表面に刺す`).toBe("surface");
        expect(detachesOnAnchorBroken(def), `${def.id}: point はアンカー消失でコアが解除する`).toBe(true);
      } else {
        expect(detachesOnAnchorBroken(def), `${def.id}: point 以外はコアがアンカー消失で解除しない`).toBe(false);
      }
      if (def.placementType === "block") {
        expect(resolveAnchorMode(def), `${def.id}: block はブロックの中心に刺す`).toBe("blockCenter");
      }
    }
  });

  it("組み合わせが合わない定義は例外になる", () => {
    const base = rigidHookshotDefinition as unknown as HookshotDefinition;
    const broken: Array<[string, Partial<HookshotDefinition>]> = [
      ["stance なのに airProbing がない", { shotType: "stance" }],
      ["ballistic なのに ballistic がない", { shotType: "ballistic" }],
      ["custom なのに customShot がない", { shotType: "custom" }],
      ["point なのに anchorMode を指定", { anchorMode: "blockCenter" }],
    ];
    for (const [label, patch] of broken) {
      expect(() => validateShotAndPlacement({ ...base, ...patch } as HookshotDefinition), label).toThrow();
    }
  });
});
