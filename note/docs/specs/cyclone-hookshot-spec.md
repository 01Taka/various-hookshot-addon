# サイクロンフックショット（cyclone）最新仕様書

> 実装コード（`src/modules/hookshot/hooks/cyclone/`）に基づく最新の仕様書です。設計メモ（v1〜v3）やコメントよりも実際の実装を優先して記載しています。

## 1. 基本仕様・定義

| 項目 | 実装値 | 参照 |
| --- | --- | --- |
| Hookshot ID | `"cyclone"` | `type.ts` (`CYCLONE_HOOKSHOT_ID`) |
| アイテム ID | `"various_hookshot_addon:cyclone_hookshot"` | `config.ts` (`itemTypeId`) |
| 最大射程 / 捕捉半径 | `80` ブロック (`maxDistance` / `captureMaxRadius`) | `config.ts` |
| アンカーモード | `"blockCenter"` | `config.ts` (`anchorMode`) |
| クールダウンカテゴリ | `"cyclone_hookshot"` | `config.ts` (`cooldownCategory`) |
| 耐久消費 | `true` (`consumeDurabilityOnDetach`) | `config.ts` |
| 破壊検知 | `onCycloneTick` 内で `isBlockGone` を毎 tick 監視 | `runtime.ts` |

## 2. 接続・受け止めサイクロン（Fall Brake）

* **ターゲット検証（`validateTarget`）**: プレイヤーからアンカーまでの距離が `80` ブロック（`captureMaxRadius`）以内のみ着弾可能。
* **受け止めサイクロン（`fallBrake`）**:
  * 発射時の落下速度が `velocity.y < -1.0`（`fallCatchSpeed: 1.0`）の場合、通常接続を行わず即解除（SE `"mob.breeze.deflect"`）し、クールダウン `60` tick を付与して受け止めサイクロンを発動する。
  * プレイヤーがアンカーより下（`player.y <= anchor.y`）の場合は `8` tick の不発エフェクト（`"cyclone.fallBrakeFizzle"`）のみ発生。
  * 上方にいる場合はアンカー上に高さ `50` ブロック（`height: 50`）の垂直台風（`"cyclone.fallBrake"`, `lifetimeTicks: 60`）を生成し、範囲内で毎 tick 最大 `0.3` blocks/tick（高さ `15`m 以下は比例減衰）の減速を与える。落下速度が `0.7` 以下（`successSpeed`）になると落下距離をリセットして終了（SE `"wind_charge.burst"`）。
* **軸と回転方向**:
  * 渦軸 `axisNormal` はアンカーから見たプレイヤーの仰角 `theta` に応じて傾く（常に上向き Y 成分を持つ）。
  * 回転方向は ① A/D 横入力（`|strafe| > 0.3`）→ ② 接線速度（`> 0.04`）→ ③ 視線方向 → ④ `+1` の優先順で決定。

## 3. 起動・旋回・大砲フェーズ

起動フェーズ（`brake` → `settle` → `spinup`）の間は `Jump` / `Sneak` 入力が無視される。

1. **起動フェーズ**:
   * **`brake`**（最大 `10` tick）: 回転以外の速度を毎 tick `speed * 0.75 - 0.25` で減衰させ、`0.05` 未満で `settle` へ（10 tick 以内に収まらなければ `"startupFail"` で解除）。
   * **`settle`**（`3` tick）: 安定待機後、`initialRadius = max(1.0, perpDist)`、`homeRadius = initialRadius * 0.9`、初速 `clamp(entrySpeed * 0.7, 1.05, 2.45)`、目標高さ `axialDist + 3`（`autoLiftHeight: 3`）で旋回を開始。
   * **`spinup`**（`10` tick）: `homeRadius` へ最大 `0.3`/tick で縮めながら回転を立ち上げ、`swirl` フェーズへ移行。
2. **旋回フェーズ（`swirl`）**:
   * 角運動量保存 `v = L / r`（角速度上限 `maxOmega: 0.6` rad/tick）。
   * **`Jump`**: 半径を毎 tick `0.98` 倍（`shrinkRatio: 0.02`、最小 `0.5`m）に絞りつつ、高さ `targetHeight` を `+0.25`/tick（`jumpLiftRate`、上限 `max(10, 1.25 * initialRadius)`）で上昇する。無入力時は `homeRadius` へ緩やかに戻る。
   * **`Sneak`（Shift）**: 現在の回転速度 `holdSpeed` を保持する。離すとその時点の速度で角運動量を再計算する。
   * **中心の目と大砲発射（`cannon`）**:
     * 目の半径 `eyeRadius = clamp(initialRadius * 0.1, 1.5, 3.0)`。
     * `targetRadius <= eyeRadius` かつ実半径 `<= eyeRadius * 1.5` に到達すると大砲発射（`CYCLONE_LAUNCH_EFFECT_ID = "cyclone.launch"`）に移行し、フックは解除（SE `"breeze_wind_charge.burst"`）。
     * 大砲初速: `min(5.0, 3.5 * (speed / 3.5)^1.5 * max(0.75, (min(initialRadius, 30) / 15)^0.2))`（`axisNormal` 方向）。

## 4. 解除条件と余韻エフェクト（`post-release.ts`）

* **吹っ飛び（`fling`）**: 目の外で回転速度が `critSpeed: 3.5` に達すると強制解除。
* **壁衝突減衰（`wallDrain`）**: 実際の周回速度が意図速度の `60%` 未満の状態が続き、速度が `0.3` 以下になると解除。
* **底抜け（`bottomBreach`）**: 軸方向位置が `bottomAxial - 2` 未満に落ちると解除。
* **余韻エフェクト**:
  * **大砲飛行（`"cyclone.launch"`）**: Phase 1（`25` tick）は `axisNormal` 方向へ速度を維持し、最後 `5` tick で旋回をフェードアウト（途中衝突で終了）。Phase 2 で抗重力（`decay: 5`）と低空気抵抗（XZ: `hold: 10, decay: 25`, Y: `decay: 5`）を適用。Phase 1 中は他フック使用をブロックし、全期間で慣性飛行を抑制する。
  * **接線スリング（`"cyclone.sling"`）**: `swirl` 中に手動解除（`manual` / `burstCharge`）し、かつ速度比 `swirl / 2.5 >= 0.4` のとき発動。`6`〜`24` tick の間、XZ 空気抵抗を最大 `0.985` まで軽減する。

## 5. 描画・サウンド・HUD

* **描画**: `ROD_WIRE_STYLE` の接続線、`CYCLONE_BLOCK_OUTLINE_STYLE`（水色）のブロック枠線、および 2.5 巻きの螺旋渦パーティクル `"various_hookshot_addon:cyclone_vortex"`（速度比に応じて灰→水色→黄→橙赤に変化）と頂点パーティクル `"various_hookshot_addon:cyclone_column_top"` を描画。
* **HUD（`formatCycloneHudText`）**:
  * 起動中: `§7起動中:<減速|待機|加速> §f| 回転:<m/s>`
  * 旋回中: `§b回転:<m/s> §f| 閾値:<limitPct>% §f| <§c吹飛|§7弱|§a大砲> §f| <§e保持中|§3通常>`

## 6. 実装ファイル一覧

* [type.ts](file:///C:/Users/user/.gemini/antigravity/worktrees/various-hookshot-addon/hookshot_design_docs_migration/src/modules/hookshot/hooks/cyclone/type.ts)
* [config.ts](file:///C:/Users/user/.gemini/antigravity/worktrees/various-hookshot-addon/hookshot_design_docs_migration/src/modules/hookshot/hooks/cyclone/config.ts)
* [math.ts](file:///C:/Users/user/.gemini/antigravity/worktrees/various-hookshot-addon/hookshot_design_docs_migration/src/modules/hookshot/hooks/cyclone/math.ts)
* [runtime.ts](file:///C:/Users/user/.gemini/antigravity/worktrees/various-hookshot-addon/hookshot_design_docs_migration/src/modules/hookshot/hooks/cyclone/runtime.ts)
* [fall-brake.ts](file:///C:/Users/user/.gemini/antigravity/worktrees/various-hookshot-addon/hookshot_design_docs_migration/src/modules/hookshot/hooks/cyclone/fall-brake.ts)
* [post-release.ts](file:///C:/Users/user/.gemini/antigravity/worktrees/various-hookshot-addon/hookshot_design_docs_migration/src/modules/hookshot/hooks/cyclone/post-release.ts)
* [index.ts](file:///C:/Users/user/.gemini/antigravity/worktrees/various-hookshot-addon/hookshot_design_docs_migration/src/modules/hookshot/hooks/cyclone/index.ts)
