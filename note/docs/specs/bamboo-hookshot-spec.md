# 竹ポールフックショット（bamboo）最新仕様書

> 実装コード（`src/modules/hookshot/hooks/bamboo/` および `src/modules/hookshot/system/pole-snap.ts`）に基づく最新の仕様書です。設計メモやコメントよりも実際の実装を優先して記載しています。

## 1. 基本仕様・定義

| 項目 | 実装値 | 参照 |
| --- | --- | --- |
| Hookshot ID | `"bamboo"` | `type.ts` (`BAMBOO_HOOKSHOT_ID`) |
| アイテム ID | `"various_hookshot_addon:bamboo_hookshot"` | `config.ts` (`BAMBOO_ITEM_ID`) |
| 最大射程 | `40` ブロック | `config.ts` (`maxDistance`) |
| 最小長 | `2.0` ブロック | `config.ts` (`minRopeLength`) |
| アンカーモード | `"surface"`（デフォルト） | コア規定 |
| クールダウンカテゴリ | `"bamboo_hookshot"` | `config.ts` (`cooldownCategory`) |
| クールダウン中 SE | `"random.break"` | `config.ts` (`cooldownBlockedSoundId`) |
| アンカー破壊時自動解除 | `true` (`detachOnAnchorBroken`) | `config.ts` |
| 耐久消費 | 解除時に `1` 消費（コア規定） | コア規定 |
| ケーパビリティ | `ReelCapable`, `AirProbingCapable`, `RetractCapable` | `index.ts` |

## 2. 操作・入力

* **使用（右クリック）**: 視線方向へ発射。未着弾時は構え（Air Probing）状態で伸長し、ブロックに届くと着弾する。
* **巻き取り / 伸縮 (`reelMode: "extend"`)**:
  * ステップ式（`mode: "step"`）、`stepLength: 2.0`。
  * 入力間隔: 初期 `7` tick → `1` tick ずつ短縮し最小 `2` tick、SE `"block.bamboo.place"`。
* **再使用**: 手動解除し、格納アニメーションへ移行する。

## 3. 発射・着弾・構え・格納

* **構え（Air Probing）**: 初期長 `2.0`、伸長 `stepLength: 4.0` / `intervalTicks: 1`、最短着弾距離 `1.5`、SE `"block.bamboo.place"`。
* **格納（Retract）**: `stepLength: 2.0` / `intervalTicks: 1`、SE `"block.bamboo.place"`。
* **着弾時速度ボーナス（`speedFlexBonus`）と空中使用記録**:
  * 空中使用記録（`countAirAttaches(..., "bamboo")`）を参照し、着地後の初回着弾（`airUses === 0`）か 2 回目以降（`airUses > 0`）かでプロファイルを切り替える。
  * アンカーへ向かう速度成分（`inwardXZ`, `inwardY`）に応じて自然長 `currentLength` を延長する（最大 `maxDistance: 40` まで）。
    * **初回 (`first`)**: `factorXZ: 14.0`, `factorY: 1.0`, `maxBonus: 10.0`
    * **2回目以降 (`repeat`)**: `factorXZ: 8.0`, `factorY: 0.5`, `maxBonus: 6.0`

## 4. 物理・移動仕様

`calculateBambooVelocity`（`math.ts`）により、**圧縮時はしなる弾性反発（棒高跳び）**、**伸張時は方向変換またはブレーキ**を行う。

### 4.1 圧縮時（`r < naturalLength`）
* **しなりバネ反発**:
  * `baseStiffnessFactor: 0.14` / `flexibility: 1.0` = `0.14`、`maxAcceleration: 12`、`damping: 0.02`。
  * 近づく向き（`vn > 0`）の反発加速度の `70%`（`tangentTransferRatio: 0.7`）を曲げ方向（`calculateBendDirection`）へ変換する。
  * **初回 (`first`)**: `horizontalPushScale: 0.35`（水平押し出しを抑える）、`disableUpwardDecay: true`（上向き減衰を無効化）。
  * **2回目以降 (`repeat`)**: `horizontalPushScale: 1.0`、上向き減衰あり（`threshold: 0.5`, `minScale: 0.25`, `exponent: 1.5`）。
* **底打ち剛体押し出し（`compression > maxCompression` = `5.0`）**:
  * 最大圧縮 `5.0` を超えた分に対して `bottomOutBaumgarteFactor: 0.2` で押し戻す。

### 4.2 伸張時（`r >= naturalLength`）
* **初回 (`first`) のみ方向変換（`conversion`）**: 伸び `stretch < 2.0` の間、外向き速度を減速（`radialDecel: 0.1 + outward * 0.15`）し、その `70%`（`toTangentRatio: 0.7`）を接線方向へ回す。
* **伸張ブレーキ（`brake`）**: 外向き速度を `outwardRetention: 0.55` 倍、水平速度を `0.9`（初回）/ `0.88`（2回目以降）倍に減衰させる（下向き Y 速度は維持）。

## 5. 解除条件・ポール折れ（Pole Snap）

* **過伸張による自動解除**:
  * 伸び `distance - currentLength` が初回 `4.0` ブロック以上、2回目以降 `2.5` ブロック以上に達すると自動解除する。
* **ポール折れ（`pole-snap.ts`）**:
  * 着弾時に重み付き動径速度（`horizontalWeight: 0.5`, `verticalWeight: 1.4`）が `radialSpeedThreshold: 3.1` 以上だと `state.willSnap = true` を予約する。
  * ロッドと異なり**着弾瞬間には折れず**、通常どおりしなった後、**底打ち（`currentLength - distance > 5.0`）した瞬間に折れる**。
  * 折れ時: `skipRetract: true` で即時解除、落下距離リセット、クールダウン `60` tick、破片パーティクル（緑 `{ r: 0.45, g: 0.82, b: 0.2 }`）+ `"block.bamboo.break"` + `"random.break"`。しなりで減速済みのため `brake`（追加減速）は行わない。

## 6. 描画・サウンド・HUD

* **ワイヤー描画（`BAMBOO_WIRE_STYLE`）**:
  * パーティクル: `"various_hookshot_addon:wire_bamboo"`、`shapeMode: "bent"`、`amplitude: 0.85`、`stepDistance: 0.4`、色 `{ r: 0.45, g: 0.82, b: 0.2, a: 1.0 }`。
  * **応力警告**: 閾値の `50%` 以上で `"block.bamboo.hit"`（ピッチ `0.65`〜`1.15`）と赤色補間（`fadeTicks: 8`）。
* **ピン張り SE（`tautSound`）**: 圧縮状態から自然長以上に戻った瞬間に `"block.bamboo.hit"`（ピッチ `1.5`、音量 `2.5`）を再生。
* **サウンド**: 発射 `"block.bamboo.step"`、解除 `"block.bamboo.break"`。
* **HUD**: コアの標準表示を使用。

## 7. 実装ファイル一覧

* [type.ts](file:///C:/Users/user/.gemini/antigravity/worktrees/various-hookshot-addon/hookshot_design_docs_migration/src/modules/hookshot/hooks/bamboo/type.ts)
* [config.ts](file:///C:/Users/user/.gemini/antigravity/worktrees/various-hookshot-addon/hookshot_design_docs_migration/src/modules/hookshot/hooks/bamboo/config.ts)
* [math.ts](file:///C:/Users/user/.gemini/antigravity/worktrees/various-hookshot-addon/hookshot_design_docs_migration/src/modules/hookshot/hooks/bamboo/math.ts)
* [runtime.ts](file:///C:/Users/user/.gemini/antigravity/worktrees/various-hookshot-addon/hookshot_design_docs_migration/src/modules/hookshot/hooks/bamboo/runtime.ts)
* [index.ts](file:///C:/Users/user/.gemini/antigravity/worktrees/various-hookshot-addon/hookshot_design_docs_migration/src/modules/hookshot/hooks/bamboo/index.ts)
