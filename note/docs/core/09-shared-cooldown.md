# 09. クールダウンの共通化

> **状態**: 未着手
> **依存**: なし
> **挙動の変化**: なし
> **規模**: 小

## 目的

各フックショットとサブアイテムがそれぞれ書いている、アイテムのクールダウンの確認と開始をコアにまとめる。

## 現状

| 場所 | 確認 | 開始 |
| --- | --- | --- |
| anti-gravity（`runtime.ts`） | `isOnCooldown` で撃つ前に確認 | アンカーを撃つたびにラグの長さで開始 |
| cyclone 受け止めサイクロン（`fall-brake.ts`） | `isCycloneOnCooldown` で撃つ前に確認 | 受け止めサイクロンを出したときに開始 |
| redstone（`runtime-shot.ts`・`runtime-tick.ts`） | 撃つ前に確認 | 飛行の中断ペナルティで開始 |
| burst-charge（`burst-charge-system.ts`） | 使う前に確認 | 使ったときに開始 |

どれも `getItemCooldown` / `startItemCooldown` を例外処理で包み、カテゴリー名を自分の設定から渡している。

## 設計

* 定義に `cooldownCategory?: string` を追加する。
* コアの使用処理（`handleUse`）で、`cooldownCategory` があればクールダウン中かを確認し、クールダウン中なら撃たない（使用ブロックと同じ扱い）。
* `HookshotContext` に `startCooldown(player, ticks)` を追加する。定義の `cooldownCategory` でクールダウンを開始し、例外処理もコアで行う。
* フックショット以外（burst-charge）からも使えるように、確認と開始の関数は `addon-utils` の `item` にも置く（`isItemOnCooldown(player, category)`・`startItemCooldownSafe(player, category, ticks)`）。

## 完了目標

- [ ] `cooldownCategory` と `ctx.startCooldown` があり、コアの使用処理でクールダウン中の使用を止めている。
- [ ] anti-gravity・cyclone・redstone の撃つ前のクールダウン確認が、コアの確認に置き換わっている。
- [ ] 4か所の `getItemCooldown` / `startItemCooldown` の例外処理のコピーが、共通の関数に置き換わっている。
- [ ] 型チェックが通る。
- [ ] ゲーム内確認: anti-gravity のラグ中、受け止めサイクロンのクールダウン中、redstone の中断ペナルティ中、burst-charge のクールダウン中に使えないことと、クールダウンの長さ・表示が変わっていない。

## 未決事項

1. **クールダウン中に撃とうとしたときの反応**: 今は各フックショットで「何もしない」か「効果音を鳴らす」かが違う可能性がある。移す前に各実装を確認し、共通にするか定義で指定できるようにするかを決める。
