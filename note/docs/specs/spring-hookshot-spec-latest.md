# スライムバネフックショット（spring）最新仕様書

> 実装コード（`src/modules/hookshot/hooks/spring/`）に基づく最新の仕様書です。
> 調整可能なパラメータ（射程・速度・ばね定数・減衰・時間・SE など）の具体値は記載せず、`config.ts` を参照する形で記述しています。

## 1. 基本仕様・定義

* **位置づけ**: 伸び縮みだけでなく**曲げ方向にも復元力が働く**近〜中距離向けの双方向バネフックショット。ジャンプ台やクッション、軌道復帰に使える。
* **識別子**: Hookshot ID `"spring"`（`SPRING_HOOKSHOT_ID`）、アイテム ID `"various_hookshot_addon:spring_hookshot"`（`SPRING_ITEM_ID`）。
* **発射・設置タイプ**: 発射 `"stance"`（構え）、設置 `"point"`（点）。タイプごとの共通の振る舞いは `src/modules/hookshot/README.md` の「発射・設置・解除」を参照。
* **射程・長さ**: 近〜中距離の射程（`config.ts` の `maxDistance` / `minRopeLength`）。
* **アンカー・破壊検知**: ブロック表面（`"surface"`）に刺さり、設置タイプ `"point"`（`placementType`）により支えが失われると自動解除される。
* **クールダウン**: なし。
* **耐久消費**: 解除時に `1` 消費（コア規定）。
* **ケーパビリティ**: `ReelCapable`, `AirProbingCapable`, `RetractCapable`。

## 2. 操作・入力

* **使用（右クリック）**: 視線方向へ発射。未着弾時は構え（Air Probing）状態で連続伸長し、ブロックに届くと着弾する。
* **伸縮（`reelMode: "extend"`, `mode: "continuous"`）**:
  * 短縮・伸長でそれぞれ異なる速度を持つ連続式伸縮（`config.ts` の `reel`）。
  * 着弾直後の自動最小長伸長（`autoExtendToMin`）中は手動の巻き取り入力を受け付けない（`canHandleReelInput`）。
  * **短縮時の圧縮ブレーキ（`shortenCompressionBrake`）**: バネが圧縮しているほど短縮速度を減速させる。
  * **伸長時の外向き追従（`matchOutwardExtend: true`）**: 自然長より内側で外向きに動いているときは、プレイヤーの移動速度に合わせて伸長速度を引き上げる。
* **再使用**: 手動解除し、格納アニメーションへ移行する。

## 3. 構え・着弾自動伸長・格納

* **構え（Air Probing）**: 短い初期長から連続式で高速伸長し、最短着弾距離以上でブロックに触れると着弾する（`config.ts` の `airProbing`）。
* **着弾時自動伸長（`autoExtendToMin`）**: 着弾距離が `min(minRopeLength, maxDistance)` 未満の場合、`autoExtendToMin.speed` で最小長まで自動伸長する。
* **格納（Retract）**: 解除時（死亡を除く）に余韻エフェクト `core.retract` として連続式で縮む（`config.ts` の `retract`）。

## 4. 物理・移動仕様

`calculateSpringVelocity`（`math.ts`）により、**動径方向の双方向バネ**と**接線方向の曲げ復元バネ**の両方を計算する。

* **動径方向バネ**: 自然長との差 `stretch = r - naturalLength` に応じて引っ張り・押し出し力を発生させ、`physics.damping` で減衰する。
* **接線方向曲げ復元バネ**:
  * 基準軸（`bendingMode: "shot_angle"` により着弾時の初期方向 `initialDirection`、未設定時は面法線）からの角度 `theta` に応じて曲げひずみを算出し、基準軸へ戻す接線力を発生させる（`physics.bendingStiffness`, `bendingPower`）。
  * 横倒し時は過度な横加速を抑えるため最大加速度が `horizontalBendingMaxAccel` 側へ補間される。
  * 基準軸へ戻る向きの運動には `bendingReturnDampingMultiplier` で強い減衰がかかり、さらに短縮入力中は `shortenBendingDamping` により数 tick かけて減衰が強化される（暴れ防止）。
* **めり込み押し返し & 最大拘束長**: 基準軸・面法線の裏側に入り込んだ場合は `surfacePenetrationMultiplier` で押し返し、最大拘束長（`max(minConstraintLength, currentLength * constraintLengthMultiplier)`）を超えた場合は `baumgarteFactor` でクランプする。

## 5. 描画・サウンド・HUD

* **ワイヤー描画（`SPRING_WIRE_STYLE`）**: 螺旋バネ形状（`"spring"`）で描画し、着弾時方向を曲げ軸（`getWireAxis`）として傾ける。伸縮や距離に応じてリング半径・粒子サイズ・間隔が動的に変化する。
* **HUD（`formatSpringHudText`）**: `${distance}m / ${currentLength}m`（差がある場合は `(+X.Xm)` / `(-X.Xm)` を付記）。

## 6. 実装ファイル一覧

* [type.ts](file:///C:/Users/user/.gemini/antigravity/worktrees/various-hookshot-addon/hookshot_design_docs_migration/src/modules/hookshot/hooks/spring/type.ts)
* [config.ts](file:///C:/Users/user/.gemini/antigravity/worktrees/various-hookshot-addon/hookshot_design_docs_migration/src/modules/hookshot/hooks/spring/config.ts)
* [math.ts](file:///C:/Users/user/.gemini/antigravity/worktrees/various-hookshot-addon/hookshot_design_docs_migration/src/modules/hookshot/hooks/spring/math.ts)
* [runtime.ts](file:///C:/Users/user/.gemini/antigravity/worktrees/various-hookshot-addon/hookshot_design_docs_migration/src/modules/hookshot/hooks/spring/runtime.ts)
* [index.ts](file:///C:/Users/user/.gemini/antigravity/worktrees/various-hookshot-addon/hookshot_design_docs_migration/src/modules/hookshot/hooks/spring/index.ts)
