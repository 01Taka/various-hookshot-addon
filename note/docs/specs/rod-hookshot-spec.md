# ロッドフックショット（rod）最新仕様書

> 実装コード（`src/modules/hookshot/hooks/rod/` および `src/modules/hookshot/system/pole-snap.ts`）に基づく最新の仕様書です。設計メモやコメントよりも実際の実装を優先して記載しています。

## 1. 基本仕様・定義

| 項目 | 実装値 | 参照 |
| --- | --- | --- |
| Hookshot ID | `"rod"` | `type.ts` (`ROD_HOOKSHOT_ID`) |
| アイテム ID | `"various_hookshot_addon:rod_hookshot"` | `config.ts` (`ROD_ITEM_ID`) |
| 最大射程 | `42` ブロック | `config.ts` (`maxDistance`) |
| 最小長 | `2.0` ブロック | `config.ts` (`minRopeLength`) |
| アンカーモード | `"surface"`（デフォルト） | コア規定 |
| クールダウンカテゴリ | `"rod_hookshot"` | `config.ts` (`cooldownCategory`) |
| クールダウン中 SE | `"random.break"` | `config.ts` (`cooldownBlockedSoundId`) |
| アンカー破壊時自動解除 | `true` (`detachOnAnchorBroken`) | `config.ts` |
| 耐久消費 | 解除時に `1` 消費（コア規定） | コア規定 |
| ケーパビリティ | `ReelCapable`, `AirProbingCapable`, `RetractCapable` | `index.ts` |

## 2. 操作・入力

* **使用（右クリック）**: 視線方向へ発射する。未着弾時は「構え（Air Probing）」状態で棒が自動伸長し、先端がブロックに届くと着弾する。
* **巻き取り / 伸縮 (`reelMode: "extend"`)**:
  * `Jump` / `Sneak` によるステップ式伸縮（`mode: "step"`）。
  * 1ステップの長さ: `2.0` ブロック。
  * 入力間隔: 初期 `7` tick → 連続入力で `1` tick ずつ短縮し、最小 `2` tick（`intervalDecayTicks: 1`）。
  * 長さ差制限（`reelLengthDiffLimit`）: 外向き・内向きともに `4.0` ブロック。
* **再使用**: 手動解除（`manual`）し、格納アニメーションを開始する。

## 3. 発射・構え・格納（Air Probing / Retract）

* **構え（Air Probing）**:
  * 初期長: `2.0` ブロック
  * 伸長: ステップ式（`stepLength: 4.0`, `intervalTicks: 1`, SE: `"place.wood"`）
  * 最短着弾距離（`minHitDistance`）: `1.5` ブロック
  * 着弾時 SE: `"place.wood"`
* **格納（Retract）**:
  * 解除時（死亡・折れを除く）に余韻エフェクト `core.retract` として実行。
  * ステップ式（`stepLength: 2.0`, `intervalTicks: 1`, SE: `"place.wood"`）。

## 4. 物理・移動仕様

`calculateRodVelocity`（`math.ts`）による**双方向剛体棒**拘束を行う（伸び・縮み両方を禁止し、設定長 `rodLength` へ保つ）。

1. アンカーからプレイヤーへの単位方向ベクトル `normal` と距離 `r` を算出（`r < EPSILON` なら処理しない）。
2. 現在の速度と動的空気抵抗（`getAirDrag(speed)`）から次 tick の自由運動予測速度 `vPred` を計算。
3. `vPred` を動径成分 `vn` と接線成分 `vt` に分解する。
4. 距離誤差 `error = r - rodLength` に対し、Baumgarte 補正目標動径速度 `targetRadialSpeed = -error * 0.15`（`baumgarteFactor: 0.15`）を算出。
5. 目標速度 `vt + normal * targetRadialSpeed` をインパルスへ変換して適用する。

## 5. 解除条件・ポール折れ（Pole Snap）

`pole-snap.ts` を使用し、**着弾瞬間（`onAttach`）**にアンカーへ近づく向きの動径速度を判定する。

* **折れ判定閾値（`radialSpeedThreshold`）**: `1.2` blocks/tick（水平・垂直ウェイトはともにデフォルト `1.0`）。
* **折れ発動時の処理（`shouldDetach` / `onBeforeDetach`）**:
  * 格納アニメーションを行わず（`skipRetract: true`）、`"random.break"` で即時解除する。
  * 落下距離をリセット（`resetFallDistance`）。
  * クールダウン `24` tick を `"rod"` に付与。
  * 破片パーティクル `"various_hookshot_addon:pole_fragment"`（茶色 `{ r: 0.58, g: 0.36, b: 0.16 }`、最大 `12`m、1m あたり `2` 個）と破壊音 `"dig.wood"` を再生。
  * **折れ後ブレーキ（`brake`）**: 余韻エフェクト `core.poleSnapBrake` を開始し、着弾時の近づく向きの速度を `4` tick かけて `25%` ずつ打ち消す（終了時・着地・水中・ディメンション移動・新フック発射で解除し、終了時に落下距離をリセット）。

## 6. 描画・サウンド・HUD

* **ワイヤー描画（`ROD_WIRE_STYLE`）**:
  * パーティクル: `"various_hookshot_addon:wire_rod"`（直線 `"straight"`、`stepDistance: 0.5`、色 `{ r: 0.58, g: 0.36, b: 0.16, a: 1.0 }`）
  * **応力警告（`stressWarning`）**: 着弾時・毎 tick で折れ閾値の `50%`（`minRatio: 0.5`）以上の負荷がかかると、`"hit.wood"`（ピッチ `0.7`〜`1.3`、音量 `1.5`）を鳴らし、色を赤 `{ r: 1.0, g: 0.06, b: 0.06 }` 方向へ最大 `0.65` の重みで補間し、`8` tick かけて元の色へ戻す。
* **サウンド**: 発射 `"step.wood"`、巻き取り/構え/格納 `"place.wood"`、折れ `"random.break"` + `"dig.wood"`。
* **HUD**: コアの標準表示を使用（固有の `formatHudText` なし）。

## 7. 実装ファイル一覧

* [type.ts](file:///C:/Users/user/.gemini/antigravity/worktrees/various-hookshot-addon/hookshot_design_docs_migration/src/modules/hookshot/hooks/rod/type.ts)
* [config.ts](file:///C:/Users/user/.gemini/antigravity/worktrees/various-hookshot-addon/hookshot_design_docs_migration/src/modules/hookshot/hooks/rod/config.ts)
* [math.ts](file:///C:/Users/user/.gemini/antigravity/worktrees/various-hookshot-addon/hookshot_design_docs_migration/src/modules/hookshot/hooks/rod/math.ts)
* [index.ts](file:///C:/Users/user/.gemini/antigravity/worktrees/various-hookshot-addon/hookshot_design_docs_migration/src/modules/hookshot/hooks/rod/index.ts)
* [pole-snap.ts](file:///C:/Users/user/.gemini/antigravity/worktrees/various-hookshot-addon/hookshot_design_docs_migration/src/modules/hookshot/system/pole-snap.ts)
