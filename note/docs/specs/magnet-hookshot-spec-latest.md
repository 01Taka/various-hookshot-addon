# マグネットフックショット（magnet）最新仕様書

> 実装コード（`src/modules/hookshot/hooks/magnet/`）に基づく最新の仕様書です。
> 調整可能なパラメータ（射程・減衰距離・速度・クールダウン・SE など）の具体値は記載せず、`config.ts` を参照する形で記述しています。

## 1. 基本仕様・定義

* **位置づけ**: ブロック中心に磁化ノードを置き、**吸引・ブロック吸着固定・反発**を切り替えて立体的に移動する中〜長距離フックショット。
* **識別子**: Hookshot ID `"magnet"`（`MAGNET_HOOKSHOT_ID`）、アイテム ID `"various_hookshot_addon:magnet_hookshot"`（`MAGNET_ITEM_ID`）。
* **射程**: 長射程（`config.ts` の `maxDistance`）。ただし一定距離以遠は磁力が減衰し、限界距離以上で効果ゼロになる。
* **アンカー・破壊検知**: `"blockCenter"` モードでブロック中心に設置し、`stepMagnetState` 内で `isBlockGone` により毎 tick 破壊を監視する。
* **クールダウン**: なし。
* **耐久消費**: `consumeDurabilityOnDetach: false`（**着弾・ノード切替時のみ** `1` 消費）。
* **モーションシステム**: `setMotionMode("magnet", "system")`, `order: 20`。

## 2. 操作・入力

* **使用（右クリック）**:
  * 未接続時（`onMagnetShot`）: 視線先のブロック中心へ磁化ノードを設置し、耐久を `1` 消費する。
  * 接続中（`onMagnetToggleWhileActive`）: 新しい有効ブロックを狙っていれば即座にノードを切り替え（耐久 `1` 消費）、空振り（非ブロック方向）を狙っていれば手動解除（`"manual"`）する。
* **モード入力（`resolveDesiredMagnetMode`）**:
  * `Jump` のみ: **吸引（`attract`）**
  * `Sneak` のみ: **反発（`repel`）**
  * 無入力または両方同時押し: **待機（`none`）**
* **自動着地解除**: 一度でも `attract` または `repel` を使用した後（`canAutoDetachOnGround === true`）、`none` 状態で接地（`player.isOnGround`）すると自動解除する。

## 3. 物理・移動仕様（`math.ts`, `runtime-tick.ts`, `hold-stick.ts`）

### 3.1 距離減衰（`calculateMagnetEffectRatio`）
* `physics.fullEffectDistance` 以内は効果 100%、`zeroEffectDistance` までは smoothstep で滑らかに減衰し、`zeroEffectDistance` 以上は効果 0%（待機ゾーン）となる。

### 3.2 吸引（`attract`）
* 初速 `attractInitialSpeed` から毎 tick `attractAccel` で加速し、`attractMaxSpeed` まで達する。接近時は `MAGNET_ARRIVAL_MIN_SPEED` / `MAGNET_ARRIVAL_STOP_OFFSET` でオーバーシュートを抑える。
* 開始時から一部の重力を相殺し、`attractGravityCancelRampTicks` かけて完全相殺（× `effectRatio`）へ近づける。

### 3.3 吸着固定（`stick`）
* `attract` 中に頭・足元がアンカー付近（`MAGNET_HEAD_STICK_RADIUS`）に入るか、胸位置から接触主軸方向へのレイキャストでアンカーブロックに接触すると吸着状態（`isStuck = true`）になる。
* 吸着中は **Jump のバニラ入力をロック**（`"magnet.stick"`）し、非接地時は一時浮遊（`TemporaryLevitationManager`）を付与して、最初の tick で速度をゼロにしたのち `keepToward` で空間固定する。
* 固定位置から `MAGNET_HOLD_RELEASE_RADIUS` 以上離れて非接触になるか、`attract` を離すと吸着を解除する。

### 3.4 反発（`repel`）
* 距離に応じた逆比スケーリング（`repelRefDistance` 基準）で力を計算する。
* **反発バースト（モード突入 tick）**: クールダウン（`repelBurstCooldownTicks`）経過済みなら強い押し出し速度を加算する。上向きインパルスが `repelSlowFallMinImpulseY` 以上の場合は落下距離をリセットする。
* **持続反発**: `repelSustainDelayTicks` 経過後、距離の逆二乗に比例した持続加速を加える。

## 4. 解除条件

* アンカーブロック破壊、ディメンション不一致、自動着地解除、空振りトグル、持ち替え、死亡により解除し、Jump 入力ロックと一時浮遊を確実に解除する。

## 5. 描画・サウンド・HUD

* **ガイド点・枠線・帯電**: 手元〜アンカー間の 4 点ガイド（待機/吸引/反発で粒子切替）、ブロック枠線（薄水色/青/赤）、および発動中の帯電パーティクルを描画する。
* **HUD（`formatMagnetHudText`）**: 距離・磁力効果率（%）と現在の状態（`吸着:保持(Jump)` / `吸引(Jump)` / `反発(Shift)` / `待機ゾーン` / `待機`）を表示する。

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
