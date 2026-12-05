# ボーンフックショット（bone）最新仕様書

> 実装コード（`src/modules/hookshot/hooks/bone/`）に基づく最新の仕様書です。設計メモ（v1/v2）やコメントよりも実際の実装を優先して記載しています。
> ※ `bone/mode.ts` の `boneHookshotSettings` は `runtime.ts` / `index.ts` から参照されておらず、実際の挙動はすべて `runtime.ts` の実装に従います。

## 1. 基本仕様・定義

| 項目 | 実装値 | 参照 |
| --- | --- | --- |
| Hookshot ID | `"bone"` | `type.ts` (`BONE_HOOKSHOT_ID`) |
| アイテム ID | `"various_hookshot_addon:bone_hookshot"` | `config.ts` (`BONE_ITEM_ID`) |
| 最大射程 | `80` ブロック | `config.ts` (`BONE_MAX_DISTANCE`) |
| 最小構成長 (`minRange`) | `9` ブロック（骨1本最小 `3.0` ブロック） | `config.ts` (`BONE_CONFIG.minRange`) |
| アンカーモード | `"surface"`（デフォルト） | コア規定 |
| クールダウンカテゴリ | なし | `index.ts` |
| アンカー破壊時自動解除 | `true` (`detachOnAnchorBroken`) | `config.ts` |
| 耐久消費 | `true` (`consumeDurabilityOnDetach`) + 骨折れ時も `1` 消費 | `config.ts`, `runtime.ts` |
| ケーパビリティ | `RetractCapable`（巻き取り `canHandleReelInput` は常に `false`） | `index.ts` |

## 2. 構造・発射・展開（Deploy）

* **発射（`handleBoneCustomShot`）**:
  * 視線方向へ最大 `80`m レイキャストし、非液体・非通過ブロックに即着弾する（空振り時は発射されない）。
  * 着弾距離 `d` に応じて骨の本数 `boneCount` を決定する:
    * `d < 40`m: **3本**（`BONE_COUNT = 3`）
    * `d >= 40`m: **4本**（`fourBoneMinDistance: 40`）
  * 骨1本の長さ `boneLength = max(d, 9) / boneCount`。
  * 初期展開本数 `deployedBones = min(boneCount, max(1, ceil(d / boneLength - 1e-3)))`。
  * **展開待ち（`isDeploying`）**: 未展開の骨がある場合、または `boneLength * deployedBones - d >= 0.5` の場合に展開状態から始まる。`5` tick ごと（`deployIntervalTicks: 5`）に 1 本ずつ展開され（SE `"place.bone_block"`）、すべて展開されて距離に達すると全関節固定状態（`lockCount = boneCount`, `nextRotateJoint = 1`）へ移行する。
* **展開中の詰まりによる骨折れ（`breakBones`）**:
  * 展開長に `0.5`m 以上届いておらず（`stuckGap`）、距離の増加も `0.05`m 未満（`stuckProgress`）の状態が、展開猶予（`stuckGraceTicks: 1`）を除いて `3` tick（`stuckTicksToBreak`）続くと骨が折れる。
  * 折れ時: 全関節・先端に `"minecraft:critical_hit_emitter"` を生成し、`"random.break"` を再生、耐久を 1 消費し、格納なしで即時解除する。

## 3. 操作・関節ステートマシン

`Jump` と `Sneak` はどちらもエッジ入力（押しっぱなし不可）で判定され、展開中（`isDeploying`）は無効。

### 3.1 全関節固定状態（`lockCount >= boneCount`）
* **プレイヤー固定**: 先端位置 `tip` へ `holdGain: 0.5` の速度追従で空中固定する。
* **`Jump`（クールダウン `5` tick）**:
  * `nextRotateJoint` 番目（`1`〜`boneCount - 1`）の関節を視線方向へ向けて回転させる（ロドリゲス回転、最大角 `135°`、参照距離 `7.5`m、`6` tick かけて補間）。回転完了ごとに `nextRotateJoint` が 1 つ先端側へ進む（最大 `boneCount - 1`）。SE `"hit.bone_block"`。
* **`Sneak`（Shift）**:
  * 先端のみ段階（`nextRotateJoint >= boneCount - 1`）の場合: 最後の関節だけ解放し**先端振り子**（`lockCount = boneCount - 1`）へ移行（SE `"step.bone_block"`）。
  * それ以外の場合: `resetToWholePendulum` により `lockCount = 1`（J1 支点）へ解放し、`nextRotateJoint = 1` に戻す（Shift クールダウン `20` tick、直後の Jump クールダウン `10` tick）。

### 3.2 振り子状態（`lockCount < boneCount`）
* **振り子物理**: 支点 `pivot`（`lockCount === 0` ならアンカー、それ以外は `joints[lockCount - 1]`）を中心に、弦長 `chord = distance(pivot, tip)` の剛体棒物理（`calculateRodVelocity`, `baumgarteFactor: 0.2`）で運動し、自由な骨がプレイヤーに追従して回転する。
* **`Jump`（クールダウン `5` tick）**:
  * 先端振り子段階なら最後の関節を回転させて全固定へ戻る。
  * それ以外は `lockCount + 1` の関節を固定する（ただし新しい弦長 `chord` が `1.5`m `minChord` 以上ある場合のみ成功）。全固定に達すると `nextRotateJoint = 1` にリセット。
* **`Sneak`（`lockCount > 1` のとき）**: `lockCount = 1`（全体振り子）へ戻す。

## 4. 格納アニメーション（Retract）

* 解除時に余韻エフェクト `core.retract` を実行する。
* `mode: "step"`, `stepLength: 1`, `intervalTicks: 2`, SE `"hit.bone_block"`。
* ステップ数は `getRetractStepCount` により現在展開されている本数 `deployedBones` が使われる。

## 5. 描画・サウンド・HUD

* **カスタム描画（`renderBoneHookshot`）**:
  * 粒子 `"various_hookshot_addon:wire_bone"`（`stepDistance: 0.55`, `baseParticleSize: 0.155`）で各骨を描画し、節目に 4 つのノブ粒子（`BONE_KNOB_OFFSET: 0.19`, `BONE_KNOB_SIZE: 0.26`）を配置。
  * 色分け: 展開中・振り子側の骨は青灰色 `BONE_PENDULUM_COLOR`、固定済み根元側は白骨色 `BONE_COLOR_W`、回転・先端側は琥珀色 `BONE_COLOR_A`。
  * 関節回転中は残像ポイント（`BONE_AFTERIMAGE_SIZE: 0.1`）を描画。
* **サウンド**: 発射/展開 `"place.bone_block"`、固定/回転/格納 `"hit.bone_block"`、解除 `"step.bone_block"` / `"dig.bone_block"`、骨折れ `"random.break"`。
* **HUD（`formatBoneHudText`）**:
  * 展開中: `[展開 {deployedBones}/{boneCount}] {chord}m`
  * 全固定: `[{固定状態|回転状態} 次:{A|J1..}] {chord}m`
  * 振り子 (`lockCount <= 1`): `[振り子] {chord}m`
  * 先端振り子: `[先端振り子] {chord}m`
  * 中間固定: `[固定 {lockCount}/{boneCount}] {chord}m`

## 6. 実装ファイル一覧

* [type.ts](file:///C:/Users/user/.gemini/antigravity/worktrees/various-hookshot-addon/hookshot_design_docs_migration/src/modules/hookshot/hooks/bone/type.ts)
* [config.ts](file:///C:/Users/user/.gemini/antigravity/worktrees/various-hookshot-addon/hookshot_design_docs_migration/src/modules/hookshot/hooks/bone/config.ts)
* [math.ts](file:///C:/Users/user/.gemini/antigravity/worktrees/various-hookshot-addon/hookshot_design_docs_migration/src/modules/hookshot/hooks/bone/math.ts)
* [runtime.ts](file:///C:/Users/user/.gemini/antigravity/worktrees/various-hookshot-addon/hookshot_design_docs_migration/src/modules/hookshot/hooks/bone/runtime.ts)
* [mode.ts](file:///C:/Users/user/.gemini/antigravity/worktrees/various-hookshot-addon/hookshot_design_docs_migration/src/modules/hookshot/hooks/bone/mode.ts)
* [index.ts](file:///C:/Users/user/.gemini/antigravity/worktrees/various-hookshot-addon/hookshot_design_docs_migration/src/modules/hookshot/hooks/bone/index.ts)
