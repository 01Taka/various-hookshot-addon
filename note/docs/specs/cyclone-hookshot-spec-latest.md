# サイクロンフックショット（cyclone）最新仕様書

> 実装コード（`src/modules/hookshot/hooks/cyclone/`）に基づく最新の仕様書です。
> 調整可能なパラメータ（射程・速度・半径・閾値・時間・SE など）の具体値は記載せず、`config.ts` を参照する形で記述しています。

## 1. 基本仕様・定義

* **位置づけ**: 刺した場所を中心に渦を巻いて旋回し、**`Jump` で半径を絞って加速・上昇し、`Sneak` で速度を保持したまま中心の「目」に入って大砲のように射出**される旋回特化型フックショット。高速落下中は「受け止めサイクロン」になる。
* **識別子**: Hookshot ID `"cyclone"`（`CYCLONE_HOOKSHOT_ID`）、アイテム ID `"various_hookshot_addon:cyclone_hookshot"`（`itemTypeId`）。
* **射程**: 山なり発射（`system/ballistic-shot.ts`、`ballistic`）の飛翔時間だけで決まる。`maxDistance` は使わない。起動する範囲は底面半径の上限 `physics.captureMaxRadius`。
* **アンカー・破壊検知**: `"blockCenter"` モードでブロック中心に設置し、`onCycloneTick` 内で `isBlockGone` により毎 tick 破壊を監視する。
* **クールダウン**: `"cyclone_hookshot"` カテゴリを使用（受け止めサイクロン発動時などに付与）。
* **耐久消費**: 解除時に `1` 消費（`consumeDurabilityOnDetach: true`）。待機中のまま回収・解除したときは消費しない（`dormant`）。外れも消費しない。

## 2. 接続・受け止めサイクロン（Fall Brake）

* **発射（`customCycloneShot`）**: 山なりに発射する（即着弾しない）。飛んでいる間はクールタイムで撃てない。接続中の再使用は今までどおり回収（設置と回収は別の操作）。
* **着弾（`onCycloneBallisticLand`）**: 着弾した瞬間に、プレイヤーがアンカーから `captureMaxRadius` 以内にいれば、その瞬間に起動する（今までの「刺した瞬間」と同じ）。
* **待機中（範囲外に置いた）**: `captureMaxRadius` より遠ければ、待機中（`dormant`）として置く。
  * 渦・枠線は描くが、効果はない（モーションを与えない、エリトラのジャンプ制限・空中使用記録もしない）。HUD は `待機中（範囲外）` と距離を表示する。
  * 毎 tick、起動したときと同じ計算で状態を作り直し、渦をプレイヤーへ向ける。真上・真下を通って軸が急に倒れるときだけ、1 tick に `cycloneRender.dormantAxisMaxTurnPerTick` までで追いかける。
  * `captureMaxRadius` 以内に入った瞬間に、その瞬間の位置・速度・視線（軸・回転方向・初期速度・底面半径）で起動する。地上・空中を問わない。アンカーの真上寄りなら受け止めサイクロンになる。
  * 待機中のまま回収したときは、耐久値を消費せず、手動解除の余韻（風の余韻）もない。
* **受け止めサイクロン（`fallBrake`）**:
  * 起動した瞬間（着弾時、または待機中から範囲に入った時）に、プレイヤーがアンカーより上にいて、アンカーから見た仰角が `fallBrake.minElevationDeg` 以上なら、落下の速さに関わらず通常接続せず即解除し、`fallBrake.cooldownTicks` のクールダウンを付与して受け止めサイクロンを発動する。
  * プレイヤーがアンカー以下の高さにいる場合は短い不発エフェクト（`"cyclone.fallBrakeFizzle"`）のみ発生（今の発動条件はアンカーより上なので、実際には起きない）。
  * 上方にいる場合はアンカー上に垂直台風（`"cyclone.fallBrake"`）を生成し、範囲内で毎 tick 減速を与え、落下速度が `fallBrake.successSpeed` 以下になると落下距離をリセットして終了する。
  * **上昇気流**: 発動した瞬間の下向きの速さが `fallBrake.updraftMaxFallSpeed` 以下（止まっている・ゆっくり落ちている）なら、減速の代わりに上昇気流（`"cyclone.updraft"`）を出す。発動した時の足の高さから `updraftHeight` 上まで、`updraftSpeed`（上下方向の速度の変化は1tick `updraftAccel` まで）で真上へまっすぐ持ち上げる（水平方向は触らない、回転もしない）。目標との差が `updraftTolerance` 以下になったら落下距離をリセットして放す。着地では終わらず、水中・ディメンション移動・`updraftMaxTicks` の時間切れで終わる。クールタイムは受け止めと同じ。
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
   * **`rise`**: 目標高度（台風の軸を基準にした高さ。起動した瞬間（着弾時・待機中から範囲に入った時）の高さ + `autoLiftHeight`。描画のリングの高さ。減速の間に沈んでも下げず、沈んだ分も上がって戻る）まで上がりきったら（差が `startupRiseTolerance` 以下）、`swirl` フェーズへ移行する。ここで初めて `Jump` / `Sneak` を受け付ける。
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
  * **大砲飛行（`"cyclone.launch"`）**: Phase 1（`cannonHoldTicks`）は `axisNormal` 方向へ速度を維持し、終盤に旋回をフェードアウト（途中衝突で終了）。Phase 2 で抗重力と低空気抵抗を段階的に減衰させる。Phase 1 中は他フック使用をブロックし、全期間で慣性飛行を抑制する。
  * **接線スリング（`"cyclone.sling"`）**: `swirl` 中に手動解除（`manual` / `burstCharge`）し、一定以上の速度比がある場合に発動。数 tick の間 XZ 空気抵抗を軽減する。

## 5. 描画・サウンド・HUD

* **描画**: `ROD_WIRE_STYLE` の接続線、`CYCLONE_BLOCK_OUTLINE_STYLE` のブロック枠線、および速度比に応じて色が変わる螺旋渦パーティクル（`cyclone_vortex`）と頂点パーティクル（`cyclone_column_top`）を描画。
* **HUD（`formatCycloneHudText`）**: 起動中はフェーズと回転速度、旋回中は回転速度・閾値割合・予測結果（`吹飛` / `弱` / `大砲`）・速度保持状態（`保持中` / `通常`）を表示する。

## 6. 実装ファイル一覧

* [type.ts](file:///C:/Users/user/.gemini/antigravity/worktrees/various-hookshot-addon/hookshot_design_docs_migration/src/modules/hookshot/hooks/cyclone/type.ts)
* [config.ts](file:///C:/Users/user/.gemini/antigravity/worktrees/various-hookshot-addon/hookshot_design_docs_migration/src/modules/hookshot/hooks/cyclone/config.ts)
* [math.ts](file:///C:/Users/user/.gemini/antigravity/worktrees/various-hookshot-addon/hookshot_design_docs_migration/src/modules/hookshot/hooks/cyclone/math.ts)
* [runtime.ts](file:///C:/Users/user/.gemini/antigravity/worktrees/various-hookshot-addon/hookshot_design_docs_migration/src/modules/hookshot/hooks/cyclone/runtime.ts)
* [fall-brake.ts](file:///C:/Users/user/.gemini/antigravity/worktrees/various-hookshot-addon/hookshot_design_docs_migration/src/modules/hookshot/hooks/cyclone/fall-brake.ts)
* [post-release.ts](file:///C:/Users/user/.gemini/antigravity/worktrees/various-hookshot-addon/hookshot_design_docs_migration/src/modules/hookshot/hooks/cyclone/post-release.ts)
* [index.ts](file:///C:/Users/user/.gemini/antigravity/worktrees/various-hookshot-addon/hookshot_design_docs_migration/src/modules/hookshot/hooks/cyclone/index.ts)
