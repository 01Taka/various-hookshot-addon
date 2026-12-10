# レッドストーン跳弾フックショット（redstone）最新仕様書

> 実装コード（`src/modules/hookshot/hooks/redstone/`）に基づく最新の仕様書です。
> 調整可能なパラメータ（射程・速度・テザー制限・ペナルティ時間・SE など）の具体値は記載せず、`config.ts` を参照する形で記述しています。最大反射回数（`2` 回）などコンセプト上の構造仕様のみ直接記載しています。
> ※ `runtime-tick.ts` 内のコメントに「18 tick 硬直」の記述がありますが、実際の `config.ts` 実装値は `cancelPenaltyTicks` に定義された値です。

## 1. 基本仕様・定義

* **位置づけ**: 壁で**最大 2 回跳弾**する導線を発射し、導線上を**通電して任意の地点へテレポート**する長距離・遮蔽物越えフックショット。
* **識別子**: Hookshot ID `"redstone"`（`REDSTONE_HOOKSHOT_ID`）、アイテム ID `"various_hookshot_addon:redstone_hookshot"`（`REDSTONE_ITEM_ID`）。
* **発射・設置タイプ**: 発射 `"custom"`（カスタム）、設置 `"custom"`（カスタム）。タイプごとの共通の振る舞いは `src/modules/hookshot/README.md` の「発射・設置・解除」を参照。
* **射程・構造**: 1 セグメントごとに射程上限（`maxSegmentDistance`）があり、最大 **2 回**反射（`maxBounces: 2`、計 3 セグメント・総延長上限 `maxDistance`）する。
* **物理インパルス**: 接続中の牽引はなし（常に `{ x: 0, y: 0, z: 0 }`）。
* **クールダウン**: `"redstone_hookshot"` カテゴリを使用（飛行中の中断ペナルティ時に付与。ブロック中 SE は `cooldownBlockedSoundId`）。
* **耐久消費**: `consumeDurabilityOnDetach: false`（**テレポート実行時のみ** `1` 消費）。

## 2. 発射・跳弾飛行（`flying` フェーズ）

* **発射（`shotRedstone`）**: 発射時点の足元座標・目線高さ・頭座標を記録し、第 1 セグメントをレイキャストする。ブロック AABB との交点・法線を算出し、反射時は法線方向へ微小距離（`REDSTONE_RAY_EPSILON`）押し出して次セグメントを計算する。未到達時は 0.5m 刻みの補間スキャン（`scanAlongMissedRay`）で遠距離やチャンク境界を補う。
* **飛行アニメーション（`advanceFlyingBullet`）**: `bulletSpeed` で導線先端を伸ばす。反射点に到達するたびに次セグメントをトレースして折れ線 `waypoints` に追加し、終端（最大 2 回反射後の着弾、または空振り）に達すると `confirmed` フェーズへ移行する。

## 3. 確定・通電・テレポート（`confirmed` フェーズ）

* **通電開始（`Sneak`）**: `confirmed` フェーズで `Sneak` を押す（発射時から押しっぱなしの場合は一度離してから）と `conductionMode: "forward"` に入る。
* **通電速度**: `Sneak` のみで通常速度（`conductionSpeed`）、`Jump` 併用で高速通電（`conductionBoostSpeed`）になる。
* **テザーと導線の 2 段階通電**:
  1. まずプレイヤーの現在の頭位置から発射起点 `waypoints[0]` までの**テザー**を通電する。終端に到達すると SE とともに余剰距離を本導線側へ引き継ぐ。
  2. 本導線上を通電し、反射点を通過するたびに SE を鳴らす。
* **テレポート実行（`executeTeleport`）**:
  * 通電中に `Sneak` と `Jump` を両方離したとき、または導線終端に到達したときに、現在の通電先端位置へテレポートする。
  * `resolveDynamicTeleportFootPosition`: 体の当たり判定（足元・胴・頭の 3 点）が通過可能になる安全な足元高さを上下探索してテレポートする。
  * テレポート後、接線方向へ初速（`tpInitialSpeed`）を与え、耐久を `1` 消費して解除する。

## 4. 解除条件・中断ペナルティ

* **テザー距離制限**: 発射起点 `originFoot` から `tetherMaxDistance` を超えると自動解除する。
* **飛行中の上下移動制限**: `flying` フェーズかつ反射未到達（`!hasBounce`）の間に、`originFoot.y` から上下 `originVerticalLimit` 以上離れると自動解除する。
* **飛行中中断ペナルティ（`onRedstoneBeforeDetach`）**: `flying` フェーズのまま解除された場合、`cancelPenaltyTicks` のクールダウンを付与し、ペナルティ音を再生する。

## 5. 描画・サウンド・HUD

* **ワイヤー描画（`runtime-render.ts`）**: 飛行中（`REDSTONE_FLYING_WIRE_STYLE`）、確定後（`REDSTONE_CONFIRMED_WIRE_STYLE`）、通電通過済み区間（`REDSTONE_CHARGED_WIRE_STYLE`）でスタイルを切り替えて描画する。
* **デバッグコマンド（`debug.ts`）**: `/various_hookshot_addon:rsdebug` があったが、どこからも登録されていなかったので 2026-12 に消した（中身は [removed-code-notes-2026-12.md](../system/removed-code-notes-2026-12.md) の 5 章）。
* **HUD（`formatRedstoneHudText`）**: 飛行中（距離と反射回数）、確定待機（総延長とテザー長）、テザー通電中、導線通電中（加速時は `⚡` 表示）の 4 状態で表示を切り替える。

## 6. 実装ファイル一覧

* [type.ts](file:///C:/Users/user/.gemini/antigravity/worktrees/various-hookshot-addon/hookshot_design_docs_migration/src/modules/hookshot/hooks/redstone/type.ts)
* [config.ts](file:///C:/Users/user/.gemini/antigravity/worktrees/various-hookshot-addon/hookshot_design_docs_migration/src/modules/hookshot/hooks/redstone/config.ts)
* [math.ts](file:///C:/Users/user/.gemini/antigravity/worktrees/various-hookshot-addon/hookshot_design_docs_migration/src/modules/hookshot/hooks/redstone/math.ts)
* [runtime-shot.ts](file:///C:/Users/user/.gemini/antigravity/worktrees/various-hookshot-addon/hookshot_design_docs_migration/src/modules/hookshot/hooks/redstone/runtime-shot.ts)
* [runtime-tick.ts](file:///C:/Users/user/.gemini/antigravity/worktrees/various-hookshot-addon/hookshot_design_docs_migration/src/modules/hookshot/hooks/redstone/runtime-tick.ts)
* [runtime-render.ts](file:///C:/Users/user/.gemini/antigravity/worktrees/various-hookshot-addon/hookshot_design_docs_migration/src/modules/hookshot/hooks/redstone/runtime-render.ts)
* [debug.ts](file:///C:/Users/user/.gemini/antigravity/worktrees/various-hookshot-addon/hookshot_design_docs_migration/src/modules/hookshot/hooks/redstone/debug.ts)
* [index.ts](file:///C:/Users/user/.gemini/antigravity/worktrees/various-hookshot-addon/hookshot_design_docs_migration/src/modules/hookshot/hooks/redstone/index.ts)
