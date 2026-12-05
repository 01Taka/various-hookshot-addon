# 伸縮ロープフックショット（elastic）最新仕様書

> 実装コード（`src/modules/hookshot/hooks/elastic/`）に基づく最新の仕様書です。設計メモやコメントよりも実際の実装を優先して記載しています。

## 1. 基本仕様・定義

| 項目 | 実装値 | 参照 |
| --- | --- | --- |
| Hookshot ID | `"elastic"` | `type.ts` (`ELASTIC_HOOKSHOT_ID`) |
| アイテム ID | `"various_hookshot_addon:elastic_hookshot"` | `config.ts` (`ELASTIC_ITEM_ID`) |
| 最大射程 | `250` ブロック | `config.ts` (`maxDistance`) |
| 最小長 (`minRopeLength`) | `1.5` ブロック | `config.ts` |
| アンカーモード | `"surface"`（デフォルト） | コア規定 |
| レイキャスト猶予 | `10` tick (`raycastGraceTicks`) | `config.ts` |
| クールダウンカテゴリ | なし | `config.ts` |
| アンカー破壊時自動解除 | `true` (`detachOnAnchorBroken`) | `config.ts` |
| 耐久消費 | 解除時に `1` 消費（コア規定） | コア規定 |
| ケーパビリティ | `ReelCapable`, `RaycastGraceCapable` | `index.ts` |

## 2. 操作・入力

* **使用（右クリック）**: 視線方向へ発射。10 tick のレイキャスト猶予あり。
* **巻き取り・チャージ（`reelMode: "shorten"`, `mode: "continuous"`）**:
  * `adjustReelInput` により、リリース飛行中（`isChargeReleasing`）は `Jump` 入力が無効化され、`Sneak` のみで再チャージを許可する。
  * 入力で自然長 `currentLength` を短縮し、`minRopeLength`（`1.5`m）に達した後の余剰短縮分は `state.extraCharge`（追加チャージ）として蓄積する（`applyElasticLengthDelta`）。逆に伸長時は `extraCharge` から先に消費する。
  * **チャージ速度補正（`modifyElasticReelSpeed`）**:
    * 基本速度: `1.8` blocks/tick（SE `"step.cloth"` / `4` tick 間隔）。
    * たるみ吸収: 自然長より内側にいる間は `slackReelSpeed: 4.5` へ向けて高速巻き取り。
    * 距離補正: 距離 `20`m〜`120`m に応じて最大 `4.0` blocks/tick まで増加。
    * **空中連続使用ブースト**: 空中使用記録に `"elastic.airLaunch"` イベントが存在する場合、チャージ速度が `4.5`〜`5.2` blocks/tick（距離に応じて補間）へ強化される。
* **リリース射出**: チャージ入力を離すとパチンコ射出へ移行する。また、チャージ中に手動解除（再使用 / バーストチャージ）した場合も、伸びが `5.0`m を超えていれば解除と同時に射出する。

## 3. パチンコ射出ステートマシンと空中使用記録

* **有効伸び量**: `stretch = max(0, distance - currentLength) + extraCharge`。
* **リリース遷移（`onElasticTick`）**:
  * チャージ終了時、`stretch <= 5.0`（`minStretch`）なら射出せず、`currentLength` を `[1.5, 250]` に収めて `extraCharge = 0` にリセット。
  * `stretch > 5.0` なら `isChargeReleasing = true`, `releaseShotPending = true` とし、空中使用記録に `"elastic.airLaunch"` を記録し、`"random.bow"` を再生する。
* **射出終了条件**:
  * `distance <= currentLength`（アンカー通過・自然長到達）で即終了。
  * `minFlightTicks: 4` 経過後、接近速度 `<= 0.4`（`stallApproachSpeed`）が `5` tick（`maxStallTicks`）続くと失速終了。
  * 着地（`isGroundedForHookshot`）または `60` tick（`maxReleaseTicks`）経過で終了。

## 4. 物理・移動仕様

`calculateElasticVelocity`（`math.ts`）により、有効自然長 `effectiveNaturalLength = naturalLength - extraCharge` を基準に 3 つのモードで動作する。

1. **射出ティック（`releaseShotPending === true`）**:
   * アンカー方向 `toAnchor` に対し、上向きバイアス `upwardBias: 0.22` と横移動入力（A/D）による最大 `12°`（`maxLateralAngleDeg`）の横曲げを加えた方向へ射出。
   * エアロベスト装備時は有効伸び量を `1.3` 倍（`boostedStretchMultiplier`）として計算。
   * 伸び `5.0`m〜`90.0`m（`referenceStretch`）を指数 `1.6`（`launchSpeedExponent`）で補間し、初速 `1.45`〜`4.0` blocks/tick を直接与える。適用後 `extraCharge = 0` にリセット。
2. **射出後の放物線飛行（`isChargeReleasing && !releaseShotPending`）**:
   * ゴムの引っ張りを止め、重力と標準空中抵抗（`AIR_DRAG_BASE`）のみの放物線飛行にする。
3. **チャージ中 / ぶら下がり中**:
   * **チャージ中（`isReelingIn`）**: ばね定数 `chargeStiffness: 0.003`、減衰 `chargeDamping: 0.085`、重力相殺サポートあり。W/S 入力でばね定数を調整可能（W: `+0.5` 倍 / エアロベスト時 `+1.2` 倍、S: 最小 `0.65` 倍 / エアロベスト時 `0.3` 倍）。
   * **ぶら下がり中**: ばね定数 `0.65 / clamp(naturalLength, 18.0, 120.0)`、減衰 `0.001`。
   * 最大加速度 `1.35`、最大拘束長 `max(250, currentLength * 1.5)`（超過時 `baumgarteFactor: 0.15` でクランプ）。

## 5. 解除条件

* **過伸張破断（`shouldDetach`）**: `stretch > 105.0`（`maxOverstretchDistance`）に達すると、破断 SE `"various_hookshot_addon.elastic_break"` で強制解除する。

## 6. 描画・サウンド・HUD

* **ワイヤー描画（`ELASTIC_WIRE_STYLE` + `renderElasticWire`）**:
  * パーティクル: `"various_hookshot_addon:wire_elastic"`、`shapeMode: "sag"`。伸び量に応じて粒子間隔（`0.08`〜`3.2`）と粒子サイズ（`0.07`〜`0.28`）が変化。
  * 色は伸び `15`m ごとに 7 段階（黄橙 `{ 1.0, 0.68, 0.15 }` → 深紅 `{ 1.0, 0.06, 0.06 }`、`90m+`）で変化する。
* **チャージマイルストーン音**: `15`m 刻み（最大 `90`m、ヒステリシス `5`m）で `"note.guitar"` をピッチ `[0.65, 0.85, 1.1, 1.35, 1.65, 1.95]` で再生。
* **サウンド**: 発射 `"armor.equip_leather"`、着弾 `"leashknot.place"`、空振り `"leashknot.break"`、射出 `"random.bow"`、破断 `"various_hookshot_addon.elastic_break"`。
* **HUD（`formatElasticHudText`）**:
  * `${isReelingIn ? "[溜め] " : ""}${distance}m / ${currentLength}m${stretch > 0.1 ? " (+X.Xm)" : ""}`

## 7. 実装ファイル一覧

* [type.ts](file:///C:/Users/user/.gemini/antigravity/worktrees/various-hookshot-addon/hookshot_design_docs_migration/src/modules/hookshot/hooks/elastic/type.ts)
* [config.ts](file:///C:/Users/user/.gemini/antigravity/worktrees/various-hookshot-addon/hookshot_design_docs_migration/src/modules/hookshot/hooks/elastic/config.ts)
* [math.ts](file:///C:/Users/user/.gemini/antigravity/worktrees/various-hookshot-addon/hookshot_design_docs_migration/src/modules/hookshot/hooks/elastic/math.ts)
* [runtime-tick.ts](file:///C:/Users/user/.gemini/antigravity/worktrees/various-hookshot-addon/hookshot_design_docs_migration/src/modules/hookshot/hooks/elastic/runtime-tick.ts)
* [index.ts](file:///C:/Users/user/.gemini/antigravity/worktrees/various-hookshot-addon/hookshot_design_docs_migration/src/modules/hookshot/hooks/elastic/index.ts)
