// フックショットの発射タイプ（shotType）・設置タイプ（placementType）と、それぞれに必要な定義の項目がそろっているか。
// 仕様：src/modules/hookshot/README.md「発射・設置・解除」
import { describe, expect, expectTypeOf, it } from "vitest";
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
import type {
  AirProbingConfig,
  BallisticShotConfig,
  BaseHookshotDefinition,
  HookshotAnchorMode,
  HookshotBallisticLand,
  HookshotCustomShot,
  HookshotDefinition,
} from "../../src/modules/hookshot/types";

/** 発射タイプ・設置タイプを決めた定義の型（項目の型だけを確かめるので、id と状態は何でもよい） */
type Def<
  S extends HookshotDefinition["shotType"],
  P extends HookshotDefinition["placementType"],
> = BaseHookshotDefinition<string, never, S, P>;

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
      ["即着弾なのに maxDistance がない", { maxDistance: undefined }],
    ];
    for (const [label, patch] of broken) {
      expect(() => validateShotAndPlacement({ ...base, ...patch } as HookshotDefinition), label).toThrow();
    }
  });
});

// 型の検査（pnpm typecheck で確かめる。合わないと型エラーになる）
describe("発射タイプ・設置タイプの型", () => {
  it("タイプごとに必要な項目が必須になり、合わない項目は書けない（undefined だけ）", () => {
    // 構え: airProbing が必須、customShot は書けない
    expectTypeOf<Def<"stance", "point">["airProbing"]>().toEqualTypeOf<AirProbingConfig>();
    expectTypeOf<Def<"stance", "point">["customShot"]>().toEqualTypeOf<undefined>();
    // 山なり: ballistic・onBallisticLand が必須、customShot は任意、airProbing・holdRaycast は書けない
    expectTypeOf<Def<"ballistic", "block">["ballistic"]>().toEqualTypeOf<BallisticShotConfig>();
    expectTypeOf<Def<"ballistic", "block">["onBallisticLand"]>().toEqualTypeOf<HookshotBallisticLand>();
    expectTypeOf<Def<"ballistic", "block">["customShot"]>().toEqualTypeOf<HookshotCustomShot | undefined>();
    expectTypeOf<Def<"ballistic", "block">["airProbing"]>().toEqualTypeOf<undefined>();
    expectTypeOf<Def<"ballistic", "block">["holdRaycast"]>().toEqualTypeOf<undefined>();
    // カスタム発射: customShot が必須
    expectTypeOf<Def<"custom", "custom">["customShot"]>().toEqualTypeOf<HookshotCustomShot>();
    // 即着弾: customShot・ballistic は書けない
    expectTypeOf<Def<"instant", "point">["customShot"]>().toEqualTypeOf<undefined>();
    expectTypeOf<Def<"instant", "point">["ballistic"]>().toEqualTypeOf<undefined>();
    // 設置: anchorMode は custom だけ書ける
    expectTypeOf<Def<"instant", "point">["anchorMode"]>().toEqualTypeOf<undefined>();
    expectTypeOf<Def<"ballistic", "block">["anchorMode"]>().toEqualTypeOf<undefined>();
    expectTypeOf<Def<"ballistic", "custom">["anchorMode"]>().toEqualTypeOf<HookshotAnchorMode | undefined>();
    // 射程: 山なり以外は必須、山なりは書けない（飛んでいられる時間で決まる）
    expectTypeOf<Def<"instant", "point">["maxDistance"]>().toEqualTypeOf<number>();
    expectTypeOf<Def<"stance", "point">["maxDistance"]>().toEqualTypeOf<number>();
    expectTypeOf<Def<"custom", "custom">["maxDistance"]>().toEqualTypeOf<number>();
    expectTypeOf<Def<"ballistic", "block">["maxDistance"]>().toEqualTypeOf<undefined>();
    // タイプの値そのものも、渡したタイプと一致しなければならない
    expectTypeOf<Def<"stance", "point">["shotType"]>().toEqualTypeOf<"stance">();
    expectTypeOf<Def<"stance", "point">["placementType"]>().toEqualTypeOf<"point">();
  });
});
