# ロッドフックショット（rod）最新仕様書

> 実装コード（`src/modules/hookshot/hooks/rod/` および `src/modules/hookshot/system/pole-snap.ts`）に基づく最新の仕様書です。
> 調整可能なパラメータ（射程・速度・閾値・時間・SE など）の具体値は記載せず、`config.ts` を参照する形で記述しています。

## 1. 基本仕様・定義

* **位置づけ**: 最も基本的な近〜中距離向けの**双方向剛体棒**フックショット。伸び縮みを許さない剛体拘束と、勢いよく突っ込むと折れるリスクを持つ。
* **識別子**: Hookshot ID `"rod"`（`ROD_HOOKSHOT_ID`）、アイテム ID `"various_hookshot_addon:rod_hookshot"`（`ROD_ITEM_ID`）。
* **発射・設置タイプ**: 発射 `"stance"`（構え）、設置 `"point"`（点）。タイプごとの共通の振る舞いは `src/modules/hookshot/README.md` の「発射・設置・解除」を参照。
* **射程・長さ**: 近〜中距離の射程（`config.ts` の `maxDistance` / `minRopeLength`）。
* **アンカー・破壊検知**: ブロック表面（`"surface"`）に刺さり、設置タイプ `"point"`（`placementType`）により支えが失われると自動解除される。
* **クールダウン**: `"rod_hookshot"` カテゴリを使用（折れ発生時などにクールダウンを付与。ブロック中 SE は `cooldownBlockedSoundId`）。
* **耐久消費**: 解除時に `1` 消費（コア規定）。
* **ケーパビリティ**: `ReelCapable`, `AirProbingCapable`, `RetractCapable`。

## 2. 操作・入力

* **使用（右クリック）**: 視線方向へ発射する。未着弾時は「構え（Air Probing）」状態で棒が自動伸長し、先端がブロックに届くと着弾する。
* **伸縮（`reelMode: "extend"`, `mode: "step"`）**: `Jump` / `Sneak` によるステップ式伸縮。連続入力するほど入力間隔が段階的に短くなる（`config.ts` の `reel`）。プレイヤーとの距離差には外向き・内向きともに上限がある（`reelLengthDiffLimit`）。
* **再使用**: 手動解除し、格納アニメーションを開始する。

## 3. 構え・格納（Air Probing / Retract）

* **構え（Air Probing）**: 短い初期長からステップ式で高速に自動伸長し、最短着弾距離以上でブロックに触れると着弾する（`config.ts` の `airProbing`）。
* **格納（Retract）**: 解除時（死亡・折れを除く）に余韻エフェクト `core.retract` としてステップ式に縮む（`config.ts` の `retract`）。

## 4. 物理・移動仕様

`initRodHookshot`（`index.ts`）で `motionSystem` に登録し、**双方向球面拘束・摩擦・一時浮遊**を行う。

1. 空中かつ非水中の着弾中は、一時浮遊（`rodLevitation`）を適用する（解除時にクリア）。
2. `HOOKSHOT_AIR_DRAG_SPEC` の空気抵抗を適用する。
3. 非接地時は予測速度の接線成分に対して摩擦を適用する（`physics.staticFriction` 以下なら接線速度を停止、それ以上なら `physics.kineticFriction` で毎 tick 減速）。
4. `sphereInside`（強さ `physics.insideStrength`）および `sphereOutside`（強さ `physics.outsideStrength`）の双方向球面拘束で自然長 `currentLength` を保つ。

## 5. 解除条件・ポール折れ（Pole Snap）

`pole-snap.ts` により、**着弾瞬間（`onAttach`）**にアンカーへ近づく向きの動径速度を判定する。

* **折れ判定**: 動径速度が `snap.radialSpeedThreshold` 以上なら即座に折れ状態とする。
* **折れ発動時の処理（`shouldDetach` / `onBeforeDetach`）**:
  * 格納アニメーションをスキップ（`skipRetract: true`）して即時解除する。
  * 落下距離をリセットし、`snap.cooldownTicks` のクールダウンを付与する。
  * 棒に沿った破片パーティクルと破壊音を発生させる（`snap.fragment` / `snap.materialSoundId`）。
  * **折れ後ブレーキ（`snap.brake`）**: 余韻エフェクト `core.poleSnapBrake` を開始し、着弾時の近づく向きの速度を数 tick に分けて段階的に打ち消す（着地・水中・ディメンション移動・新フック発射で終了し、終了時に落下距離をリセット）。

## 6. 描画・サウンド・HUD

* **ワイヤー描画（`ROD_WIRE_STYLE`）**: 直線（`"straight"`）の棒として描画。折れ閾値に対して一定割合以上の負荷がかかると応力警告（`snap.stressWarning`）が発動し、警告音とともに赤色方向へ補間してフェードする。
* **サウンド**: 発射・伸縮・構え・格納・折れの各 SE は `config.ts` を参照。
* **HUD**: コアの標準表示を使用。

## 7. 実装ファイル一覧

* [type.ts](file:///C:/Users/user/.gemini/antigravity/worktrees/various-hookshot-addon/hookshot_design_docs_migration/src/modules/hookshot/hooks/rod/type.ts)
* [config.ts](file:///C:/Users/user/.gemini/antigravity/worktrees/various-hookshot-addon/hookshot_design_docs_migration/src/modules/hookshot/hooks/rod/config.ts)
* [index.ts](file:///C:/Users/user/.gemini/antigravity/worktrees/various-hookshot-addon/hookshot_design_docs_migration/src/modules/hookshot/hooks/rod/index.ts)
* [pole-snap.ts](file:///C:/Users/user/.gemini/antigravity/worktrees/various-hookshot-addon/hookshot_design_docs_migration/src/modules/hookshot/system/pole-snap.ts)
