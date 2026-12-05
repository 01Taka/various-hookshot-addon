# ジップラインフックショット（zipline）最新仕様書

> 実装コード（`src/modules/hookshot/hooks/zipline/`）に基づく最新の仕様書です。設計メモやコメントよりも実際の実装を優先して記載しています。

## 1. 基本仕様・定義

| 項目 | 実装値 | 参照 |
| --- | --- | --- |
| Hookshot ID | `"zipline"` | `type.ts` (`ZIPLINE_HOOKSHOT_ID`) |
| アイテム ID | `"various_hookshot_addon:zipline_hookshot"` | `config.ts` (`ZIPLINE_ITEM_ID`) |
| 最大射程 | `300` ブロック | `config.ts` (`maxDistance`) |
| 最小レール長 | `3.0` ブロック | `config.ts` (`groundCheck.minRailLength`) |
| 吊り下げロープ長 | `5.0` ブロック（待機 `5.3` / 推進 `4.7`） | `config.ts` |
| アンカーモード | カスタム発射（`customShot`） | `index.ts` |
| クールダウンカテゴリ | なし | `config.ts` |
| アンカー破壊時解除 | `onZiplineTick` 内で `startSupportBlock` / `endSupportBlock` を毎 tick 監視 | `runtime-tick.ts` |
| 耐久消費 | 解除時に `1` 消費（コア規定） | コア規定 |

## 2. 発射・支柱とレールの構築（`shotZipline`）

1. **始点支柱の接地判定**:
   * プレイヤー足元周囲 4 隅（`±0.5, +0.2, ±0.5`）から下向き最大 `5.2`m（`maxDownDistance: 5.0 + 0.2`）をレイキャスト。すべて外れた場合は不発（SE `"dig.chain"`）。
   * 最も高い着地面を `startSupportBlock` とし、上方の天井クリアランス（`ceilingClearance: 0.3`）を考慮して最大高さ `5.0`m（最低 `0.5`m）の始点支柱と `railStart` を構築する。
2. **視線先と終点側の構築**:
   * 視線方向へ最大 `300`m レイキャスト（液体・通過可能ブロック除外）。外れたら不発。
   * 着弾面の法線 `normal.y >= -0.2` の場合、着弾面中心から `normal * 0.5` の位置で下向き `5.5`m を探査し、地面があれば終点支柱（`endSupportBlock`）を構築する。
   * 地面がない場合や天井（`normal.y < -0.2`）の場合は、着弾ブロックに直接アンカーし、`hitFaceCenter + normal * 1.0` を `railEnd` とする。
3. **距離チェック**: `distance(railStart, railEnd) < 3.0` なら不発。成功時は `railProgress = 0`, `railVelocity = 0`, `facingDirectionSign = 1` で開始する。

## 3. 操作・レール上の 1 次元移動（`stepZiplineRailAnchor`）

* **進行方向（`facingDirectionSign`）**: `Jump`・`Sneak` どちらも押していないとき、視線の水平向きとレールの向き（内積 `±0.2` 以上）に応じて前進方向（`+1` / `-1`）を自動更新する。
* **入力と加減速**:
  * `Jump` のみ: 視線方向（`facingDirectionSign`）へ `+0.104` blocks/tick²（`inputAccel`）で加速。
  * `Sneak` のみ: 逆方向へ `-0.104` blocks/tick² で加速。
  * `Jump` + `Sneak` 同時押し: **ブレーキ**（推進力なし、摩擦係数 `brakeFriction: 0.2`）。通常摩擦は `0.06`。
* **重力・速度上限・停止**:
  * レール勾配による重力加速 `-0.092 * railDir.y`（`railGravity: 0.092`）を受ける。
  * レール速度上限: `±2.2` blocks/tick（`maxRailSpeed`）。
  * 水平に近いレール（`|railDir.y| < 0.02`）で無入力かつ速度 `< 0.005` なら完全停止する。
  * プレイヤーとの距離が `6.0`m（`maxAnchorDistance`）を超えた場合や、接地無入力で `3.9`m（`tautChainLength`）以上離れた場合は、プレイヤーから遠ざかる向きのレール移動を止める。
  * 両端 `[0, railLength]` で速度をクランプする。

## 4. 物理・ぶら下がり・落下ダメージ保護

* **鎖のぶら下がり拘束（`calculateZiplineHookshot`）**:
  * 待機中のロープ長 `5.3`m（`5.0 + 0.3`）、推進中（Jump/Sneak）は `4.7`m（`5.0 - 0.3`）。
  * `calculateRigidVelocity`（`enableSteering: false`, `baumgarteFactor: 0.42`, エアロベスト時ポンプ加速 `0.04` / 通常 `0.015`）で滑車アンカーにぶら下がる。推進方向へのポンプ加速は抑制する。
  * 非接地時はアンカー速度に対する相対水平速度へ方向別ダンピングを適用する（レール平行方向 `0.14`、横揺れ方向 `0.02`）。
* **落下ダメージ保護（`updateZiplineFallProtection`）**:
  * 非接地・落下中において、アンカー Y 速度 `>= -0.4` かつプレイヤー Y 速度 `>= -0.45` の状態が `5` tick 連続すると、以後 `16` tick ごとに `resetFallDistance` を実行する。

## 5. 解除条件

* 始点または終点の支持ブロック（`startSupportBlock` / `endSupportBlock`）のどちらかが破壊された場合、自動解除する。
* 再使用・持ち替え・ディメンション移動・死亡時はコア規定に従い解除する。

## 6. 描画・サウンド・HUD

* **描画（`runtime-render.ts`）**:
  * 支持ブロック枠線: `ZIPLINE_SUPPORT_OUTLINE_STYLE`（茶色 `{ r: 0.58, g: 0.4, b: 0.22, a: 0.95 }`）。
  * 始点・終点支柱: `ZIPLINE_PILLAR_STYLE`（`"various_hookshot_addon:wire_zipline_pillar"`、`stepDistance: 0.45`）。
  * レール: `ZIPLINE_RAIL_STYLE`（`"various_hookshot_addon:wire_rigid"`、距離 `5`m〜`40`m に応じてステップ間隔を最大 `2.5` 倍に間引き）。
  * 鎖: `ZIPLINE_WIRE_STYLE`（`shapeMode: "sag"`, `amplitude: 0.35`）+ 滑車位置に `"various_hookshot_addon:zipline_anchor"`。
* **サウンド**: 発射 `"crossbow.shoot"`、着弾 `"place.chain"`、空振り/解除 `"dig.chain"`、滑走音 `"step.chain"`（速度 `0.15` 以上で `4` tick 間隔、速度に応じたピッチ `0.85`〜`1.45`）。
* **HUD（`formatZiplineHudText`）**:
  * `残 {remaining}m / {railLength}m | レール {railSpeed} m/s`

## 7. 実装ファイル一覧

* [type.ts](file:///C:/Users/user/.gemini/antigravity/worktrees/various-hookshot-addon/hookshot_design_docs_migration/src/modules/hookshot/hooks/zipline/type.ts)
* [config.ts](file:///C:/Users/user/.gemini/antigravity/worktrees/various-hookshot-addon/hookshot_design_docs_migration/src/modules/hookshot/hooks/zipline/config.ts)
* [math.ts](file:///C:/Users/user/.gemini/antigravity/worktrees/various-hookshot-addon/hookshot_design_docs_migration/src/modules/hookshot/hooks/zipline/math.ts)
* [runtime-shot.ts](file:///C:/Users/user/.gemini/antigravity/worktrees/various-hookshot-addon/hookshot_design_docs_migration/src/modules/hookshot/hooks/zipline/runtime-shot.ts)
* [runtime-tick.ts](file:///C:/Users/user/.gemini/antigravity/worktrees/various-hookshot-addon/hookshot_design_docs_migration/src/modules/hookshot/hooks/zipline/runtime-tick.ts)
* [runtime-render.ts](file:///C:/Users/user/.gemini/antigravity/worktrees/various-hookshot-addon/hookshot_design_docs_migration/src/modules/hookshot/hooks/zipline/runtime-render.ts)
* [index.ts](file:///C:/Users/user/.gemini/antigravity/worktrees/various-hookshot-addon/hookshot_design_docs_migration/src/modules/hookshot/hooks/zipline/index.ts)
