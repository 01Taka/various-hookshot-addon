# 伸縮ロープフックショット（elastic）最新仕様書

> 実装コード（`src/modules/hookshot/hooks/elastic/`）に基づく最新の仕様書です。
> 調整可能なパラメータ（射程・速度・ばね定数・閾値・時間・SE など）の具体値は記載せず、`config.ts` を参照する形で記述しています。

## 1. 基本仕様・定義

* **位置づけ**: 長射程で引っ張り力を溜め、離した瞬間に**パチンコのように高速射出**するゴム紐フックショット。
* **識別子**: Hookshot ID `"elastic"`（`ELASTIC_HOOKSHOT_ID`）、アイテム ID `"various_hookshot_addon:elastic_hookshot"`（`ELASTIC_ITEM_ID`）。
* **発射・設置タイプ**: 発射 `"instant"`（即着弾）、設置 `"point"`（点）。タイプごとの共通の振る舞いは `src/modules/hookshot/README.md` の「発射・設置・解除」を参照。
* **射程**: 長射程（`config.ts` の `maxDistance` / `minRopeLength`）。
* **アンカー・猶予・破壊検知**: 設置タイプ `"point"`（`placementType`）なのでブロック表面の点に刺さり、点に接するブロックがすべてなくなると自動で解除される（`reason: "anchorBroken"`）。外れたときは長押しの間レイキャストを続ける（`holdRaycast`）。
* **クールダウン**: なし。
* **耐久消費**: 解除時に `1` 消費（コア規定）。
* **ケーパビリティ**: `ReelCapable`, `HoldRaycastCapable`。

## 2. 操作・入力とチャージ

* **使用（右クリック）**: 視線方向へ発射。外れても右クリックを押している間は視線方向へのレイキャストを続け（`holdRaycast: true`）、着弾せずに離すと `missSoundId` を鳴らす。
* **巻き取り・チャージ（`reelMode: "shorten"`, `mode: "continuous"`）**:
  * `Jump` でチャージ（短縮）、`Sneak` で伸長する。`adjustReelInput` により、射出中（`isChargeReleasing`）は `Jump` 入力を無視し（射出が終わるまで再チャージできない）、`Sneak` 押下・同時押しではチャージ状態（`isReelingIn`）を解除しない（`keepReelingIn`。チャージを保ったまま伸び量を緩められる）。
  * 自然長 `currentLength` を短縮し、`minRopeLength` に達した後の余剰短縮分は `state.extraCharge`（追加チャージ）として蓄積する（伸長時は `extraCharge` から先に消費）。
  * **チャージ速度補正（`modifyElasticReelSpeed`）**: たるみ中（距離が自然長以下）はたるみ量に応じて `reel.speed` から `slackReelSpeed` まで高速化し、さらに距離（`distanceReelSpeed` の `minDistance`〜`maxDistance`）に応じて `maxSpeed` まで速くなる。空中使用記録に `"elastic.airLaunch"` がある空中連続使用時は、距離補正の代わりに `chargeSpeedBoost`（`airChainMinSpeed`〜`airChainMaxSpeed`）を下限としてさらに高速チャージされる。
* **リリース射出**: チャージ入力を離す、またはチャージ中に手動解除（再使用 / バーストチャージ。`HookshotSystem.isManualRelease`）するとパチンコ射出が発動する。手動解除の場合はフックを外したうえで射出の初速だけを与える。持ち替え・過伸張による切断などでは射出しない。

## 3. パチンコ射出ステートマシンと空中使用記録

* **有効伸び量**: `stretch = max(0, distance - currentLength) + extraCharge`。
* **リリース遷移（`onElasticTick` / `onElasticBeforeDetach`）**:
  * チャージ終了時、`stretch <= release.minStretch` なら射出せず、`currentLength` を範囲内に収めて `extraCharge` をリセットする。
  * `stretch > release.minStretch` なら射出状態へ移行し、空中使用記録に `"elastic.airLaunch"` を記録して射出 SE を鳴らす。
* **射出終了条件**: 自然長以下へ到達、または最低飛行時間（`minFlightTicks`）経過後の失速（アンカーへ近づく速さが `stallApproachSpeed` 以下の状態が `maxStallTicks` 継続）・着地・最大飛行時間（`maxReleaseTicks`）経過で終了する。自然長以下への到達以外で終わったときは、自然長を現在距離（`minRopeLength`〜`maxDistance` に収める）に合わせる。

## 4. 物理・移動仕様

`contributeElasticMotion`（`math.ts`）で `motionSystem` へ出力し、有効自然長 `naturalLength - extraCharge` を基準に 3 つのモードで動作する。距離が有効自然長以下のときは何も与えない（自由運動）。伸びているときは標準の空気抵抗と、半径 `max(minConstraintLength, 自然長 × constraintLengthMultiplier)` の `sphereInside` 拘束がかかる。

1. **射出ティック（`calculateElasticLaunchVelocity`）**: アンカー方向に上向きバイアス（`release.upwardBias`）と A/D 横入力による横曲げ（最大 `maxLateralAngleDeg`）を加えた方向へ、伸び量に応じた初速（`minStretch`〜`referenceStretch` を `launchSpeedExponent` 乗で `minLaunchSpeed`〜`maxLaunchSpeed` へ写す）を目標速度として直接与える。エアロベスト装備時は伸び量が `boostedStretchMultiplier` 倍として扱われる。適用後 `extraCharge` をリセットする。
2. **射出後の放物線飛行**: ゴムの張力を切り、重力と標準空気抵抗のみの放物線飛行にする。
3. **チャージ中 / ぶら下がり中**:
   * チャージ中は `chargeStiffness`・`chargeDamping` と重力相殺サポートが働き、W/S 入力で張力を強弱調整できる（`inputChargeControl`、エアロベストで調整幅拡大）。
   * ぶら下がり中は自然長に応じた緩いゴム張力（`hangElasticity` ÷ 自然長。自然長は `minHangDenominator`〜`maxHangDenominator` に収める）と `damping` が働く。
   * 張力（重力相殺を含む）は `maxAcceleration` で頭打ちにする。
4. **滑空との関係**: 距離が有効自然長以下のときだけバニラのエリトラ展開を許可する（`registerVanillaElytraCheck`）。
5. **フックブレース**: 持ち替え中も `Jump` でチャージでき、Shift を押した瞬間に解除する（`brace`）。

## 5. 解除条件

* **過伸張破断（`shouldDetach`）**: 有効伸び量が `maxOverstretchDistance` を超えると、破断 SE（`overstretchSoundId`）とともに強制解除する。

## 6. 描画・サウンド・HUD

* **ワイヤー描画（`ELASTIC_WIRE_STYLE` + `renderElasticWire`）**: たるみ表現（`"sag"`）で描画し、伸び量に応じて粒子間隔・サイズが変化する。色は伸びマイルストーンごとに黄橙から深紅へ段階変化し、同時に音程が上がるマイルストーン音（`chargeMilestoneSound`）が鳴る。
* **HUD（`formatElasticHudText`）**: チャージ中は `[溜め]` プレフィックスを付け、現在距離 / 自然長と伸び量 `(+X.Xm)` を表示する。

## 7. 実装ファイル一覧

* [type.ts](../../../src/modules/hookshot/hooks/elastic/type.ts)
* [config.ts](../../../src/modules/hookshot/hooks/elastic/config.ts)
* [math.ts](../../../src/modules/hookshot/hooks/elastic/math.ts)
* [runtime-tick.ts](../../../src/modules/hookshot/hooks/elastic/runtime-tick.ts)
* [index.ts](../../../src/modules/hookshot/hooks/elastic/index.ts)
