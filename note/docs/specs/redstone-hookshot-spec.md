# レッドストーン跳弾フックショット（redstone）最新仕様書

> 実装コード（`src/modules/hookshot/hooks/redstone/`）に基づく最新の仕様書です。設計メモやコメントよりも実際の実装を優先して記載しています。
> ※ `runtime-tick.ts` 内のコメントに「18 tick 硬直」の記述がありますが、実際の `config.ts` の実装値は `cancelPenaltyTicks: 10` です。

## 1. 基本仕様・定義

| 項目 | 実装値 | 参照 |
| --- | --- | --- |
| Hookshot ID | `"redstone"` | `type.ts` (`REDSTONE_HOOKSHOT_ID`) |
| アイテム ID | `"various_hookshot_addon:redstone_hookshot"` | `config.ts` (`REDSTONE_ITEM_ID`) |
| 最大総延長 (`maxDistance`) | `240` ブロック（`80`m × 最大 `3` セグメント） | `config.ts` |
| 1 セグメント最大射程 | `80` ブロック | `config.ts` (`maxSegmentDistance`) |
| 最大反射回数 (`maxBounces`) | `2` 回 | `config.ts` |
| 物理インパルス | なし（常に `{ x: 0, y: 0, z: 0 }`） | `index.ts` |
| クールダウンカテゴリ | `"redstone_hookshot"` | `config.ts` (`cooldownCategory`) |
| クールダウン中 SE | `"random.break"` | `config.ts` (`cooldownBlockedSoundId`) |
| アンカー破壊時自動解除 | `false`（未設定） | `config.ts` |
| 耐久消費 | `consumeDurabilityOnDetach: false`（**TP 実行時のみ** `1` 消費） | `config.ts`, `runtime-tick.ts` |

## 2. 発射・跳弾飛行（`flying` フェーズ）

* **発射（`shotRedstone`）**:
  * 発射時点の足元座標 `originFoot`・目線高さ `eyeHeight`・頭座標 `head` を記録し、第 1 セグメントをレイキャスト（`maxSegmentDistance: 80`、液体・通過可能ブロック除外）する。
  * ブロックの AABB 表面交点と法線を算出し、反射時は法線方向へ `0.025` ブロック（`REDSTONE_RAY_EPSILON`）押し出した点から反射ベクトルを計算する。
  * 通常の `getBlockFromViewDirection` で届かない場合も、0.5m 刻みの補間スキャン（`scanAlongMissedRay`）でチャンク境界や遠距離ブロックを検出する。
* **飛行アニメーション（`advanceFlyingBullet`）**:
  * `bulletSpeed: 8.0` blocks/tick で導線先端を伸ばす。
  * 反射点に到達すると SE `"hit.amethyst_block"` を鳴らし、次セグメントをレイキャストして折れ線 `waypoints` に追加する（最大 `2` 回反射）。
  * 終端（最大反射後の着弾、または空振り）に達すると SE `"place.amethyst_block"`（ピッチ `0.85`、着弾時のみ）と `"random.click"` を鳴らし、`confirmed` フェーズへ移行する。

## 3. 確定・通電・テレポート（`confirmed` フェーズ）

* **通電開始（`Sneak`）**:
  * `confirmed` フェーズで `Sneak` を押す（発射時から押しっぱなしの場合は一度離してから）と、`conductionMode: "forward"`（通電中）に入る。
* **通電速度**:
  * `Sneak` のみ: `conductionSpeed: 1.5` blocks/tick（SE `"note.hat"` / `2` tick 間隔、ピッチ `1.2`）
  * `Jump` 併用（加速）: `conductionBoostSpeed: 8.0` blocks/tick（ピッチ `1.6`）
* **テザーと導線の 2 段階通電**:
  1. まずプレイヤーの現在の頭位置から発射起点 `waypoints[0]` までの**テザー**を通電する。テザー終端に到達すると SE `"hit.amethyst_block"`（ピッチ `1.4`）を鳴らし、余剰距離を導線側へ引き継いで本導線の通電へ移行する。
  2. 本導線上では反射点を通過するたびに SE `"hit.amethyst_block"`（ピッチ `1.25`）を鳴らす。
* **テレポート実行（`executeTeleport`）**:
  * 通電中に `Sneak` と `Jump` を両方離したとき、または本導線の終端（`totalLength`）に到達したときに、現在の通電先端位置へテレポートする。
  * `resolveDynamicTeleportFootPosition`: 目標点から `eyeHeight` 分下げた位置を基準に、体の 3 点（足元 `+0.05`、胴 `+0.9`、頭 `+1.75`）が通過可能になる安全な足元高さを上下 `1.8`m 範囲で探索してテレポートする。
  * テレポート後、接線方向へ初速 `tpInitialSpeed: 0.75` blocks/tick のインパルスを与え、耐久値を `1` 消費し、`"mob.endermen.portal"` を鳴らして解除する。

## 4. 解除条件・中断ペナルティ

* **テザー距離制限**: 発射起点 `originFoot` から `tetherMaxDistance: 30.0` ブロックを超えると自動解除する。
* **飛行中の上下移動制限**: `flying` フェーズかつ反射未到達（`!hasBounce`）の間に、`originFoot.y` から上下 `originVerticalLimit: 5.0` ブロック以上離れると自動解除する。
* **飛行中中断ペナルティ（`onRedstoneBeforeDetach`）**:
  * `flying` フェーズのまま解除（手動解除・距離超過など）された場合、クールダウン `10` tick（`cancelPenaltyTicks: 10`）を付与し、`"random.break"` を再生する。

## 5. 描画・サウンド・HUD

* **ワイヤー描画（`runtime-render.ts`）**:
  * 飛行中: `REDSTONE_FLYING_WIRE_STYLE`（`"various_hookshot_addon:wire_redstone_flying"`, `stepDistance: 0.7`）
  * 確定後: `REDSTONE_CONFIRMED_WIRE_STYLE`（`"various_hookshot_addon:wire_redstone"`, `stepDistance: 0.55`）でテザー＋全導線を描画
  * 通電中: 通過済み区間を `REDSTONE_CHARGED_WIRE_STYLE`（`"various_hookshot_addon:wire_redstone_charged"`, `stepDistance: 0.4`）で上書き強調表示
* **デバッグコマンド（`debug.ts`）**: `/various_hookshot_addon:rsdebug` が定義されている。
* **HUD（`formatRedstoneHudText`）**:
  * 飛行中: `[跳弾飛行] {displayLength}/{totalLength}m | 反射 {bouncesUsed}/{maxBounces}`
  * 確定待機: `[導線確定] {totalLength}m (テザー {tetherLen}/30m | Shift:通電 / +Jump:加速)`
  * テザー通電中: `[テザー通電{⚡}] {tetherConduction}/{tetherLen}m`
  * 導線通電中: `[通電中{⚡}] {conductionDistance}/{totalLength}m`

## 6. 実装ファイル一覧

* [type.ts](file:///C:/Users/user/.gemini/antigravity/worktrees/various-hookshot-addon/hookshot_design_docs_migration/src/modules/hookshot/hooks/redstone/type.ts)
* [config.ts](file:///C:/Users/user/.gemini/antigravity/worktrees/various-hookshot-addon/hookshot_design_docs_migration/src/modules/hookshot/hooks/redstone/config.ts)
* [math.ts](file:///C:/Users/user/.gemini/antigravity/worktrees/various-hookshot-addon/hookshot_design_docs_migration/src/modules/hookshot/hooks/redstone/math.ts)
* [runtime-shot.ts](file:///C:/Users/user/.gemini/antigravity/worktrees/various-hookshot-addon/hookshot_design_docs_migration/src/modules/hookshot/hooks/redstone/runtime-shot.ts)
* [runtime-tick.ts](file:///C:/Users/user/.gemini/antigravity/worktrees/various-hookshot-addon/hookshot_design_docs_migration/src/modules/hookshot/hooks/redstone/runtime-tick.ts)
* [runtime-render.ts](file:///C:/Users/user/.gemini/antigravity/worktrees/various-hookshot-addon/hookshot_design_docs_migration/src/modules/hookshot/hooks/redstone/runtime-render.ts)
* [debug.ts](file:///C:/Users/user/.gemini/antigravity/worktrees/various-hookshot-addon/hookshot_design_docs_migration/src/modules/hookshot/hooks/redstone/debug.ts)
* [index.ts](file:///C:/Users/user/.gemini/antigravity/worktrees/various-hookshot-addon/hookshot_design_docs_migration/src/modules/hookshot/hooks/redstone/index.ts)
