# 07. 格納アニメーションの余韻エフェクト化

> **状態**: 実装済み（ゲーム内確認待ち）
> **依存**: 05（余韻エフェクトのコア）。03 の後なら `system/retract.ts` を移すだけになる
> **挙動の変化**: なし
> **規模**: 中〜大（参照箇所が多い）

## 目的

フックが外れた後にワイヤーを縮めて戻す格納アニメーションを、アクティブなフックの状態から外し、余韻エフェクト（`core.retract`）にする。アクティブなフックの状態を「刺さっている・構えている」だけに単純化する。

## 現状

* 格納中は、アクティブなフックの状態（`ACTIVE_HOOK_KEY`）に `isRetracting: true` と格納用のフィールド（`retractDirection`・`retractLength`・`retractStepLength`・`retractThicknessScore`・`lastRetractTick`）を足した状態で持っている。
* 格納中も「アクティブなフックがある」扱いになるため、次の箇所が `isStateRetracting` で格納中かどうかを見分けている。

| 箇所 | 用途 |
| --- | --- |
| `HookshotSystem.unhook` | 格納中なら何もしない |
| `HookshotSystem.releaseOnDeath` | 格納中なら `onDetach` を呼ばずに破棄する |
| `HookshotSystem.toggleHook` | 格納中は撃てない（別のフックへの切り替えも待つ） |
| `HookshotSystem.init` の毎Tickループ | 格納中は格納の更新だけを行う。持ち替え・ブロック破壊で解除した後の判定 |
| `hud/hookshot-hud-system.ts` | 格納中の HUD 表示 |

* 格納アニメーションを使うのは bamboo・bone・rod・spring。
* bone は `getRetractStepCount` で、展開済みの骨の本数をステップ数にしている（設置の途中で解除すると、本数が少ない分だけ回収が短い）。

## 作業内容

1. 余韻エフェクト `core.retract` を登録する。
   * 開始: `unhook` の中の今の `startRetract`。ステップ数は今と同じく `resolveRetractConfig`（`getRetractStepCount`）で決める。アクティブなフックの状態は消し、格納に必要な値（方向・長さ・ステップ長・太さ・最後のtick・ワイヤーの見た目・フックショットID）を `data` に入れる。
   * `onTick`: 今の `updateRetractingState`（長さを縮め、閾値以下で `false`）。
   * `render`: 今の格納中の描画。
   * `endOn`: `dimension`。
   * `blocksUse: () => true`（今の「格納中は撃てない」）。
   * `onDuplicate: "replace"`。
2. アクティブなフックの状態から `isRetracting` と格納用のフィールドを削除する（`RetractState` の型も整理する）。
3. 上の表の各箇所を書き換える。
   * `unhook`・`releaseOnDeath`・毎Tickループの格納中の分岐は不要になる（格納中はアクティブなフックがない）。
   * `toggleHook` の格納中チェックは、`blocksUse` による使用ブロックで代わる。
   * HUD は `getAfterEffect(player, "core.retract")` で格納中を判定する。
4. `HookshotSystem.isStateRetracting` は、外部から使われなくなれば削除する。

## 完了目標

- [x] アクティブなフックの状態に `isRetracting` と格納用のフィールドがない。
- [x] 格納アニメーションが `core.retract` で動いている。
- [x] 上の表の箇所に、格納中を見分ける分岐が残っていない（HUD は余韻エフェクトで判定）。
- [x] 型チェックが通る。
- [ ] ゲーム内確認（bamboo・bone・rod・spring）: 次の挙動が変わっていない。
  * 解除後にワイヤーが縮んで戻る見た目と速さ、効果音
  * 格納中に撃てないこと（同じフックも別のフックも）
  * 格納中の HUD 表示
  * 格納中にディメンションを移動したり死亡したりしたときに、格納が終わること
  * bone を設置の途中で解除したとき、展開済みの骨の本数分だけの短い回収になること

## 未決事項

1. **格納中に別のフックショットを撃てるようにするか**: 余韻エフェクトにすると、格納中でも新しいフックを撃てるようにするのは `blocksUse` を外すだけになる。挙動が変わるので、このフェーズでは今のまま撃てないようにし、変えるかどうかは別に決める。

## 実装メモ

* `RetractState`（アクティブ状態の格納用フィールド）を削除し、余韻エフェクトの data `RetractEffectData`（`types.ts`）にした。格納設定（`retract`）とワイヤーの見た目は、data の `hookshotId` から毎Tick定義を引く（移行前と同じ）。
* 余韻エフェクトの登録は `HookshotSystem.init` の中（`registerRetractEffect`）。定義の取得をコールバックで渡す。
* `HookshotSystem.isStateRetracting` は削除し、代わりに `HookshotSystem.isRetracting(player)` を追加した（HUD が使う）。
* `toggleHook` で別のフックへ切り替えるとき、解除後に `blocksUse` の余韻エフェクト（格納など）があれば撃たない。
* 移行前の不具合が直る: 格納中にディメンションを移動すると、ディメンション移動の解除が格納中のため無視され、格納状態が残り続けていた。今は `endOn.dimension` で終わる。
* 小さな差: 格納中はアクティブなフックがなくなったので、空中使用記録の「空中に出ないまま10tickで消える」条件の判定が格納中にも進む（格納は1秒未満なので影響は小さい）。
