# 01. 使われていないオプションの削除と elastic 専用処理の移動

> **状態**: 実装済み（ゲーム内確認待ち）
> **依存**: なし
> **挙動の変化**: なし
> **規模**: 小

## 目的

コアの定義（`HookshotDefinition`）にある、どこからも使われていないオプションと、elastic だけのためにコアに置かれている処理を片付ける。後のフェーズでコアを分割・拡張する前に、不要なものを減らしておく。

## 現状

コアのオプションを、実際にどのフックショットが使っているかを数えた結果。

| オプション | 使っているフック | 問題 |
| --- | --- | --- |
| `onCreateState` | なし | コアの `createBaseState` で呼んでいるが、設定しているフックショットがない |
| `getRenderExtraCharge` | elastic | elastic は独自の描画（`render`）を持つため、コアの標準描画を通らず一度も呼ばれない |
| `slackSpeed`（`ReelConfig` の連続式） | elastic | ロープのたるみに応じて巻き取り速度を変える処理。コアの `reel()` の中にあるが、elastic だけが使う。elastic には巻き取り速度を変える `modifyReelSpeed` がすでにある |

## 作業内容

1. **`onCreateState` を削除する**
   * `types.ts` の定義と、`hookshot-system.ts` の `createBaseState` での呼び出しを削除する。
2. **`getRenderExtraCharge` を削除する**
   * `types.ts` の定義、コアの標準描画での呼び出し、elastic の `index.ts` の設定を削除する。
   * elastic の描画（`renderElasticWire`）が `state.extraCharge` を直接使っていることを確認する。
3. **`slackSpeed` を elastic の `modifyReelSpeed` に移す**
   * 今のコアの計算（短縮中・着弾中に、たるみ `currentLength - 距離` に応じて速度を補間する）を、elastic の `modifyElasticReelSpeed` の**先頭**に移す。
   * コアでは `slackSpeed` を反映した速度が `modifyReelSpeed` に渡されているので、移した後も「たるみの補間 → elastic 独自の距離による補間」の順番を保つ。
   * `ReelConfig` から `slackSpeed` を削除し、elastic の `config.ts` の値（`4.5`）は elastic 独自の設定として残す。

## 完了目標

- [x] `onCreateState`・`getRenderExtraCharge`・`slackSpeed` が `types.ts` と `hookshot-system.ts` から消えている。
- [x] elastic の巻き取り速度の計算が、elastic のファイルの中だけで完結している。
- [x] 型チェックが通る。
- [ ] ゲーム内確認: elastic でたるんだ状態から巻き取ったときの速さと、チャージ中の伸び方が変わっていない。
- [ ] ゲーム内確認: elastic のワイヤーの描画（チャージ量による見た目）が変わっていない。

## 対象外

* elastic 専用の入力処理（`hasChargeRelease`）は影響範囲が大きいので、10 で扱う。
* `customApplyLengthDelta`（elastic のみ）は、長さの変え方を丸ごと差し替える正当な拡張口なので残す。
