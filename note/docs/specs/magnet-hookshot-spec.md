# マグネットフックショット（magnet）最新仕様書

> 実装コード（`src/modules/hookshot/hooks/magnet/`）に基づく最新の仕様書です。設計メモやコメントよりも実際の実装を優先して記載しています。

## 1. 基本仕様・定義

| 項目 | 実装値 | 参照 |
| --- | --- | --- |
| Hookshot ID | `"magnet"` | `type.ts` (`MAGNET_HOOKSHOT_ID`) |
| アイテム ID | `"various_hookshot_addon:magnet_hookshot"` | `config.ts` (`MAGNET_ITEM_ID`) |
| 最大射程 | `100` ブロック | `config.ts` (`maxDistance`) |
| アンカーモード | `"blockCenter"` | `config.ts` (`anchorMode`) |
| クールダウンカテゴリ | なし | `config.ts` |
| アンカー破壊時解除 | `stepMagnetState` 内で `isBlockGone` により毎 tick 監視 | `runtime-tick.ts` |
| 耐久消費 | `consumeDurabilityOnDetach: false`（**着弾時のみ** `1` 消費） | `config.ts`, `runtime-shot.ts` |
| モーションシステム | `setMotionMode("magnet", "system")`, `order: 20` | `index.ts`, `runtime-tick.ts` |

## 2. 操作・入力

* **使用（右クリック）**:
  * 未接続時（`onMagnetShot`）: 視線先のブロック中心へ磁化ノードを設置する（空振り時 SE `"note.bass"`、成功時耐久 `1` 消費 + `"crossbow.shoot"` + `"block.lodestone.place"`）。
  * 接続中（`onMagnetToggleWhileActive`）: 新しい有効ブロックを狙っていれば即座に磁化先を切り替え（耐久 `1` 消費）、空振り（非ブロック方向）を狙っていれば手動解除（`"manual"`）する。
* **モード入力（`resolveDesiredMagnetMode`）**:
  * `Jump` のみ: **吸引（`attract`）**
  * `Sneak` のみ: **反発（`repel`）**
  * 無入力または両方同時押し: **待機（`none`）**
* **自動着地解除**: 一度でも `attract` または `repel` を使用した後（`canAutoDetachOnGround === true`）、`none` 状態で接地（`player.isOnGround`）すると自動解除する。

## 3. 物理・移動仕様（`math.ts`, `runtime-tick.ts`, `hold-stick.ts`）

### 3.1 距離減衰（`calculateMagnetEffectRatio`）
* `d <= 50`m（`fullEffectDistance`）: `effectRatio = 1.0`（100%）
* `50 < d < 80`m（`zeroEffectDistance`）: smoothstep `1 - t^2 * (3 - 2t)` で滑らかに減衰
* `d >= 80`m: `effectRatio = 0.0`（待機ゾーン）

### 3.2 吸引（`attract`）
* 初回 tick 速度 `1.6` blocks/tick（`attractInitialSpeed`）、以降毎 tick `+0.2`（`attractAccel`）ずつ加速し、最大 `3.0` blocks/tick（`attractMaxSpeed`）。
* 到着減速: `maxArrivalSpeed = max(0.5, distance - 0.8)` でオーバーシュートを抑制。
* **重力相殺ランプ**: 開始時は重力の `35%`（`attractGravityCancelStart: 0.35`）を相殺し、`20` tick（`attractGravityCancelRampTicks`）かけて `100%`（× `effectRatio`）まで引き上げる。

### 3.3 吸着固定（`stick`）
* `attract` 中に以下のいずれかを満たすと吸着状態（`isStuck = true`、SE `"random.click"` ピッチ `1.4`）になる:
  * 頭（`+1.62`m）または足元とアンカーの距離が `1.0`m 以下（`MAGNET_HEAD_STICK_RADIUS`）。
  * 胸位置（`+1.0`m）から接触主軸方向へ `surfaceDist + 0.25`m レイキャストしてアンカーブロックにヒットする。
* 吸着中は **Jump のバニラ入力をロック**（`"magnet.stick"`）し、非接地時は一時浮遊（`TemporaryLevitationManager`）を付与して、最初の tick で速度をゼロブレーキしたのち、`anchor - (0, 1.0, 0)` を目標に `keepToward` で空間固定する。
* 吸着先固定位置から `1.5`m（`MAGNET_HOLD_RELEASE_RADIUS`）以上離れ、かつ接触条件を満たさなくなるか、`attract` を離すと吸着を解除する。

### 3.4 反発（`repel`）
* 距離スケーリング: `inverseDistScale = 10.0 / max(distance, 10.0)`（`repelRefDistance: 10.0`）。
* **反発バースト（モード突入 tick）**: クールダウン `10` tick（`repelBurstCooldownTicks`）経過済みなら、アンカーから遠ざかる方向へ `2.2 * inverseDistScale * effectRatio` の速度加算を行う。`delta.y >= 0.4`（`repelSlowFallMinImpulseY`）または適用インパルス Y `>= 0.4` の場合、落下距離をリセットする。
* **持続反発**: `5` tick（`repelSustainDelayTicks`）経過後、毎 tick `0.2 * inverseDistScale^2 * effectRatio` を加算する。

## 4. 解除条件

* アンカーブロック破壊（`isBlockGone`）、ディメンション不一致、自動着地解除、空振りトグル、持ち替え、死亡により解除。
* 解除時（`onMagnetDetach`）に Jump 入力ロックと一時浮遊を確実に解除する。

## 5. 描画・サウンド・HUD

* **ガイド点（`runtime-render.ts`）**: 手元からアンカーまでの直線上に 4 点（手元側 2 点、アンカー側 2 点）のパーティクルを表示（`none`: `wire_magnet_guide`、`attract`: `wire_magnet_attract`、`repel`: `wire_magnet_repel`）。
* **ブロック枠線**: `none` 薄水色、`attract` 青 `{ 0.2, 0.65, 1.0 }`、`repel` 赤 `{ 1.0, 0.25, 0.25 }`。
* **帯電パーティクル**: `attract` / `repel` 中は `4` tick ごとに `"various_hookshot_addon:magnet_charge"` をアンカーへ生成。
* **サウンド**: 発動中（`effectRatio > 0`）は `10` tick ごとに `"beacon.ambient"`（吸引ピッチ `1.15`、反発ピッチ `0.85`）、解除 `"beacon.deactivate"`。
* **HUD（`formatMagnetHudText`）**:
  * `{distance}m (効果 {effectPercent}%) | {吸着:保持(Jump) | 吸引(Jump) | 反発(Shift) | 待機ゾーン | 待機}`

## 6. 実装ファイル一覧

* [type.ts](file:///C:/Users/user/.gemini/antigravity/worktrees/various-hookshot-addon/hookshot_design_docs_migration/src/modules/hookshot/hooks/magnet/type.ts)
* [config.ts](file:///C:/Users/user/.gemini/antigravity/worktrees/various-hookshot-addon/hookshot_design_docs_migration/src/modules/hookshot/hooks/magnet/config.ts)
* [math.ts](file:///C:/Users/user/.gemini/antigravity/worktrees/various-hookshot-addon/hookshot_design_docs_migration/src/modules/hookshot/hooks/magnet/math.ts)
* [hold-stick.ts](file:///C:/Users/user/.gemini/antigravity/worktrees/various-hookshot-addon/hookshot_design_docs_migration/src/modules/hookshot/hooks/magnet/hold-stick.ts)
* [stick-probe.ts](file:///C:/Users/user/.gemini/antigravity/worktrees/various-hookshot-addon/hookshot_design_docs_migration/src/modules/hookshot/hooks/magnet/stick-probe.ts)
* [stick-strategy.ts](file:///C:/Users/user/.gemini/antigravity/worktrees/various-hookshot-addon/hookshot_design_docs_migration/src/modules/hookshot/hooks/magnet/stick-strategy.ts)
* [runtime-shot.ts](file:///C:/Users/user/.gemini/antigravity/worktrees/various-hookshot-addon/hookshot_design_docs_migration/src/modules/hookshot/hooks/magnet/runtime-shot.ts)
* [runtime-tick.ts](file:///C:/Users/user/.gemini/antigravity/worktrees/various-hookshot-addon/hookshot_design_docs_migration/src/modules/hookshot/hooks/magnet/runtime-tick.ts)
* [runtime-render.ts](file:///C:/Users/user/.gemini/antigravity/worktrees/various-hookshot-addon/hookshot_design_docs_migration/src/modules/hookshot/hooks/magnet/runtime-render.ts)
* [index.ts](file:///C:/Users/user/.gemini/antigravity/worktrees/various-hookshot-addon/hookshot_design_docs_migration/src/modules/hookshot/hooks/magnet/index.ts)
