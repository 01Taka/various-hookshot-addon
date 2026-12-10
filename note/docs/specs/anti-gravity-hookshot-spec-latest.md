# 反重力フックショット（anti_gravity）最新仕様書

> 実装コード（`src/modules/hookshot/hooks/anti-gravity/`）に基づく最新の仕様書です。
> 調整可能なパラメータ（射程・半径・速度・高さ・時間・SE など）の具体値は記載せず、`config.ts` を参照する形で記述しています。

## 1. 基本仕様・定義

* **位置づけ**: 撃ったブロックへ**6 方向のいずれかに引く重力場**を置き、**プレイヤーの体に重力を宿らせて面から浮遊しながら移動**し、他のフックショットとも組み合わせられるフックショット。
* **識別子**: Hookshot ID `"anti_gravity"`（`ANTI_GRAVITY_HOOKSHOT_ID`）、アイテム ID `"various_hookshot_addon:anti_gravity_hookshot"`（`ANTI_GRAVITY_ITEM_ID`）。
* **射程**: 山なり発射（`system/ballistic-shot.ts`、`ballistic`）の飛翔時間だけで決まり、magnet と同じ。`maxDistance` は使わない（着弾すれば、重力の向きへは無限に届く）。
* **アンカーモード**: `"blockCenter"`。
* **クールダウン**: `"anti_gravity_hookshot"` カテゴリを使用し、発射ごとに固定クールダウン（`cooldownTicks`）と飛翔時間の長い方。
* **耐久消費**: `consumeDurabilityOnDetach: false`（**有効ブロック着弾時のみ** `1` 消費。外れ・弾かれ時は消費しない）。
* **状態管理方式**: アクティブ状態を持たず、余韻エフェクト `"antiGravity.field"` のみで管理するため、持ち替えや他フック使用でも消えない。
* **モーションシステム**: `motionSystem` に登録（`order: 10`）。

## 2. 発射・重力場の設置と時間経過

* **発射（`shootAntiGravity`）**:
  * 発射時点でクールダウンを開始し、山なりに撃つ（即着弾しない）。撃ったときの視線を覚えておく。
  * 現在の体の重力方向から `field.bounceAngleDeg` 以内を狙った場合は、撃たずに弾かれ、既存状態を維持する。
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
* **ホバーとエッジ保持（`hover`, `runtime.ts`）**:
  * 重力方向の床面（4 隅プローブ＋先読み）から基準高さ `hover.height` に浮遊する（`TemporaryLevitationManager` と `hover-target.ts` の `calculatePreciseNormalTarget` で制御）。
  * 他フックを手に持っていないとき、`Jump` で上昇（上限 `heightMax`）、`Sneak` で下降（下限 `heightMin`）できる。
  * 下げきったまま `Sneak` を押し続けると予告ビープ音ののち `cancelHoldTicks` で全状態（`pending` / `field` / `body`）を解除する。飛んでいる反重力も取り消す（消した後に着弾して重力場が出ないように）。
  * スニーク中および解除カウントダウン離脱後の一定時間（`edgeHoldGraceTicks`）は、段差から落ちないようエッジ保持が働く。
* **カスタム WASD 移動（`movement.ts`）**:
  * `body` があり滑空・飛行中でない間、バニラの `LateralMovement` と `Jump` 入力をロック（`"antiGravity.movement"`）し、重力面に沿った WASD 移動へ置き換える。
* **高速ワープ（`stepWarp`）**:
  * 円柱内で他フック未接続かつワープ猶予（リダイレクト直後 `warp.graceTicks`）中でないとき、重力方向の速度が閾値（`warp.speed`、エアロベスト装備時は `warp.aeroVestSpeed`）に達するとアンカー付近の安全な空間へテレポートし、`field` を解除・速度ゼロ・落下距離リセットを行う（閾値の `warnRatio` 以上で警告音）。

## 4. 描画・HUD

* **枠線・空間エフェクト**: 展開待ち（薄紫）と展開後（濃紫）のブロック枠線、重力線・流れるリング・アンカーリング・足元インジケーターを描画する。
* **HUD ヘルパー**: `getAntiGravityStrength`（体の重力強さ）と `getAntiGravityWarpStatus`（ワープ速度比と警告フラグ）を `hookshot-hud-system` へ提供する。

## 5. 実装ファイル一覧

* [type.ts](file:///C:/Users/user/.gemini/antigravity/worktrees/various-hookshot-addon/hookshot_design_docs_migration/src/modules/hookshot/hooks/anti-gravity/type.ts)
* [config.ts](file:///C:/Users/user/.gemini/antigravity/worktrees/various-hookshot-addon/hookshot_design_docs_migration/src/modules/hookshot/hooks/anti-gravity/config.ts)
* [math.ts](file:///C:/Users/user/.gemini/antigravity/worktrees/various-hookshot-addon/hookshot_design_docs_migration/src/modules/hookshot/hooks/anti-gravity/math.ts)
* [movement.ts](file:///C:/Users/user/.gemini/antigravity/worktrees/various-hookshot-addon/hookshot_design_docs_migration/src/modules/hookshot/hooks/anti-gravity/movement.ts)
* [hover-target.ts](file:///C:/Users/user/.gemini/antigravity/worktrees/various-hookshot-addon/hookshot_design_docs_migration/src/modules/hookshot/hooks/anti-gravity/hover-target.ts)
* [hover-probe.ts](file:///C:/Users/user/.gemini/antigravity/worktrees/various-hookshot-addon/hookshot_design_docs_migration/src/modules/hookshot/hooks/anti-gravity/hover-probe.ts)
* [runtime.ts](file:///C:/Users/user/.gemini/antigravity/worktrees/various-hookshot-addon/hookshot_design_docs_migration/src/modules/hookshot/hooks/anti-gravity/runtime.ts)
* [index.ts](file:///C:/Users/user/.gemini/antigravity/worktrees/various-hookshot-addon/hookshot_design_docs_migration/src/modules/hookshot/hooks/anti-gravity/index.ts)
