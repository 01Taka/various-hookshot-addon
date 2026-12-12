# 反重力フックショット（anti_gravity）直線投げに変える前の仕様書（山なり発射）

> [!WARNING]
> **これは古い仕様です。** 最新の実装仕様は [anti-gravity-hookshot-spec-latest.md](../../specs/anti-gravity-hookshot-spec-latest.md) を参照してください。

> 装置を直線に投げてカウントダウンで展開する形（`note/ideas/3-promising/anti-gravity-straight-throw.md`）に変える前の、山なりに発射していたときの仕様（2026-12-12 の `main` の最新仕様書をそのまま残したもの）。

> 実装コード（`src/modules/hookshot/hooks/anti-gravity/`）に基づく当時の仕様書です。
> 調整可能なパラメータ（射程・半径・速度・高さ・時間・SE など）の具体値は記載せず、`config.ts` を参照する形で記述しています。
> 装置を山なりに発射する前（即着弾していたとき）の仕様は [anti-gravity-hookshot-pre-ballistic-spec.md](anti-gravity-hookshot-pre-ballistic-spec.md) に残しています。

## 1. 基本仕様・定義

* **位置づけ**: 撃ったブロックへ**6 方向のいずれかに引く重力場**を置き、**プレイヤーの体に重力を宿らせて面から浮遊しながら移動**し、他のフックショットとも組み合わせられるフックショット。
* **識別子**: Hookshot ID `"anti_gravity"`（`ANTI_GRAVITY_HOOKSHOT_ID`）、アイテム ID `"various_hookshot_addon:anti_gravity_hookshot"`（`ANTI_GRAVITY_ITEM_ID`）。
* **発射・設置タイプ**: 発射 `"ballistic"`（山なり）、設置 `"custom"`（カスタム）。タイプごとの共通の振る舞いは `src/modules/hookshot/README.md` の「発射・設置・解除」を参照。
* **射程**: 山なり発射（`system/ballistic-shot.ts`、`ballistic`）の飛翔時間だけで決まり、magnet と同じ。`maxDistance` は持たない。HUD に狙い先までの距離は出さない（着弾すれば、重力の向きへは無限に届く）。
* **アンカーモード**: 設置タイプ `"custom"` の `anchorMode: "blockCenter"`（着弾したブロックの中心）。
* **クールダウン**: `"anti_gravity_hookshot"` カテゴリを使用し、発射ごとに固定クールダウン（`cooldownTicks`）と飛翔時間の長い方。
* **耐久消費**: `consumeDurabilityOnDetach: false`（**有効ブロック着弾時のみ** `1` 消費。外れ・弾かれ時は消費しない）。
* **状態管理方式**: アクティブ状態を持たず、余韻エフェクト `"antiGravity.field"` のみで管理するため、持ち替えや他フック使用でも消えない。
* **モーションシステム**: `motionSystem` に登録（`order: 10`）。

## 2. 発射・重力場の設置と時間経過

* **発射（`shootAntiGravity`）**:
  * 発射時点でクールダウンを開始し、山なりに撃つ（即着弾しない）。撃ったときの視線を覚えておく。
  * 現在の体の重力方向から `field.bounceAngleDeg` 以内を狙った場合は、撃たずに弾かれ、既存状態を維持する（弾かれたときも `cooldownTicks` のクールダウンは付く。耐久値は消費しない）。
  * 今の重力場は、着弾するまでそのまま効いている。
* **着弾（`onAntiGravityBallisticLand`）**:
  * **撃ったときの視線**から、着弾したときの体の重力方向を除いた **6 軸**（東西南北上下、同率時は Y 優先）へ重力方向 `gravityDir` を決定する（「着弾時の値に置き換える」ルールの例外）。
  * 弾かれる判定は撃った瞬間だけで、着弾したときはしない。
  * それ以外は、今の重力場をこの瞬間に解除して展開待ち（`pending`, `field.lagTicks`）を設定し、耐久を `1` 消費する。
  * 持ち替えていた・他のフックショットを使っていた場合も外れにしない（`ballistic.landRegardlessOfHookState`）。
  * 何にも当たらない・奈落・時間切れは外れ（耐久消費なし）。
* **展開と円柱領域（`stepPending`, `stepField`）**:
  * ラグ経過後に重力場 `field` が展開される（アンカーブロックが破壊されると消滅）。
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
  * 下げきったまま `Sneak` を押し続けると予告ビープ音ののち `cancelHoldTicks` で全状態（`pending` / `field` / `body`）を解除する。飛んでいる反重力も取り消す（消した後に着弾して重力場が出ないように）。
  * スニークで段差から落ちないエッジ保持はない（八角形が大きいので縁から落ちにくい。`Sneak` はかえって八角形を縮める）。
* **床の面の表示（`effects`）**:
  * 床面の上に、測る 12 点（外側 8 点・内側 4 点）を描く。今の床面に乗っていない点（遮られていると分かった点を含む）は薄いパーティクル（`indicatorFaintParticleId`）で描き、乗り直しても `supportHoldTicks` の間は薄いまま保つ。
* **カスタム WASD 移動（`movement.ts`）**:
  * `body` があり滑空・飛行中でない間、バニラの `LateralMovement` と `Jump` 入力をロック（`"antiGravity.movement"`）し、重力面に沿った WASD 移動へ置き換える。
* **高速ワープ（`stepWarp`）**:
  * 円柱内で他フック未接続かつワープ猶予（リダイレクト直後 `warp.graceTicks`）中でないとき、重力方向の速度が閾値（`warp.speed`、エアロベスト装備時は `warp.aeroVestSpeed`）に達するとアンカー付近の安全な空間へテレポートし、`field` を解除・速度ゼロ・落下距離リセットを行う（閾値の `warnRatio` 以上で警告音）。

## 4. 描画・HUD

* **山なり発射の軌跡**: 飛んでいる反重力は、通った順に紫の点を残し、手前から描かれて手前から消える（予測線はない）。外れでは `ballistic.missSoundId` を鳴らす。
* **枠線・空間エフェクト**: 展開待ち（薄紫）と展開後（濃紫）のブロック枠線、重力線・流れるリング・アンカーリング・足元インジケーターを描画する。
* **HUD ヘルパー**: `getAntiGravityStrength`（体の重力強さ）と `getAntiGravityWarpStatus`（ワープ速度比と警告フラグ）を `hookshot-hud-system` へ提供する。

## 5. 実装ファイル一覧

* [type.ts](../../../../src/modules/hookshot/hooks/anti-gravity/type.ts)
* [config.ts](../../../../src/modules/hookshot/hooks/anti-gravity/config.ts)
* [math.ts](../../../../src/modules/hookshot/hooks/anti-gravity/math.ts)
* [movement.ts](../../../../src/modules/hookshot/hooks/anti-gravity/movement.ts)
* [hover-target.ts](../../../../src/modules/hookshot/hooks/anti-gravity/hover-target.ts)
* [hover-probe.ts](../../../../src/modules/hookshot/hooks/anti-gravity/hover-probe.ts)
* [runtime.ts](../../../../src/modules/hookshot/hooks/anti-gravity/runtime.ts)
* [index.ts](../../../../src/modules/hookshot/hooks/anti-gravity/index.ts)
