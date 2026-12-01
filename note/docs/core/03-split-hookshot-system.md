# 03. `hookshot-system.ts` の分割

> **状態**: 実装済み（ゲーム内確認待ち）
> **依存**: 01（推奨。不要なオプションを消してから分ける方が差分が小さい）
> **挙動の変化**: なし
> **規模**: 中

## 目的

`hookshot-system.ts`（約1,500行）を、機能ごとのファイルに分ける。共通のまま残すが、読みやすくし、後のフェーズ（05 余韻エフェクト、07 格納アニメーション、08 撃ち方）で手を入れる範囲を小さくする。

## 現状

`HookshotSystem` クラスに、次の機能がすべて入っている。

| 機能 | 主なメソッド | 使っているフック |
| --- | --- | --- |
| 定義の登録・取得 | `register`・`getDefinitionByItem`・`getDefinitionById`・`isHookshotItem` | 全部 |
| 発射・着弾 | `shot`・`createBaseState`・`attachFromHit`・`applyHitAnchor`・`calculateAnchorPosition` | `customShot` を使わない5つ |
| レイキャスト猶予 | `getPendingRaycast`・`clearPendingRaycast`・`processPendingRaycast` | rigid・elastic |
| 構え（`airProbing`） | `enterProbingState`・`updateProbingState`・`applyAutoExtend` | bamboo・rod・spring |
| 巻き取り（約400行） | `handleReelInput`・`isReelBlockedByLengthDiff`・`resetStepReelState`・`handleDirectionalReel`・`reel`・`reelByStep`・`applyLengthDelta` | bamboo・elastic・rigid・rod・spring |
| 格納アニメーション | `resolveRetractConfig`・`startRetract`・`updateRetractingState`・`advanceTimedLength` | bamboo・bone・rod・spring |
| 解除 | `unhook`・`releaseOnDeath`・`isManualRelease`・`isAnchorSupported` | 全部 |
| 耐久値 | `consumeHookshotDurability`・`hasSwitchedItem` | 全部 |
| 入力・毎Tickループ | `toggleHook`・`handleUse`・`init` | 全部 |
| 横断的な登録 | `registerUseBlocker`・`registerDeathCleanup` | cyclone・bamboo・elastic |

## 作業内容

1. `src/modules/hookshot/system/` を作り、機能ごとにファイルを分ける。

   | ファイル | 移す機能 |
   | --- | --- |
   | `system/anchor.ts` | `calculateAnchorPosition`・`isAnchorSupported` |
   | `system/raycast-grace.ts` | レイキャスト猶予 |
   | `system/air-probing.ts` | 構え |
   | `system/reel.ts` | 巻き取り |
   | `system/retract.ts` | 格納アニメーション・`advanceTimedLength` |
   | `system/durability.ts` | 耐久値の消費・持ち替え判定 |

2. `HookshotSystem` は、登録・入力・解除・毎Tickループと、分けたファイルの呼び出しをまとめる調整役として残す。
3. 分けたファイルは、`HookshotSystem` の private メソッドではなく関数として書く。状態の保存や効果音など `HookshotSystem` の機能が必要なものは、引数（`HookshotContext` か専用の小さなインターフェース）で受け取る。
4. **公開 API は変えない。** `HookshotSystem.calculateAnchorPosition` など、フックショットや HUD から呼ばれているメソッドは、分けたファイルへ委譲する形で残す。

## 完了目標

- [x] 上の表の6ファイルがあり、それぞれの機能が `hookshot-system.ts` から移っている。
- [x] `hookshot-system.ts` が、登録・入力・解除・毎Tickループの調整役だけになっている（目安: 600行以下）。
- [x] `HookshotSystem` の public メソッドの名前と引数が変わっていない（フックショット側・HUD 側の変更が不要）。
- [x] 型チェックが通る。
- [x] `src/modules/hookshot/README.md` のディレクトリ構成とコアファイルの表を更新している。
- [ ] ゲーム内確認: 全11種類のフックショットで、発射・着弾・巻き取り・構え・格納・解除が変わっていない。

## 対象外

* 処理の中身の変更。このフェーズはファイルの移動と、移動に必要な最小限の引数の変更だけにする。
* 格納アニメーションを余韻エフェクトに移すこと（07）。

## 実装メモ

* 表の6ファイルに加えて、次の2つを追加した。
  * `system/active-state.ts`: 各ファイルが共通で使う状態の保存・取得（`ACTIVE_HOOK_KEY`）、`isStateAnchored` などの判定、`playSoundSafe`。
  * `system/shot.ts`: 標準の発射・着弾（`shot`・`createBaseState`・`attachFromHit`・`applyHitAnchor`）。08 で狙い先の判定を足す場所。
* 循環参照を避けるため、構え（`updateProbingState`）とレイキャスト猶予（`processPendingRaycast`）は、着弾処理をコールバックで受け取る。
* `hookshot-system.ts` は 468 行。
