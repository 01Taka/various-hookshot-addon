# スライムバネフックショット（spring）最新仕様書

> 実装コード（`src/modules/hookshot/hooks/spring/`）に基づく最新の仕様書です。設計メモやコメントよりも実際の実装を優先して記載しています。

## 1. 基本仕様・定義

| 項目 | 実装値 | 参照 |
| --- | --- | --- |
| Hookshot ID | `"spring"` | `type.ts` (`SPRING_HOOKSHOT_ID`) |
| アイテム ID | `"various_hookshot_addon:spring_hookshot"` | `config.ts` (`SPRING_ITEM_ID`) |
| 最大射程 | `48` ブロック | `config.ts` (`maxDistance`) |
| 最小長 (`minRopeLength`) | `5.0` ブロック | `config.ts` |
| アンカーモード | `"surface"`（デフォルト） | コア規定 |
| クールダウンカテゴリ | なし | `config.ts` |
| アンカー破壊時自動解除 | `true` (`detachOnAnchorBroken`) | `config.ts` |
| 耐久消費 | 解除時に `1` 消費（コア規定） | コア規定 |
| ケーパビリティ | `ReelCapable`, `AirProbingCapable`, `RetractCapable` | `index.ts` |

## 2. 操作・入力

* **使用（右クリック）**: 視線方向へ発射。未着弾時は構え（Air Probing）状態で伸長し、ブロックに届くと着弾する。
* **巻き取り / 伸縮 (`reelMode: "extend"`, `mode: "continuous"`)**:
  * 短縮速度 `1.0` blocks/tick、伸長速度 `0.5` blocks/tick（`initialDelta: 0.0`）。
  * `autoExtendToMin` による自動伸長中（`isAutoExtendingToMin === true`）は手動の巻き取り入力を無効化する（`canHandleReelInput`）。
  * **短縮時の圧縮ブレーキ（`shortenCompressionBrake`）**: 圧縮量 `compression = currentLength - distance > 0` のとき、短縮速度を `max(0.25, 1 / (1 + 0.2 * compression))` 倍に減速する。
  * **伸長時の外向き追従（`matchOutwardExtend: true`）**: プレイヤーが自然長より内側で外向きに遠ざかっているとき、伸長速度を `max(baseSpeed, distance - prevDistance)` に引き上げて追従する。
* **再使用**: 手動解除し、格納アニメーションへ移行する。

## 3. 発射・着弾・構え・格納

* **構え（Air Probing）**:
  * 初期長 `2.0` ブロック、連続伸長 `speed: 4.0` blocks/tick（SE `"step.slime"` / `2` tick 間隔）。
  * 最短着弾距離 `0.5` ブロック、着弾 SE `"place.slime.big"`。
* **着弾時自動伸長（`autoExtendToMin`）**:
  * 着弾距離が `min(minRopeLength: 5.0, maxDistance: 48)` 未満の場合、毎 tick `2.0` blocks/tick で最小長 `5.0`m まで自動伸長する。
* **格納（Retract）**:
  * 連続式 `speed: 4.0` blocks/tick、SE `"step.slime"`（`2` tick 間隔）。

## 4. 物理・移動仕様

`calculateSpringVelocity`（`math.ts`）により、**動径方向の双方向バネ**と**接線方向の曲げ復元バネ**の両方を計算する。

### 4.1 動径方向バネ（伸び・縮み両対応）
* 有効ばね定数: `effectiveStiffness = 0.9 / max(naturalLength, 7.0)`（`stiffness: 0.9`, `minRadialDenominator: 7.0`）。
* `stretch = r - naturalLength` に対し、`min(effectiveStiffness * |stretch|, 10)`（`maxAcceleration: 10`）のバネ加速度と `damping: 0.01` の減衰を適用。

### 4.2 接線方向曲げ復元バネ
* 基準軸（`bendingMode: "shot_angle"`）: 着弾時の初期方向ベクトル `state.initialDirection`（未設定時は面法線 `state.normal`）を基準軸 `referenceAxis` とする。
* 基準軸からの角度 `theta` に応じて曲げひずみ `bendingStrain = (r * theta) / max(naturalLength, 3.0)` を算出し、`bendingStiffness: 1.8 * bendingStrain^2`（`bendingPower: 2`）で基準軸へ戻す接線力を発生させる。
* 横倒し時の最大加速度キャップ: `horizontalBendingMaxAccel: 0.24`（直立時は `maxAcceleration: 10` まで補間）。
* **曲げ減衰と短縮ブースト（`shortenBendingDamping`）**:
  * 基本曲げ減衰 `bendingDamping: 0.02`（基準軸へ戻る向き `tangentVel > 0` のときは `bendingReturnDampingMultiplier: 4.0` 倍）。
  * `shorten` 入力中は `8` tick（`rampUpTicks`）かけて `0.25`（`boostedDamping`）まで立ち上がり、入力停止後 `16` tick（`rampDownTicks`）かけて元の減衰へ戻る。

### 4.3 めり込み押し返し & 最大拘束長
* 基準軸または面法線の裏側（`dot(rVec, pushNormal) < 0`）に入り込んだ場合、`effectiveStiffness * 1.5`（`surfacePenetrationMultiplier: 1.5`）で押し返す。
* 最大拘束長 `maxLength = max(200, currentLength * 1.5)` を超えた場合は `baumgarteFactor: 0.15` で外向き速度をクランプする。

## 5. 描画・サウンド・HUD

* **ワイヤー描画（`SPRING_WIRE_STYLE`）**:
  * パーティクル: `"various_hookshot_addon:wire_spring"`、`shapeMode: "spring"`（4点リングの螺旋バネ形状、伸縮・距離スコアに応じてリング半径 `0.05`〜`0.8`・粒子サイズ `0.07`〜`0.22`・ステップ間隔 `0.25`〜`1.8` が動的変化）。
  * 曲げ基準軸 `getWireAxis` に着弾時方向 `initialDirection` を渡して描画を傾ける。
* **サウンド**: 発射 `"mob.slime.jump"`、構え/格納 `"step.slime"`、着弾 `"place.slime.big"`。
* **HUD（`formatSpringHudText`）**:
  * `${distance}m / ${currentLength}m`（差が `0.1`m 超の場合は ` (+X.Xm)` / ` (-X.Xm)` を付記）。

## 6. 実装ファイル一覧

* [type.ts](file:///C:/Users/user/.gemini/antigravity/worktrees/various-hookshot-addon/hookshot_design_docs_migration/src/modules/hookshot/hooks/spring/type.ts)
* [config.ts](file:///C:/Users/user/.gemini/antigravity/worktrees/various-hookshot-addon/hookshot_design_docs_migration/src/modules/hookshot/hooks/spring/config.ts)
* [math.ts](file:///C:/Users/user/.gemini/antigravity/worktrees/various-hookshot-addon/hookshot_design_docs_migration/src/modules/hookshot/hooks/spring/math.ts)
* [runtime.ts](file:///C:/Users/user/.gemini/antigravity/worktrees/various-hookshot-addon/hookshot_design_docs_migration/src/modules/hookshot/hooks/spring/runtime.ts)
* [index.ts](file:///C:/Users/user/.gemini/antigravity/worktrees/various-hookshot-addon/hookshot_design_docs_migration/src/modules/hookshot/hooks/spring/index.ts)
