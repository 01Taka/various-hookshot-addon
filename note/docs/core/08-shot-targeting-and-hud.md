# 08. 撃ち方と HUD の距離表示の共通化

> **状態**: 実装済み（ゲーム内確認待ち）
> **依存**: 03（推奨。分割後の発射・着弾のファイルに追加する）
> **挙動の変化**: あり（HUD の距離表示のずれが直る。発射・着弾の挙動は変えない）
> **規模**: 中
>
> **後の変更**: 装置系（cyclone・magnet・anti-gravity）を山なり発射に変え、発射タイプ・設置タイプを入れた後、`validateTarget`・`previewAnchor` は使うフックショットがなくなったので削除した。刺す位置は `anchorMode` ではなく設置タイプで決まり、HUD は山なりの発射タイプに距離を出さない。今の仕組みは `src/modules/hookshot/README.md` の「発射・設置・解除」「狙い先」を参照。

## 目的

独自の撃ち方（`customShot`）を使うフックショットに重複している「狙い先の決め方」をコアにまとめる。あわせて、HUD の距離表示が各フックショットの実際の狙い方と同じ判定を使うようにし、表示のずれを直す。

## 現状

* 全11種類のうち6つ（cyclone・magnet・anti-gravity・bone・zipline・redstone）は `customShot` を使い、次の処理をそれぞれ書いている。
  * レイキャスト（`getBlockFromViewDirection`）と、失敗時の例外処理
  * 空振りの効果音
  * 状態の保存と、発射の効果音
* **ブロックの中心に刺す**処理（ヒットしたブロックの座標を整数にし、`+0.5` した点をアンカーにする）は、cyclone・magnet・anti-gravity の3つにほぼ同じコードがある。
* **HUD の距離表示がずれている。** HUD（`hud/hookshot-hud-system.ts` の `updatePreviewDistanceUi`）は、全フックショット共通で「ブロック表面に刺す」前提（`calculateAnchorPosition`）で距離を計算している。そのため次のフックショットでは、表示が実際と少しずれる。
  * 中心に刺すフックショット（cyclone・magnet・anti-gravity）
  * 独自の条件で狙うフックショット（cyclone の半径の条件、zipline など）

## 設計

定義に次を追加し、コアの撃ち方と HUD の距離表示で同じ判定を使う。

```ts
/** 刺す位置（デフォルト: "surface"） */
anchorMode?: "surface" | "blockCenter";
/** 着弾できるかの追加条件。false なら空振り扱い */
validateTarget?: (player: Player, hit: BlockRaycastHit) => boolean;
/** HUD の距離表示用に、狙い先のアンカーを返す（独自の撃ち方のフック向け。省略時はコアの判定を使う） */
previewAnchor?: (player: Player) => Vector3 | null;
```

* コアに「視線の先から狙い先のアンカーを求める」関数を1つ作り、`shot` と HUD の両方から使う。`anchorMode` と `validateTarget` を反映する。
* cyclone・magnet・anti-gravity は、`anchorMode: "blockCenter"` と（必要なら）`validateTarget` を使い、レイキャストとアンカー計算をコアに任せる。
  * 着弾後の状態の作り方が独自なので、`customShot` は残してよい。その場合も、レイキャストとアンカー計算はコアの関数を呼ぶ。
* zipline・redstone・bone は撃ち方そのものが独自なので `customShot` のまま。HUD がずれる場合は `previewAnchor` で上書きする。

## 完了目標

- [x] `anchorMode`・`validateTarget`・`previewAnchor` が定義にあり、コアの狙い先を求める関数が `shot` と HUD の両方から使われている。
- [x] cyclone・magnet・anti-gravity に、ブロックの中心に刺すアンカー計算のコピーが残っていない。
- [x] 型チェックが通る。
- [ ] ゲーム内確認: 全11種類で、発射・着弾・空振りの挙動と効果音が変わっていない。
- [ ] ゲーム内確認: cyclone・magnet・anti-gravity で、HUD の距離表示が実際に刺さる位置までの距離と一致している。cyclone で半径の条件を満たさない場所を狙ったとき、HUD が着弾できない表示になる。

## 未決事項

1. **HUD で「着弾できない」場所をどう見せるか**: 今は射程外なら表示を消すだけ。`validateTarget` で弾かれる場所（cyclone の半径の外など）を、表示を消すか、別の色・文言で示すかを決める。

## 実装メモ

* コアの判定は `system/targeting.ts` の `findShotTarget`（`HookshotSystem.findShotTarget` で公開）。戻り値は `{ hit, anchor, blockPos, valid }` で、何にも当たらなければ `null`。標準の `shot` もこれを使う。
* `validateTarget` は第3引数に `anchor` を受け取るようにした（cyclone の半径の条件がアンカーからの距離で決まるため）。
* `findShotTarget` は定義全体ではなく `maxDistance`・`anchorMode`・`validateTarget`・`previewAnchor` だけを要求する（`TargetingDefinition`）。magnet・anti-gravity は設定オブジェクトをそのまま渡す。cyclone は `validateTarget` を `index.ts` で設定しているので、登録済みの定義を引いて渡す。
* magnet の `createMagnetStateFromHit` は `createMagnetState(player, anchor, blockPos)` に変えた。
* 未決事項 1: `validateTarget` で弾かれる場所は、表示を消さずに `[着弾不可]`（赤）を付けて距離を表示することにした。
* zipline・redstone・bone の `previewAnchor` は実装していない。HUD がずれるかはゲーム内で確認してから、必要なら追加する。
