# ジップラインフックショット（zipline）最新仕様書

> 実装コード（`src/modules/hookshot/hooks/zipline/`）に基づく最新の仕様書です。
> 調整可能なパラメータ（射程・長さ・速度・摩擦・判定距離・SE など）の具体値は記載せず、`config.ts` を参照する形で記述しています。

## 1. 基本仕様・定義

* **位置づけ**: 足元と視線先の間に**支柱とレールを張り、鎖にぶら下がって滑走する**長距離移動向けフックショット。
* **識別子**: Hookshot ID `"zipline"`（`ZIPLINE_HOOKSHOT_ID`）、アイテム ID `"various_hookshot_addon:zipline_hookshot"`（`ZIPLINE_ITEM_ID`）。
* **発射・設置タイプ**: 発射 `"custom"`（カスタム）、設置 `"custom"`（カスタム）。タイプごとの共通の振る舞いは `src/modules/hookshot/README.md` の「発射・設置・解除」を参照。
* **射程**: 超長距離の射程（`config.ts` の `maxDistance` / `groundCheck.minRailLength`）。
* **アンカー・破壊検知**: カスタム発射（`customShot`）により始点・終点の支持ブロックを構築し、`onZiplineTick` 内で毎 tick 破壊を監視する。
* **クールダウン**: なし。
* **耐久消費**: 解除時に `1` 消費（コア規定）。

## 2. 発射・支柱とレールの構築（`shotZipline`）

1. **始点支柱の接地判定**: プレイヤー足元周囲 **4 隅**から下向きをレイキャスト（`groundCheck`）し、すべて外れた場合は不発とする。最も高い着地面を `startSupportBlock` とし、天井クリアランスを考慮して始点支柱とレール始点 `railStart` を構築する。
2. **視線先と終点側の構築**: 視線方向へレイキャストし、着弾面が天井でない場合（`normal.y >= -0.2`）は面付近から下向きを探査して地面があれば終点支柱（`endSupportBlock`）を構築する。地面がない場合や天井の場合は着弾ブロックへ直接アンカーする。
3. **距離チェック**: `railStart`〜`railEnd` 間の長さが `groundCheck.minRailLength` 未満なら不発とする。

## 3. 操作・レール上の 1 次元移動（`stepZiplineRailAnchor`）

* **進行方向（`facingDirectionSign`）**: `Jump` / `Sneak` をどちらも押していないとき、視線の水平向きとレールの向きに応じて前進方向（`+1` / `-1`）を自動更新する。
* **入力と加減速**:
  * `Jump` のみ: 視線方向へ加速（`railPhysics.inputAccel`）。
  * `Sneak` のみ: 逆方向へ加速。
  * `Jump` + `Sneak` 同時押し: **ブレーキ**（推進なし、強いブレーキ摩擦 `brakeFriction` を適用）。
* **重力・速度上限・停止**:
  * レール勾配に応じた重力加速（`railPhysics.railGravity`）と通常摩擦（`friction`）を受け、速度は `±maxRailSpeed` に制限される。
  * ほぼ水平なレールで無入力・極低速時は完全停止し、プレイヤーが滑車から離れすぎた場合（`maxAnchorDistance` / 接地時の `tautChainLength`）は遠ざかる向きのレール進行を止める。
  * レール両端では速度をクランプする。

## 4. 物理・ぶら下がり・落下ダメージ保護

* **鎖のぶら下がり拘束（`calculateZiplineHookshot`）**:
  * 待機中はやや長め（`hangingRopeLength + idleSlackOffset`）、推進中は短め（`hangingRopeLength - activePullOffset`）の鎖長で滑車アンカーにぶら下がる。
  * 内部的にはステアリング無効の剛体拘束（`calculateRigidVelocity`、エアロベストでポンプ強化）を用い、推進方向へのポンプ加速を抑制しつつ、非接地時はレール平行方向・横揺れ方向にそれぞれ異なる減衰をかける。
* **落下ダメージ保護（`updateZiplineFallProtection`）**:
  * 非接地かつ緩やかな落下状態（`fallProtection` の速度閾値内）が一定 tick 連続すると、一定間隔ごとに `resetFallDistance` を実行する。

## 5. 解除条件

* 始点または終点の支持ブロック（`startSupportBlock` / `endSupportBlock`）のどちらかが破壊された場合、自動解除する。
* 再使用・持ち替え・ディメンション移動・死亡時はコア規定に従い解除する。

## 6. 描画・サウンド・HUD

* **描画（`runtime-render.ts`）**: 支持ブロックの茶色枠線（`ZIPLINE_SUPPORT_OUTLINE_STYLE`）、始点・終点支柱（`ZIPLINE_PILLAR_STYLE`）、距離に応じて粒子間隔を間引くレール（`ZIPLINE_RAIL_STYLE`）、たるみ表現の鎖（`ZIPLINE_WIRE_STYLE`）および滑車パーティクルを描画する。
* **サウンド**: 滑走速度が一定以上のときにピッチ可変のチェーン滑走音を鳴らす（`config.ts` の `slideSound`）。
* **HUD（`formatZiplineHudText`）**: 進行方向の残り距離 / レール全長と、現在のレール速度（m/s）を表示する。

## 7. 実装ファイル一覧

* [type.ts](file:///C:/Users/user/.gemini/antigravity/worktrees/various-hookshot-addon/hookshot_design_docs_migration/src/modules/hookshot/hooks/zipline/type.ts)
* [config.ts](file:///C:/Users/user/.gemini/antigravity/worktrees/various-hookshot-addon/hookshot_design_docs_migration/src/modules/hookshot/hooks/zipline/config.ts)
* [math.ts](file:///C:/Users/user/.gemini/antigravity/worktrees/various-hookshot-addon/hookshot_design_docs_migration/src/modules/hookshot/hooks/zipline/math.ts)
* [runtime-shot.ts](file:///C:/Users/user/.gemini/antigravity/worktrees/various-hookshot-addon/hookshot_design_docs_migration/src/modules/hookshot/hooks/zipline/runtime-shot.ts)
* [runtime-tick.ts](file:///C:/Users/user/.gemini/antigravity/worktrees/various-hookshot-addon/hookshot_design_docs_migration/src/modules/hookshot/hooks/zipline/runtime-tick.ts)
* [runtime-render.ts](file:///C:/Users/user/.gemini/antigravity/worktrees/various-hookshot-addon/hookshot_design_docs_migration/src/modules/hookshot/hooks/zipline/runtime-render.ts)
* [index.ts](file:///C:/Users/user/.gemini/antigravity/worktrees/various-hookshot-addon/hookshot_design_docs_migration/src/modules/hookshot/hooks/zipline/index.ts)
