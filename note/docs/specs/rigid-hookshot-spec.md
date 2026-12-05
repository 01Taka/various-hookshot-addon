# 剛体ワイヤーフックショット（rigid）最新仕様書

> 実装コード（`src/modules/hookshot/hooks/rigid/`）に基づく最新の仕様書です。設計メモやコメントよりも実際の実装を優先して記載しています。

## 1. 基本仕様・定義

| 項目 | 実装値 | 参照 |
| --- | --- | --- |
| Hookshot ID | `"rigid"` | `type.ts` (`RIGID_HOOKSHOT_ID`) |
| アイテム ID | `"various_hookshot_addon:rigid_hookshot"` | `config.ts` (`RIGID_ITEM_ID`) |
| 最大射程 | `200` ブロック | `config.ts` (`maxDistance`) |
| 最小長 | `1.5` ブロック | `config.ts` (`minRopeLength`) |
| アンカーモード | `"surface"`（デフォルト） | コア規定 |
| レイキャスト猶予 | `10` tick (`raycastGraceTicks`) | `config.ts` |
| クールダウンカテゴリ | なし | `config.ts` |
| アンカー破壊時自動解除 | `true` (`detachOnAnchorBroken`) | `config.ts` |
| 耐久消費 | 解除時に `1` 消費（コア規定） | コア規定 |
| ケーパビリティ | `ReelCapable`, `RaycastGraceCapable`, `SteeringCapable` | `index.ts` |

## 2. 操作・入力

* **使用（右クリック）**: 視線方向へ発射。10 tick のレイキャスト猶予あり。
* **巻き取り（`reelMode: "shorten"`, `mode: "continuous"`）**:
  * 連続式巻き取り（`speed: 2.0` blocks/tick、SE `"step.chain"` を `4` tick ごとに再生）。
  * 外向き長さ差制限（`reelLengthDiffLimit.outward`）: `10.0` ブロック。これを超えて短くなった場合、`onLengthChanged` で巻き取り入力フラグ（`isReelingIn`）を解除する。
* **再使用**: 手動解除（格納アニメーションなし）。

## 3. 発射・着弾直後・巻き取り制御

* **自動余剰巻き取り（`autoTakeUp`）**:
  * 着弾直後 `15` tick の間、手動巻き取りが行われていない場合に限り、現在距離（下限 `1.5`m）へ向かって最大 `5.0` blocks/tick の速度でワイヤー長を自動短縮する。手動で巻き取りを始めるとキャンセルされる。
* **遠心力による巻き取り減速（`modifyReelSpeed`）**:
  * 巻き取り（`shorten`）中、ステアリング設定（`centrifugalReferenceAccel: 0.28`, `centrifugalMinRadius: 8.0`, 水平重み `1.0`, 垂直重み `0.3`）に基づく遠心力に応じて巻き取り速度を最小 `0.25` 倍（`minReelSpeedMultiplier`）まで減速させる。
* **失速停止（`stallReelStop`）**:
  * 巻き取り中にプレイヤーの速さが `0.1` blocks/tick 以下かつ距離差 `distance - currentLength >= 4.0 - 0.01` の状態が `4` tick 続くと、`currentLength` を `min(200, distance - 4.0)` に固定し、それ以上の巻き取りをブロックする（`isReelBlocked`）。

## 4. 物理・移動仕様

`calculateRigidVelocity`（`math.ts`）により、**たるみ時は自由運動、張り詰め時は非伸縮拘束 + ステアリング + 振り子ポンプ**を行う。

* **張り詰め判定**: `r >= ropeLength - 0.25`（`tautMargin: 0.25`）。
* **視線ステアリング（`enableSteering: true`, 巻き取り中かつ張り詰め時）**:
  * `requireADInput: true` のため、A/D 入力優先角（`adPriorityAngleDeg: 30`）に基づく横入力がある場合にステアリングが有効化される。
  * ステアリング加速度: エアロベスト装備時 `0.065`、非装備時 `0.05`（参照スイング距離 `30`m）。
  * 最大ステアリング速度: エアロベスト装備時 `2.2`、非装備時 `1.7` blocks/tick。
  * 巻き取り中の重力スケール: エアロベスト装備時 `0.8`、非装備時 `1.0`。
  * アンカーより上に滞在（`aboveAnchorTicks`、最大 `20` tick）すると上向きチルト効果が減衰し、アンカーより下に `4` tick 滞在すると `1` tick あたり `1` ずつ回復する。
* **振り子ポンプ（非接地・非巻き取り中、`isTaut` または内側スイングゾーン `2.0`m 内）**:
  * 移動入力に応じた接線加速を付与（エアロベスト装備時 `0.04`、非装備時 `0.015`）。
* **内側スイングゾーン（`innerSwingMargin: 2.0`）**:
  * 真下に近いほど（`radialWeight = max(0, -normal.y)^2`）、`vn > -0.45` のときに `innerBaumgarteFactor: 0.08`・`radialCorrectionGain: 0.7` で滑らかに弧を描くよう引き寄せる。
* **張り詰め拘束**: 予測距離が `ropeLength` を超える場合、`baumgarteFactor: 0.18` と `radialCorrectionGain: 0.7` で外向き動径速度をクランプする。

## 5. 描画・サウンド・HUD

* **ワイヤー描画（`RIGID_WIRE_STYLE`）**:
  * パーティクル: `"various_hookshot_addon:wire_rigid"`、`shapeMode: "sag"`（たるみ表現、`amplitude: 0.5`）、`stepDistance: 0.8`。
* **サウンド**: 発射 `"crossbow.shoot"`、着弾 `"place.chain"`、空振り `"dig.chain"`、巻き取り `"step.chain"`。
* **HUD（`formatHudText`）**:
  * `${distance}m / ${currentLength}m | 減衰:${decayPercent}% 効果:${effectPercent}%`（アンカー上滞在減衰とステアリング効果を表示）。

## 6. 実装ファイル一覧

* [type.ts](file:///C:/Users/user/.gemini/antigravity/worktrees/various-hookshot-addon/hookshot_design_docs_migration/src/modules/hookshot/hooks/rigid/type.ts)
* [config.ts](file:///C:/Users/user/.gemini/antigravity/worktrees/various-hookshot-addon/hookshot_design_docs_migration/src/modules/hookshot/hooks/rigid/config.ts)
* [math.ts](file:///C:/Users/user/.gemini/antigravity/worktrees/various-hookshot-addon/hookshot_design_docs_migration/src/modules/hookshot/hooks/rigid/math.ts)
* [runtime.ts](file:///C:/Users/user/.gemini/antigravity/worktrees/various-hookshot-addon/hookshot_design_docs_migration/src/modules/hookshot/hooks/rigid/runtime.ts)
* [index.ts](file:///C:/Users/user/.gemini/antigravity/worktrees/various-hookshot-addon/hookshot_design_docs_migration/src/modules/hookshot/hooks/rigid/index.ts)
