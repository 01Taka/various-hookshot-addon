# 竹ポールフックショット（bamboo）最新仕様書

> 実装コード（`src/modules/hookshot/hooks/bamboo/` および `src/modules/hookshot/system/pole-snap.ts`）に基づく最新の仕様書です。
> 調整可能なパラメータ（射程・速度・係数・閾値・時間・SE など）の具体値は記載せず、`config.ts` を参照する形で記述しています。

## 1. 基本仕様・定義

* **位置づけ**: 圧縮時にしなって反発する**棒高跳び型**フックショット。ロッドに近い近〜中距離向けだが、折れ判定が着弾時ではなく「底打ち時」であり、空中使用記録に応じて初回と 2 回目以降の性能が変わる。
* **識別子**: Hookshot ID `"bamboo"`（`BAMBOO_HOOKSHOT_ID`）、アイテム ID `"various_hookshot_addon:bamboo_hookshot"`（`BAMBOO_ITEM_ID`）。
* **発射・設置タイプ**: 発射 `"stance"`（構え）、設置 `"point"`（点）。タイプごとの共通の振る舞いは `src/modules/hookshot/README.md` の「発射・設置・解除」を参照。
* **射程・長さ**: ロッドと同程度の近〜中距離（`config.ts` の `maxDistance` / `minRopeLength`）。
* **アンカー・破壊検知**: ブロック表面（`"surface"`）に刺さり、設置タイプ `"point"`（`placementType`）により支えが失われると自動解除される。
* **クールダウン**: `"bamboo_hookshot"` カテゴリを使用。ポールが折れたときに `snap.cooldownTicks` の間始まり、その間に撃とうとすると `cooldownBlockedSoundId` が鳴る。
* **耐久消費**: 解除時に `1` 消費（コア規定）。
* **ケーパビリティ**: `ReelCapable`, `AirProbingCapable`, `RetractCapable`。

## 2. 操作・入力

* **使用（右クリック）**: 視線方向へ発射。未着弾時は構え（Air Probing）状態で自動伸長し、ブロックに届くと着弾する。
* **伸縮（`reelMode: "extend"`, `mode: "step"`）**: `Jump` / `Sneak` によるステップ式伸縮。連続入力で間隔が短縮する（`config.ts` の `reel`）。
* **再使用**: 手動解除し、格納アニメーションへ移行する。

## 3. 発射・着弾ボーナス・構え・格納

* **構え / 格納**: ロッドと同様にステップ式で自動伸長・格納を行う（`config.ts` の `airProbing` / `retract`）。
* **空中使用記録によるプロファイル切替（`airUse`）**:
  * 着弾時（`onAttach`）に空中使用記録（`countAirAttaches(..., "bamboo")`）を確認し、着地後初回（`first`）と 2 回目以降（`repeat`）で挙動を切り替える。
  * **速度しなりボーナス（`speedFlexBonus`）**: 着弾時のアンカー向き速度（水平・垂直）に応じて自然長 `currentLength` を延長する（ボーナスは `maxBonus` まで。延長後の長さは `maxDistance` と「刺した距離 × `maxDistanceRatio`」の小さい方まで）。初回の方がボーナスが大きく、2 回目以降は控えめになる。

## 4. 物理・移動仕様

`contributeBambooMotion`（`math.ts`）で `motionSystem` へ出力し、**圧縮時はしなる弾性反発**、**伸張時は方向変換またはブレーキ**を行う。

### 4.1 圧縮時（`r < naturalLength`）
* **しなりバネ反発**: `physics.compression` の剛性・柔軟性・減衰に基づき反発加速度を生成し、アンカーへ近づく向きには加速度の一部（`tangentTransferRatio`）を曲げ方向へ逃がす。
  * **初回 (`first`)**: 水平押し出しを抑え（`horizontalPushScale`）、上向き減衰を無効化して高く跳ね上げやすくする。
  * **2回目以降 (`repeat`)**: 水平押し出しを等倍にし、上向き速度に応じた減衰（`physics.upwardDecay`）を有効化する。
* **底打ち剛体押し出し**: 圧縮量が `maxCompression` を超えると、超過分に対して `bottomOutBaumgarteFactor` で押し戻す。

### 4.2 伸張時（`r >= naturalLength`）
* **初回 (`first`) のみ方向変換（`conversion`）**: 伸びが一定距離以内の間、外向き動径速度を減速しつつ接線方向へ変換する。
* **伸張ブレーキ（`brake`）**: 外向き速度（`outwardRetention`）と水平速度（`horizontalRetention`）を減衰させる（下向きの速さは自由落下より増やさない）。2 回目以降（`repeat`）は変換範囲がなく、伸び始めからブレーキになる。

### 4.3 その他
* **滑空との関係**: 着弾中はバニラのエリトラ展開を許可しない（`registerVanillaElytraCheck`）。
* **フックブレース**: 持ち替え中は伸縮入力を受け付けず、Shift 長押しで解除する（`brace`）。

## 5. 解除条件・ポール折れ（Pole Snap）

* **過伸張による自動解除**: 伸びがプロファイルごとの上限（`stretch.detachOverstretchDistance`、初回の方が長い）に達すると自動解除する。
* **ポール折れ（`pole-snap.ts`）**:
  * 着弾時に、アンカーへ近づく向きの動径速度（真下ほど `verticalWeight`、水平ほど `horizontalWeight` で重み付け）が `snap.radialSpeedThreshold` 以上だと折れ予約（`state.willSnap = true`）を立てる。
  * **着弾瞬間には折れず**、通常どおりしなった後、**底打ち（圧縮が `maxCompression` を超えた瞬間）**に折れる。途中で着地するなどして底打ちしなければ折れない。
  * 折れ時: `skipRetract: true` で即時解除し、落下距離リセット・クールダウン付与・破片パーティクル・破壊音を発生させる。しなりで減速済みのため、折れ後の追加ブレーキ（`brake`）は行わない。

## 6. 描画・サウンド・HUD

* **ワイヤー描画（`BAMBOO_WIRE_STYLE`）**: 曲がり表現（`"bent"`）で描画。応力警告（`snap.stressWarning`）: 着弾時の負荷率（近づく速さ ÷ 折れる閾値）が `minRatio` 以上なら、負荷に応じた音程の警告音を鳴らし、ポールの色を `criticalColor` へ補間して `fadeTicks` かけて戻す。
* **ピン張り SE（`tautSound`）**: 圧縮状態から自然長以上へ戻った瞬間に専用 SE を再生する。
* **HUD**: コアの標準表示を使用。

## 7. 実装ファイル一覧

* [type.ts](../../../src/modules/hookshot/hooks/bamboo/type.ts)
* [config.ts](../../../src/modules/hookshot/hooks/bamboo/config.ts)
* [math.ts](../../../src/modules/hookshot/hooks/bamboo/math.ts)
* [runtime.ts](../../../src/modules/hookshot/hooks/bamboo/runtime.ts)
* [index.ts](../../../src/modules/hookshot/hooks/bamboo/index.ts)
