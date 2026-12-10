# サイクロンフックショット（cyclone）最新仕様書

> 実装コード（`src/modules/hookshot/hooks/cyclone/`）に基づく最新の仕様書です。
> 調整可能なパラメータ（射程・速度・半径・閾値・時間・SE など）の具体値は記載せず、`config.ts` を参照する形で記述しています。
> 装置を山なりに発射する前（即着弾していたとき）の仕様は [cyclone-hookshot-pre-ballistic-spec.md](../design/cyclone/cyclone-hookshot-pre-ballistic-spec.md) に残しています。

## 1. 基本仕様・定義

* **位置づけ**: 刺した場所を中心に渦を巻いて旋回し、**`Jump` で半径を絞って加速・上昇し、`Sneak` で速度を保持したまま中心の「目」に入って大砲のように射出**される旋回特化型フックショット。高速落下中は「受け止めサイクロン」になる。
* **識別子**: Hookshot ID `"cyclone"`（`CYCLONE_HOOKSHOT_ID`）、アイテム ID `"various_hookshot_addon:cyclone_hookshot"`（`itemTypeId`）。
* **発射・設置タイプ**: 発射 `"ballistic"`（山なり）、設置 `"block"`（ブロック）。タイプごとの共通の振る舞いは `src/modules/hookshot/README.md` の「発射・設置・解除」を参照。
* **射程**: 山なり発射（`system/ballistic-shot.ts`、`ballistic`）の飛翔時間だけで決まる。`maxDistance` は持たない（山なりタイプには書けない）。HUD に狙い先までの距離は出さない。起動する範囲は底面半径の上限 `physics.captureMaxRadius`。
* **アンカー・破壊検知**: 設置タイプ `"block"` なので着弾したブロックの中心に設置し、`onCycloneTick` 内で `isBlockGone` により毎 tick 破壊を監視する（コアのアンカー消失判定は使わない）。
* **クールダウン**: `"cyclone_hookshot"` カテゴリを使用。飛んでいる間（飛翔時間）、受け止めサイクロン・上昇気流の発動時、起動の減速に失敗したとき、大砲発射時（`cannonCooldownTicks`）に付与する。
* **耐久消費**: 解除時に `1` 消費（`consumeDurabilityOnDetach: true`）。外れ（範囲外の着弾を含む）は消費しない。
* **フックブレース・滑空**: 持ち替え中は Jump・Sneak を受け付けず、Shift 長押しで解除する（`brace`）。接続中はバニラのエリトラ展開を許可しない。

## 2. 接続・受け止めサイクロン（Fall Brake）

* **発射（`shotType: "ballistic"`）**: コアが山なりに発射する（即着弾しない）。飛んでいる間はクールタイムで撃てない。接続中の再使用は今までどおり回収（設置と回収は別の操作）。
* **着弾（`onCycloneBallisticLand`）**: 着弾した瞬間に、プレイヤーがアンカーから `captureMaxRadius` 以内にいれば、その瞬間に起動する（今までの「刺した瞬間」と同じ）。
* **範囲外に着弾**: `captureMaxRadius` より遠ければ外れとして扱い、着弾と同時に外れの音（`ballistic.missSoundId`）を鳴らして消える（耐久値は消費しない）。
* **受け止めサイクロン（`fallBrake`）**:
  * 起動した瞬間（着弾時）に、次のどちらかなら、落下の速さに関わらず通常接続せず即解除し、受け止めサイクロンを発動する（クールダウンは減速なら `fallBrake.cooldownTicks`、上昇気流は下記）。
    * プレイヤーがアンカーより上にいて、アンカーから見た仰角が `fallBrake.minElevationDeg` 以上
    * 足元に撃った：足の高さがアンカーの高さ − `footMaxBelow` より上で、アンカーまでの距離が `footMaxDistance` 以下（ブロックの端に立って足元を撃っても通常のサイクロンにならないように）
  * 足の高さがアンカーの高さ − `footMaxBelow` 以下の場合は短い不発エフェクト（`"cyclone.fallBrakeFizzle"`）のみ発生する。通常のサイクロンと同じくプレイヤーへ傾けた渦を `fizzleTicks` だけ描き、`fizzleDecelTicks` かけて下向き速度を `fizzleDecelRatio` 減らす（落下距離はリセットしない）。今の発動条件（上の2つ）はどちらも足がそれより上にあるので、実際には起きない。
  * 上方にいる場合はアンカー上に垂直台風（`"cyclone.fallBrake"`）を生成し、範囲内で毎 tick 減速を与え、落下速度が `fallBrake.successSpeed` 以下になると落下距離をリセットして終了する。
  * **上昇気流**: 発動した瞬間の下向きの速さが `fallBrake.updraftMaxFallSpeed` 以下（止まっている・ゆっくり落ちている）なら、減速の代わりに上昇気流（`"cyclone.updraft"`）を出す。
    * 上がる高さは「今の足の高さ + `updraftMinHeight`」と「真下の地面 + `updraftGroundHeight`」の高い方（真下 `updraftGroundHeight` 以内に地面がなければ前者）。`updraftSpeed`（上下方向の速度の変化は1tick `updraftAccel` まで）で真上へまっすぐ持ち上げる（水平方向は触らない、回転もしない）。目標との差が `updraftTolerance` 以下になったら放す（頂点から落ちる分の落下ダメージは受ける）。
    * 落下距離は発動した直後にリセットする。
    * 着地では終わらず、水中・ディメンション移動・`updraftMaxTicks` の時間切れで終わる。
    * クールタイムは `updraftCooldownTicks`。上昇気流を使った後、地面に着かずに空中でもう一度使ったときは `updraftChainCooldownTicks`（地面に着けば元に戻る）。
* **軸と回転方向**:
  * 渦軸 `axisNormal` はアンカーから見たプレイヤーの仰角に応じて傾き、着弾面に関わらず常に上向き Y 成分を持つ。
  * 回転方向は ① A/D 横入力（`strafeSpinDeadzone` 超）→ ② 接線速度（`tangentSpinDeadzone` 超）→ ③ 視線方向 → ④ `+1` の優先順で決まる。

## 3. 起動・旋回・大砲フェーズ

起動フェーズ（`brake` → `settle` → `spinup` → `rise`）の間は `Jump` / `Sneak` 入力が無視される。

1. **起動フェーズ**:
   * **`brake`**: 回転以外の速度を `startupBrakeMaxTicks` 内に急減速させる（収まらなければ `"startupFail"` で解除）。
     * 水平方向の速度の半径・軸方向の成分（と逆回りの成分）は「速さ × (1 − `startupBrakeRatio`) − `startupBrakeFixed`」で下げ、`startupStopSpeed` 未満で止まったとみなす。
     * y 方向の速度は別に「速度 × (1 − `startupFallBrakeRatio`)」で下げ、`startupFallStopSpeed` 以下で止まったとみなす（落下ダメージ対策）。
     * 両方止まったら `settle` へ進み、その時点で落下距離をリセットする。
     * 止めきれずに `"startupFail"` で解除したとき（速度超過）は、受け止めサイクロンと同じクールタイム（`fallBrake.cooldownTicks`）を付ける。
   * **`settle`**: 短時間の待機後、現在位置から初期半径・目標半径（`autoShrinkRatio`）・初速・自動上昇高さ（`autoLiftHeight`）を確定する。
   * **`spinup`**: 目標半径へ縮めながら回転を立ち上げ、`rise` フェーズへ移行する。
   * **`rise`**: 目標高度（台風の軸を基準にした高さ。起動した瞬間（着弾時）の高さ + `autoLiftHeight`。描画のリングの高さ。減速の間に沈んでも下げず、沈んだ分も上がって戻る）まで上がりきったら（差が `startupRiseTolerance` 以下）、`swirl` フェーズへ移行する。ここで初めて `Jump` / `Sneak` を受け付ける。
     * `spinup`・`rise` の間は、`startupRiseSpeed` の一定の速さで目標高度へ上げる（旋回中はバネ `heightSpring` と、ずれの蓄積 `heightIntegralGain`・`heightIntegralLeak`・`heightIntegralMaxSpeed` で近づける。バネだけでは目標高度より下で安定するずれが残るため）。HUD の `高さ` は、実際の高さと目標高度（リング）の差。
     * 回転を起動してから `startupRiseMaxTicks` 以内に上がりきらなければ、`"startupFail"` で解除する（ブロックに引っ掛かって上がれない場合など）。
2. **旋回フェーズ（`swirl`）**:
   * 角運動量保存 `v = L / r`（角速度上限 `maxOmega`）で旋回する。
   * **`Jump`**: 半径を少しずつ絞りつつ（最小 `minRadius`）、高さを上昇する（上限は初期半径に応じた台風の高さ `columnHeight`）。無入力時は `homeRadius` へ緩やかに戻る。
   * **`Sneak`（Shift）**: 現在の回転速度 `holdSpeed` を保持する。離すとその時点の速度で角運動量を再計算する。
   * **中心の目と大砲発射（`cannon`）**:
     * 目標半径が目の半径（`eyeRadius`, `eyeRatio` に基づく）以下かつ実半径が `eyeRadius * eyeEntryTolerance` 以下に入ると大砲発射（`CYCLONE_LAUNCH_EFFECT_ID = "cyclone.launch"`）へ移行し、フックは解除される。
     * 射出速度は `Sneak` 保持時等の回転速度と台風の大きさに応じて決まる（`launchSpeedCap` 上限）。

## 4. 解除条件と余韻エフェクト（`post-release.ts`）

* **吹っ飛び（`fling`）**: 目の外で回転速度が `critSpeed` に達すると強制解除。
* **壁衝突減衰（`wallDrain`）**: 意図速度に対して実速度が大きく落ちた状態が続き、`wallDetachSpeed` 以下になると解除。
* **底抜け（`bottomBreach`）**: 軸方向位置が底限（`bottomAxial - bottomBreachDepth`）を下回ると解除。
* **余韻エフェクト**:
  * **大砲飛行（`"cyclone.launch"`）**: Phase 1（`cannonHoldTicks`）は `axisNormal` 方向へ速度を維持し、終盤に旋回をフェードアウト（途中衝突で終了）。Phase 2 で抗重力と低空気抵抗を段階的に減衰させる。発射時に `cannonCooldownTicks` のクールタイムを付け、明けた後にフックショットを撃ったら、どの Phase でも大砲飛行を終える。全期間で慣性飛行を抑制する。
  * **接線スリング（`"cyclone.sling"`）**: `swirl` 中に手動解除（`manual` / `burstCharge`）し、一定以上の速度比がある場合に発動。数 tick の間 XZ 空気抵抗を軽減する。

## 5. 描画・サウンド・HUD

* **山なり発射の軌跡**: 飛んでいる装置は、通った順に点を残し、手前から描かれて手前から消える（予測線はない）。外れ（範囲外の着弾・何にも当たらない・奈落）では `ballistic.missSoundId` を鳴らす。
* **描画**: `ROD_WIRE_STYLE` の接続線、`CYCLONE_BLOCK_OUTLINE_STYLE` のブロック枠線、および速度比に応じて色が変わる螺旋渦パーティクル（`cyclone_vortex`）と頂点パーティクル（`cyclone_column_top`）を描画。
* **HUD（`formatCycloneHudText`）**: 起動中はフェーズと回転速度、旋回中は回転速度・閾値割合・予測結果（`吹飛` / `弱` / `大砲`）・速度保持状態（`保持中` / `通常`）を表示する。

## 6. 実装ファイル一覧

* [type.ts](../../../src/modules/hookshot/hooks/cyclone/type.ts)
* [config.ts](../../../src/modules/hookshot/hooks/cyclone/config.ts)
* [math.ts](../../../src/modules/hookshot/hooks/cyclone/math.ts)
* [runtime.ts](../../../src/modules/hookshot/hooks/cyclone/runtime.ts)
* [fall-brake.ts](../../../src/modules/hookshot/hooks/cyclone/fall-brake.ts)
* [post-release.ts](../../../src/modules/hookshot/hooks/cyclone/post-release.ts)
* [index.ts](../../../src/modules/hookshot/hooks/cyclone/index.ts)
