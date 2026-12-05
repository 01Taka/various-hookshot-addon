# 反重力フックショット（anti_gravity）最新仕様書

> 実装コード（`src/modules/hookshot/hooks/anti-gravity/`）に基づく最新の仕様書です。設計メモ（v1〜v6）やコメントよりも実際の実装を優先して記載しています。

## 1. 基本仕様・定義

| 項目 | 実装値 | 参照 |
| --- | --- | --- |
| Hookshot ID | `"anti_gravity"` | `type.ts` (`ANTI_GRAVITY_HOOKSHOT_ID`) |
| アイテム ID | `"various_hookshot_addon:anti_gravity_hookshot"` | `config.ts` (`ANTI_GRAVITY_ITEM_ID`) |
| 最大射程 | `300` ブロック | `config.ts` (`maxDistance`) |
| アンカーモード | `"blockCenter"` | `config.ts` (`anchorMode`) |
| クールダウン | カテゴリ `"anti_gravity_hookshot"` / 発射ごとに **`20` tick 固定** | `config.ts`, `runtime.ts` |
| 耐久消費 | `consumeDurabilityOnDetach: false`（**着弾時のみ** `1` 消費） | `config.ts`, `runtime.ts` |
| 状態管理方式 | アクティブ状態を持たず、余韻エフェクト `"antiGravity.field"` のみで管理 | `runtime.ts` |
| モーションシステム | `setMotionMode("anti-gravity", "system")`, `order: 10` | `index.ts`, `runtime.ts` |

## 2. 発射・重力場の設置と時間経過

* **発射（`shootAntiGravity`）**:
  * 発射時点で必ず `20` tick のクールダウンを開始し、`"crossbow.shoot"` を再生する。
  * 空振り時、または現在の体の重力方向から **`10°` 以内**（`bounceAngleDeg: 10`）を狙って撃った場合は弾かれ（SE `"item.shield.block"`）、耐久消費なしで既存状態を維持する。
  * 有効ブロック着弾時: 視線方向から現在の重力方向を除いた 6 軸（東西南北上下、同率時は Y 優先）へ重力方向 `gravityDir` を決定し、展開待ち（`pending`, `lagTicks: 6`）を設定して耐久を `1` 消費する（SE `"place.chain"`）。
* **展開と円柱領域（`stepPending`, `stepField`）**:
  * `6` tick のラグ経過後、重力場 `field` が展開される（SE `"mob.shulker.shoot"`）。アンカーブロックが破壊されると `pending` / `field` は消滅する。
  * 円柱は `gravityDir` 軸に沿って無限長、半径は `120` tick（`radiusGrowTicks`）かけて `3`m → `50`m へ 4 次イージングで拡大する。
  * `120` tick 経過後に円柱の外へ出ると `field` は消滅する（SE `"beacon.deactivate"`）。
  * 円柱内にいる間は体の重力 `body.elapsedTicks` が `0` に保たれ、展開後 `20` tick 以内（`redirectWindowTicks`）の初回進入時（他フック未接続時）は速度ベクトルを `gravityDir` 方向へ回転（リダイレクト、SE `"mob.shulker.bullet.hit"`）する。

## 3. 体の重力・ホバー・移動・採掘・ワープ

* **体の重力（`body`）**:
  * 円柱を出た後、`holdTicks: 10` tick は強さ `100%` を維持し、その後 `fadeTicks: 20` tick かけて `0%` まで減衰する（計 `30` tick）。
  * 重力大きさ `0.08`（`MINECRAFT_GRAVITY`）、軸方向空気抵抗 `0.98`、直交方向 `0.91`。
  * `body` が存在する間は `world.beforeEvents.entityHurt` で**落下ダメージをキャンセル**し、慣性飛行を抑制する。非接地時は採掘速度上昇 V（`hasteAmplifier: 4`）を付与する。
* **ホバーとエッジ保持（`hover`, `runtime.ts`）**:
  * 重力方向の床面（4 隅プローブ + `0.6`m 先読み）から基準高さ **`1.5`m**（`hover.height`）に浮遊する。`system` + `effect` モードでは `TemporaryLevitationManager` と `calculatePreciseNormalTarget` で滑らかに制御（最大上向き加速度 `0.16`）。
  * `Jump` で最大 `4.0`m まで上昇、`Sneak` で最小 `0.5`m まで下降（各 `0.18`/tick、他フック所持時は無効）。
  * `0.5`m に下げきったまま `Sneak` を押し続けると `5, 15, 25` tick 目にビープ音が鳴り、**`35` tick**（`cancelHoldTicks`）で全状態（`pending` / `field` / `body`）を解除する（SE `"mob.shulker.close"`）。
  * スニーク中および解除カウントダウン開始後の離脱 `16` tick（`edgeHoldGraceTicks`）は、床が `0.25`m 以上落ちる段差から落ちないよう接線移動を止める。
* **カスタム WASD 移動（`movement.ts`）**:
  * `body` があり滑空・飛行中でない間、バニラの `LateralMovement` と `Jump` 入力をロック（`"antiGravity.movement"`）し、重力面に沿った WASD 移動（`accel: 0.04`）へ置き換える。
* **高速ワープ（`stepWarp`）**:
  * 円柱内で他フック未接続かつワープ猶予（リダイレクト直後 `40` tick）中でないとき、重力方向の速度が閾値 **`2.5`**（エアロベスト装備時 **`3.2`**）に達するとアンカー付近の安全な空間へテレポート（SE `"mob.endermen.portal"`）し、`field` を解除・速度ゼロ・落下距離リセットを行う。`70%` 以上で警告音 `"note.chime"` が鳴る。

## 4. 描画・HUD

* **ブロック枠線**: 展開待ちは薄紫 `ANTI_GRAVITY_CHARGE_OUTLINE_STYLE`、展開後は濃紫 `ANTI_GRAVITY_FIELD_OUTLINE_STYLE`。
* **空間エフェクト**: 重力線（`wire_anti_gravity`）、流れるリング（`anti_gravity_ring`）、アンカーリング（`anti_gravity_anchor_ring`）、足元インジケーター（`anti_gravity_indicator`）を描画。
* **HUD ヘルパー**: `getAntiGravityStrength`（体の重力強さ `0..1`）と `getAntiGravityWarpStatus`（ワープ速度比と警告フラグ）を `hookshot-hud-system` へ提供する。

## 5. 実装ファイル一覧

* [type.ts](file:///C:/Users/user/.gemini/antigravity/worktrees/various-hookshot-addon/hookshot_design_docs_migration/src/modules/hookshot/hooks/anti-gravity/type.ts)
* [config.ts](file:///C:/Users/user/.gemini/antigravity/worktrees/various-hookshot-addon/hookshot_design_docs_migration/src/modules/hookshot/hooks/anti-gravity/config.ts)
* [math.ts](file:///C:/Users/user/.gemini/antigravity/worktrees/various-hookshot-addon/hookshot_design_docs_migration/src/modules/hookshot/hooks/anti-gravity/math.ts)
* [movement.ts](file:///C:/Users/user/.gemini/antigravity/worktrees/various-hookshot-addon/hookshot_design_docs_migration/src/modules/hookshot/hooks/anti-gravity/movement.ts)
* [hover-precise.ts](file:///C:/Users/user/.gemini/antigravity/worktrees/various-hookshot-addon/hookshot_design_docs_migration/src/modules/hookshot/hooks/anti-gravity/hover-precise.ts)
* [hover-probe.ts](file:///C:/Users/user/.gemini/antigravity/worktrees/various-hookshot-addon/hookshot_design_docs_migration/src/modules/hookshot/hooks/anti-gravity/hover-probe.ts)
* [runtime.ts](file:///C:/Users/user/.gemini/antigravity/worktrees/various-hookshot-addon/hookshot_design_docs_migration/src/modules/hookshot/hooks/anti-gravity/runtime.ts)
* [index.ts](file:///C:/Users/user/.gemini/antigravity/worktrees/various-hookshot-addon/hookshot_design_docs_migration/src/modules/hookshot/hooks/anti-gravity/index.ts)
