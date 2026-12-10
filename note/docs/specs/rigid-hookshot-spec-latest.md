# 剛体ワイヤーフックショット（rigid）最新仕様書

> 実装コード（`src/modules/hookshot/hooks/rigid/`）に基づく最新の仕様書です。
> 調整可能なパラメータ（射程・速度・係数・時間・SE など）の具体値は記載せず、`config.ts` を参照する形で記述しています。

## 1. 基本仕様・定義

* **位置づけ**: 長射程で汎用性の高い**非伸縮ワイヤー・スイング**型フックショット。巻き取り中の視線＋A/D ステアリングや振り子ポンプによる立体機動が可能。
* **識別子**: Hookshot ID `"rigid"`（`RIGID_HOOKSHOT_ID`）、アイテム ID `"various_hookshot_addon:rigid_hookshot"`（`RIGID_ITEM_ID`）。
* **発射・設置タイプ**: 発射 `"instant"`（即着弾）、設置 `"point"`（点）。タイプごとの共通の振る舞いは `src/modules/hookshot/README.md` の「発射・設置・解除」を参照。
* **射程**: 長射程（`config.ts` の `maxDistance` / `minRopeLength`）。
* **アンカー・猶予・破壊検知**: 設置タイプ `"point"`（`placementType`）なのでブロック表面の点に刺さり、点に接するブロックがすべてなくなると自動で解除される（`reason: "anchorBroken"`）。外れたときは長押しの間レイキャストを続ける（`holdRaycast`）。
* **クールダウン**: なし。
* **耐久消費**: 解除時に `1` 消費（コア規定）。
* **ケーパビリティ**: `ReelCapable`, `HoldRaycastCapable`, `SteeringCapable`。

## 2. 操作・入力

* **使用（右クリック）**: 視線方向へ発射。外れても右クリックを押している間は視線方向へのレイキャストを続け（`holdRaycast: true`）、着弾せずに離すと `missSoundId` を鳴らす。
* **巻き取り（`reelMode: "shorten"`, `mode: "continuous"`）**: 連続式でワイヤーを短縮する（`config.ts` の `reel`）。プレイヤーとの距離差が `reelLengthDiffLimit.outward` を超えると巻き取り入力フラグを解除する。
* **再使用**: 手動解除（格納アニメーションなし）。

## 3. 発射直後・巻き取り制御

* **自動余剰巻き取り（`autoTakeUp`）**: 着弾直後の一定 tick 間、手動の伸縮入力がない場合に限り、現在距離へ向かって高速にワイヤー長を自動短縮する（`minRopeLength` に達するか、伸縮入力でキャンセル）。
* **遠心力による巻き取り減速（`modifyReelSpeed`）**: 巻き取り中、旋回による遠心力が高いほど巻き取り速度を自動的に減速する（下限 `steering.minReelSpeedMultiplier`）。
* **失速停止（`stallReelStop`）**: 巻き取り中に移動速度が極端に低下し、かつワイヤー長と実距離に一定の差がある状態が規定 tick 続くと、それ以上の巻き取りをブロックし（`isReelBlocked`）、ワイヤー長を「実距離 − `restoreDiff`」まで戻す。

## 4. 物理・移動仕様

`contributeRigidMotion`（`runtime.ts`）で `motionSystem` へ出力し、**たるみ時は自由運動、張り詰め時は `sphereInside` / `sphereSurface` 拘束 + ステアリング + 振り子ポンプ**を行う。

* **張り詰め判定**: 距離が `ropeLength - physics.tautMargin` 以上。
* **視線ステアリング（`enableSteering: true`, 巻き取り中かつ張り詰め時）**:
  * `requireADInput: true` のため、A/D 入力優先角（`adPriorityAngleDeg`）に基づく横入力がある場合にステアリングが有効になる。
  * ステアリング加速度・最大速度・巻き取り中の重力軽減は、エアロベスト装備の有無で切り替わる（`physics` / `steering`）。
  * 空中でアンカーより上に滞在すると上向きチルト効果が減衰（`aboveAnchorDecayTicks`）し、アンカーより下にいるか地面に立っていると、一定時間（`belowAnchorRecoveryDelayTicks`）の後に回復する。
* **振り子ポンプ（非接地・非滑空・非巻き取り中、張り詰めまたは内側スイングゾーン内）**: 移動入力に応じた接線加速を付与（エアロベスト装備で強化）。
* **内側スイングゾーン（`innerSwingMargin`）**: 非巻き取り中に真下付近を通過する際、滑らかに弧を描くよう緩やかな `sphereSurface` 拘束（`innerBaumgarteFactor`）で動径方向へ引き寄せる。内向きの速さが `inwardEscapeThreshold` を超えると引き寄せない。
* **張り詰め拘束**: それ以外は `sphereInside` 拘束（`baumgarteFactor`・`radialCorrectionGain`）で、ワイヤー長を超えて外へ出る動きを止める。
* **滑空との関係**: 巻き取り中、またはワイヤーが張っている間はバニラのエリトラ展開を許可しない（`registerVanillaElytraCheck`）。
* **フックブレース**: 持ち替え中は伸縮入力を受け付けず、Shift 長押しで解除する（`brace`）。

## 5. 描画・サウンド・HUD

* **ワイヤー描画（`RIGID_WIRE_STYLE`）**: たるみ表現（`"sag"`）で描画。
* **HUD（`formatHudText`）**: 現在距離 / ワイヤー長に加え、アンカー上滞在による減衰率とステアリング効果率をパーセント表示する。

## 6. 実装ファイル一覧

* [type.ts](../../../src/modules/hookshot/hooks/rigid/type.ts)
* [config.ts](../../../src/modules/hookshot/hooks/rigid/config.ts)
* [runtime.ts](../../../src/modules/hookshot/hooks/rigid/runtime.ts)
* [index.ts](../../../src/modules/hookshot/hooks/rigid/index.ts)
