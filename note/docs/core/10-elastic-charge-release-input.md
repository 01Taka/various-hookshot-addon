# 10. elastic のチャージ＆リリース入力をフック側へ

> **状態**: 実装済み（ゲーム内確認待ち）
> **依存**: 01（`slackSpeed` を先に elastic へ移しておく）
> **挙動の変化**: なし
> **規模**: 小〜中

## 目的

コアの巻き取り入力処理（`handleReelInput`）に入っている elastic 専用の分岐を、汎用のフックで表せる形にして elastic 側へ寄せる。コアが elastic の状態のフィールドを直接のぞかないようにする。

## 現状

定義の `hasChargeRelease: true`（elastic だけが設定）によって、コアの `handleReelInput` が次のように振る舞いを変えている。

* `"isChargeReleasing" in state` で elastic の状態を直接のぞき、射出中はジャンプ入力を無視する。
* ジャンプとスニークの同時押し・スニーク押下のときに、`isReelingIn` を解除しない（チャージを維持する）。

つまり「チャージ＆リリース型の入力」という elastic の仕様が、コアの入力処理に埋め込まれている。

## 設計

入力の扱いを、汎用のフックで elastic 側から指定できるようにする。

```ts
/**
 * 巻き取り入力をコアが処理する前に呼ばれ、入力の解釈を調整する。
 * 返した値でジャンプ・スニークの押下を上書きしたり、isReelingIn を維持するかを指定する。
 */
adjustReelInput?: (
  player: Player,
  state: TState,
  input: { jumpPressed: boolean; sneakPressed: boolean },
) => { jumpPressed: boolean; sneakPressed: boolean; keepReelingIn?: boolean };
```

* elastic は `adjustReelInput` で「射出中はジャンプを無視する」「チャージ中はスニークで `isReelingIn` を解除しない」を返す。
* コアは `hasChargeRelease` と `isChargeReleasing` の参照をやめ、`adjustReelInput` の結果だけを見る。
* 既存の `canHandleReelInput`（bone・spring）で足りる部分があれば、そちらに寄せてもよい。実装時にどちらが素直かを決める。

## 完了目標

- [x] コアの `handleReelInput` に、`hasChargeRelease` と `isChargeReleasing` の参照が残っていない。
- [x] 定義から `hasChargeRelease` が消え、elastic のチャージ＆リリースの入力の扱いが elastic のファイルの中で完結している。
- [x] 型チェックが通る。
- [ ] ゲーム内確認（elastic）: 次の挙動が変わっていない。
  * ジャンプ長押しでチャージし、離すと射出されること
  * 射出中にジャンプしても再チャージされないこと
  * チャージ中のスニーク・同時押しでチャージが維持されること
  * 追加チャージ・マイルストーンの効果音
- [ ] ゲーム内確認: elastic 以外の巻き取り（bamboo・rigid・rod・spring）の入力が変わっていない。

## 実装メモ

* `canHandleReelInput` は「入力処理そのものを止める」判定なので、入力の上書きとチャージ維持には向かず、`adjustReelInput` を追加した。
* `jumpConsumed`・`sneakConsumed`（押下の消費フラグ）の更新には、今までどおり元の入力を使う。`adjustReelInput` の結果は、その後の分岐（同時押し・スニーク・ジャンプ）にだけ使う。
* `keepReelingIn` が効くのは、移行前の `hasChargeRelease` と同じく、スニーク押下と同時押しの分岐だけ。ジャンプが止められたときと何も押していないときは、今までどおり `isReelingIn` を解除する。
