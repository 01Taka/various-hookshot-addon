# 反重力フックショット（anti_gravity）最新仕様書

> 実装コード（`src/modules/hookshot/hooks/anti-gravity/`）に基づく最新の仕様書です。
> 調整可能なパラメータ（射程・半径・速度・高さ・時間・SE など）の具体値は記載せず、`config.ts` を参照する形で記述しています。
> 装置を直線に投げる前（山なりに発射していたとき）の仕様は [anti-gravity-hookshot-ballistic-spec.md](../design/anti-gravity/anti-gravity-hookshot-ballistic-spec.md)、それより前（即着弾していたとき）の仕様は [anti-gravity-hookshot-pre-ballistic-spec.md](../design/anti-gravity/anti-gravity-hookshot-pre-ballistic-spec.md) に残しています。
> 直線投げのアイデアと決めた経緯は [anti-gravity-straight-throw.md](../../ideas/3-promising/anti-gravity-straight-throw.md)。

## 1. 基本仕様・定義

* **位置づけ**: 投げた装置の位置へ**6 方向のいずれかに引く重力場**を置き、**プレイヤーの体に重力を宿らせて面から浮遊しながら移動**し、他のフックショットとも組み合わせられるフックショット。
* **識別子**: Hookshot ID `"anti_gravity"`（`ANTI_GRAVITY_HOOKSHOT_ID`）、アイテム ID `"various_hookshot_addon:anti_gravity_hookshot"`（`ANTI_GRAVITY_ITEM_ID`）。
* **発射・設置タイプ**: 型の上では発射 `"ballistic"`、設置 `"custom"`。ただし山なり発射（`system/ballistic-shot.ts`）は使わず、`customShot` の中で装置を自前で直線に飛ばす（`ballistic` の設定は軌跡の見た目 `trail` だけ使う）。
* **射程**: 装置の速さ（`device.speed`）とカウントダウンの長さ（`device.flightTicks` + `device.chargeTicks`）で決まる（進む向きへ投げたときは、プレイヤーの移動分も足される）。`maxDistance` は持たない。HUD に狙い先までの距離は出さない（展開すれば、重力の向きへは無限に届く）。
* **アンカー**: 円柱の軸は、装置が展開した点を通る（ブロックに当たったら当たった点、当たらずに展開したらそのときの位置）。グリッドにはそろえない。
* **ワープ用のアンカー**: ブロックに当たったらそのブロック、当たらずに展開したら展開した点を含むマス（`warpAnchorCenter` はその中心）。ワープ先の面と空きを探す位置はこのマスで決める（TP 後に地面に埋まらないよう、ワープはグリッドに沿わせる）。
* **クールダウン**: なし（`"anti_gravity_hookshot"` カテゴリは持つが使わない）。飛んでいる間に右クリックで取り消せ、回収は即時で、すぐ次を投げられる。
* **耐久消費**: `consumeDurabilityOnDetach: false`（**重力場を展開したときに** `1` 消費。取り消し・奈落では消費しない）。
* **アイテム**: 長押しを取るため `minecraft:use_modifiers`（`use_duration`）を持つ。
* **状態管理方式**: アクティブ状態を持たず、余韻エフェクト `"antiGravity.field"` のみで管理するため、持ち替えや他フック使用でも消えない。
* **モーションシステム**: `motionSystem` に登録（`order: 10`）。

## 2. 投げる・回収する・重力場の展開と時間経過

* **右クリック（`shootAntiGravity`）**: 何が出ているかで動きが変わる。
  * 装置が飛んでいる・当たってカウントダウン中: **取り消す**（何も展開しない）。
  * 重力場が展開している（回収中でない）: **回収する**。装置はすぐ手元に戻り（即時。クールダウンなし）、重力場は `field.dismissTicks` の間ピッチを下げながらチャージ音を鳴らした後に消える。その間も重力場は効いている。体の重力は残り、いつもどおり保持の後に弱まる。
  * どちらもない（回収中の重力場だけ残っている場合を含む）: 目の位置から視線の向きへ**装置を投げる**。今の重力場（回収中も）は、装置が展開するまでそのまま効いていて、展開した瞬間に入れ替わる。展開にもカウントダウンがあるので、回収してすぐ投げても、ふつうは前の重力場が先に消える（2 つが同時に効くことはない）。
  * 押しっぱなしの続きの右クリック（`use_duration` に届いた後に来る使用の再開）では何もしない（`device-hold.ts`。回収した直後に次を投げないように）。
* **装置（`stepDevice`）**:
  * 投げた瞬間に、飛ぶ向きへ `device.speed` の速度に、**投げたときのプレイヤーの速度**（`player.getVelocity()`）をのせる（`getDeviceLaunchVelocity`）。飛ぶ向きに沿った成分は正のときだけ足し（後ろへ投げても `device.speed` より遅くならない）、横向きの成分はそのままのせる。
  * 飛んでいる間は、投げた後のプレイヤーの動きにはついて行かない。毎 tick、飛ぶ向き以外の成分（横向き）を空気抵抗で `1 − device.crossDrag` 倍にする（`stepDeviceVelocity`）。飛ぶ向きに沿った速さは減らない。速度はだんだん飛ぶ向きへそろっていく。
    * 進む向きへ投げれば、その速さを保っている限り追い越さない（見失わない）。投げた後に加速すると置いていかれる。
    * 真横へ投げると、しばらくついてきてからだんだん遅れる。別の向きの重力場へ乗り移るには、進む向きの先へ投げ、押し続けて視線で曲げる（展開の向きは飛ぶ向きで決まるので、先へ投げたままだと今と同じ向きになる）。
    * 長押しで向きを変えたときは、飛ぶ向きに沿った速さをそのまま新しい向きへ回す（曲げても遅くならない）。
    * 1 tick にプレイヤーが 8 ブロックより大きく動いたら（ワープなどのテレポート）、装置は当たり判定なしで同じだけずれる（相対位置を丸ごと保つ）。
  * ブロックに当たったらそこで止まり、その後はプレイヤーについて行かない。
  * 効果が切れる高さの面（最高高度・最低高度（`dimension.heightRange`）から `field.heightLimitInset` ブロック内側）も、天井・床のブロックと同じに扱って止まる（最高高度以上・最低高度未満にはパーティクルが出ないため）。軸は止まった点を通り、範囲の 0.05 ブロック内側に寄せる（ワープ用のアンカーは範囲の中のすぐ内側のマス）。始点がすでに範囲の外なら、その場で止まる。
  * 投げた右クリックを押し続けている間（`device.steerWhileHeld`）は、毎 tick 視点の向きへ飛ぶ向きを変える。1 tick に曲がるのは最大 `device.steerMaxDegPerTick` 度までで、視点の向きとの差がそれより大きければ、その角度ずつ近づく（`rotateTowards`）。一度離したら、その後は変えない。ブロックに当たった後も変えない。
  * **カウントダウン**: 飛翔猶予（`device.flightTicks`。音なし）→ 効果音付き猶予（`device.chargeTicks`。ピッチを上げながらチャージ音）→ 展開。飛翔猶予のうちにブロックに当たったら、残りを飛ばして効果音付き猶予に入る。効果音付き猶予に入ってから当たっても展開は遅れない。効果音付き猶予の間も、当たっていなければ飛び続ける。
  * **重力の向き**: 軌跡の最後の `device.directionSampleTicks`（3）tick に実際に進んだ向き（当たったら当たるまで。投げてからそれより短ければ、投げた位置から）に一番平行な **6 軸**（同率時は Y 優先。`getTrajectoryGravityDir`）。装置が爆発した瞬間に動いていた向きへ引き伸ばされて軸になったように見せる。ほとんど進んでいなければ飛ぶ向きで決める。テレポートで装置をずらした分は数えない。今の体の重力と同じ向きにも展開できる。
    * 投げたときにのった横向きの速度は空気抵抗で減るので、長く飛べば飛ぶ向きとほぼ同じになる。投げてすぐ当たったときは、のった速度の分だけ飛ぶ向きからずれることがある（見えている軌跡の向きになる）。
  * **展開**: 今の重力場をこの瞬間に入れ替え、耐久を `1` 消費する。持ち替えていた・他のフックショットを使っていた場合も展開する。
* **円柱領域（`stepField`）**:
  * アンカーのブロックが空気になっても重力場は消えない（空中のアンカーとそろえる）。
  * 円柱は効果が切れる高さの面（最高高度・最低高度から `field.heightLimitInset` ブロック内側）で切る。胸の位置がその外にあれば、円柱の外とみなす（最高高度以上・最低高度未満にはパーティクルが出ず、範囲が見えないため）。半径は切らずに広げるので、範囲の端の近くで展開しても、範囲の中の部分は細くならない。上向きの重力場では最高高度が天井になり、越えると円柱の外に出て、体の重力が弱まって戻ってくる。
  * 円柱は `gravityDir` 軸に沿って無限長、半径は `radiusGrowTicks` かけて `cylinderRadiusMin` から `cylinderRadiusMax` へイージング拡大する。拡大完了後に円柱の外へ出ると `field` は消滅する。
  * 円柱内にいる間は体の重力 `body` が満タンに保たれ、展開直後（`redirectWindowTicks` 以内）の初回進入時（他フック未接続時）は速度ベクトルを `gravityDir` 方向へ回転（リダイレクト）する。

## 3. 体の重力・ホバー・移動・採掘・ワープ

* **体の重力（`body`）**:
  * 円柱を出た後、`holdTicks` の間は強さ 100% を維持し、その後 `fadeTicks` かけて 0% まで減衰する。
  * 重力方向への落下・空気抵抗（`dragAlongGravity` / `dragAcrossGravity`）を適用し、`body` が存在する間は**落下ダメージをキャンセル**し、慣性飛行を抑制する。非接地時は採掘速度上昇（`mining.hasteAmplifier`）を付与する。
* **ホバー（`hover`, `runtime.ts`）**:
  * 重力方向の床面から基準高さ `hover.height` に浮遊する（`TemporaryLevitationManager` と `hover-target.ts` の `calculatePreciseNormalTarget` で制御）。
  * 床面までの距離は、体の床側の面の上の**外側の正八角形の 8 点と内側の 4 点（外側の斜め 45° の頂点と同じ向きで、半分の距離）**から重力方向へ測り、一番近い床面を使う。内側の点は、外側の半径が 1 を超えても、中心が八角形の内側にある 1 マスのブロックを見落とさないためのもの（斜めに置くと中心の点がなくても埋まる）。八角形の中心は、上下の重力では床側の面の中心。横向きの重力では、一番下の辺が足元の角を通る高さ（足元から 半径 − 0.3 × tan 22.5°）に置き、半径を大きくした分だけ上へ伸ばす（目が体の上のほうにあるので、ブロックの下の面に置きやすくなる）。八角形の頂点は、ワールドの軸の向き（ブロックの縁に垂直な向き）と斜め 45° に置き、縁の外へも角の外へも半径いっぱいまで届くようにする。プレイヤー自体の当たり判定とは関係なく、体がブロックに引っ掛かることは許容する。
    * 半径は `probeRadiusMax`（壁でも体の断面を全部包む大きさ。縁から落ちにくい）。`Sneak` を押している間は `probeRadiusMin` まで縮み（1 マスの穴に入りやすくなる）、離すと戻る（1 tick に `probeRadiusStep`）。
    * 八角形の中心からブロックに遮られて届かない点（壁の中・向こう側）は使わない（壁をよじ登らないため）。先に全部の点から床までの線を飛ばし、一番遠い床より近い床を見た点の向きだけを確かめる（浮く高さは一番近い床で決まるので、困るのはほかより近い床を見た点だけ）。何にも当たらなかった点は無限に遠い床とみなすので、地面がないときや縁の外に出た点があるときは、当たった点の向きをすべて確かめる（地面がないとき、壁に埋まった点だけが当たって壁を登らないように）。全部の点が同じ床に当たる平らな床では確かめない。向きごとに 1 本の線で調べ、同じ向きの外側と内側の点で共有する。
    * 段差の境目では、段差を見つけた位置から `stepMargin` 動くか、`stepSwitchTicks` たつまで前の床面を保つ（ぶれ防止）。止まったまま点の下にブロックを置いても、時間で新しい床面に切り替わる。
  * 他フックを手に持っていないとき、`Jump` で上昇（上限 `heightMax`）、`Sneak` で下降（下限 `heightMin`）できる。
  * 下げきったまま `Sneak` を押し続けると予告ビープ音ののち `cancelHoldTicks` で全状態（`device` / `field` / `body`）を解除する（右クリックの回収と別に残している）。
  * スニークで段差から落ちないエッジ保持はない（八角形が大きいので縁から落ちにくい。`Sneak` はかえって八角形を縮める）。
* **床の面の表示（`effects`）**:
  * 床面の上に、測る 12 点（外側 8 点・内側 4 点）を描く。今の床面に乗っていない点（遮られていると分かった点を含む）は薄いパーティクル（`indicatorFaintParticleId`）で描き、乗り直しても `supportHoldTicks` の間は薄いまま保つ。
* **カスタム WASD 移動（`movement.ts`）**:
  * `body` があり滑空・飛行中でない間、バニラの `LateralMovement` と `Jump` 入力をロック（`"antiGravity.movement"`）し、重力面に沿った WASD 移動へ置き換える。
* **高速ワープ（`stepWarp`）**: 他フック未接続かつワープ猶予（リダイレクト直後 `warp.graceTicks`）中でないとき、体の重力の向きの速度が閾値（`warp.speed`、エアロベスト装備時は `warp.aeroVestSpeed`）に達するとテレポートする（閾値の `warnRatio` 以上で警告音）。
  * **円柱の中**: アンカー付近の安全な空間へテレポートし、`field` を解除・速度ゼロ・落下距離リセットを行う（無限に落ち続けないように）。
  * **円柱の外（`warpToOutsideField`）**: 今の重力場が、展開したときに前の重力場と重ならなかった（前の重力場の範囲（円柱）に軸が入っていない。`isFieldAxisOutside`）なら、ワープ用のアンカーのマスの中心を通る線の上の、アンカーの面の手前へテレポートする（グリッドに沿わせる）。重力場は解除しない。速度ゼロ・落下距離リセット。同じ重力場へは一度だけ。
    * 前の重力場の範囲は、消えたとき（入れ替え・回収・ワープ・円柱の外での解除）の半径で固定する。円柱も軸も無限に長いので、条件を満たすのは軸が平行で、軸どうしの距離が前の半径より大きいときだけ。

## 4. 描画・HUD

* **装置の軌跡**: 飛んでいる装置は、通った順に紫の点を残し、手前から描かれて手前から消える（`ballistic.trail` の見た目。予測線はない）。先頭には毎 tick 大きめの点を出す。取り消し・奈落では消えた位置に点を残す。
* **空間エフェクト**: 効果音付き猶予の間は、展開する位置や向きの予告を描かない（装置の先頭の点とチャージ音だけ）。展開した瞬間から、描く間隔を待たずに重力線・流れるリング・アンカーリングを描く（軌跡の先から軸が現れる）。アンカーのブロックの枠線は描かない（グリッドから外したため）。足元インジケーターも描く。
* **効果が切れる高さの面**: 余韻エフェクトがある間（装置・重力場・体の重力のどれか）、胸から面までが `effects.heightLimitPlaneShowDistance` 以内なら、その面に平面のパーティクルを描く。プレイヤーの真上・真下の半径 `heightLimitPlaneRadius` の円の中に、ワールドの格子（`heightLimitPlaneSpacing` の倍数）にそろえた点を置く。
* **境界の近くの詳しい点**: 余韻エフェクトがある間、重力場の円柱の側面と、効果が切れる高さの面のそれぞれについて、胸からその境界までが `effects.boundaryDetailShowDistance` 以内なら、胸から境界へ垂直に伸ばした直線のまわりの範囲（その直線を軸にした円柱と境界が交わる面）に、`boundaryDetailSpacing` ごとの格子の点を描く。範囲の半径は境界までの距離で決め、`boundaryDetailShowDistance` で 0、`boundaryDetailFullDistance` で最大の `boundaryDetailRadius` になるよう直線で広げる（`getBoundaryPatchRadius`）。近づくほど範囲が広がり、`boundaryDetailFullDistance` より近づいても点は増えない。格子はワールドにそろえる（円柱は軸の向きにアンカーの中心から、まわりの向きに一周を割り切る角度ごと）。専用のパーティクル（`boundaryDetailParticleId`）で、大きさは目からの距離に応じて `boundaryDetailSize`（近く）から `boundaryDetailFarSize`（`boundaryDetailShowDistance` 以上）まで大きくする（近くは奥をふさがず、遠くも見える）。円柱の側面は、広がりきる（`field.radiusGrowTicks`）までは描かず（広がっている間は境界が動き続けるため）、効果が切れる高さの面の外の部分も描かない。
* **高さの面の平面・境界の近くの詳しい点の描き方**: どちらも `effects.boundaryDetailIntervalTicks`（2 tick）ごとに描き直す（速く動いても遅れが目立たないように）。パーティクルは専用の `anti_gravity_boundary` で、寿命をこの間隔と同じ 0.1 秒にしている（重ならない）。高さの面の平面の点の大きさは `heightLimitPlaneSize`。
* **HUD ヘルパー**: `getAntiGravityStrength`（体の重力強さ）と `getAntiGravityWarpStatus`（ワープ速度比と警告フラグ）を `hookshot-hud-system` へ提供する。

## 5. 実装ファイル一覧

* [type.ts](../../../src/modules/hookshot/hooks/anti-gravity/type.ts)
* [config.ts](../../../src/modules/hookshot/hooks/anti-gravity/config.ts)
* [math.ts](../../../src/modules/hookshot/hooks/anti-gravity/math.ts)
* [movement.ts](../../../src/modules/hookshot/hooks/anti-gravity/movement.ts)
* [hover-target.ts](../../../src/modules/hookshot/hooks/anti-gravity/hover-target.ts)
* [hover-probe.ts](../../../src/modules/hookshot/hooks/anti-gravity/hover-probe.ts)
* [device-hold.ts](../../../src/modules/hookshot/hooks/anti-gravity/device-hold.ts)
* [runtime.ts](../../../src/modules/hookshot/hooks/anti-gravity/runtime.ts)
* [index.ts](../../../src/modules/hookshot/hooks/anti-gravity/index.ts)
