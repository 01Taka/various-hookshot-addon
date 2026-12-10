# ボーンフックショット（bone）最新仕様書

> 実装コード（`src/modules/hookshot/hooks/bone/`）に基づく最新の仕様書です。
> 調整可能なパラメータ（射程・間隔・角度・時間・SE など）の具体値は記載せず、`config.ts` を参照する形で記述しています。
> ※ `bone/mode.ts` の `boneHookshotSettings` は `runtime.ts` / `index.ts` から参照されておらず、実際の挙動はすべて `runtime.ts` の実装に従います。

## 1. 基本仕様・定義

* **位置づけ**: 複数節の関節を持ち、**振り子運動と関節の固定・回転（空中固定を含む）**を切り替えて足場や軌道を作る多関節フックショット。
* **識別子**: Hookshot ID `"bone"`（`BONE_HOOKSHOT_ID`）、アイテム ID `"various_hookshot_addon:bone_hookshot"`（`BONE_ITEM_ID`）。
* **発射・設置タイプ**: 発射 `"custom"`（カスタム）、設置 `"point"`（点）。タイプごとの共通の振る舞いは `src/modules/hookshot/README.md` の「発射・設置・解除」を参照。
* **射程**: 中〜長距離の射程（`config.ts` の `BONE_MAX_DISTANCE`）。`BONE_CONFIG.minRange` は骨の合計長の下限で、それより近くに撃つと骨 1 本が `minRange / 本数` になり、伸ばしながらプレイヤーを押し出す。
* **構造**: 距離に応じて **3 本**（`BONE_COUNT`）または遠距離（`fourBoneMinDistance` 以上）では **4 本**の骨節で構成される。
* **アンカー・破壊検知**: 設置タイプ `"point"`（`placementType`）なのでブロック表面の点に即着弾し、点に接するブロックがすべてなくなると自動解除される（`reason: "anchorBroken"`）。
* **クールダウン**: `"bone_hookshot"` カテゴリを使用。高速着弾で折れたとき（§2）に `snap.cooldownTicks` の間始まる。
* **耐久消費**: 解除時に `1` 消費（`consumeDurabilityOnDetach: true`）。展開中の骨折れ時も同様に `1` 消費。
* **ケーパビリティ**: `RetractCapable`, `HoldRaycastCapable`（コアの巻き取り入力は `canHandleReelInput: () => false` で無効）。

## 2. 発射・展開・骨折れ

* **発射（`handleBoneCustomShot`）**:
  * 視線方向へレイキャストし（`raycastBlockFromView`）、ブロックに即着弾する。外れたときは右クリックを押している間 `customShot` を呼び直し（`holdRaycast: true`）、着弾せずに離すと `missSoundId` を鳴らす。
  * 着弾距離 `d` に応じて骨の本数（3 本、`fourBoneMinDistance` 以上なら 4 本）と 1 本あたりの長さ `boneLength = max(d, minRange) / 本数` を決める。プレイヤーまで届く本数（`ceil(d / boneLength)`）はその場で展開し（展開音は `instantDeploySoundIntervalTicks` 間隔で本数ぶん鳴らす）、足りない分や押し出しが要る分があれば段階展開状態（`isDeploying`）で開始する。
  * `isDeploying` 中は `deployIntervalTicks` ごとに 1 本ずつ展開され、すべて展開されて距離に達すると全関節固定状態へ移行する。展開中に解除すると、展開済みの骨だけを回収する。
* **高速着弾による骨折れ（`BONE_CONFIG.snap`、rod / bamboo と共通の `pole-snap.ts`）**: 着弾時にアンカーへ近づく向きの動径速度が `snap.radialSpeedThreshold` 以上なら折れ、格納なしで即時解除する。落下距離のリセット・`snap.cooldownTicks` のクールダウン・破片パーティクル・折れ後ブレーキ（`snap.brake`、余韻エフェクト `core.poleSnapBrake`）は rod と同じ。閾値の `stressWarning.minRatio` 以上なら警告音と骨の赤色補間も行う。
* **展開中の詰まりによる骨折れ（`breakBones`）**:
  * 展開長に対して一定以上届いておらず（`stuckGap`）、距離の進捗もない（`stuckProgress` 未満）状態が猶予後に連続（`stuckTicksToBreak`）すると骨が折れる。
  * 折れ時: 全関節・先端に破片パーティクル（`breakParticleId`）と破壊音を出し、耐久を `1` 消費して格納なしで即時解除する。
* **先端からの離脱**: 展開中・回転中以外で、プレイヤーが骨の先端から `maxTipDistance` 以上離れると自動解除する。

## 3. 操作・関節ステートマシン

`Jump` と `Sneak` はどちらもエッジ入力（押しっぱなし不可）で判定され、展開中（`isDeploying`）は無効。入力は `readHookInput`（`system/hook-input.ts`）で読むので、フックブレースで持ち替え中も操作できる（`brace.input` は Jump・Sneak とも有効）。持ち替え中の Shift 長押しは 2 段階（`brace.release: "stagedSneakHold"`）で、全固定中の長押しで全体振り子へ解放（`braceStage.unlock`）し、離して再度長押しすると解除する。

### 3.1 全関節固定状態（`lockCount >= boneCount`）
* **プレイヤー固定**: 回転していない間は `motionSystem` 上で先端位置 `tip` へ `holdGain` による `proportional` 追従で空中固定する。回転中は次 tick の先端予測位置 `nextTip` を先読みする `track` 追従（ゲイン `rotateTrackGain`、上限 `rotateTrackMaxSpeed`）で骨に遅れずついていく。浮遊はコア共通の `levitation`（`mode: "whenLaggy"`。ラグいときだけ付与）で付与する。
* **`Jump`（クールダウン `jumpCooldownTicks`）**:
  * `nextRotateJoint` 番目の関節を視線方向へ向けて回転させる（ロドリゲス回転。先端の移動弧長の目標 `lockedRotateDistance`、最大角 `lockedRotateMaxAngleRad`、補間時間 `lockedRotateDurationTicks`）。回転を始めた時点で `nextRotateJoint` を次の先端側関節へ進める（先端関節で止まる）。
  * **衝突停止**: 回転開始から `rotateBlockGraceTicks` を過ぎた後、プレイヤーと `nextTip` の距離が `rotateBlockMaxGap` 以上、または期待移動量に対する実際の進みの割合が `rotateBlockProgressRatio` 未満の tick が `rotateBlockTicks` 続いたら、回転を打ち切る。この場合も `nextRotateJoint` は次の関節へ進めたままにする。
  * **終了時の補正**: 回転を終えるとき（全ステップ完了の次 tick・衝突停止・入力による打ち切り）は、回転軸に垂直な面へプレイヤーを投影した角度まで骨を回し戻し（骨の長さは保持）、先端をプレイヤーに最も近い円弧上の点に合わせる。
* **`Sneak`（Shift）**:
  * 先端のみ段階（`nextRotateJoint >= boneCount - 1`）の場合: 最後の関節だけ解放し**先端振り子**へ移行。
  * それ以外の場合: `resetToWholePendulum` により `lockCount = 1`（J1 支点）の全体振り子へ解放し、`nextRotateJoint` をリセットする（Shift クールダウン `shiftCooldownTicks`、直後の Jump クールダウン `shiftToJumpCooldownTicks`）。

### 3.2 振り子状態（`lockCount < boneCount`）
* **振り子物理**: 固定された最後の関節（またはアンカー）を支点 `pivot` とし、`motionSystem` の `sphereSurface` 拘束（半径 `chord`、強さ `baumgarteFactor`）と `HOOKSHOT_AIR_DRAG_SPEC` で運動し、自由な骨がプレイヤーに追従して回転する。
* **`Jump`（クールダウン `jumpCooldownTicks`）**:
  * 先端振り子段階なら最後の関節を回転させて全固定へ戻る。
  * それ以外は次の関節を 1 つ固定する（新しい弦長が `minChord` 以上ある場合のみ成功）。
* **`Sneak`（`lockCount > 1` のとき）**: `lockCount = 1`（全体振り子）へ戻す。

### 3.3 その他
* 着弾中はバニラのエリトラ展開を許可しない（`registerVanillaElytraCheck`）。

## 4. 格納アニメーション（Retract）

* 解除時に余韻エフェクト `core.retract` を実行する（`config.ts` の `retract`）。ステップ数は現在展開されている本数 `deployedBones` に応じる。

## 5. 描画・サウンド・HUD

* **カスタム描画（`renderBoneHookshot`）**: 各骨と節目のノブ粒子を描画。展開中・振り子側は青灰色、固定済み根元側は白骨色、回転・先端側は琥珀色で色分けし、回転中は残像を描画する。
* **HUD（`formatBoneHudText`）**: 状態（`展開 n/本数` / `固定状態`（次が J1）/ `回転状態` / `振り子` / `先端振り子` / `固定 k/本数`）と、全固定中は次に回す関節、および弦長 `chord` を表示する。

## 6. 実装ファイル一覧

* [type.ts](../../../src/modules/hookshot/hooks/bone/type.ts)
* [config.ts](../../../src/modules/hookshot/hooks/bone/config.ts)
* [math.ts](../../../src/modules/hookshot/hooks/bone/math.ts)
* [runtime.ts](../../../src/modules/hookshot/hooks/bone/runtime.ts)
* [mode.ts](../../../src/modules/hookshot/hooks/bone/mode.ts)
* [index.ts](../../../src/modules/hookshot/hooks/bone/index.ts)
