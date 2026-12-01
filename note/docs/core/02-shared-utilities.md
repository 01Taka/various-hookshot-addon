# 02. 共通ユーティリティの追加

> **状態**: 実装済み（ゲーム内確認待ち）
> **依存**: なし
> **挙動の変化**: なし
> **規模**: 小

## 目的

各フックショットに同じ処理がコピーされている小さな判定・操作を、共通のユーティリティにまとめる。04（空中使用記録）など後のフェーズで使う下準備にもなる。

## 現状

| 処理 | 今ある場所 | 内容 |
| --- | --- | --- |
| 接地の判定 | bamboo（2か所）・elastic（3か所）・cyclone（2か所）の計7か所 | `player.isOnGround \|\| player.isInWater \|\| player.isClimbing` |
| ブロックが壊れたかの判定 | cyclone・magnet・zipline・anti-gravity の各ファイル、コアの `isAnchorSupported` | 空気・液体なら壊れた。取得できない（`undefined`・例外）場合は残っているとみなす |
| 落下ダメージのリセット | zipline・magnet・cyclone（受け止めサイクロン） | 低速落下（`slow_falling`）を1tick、パーティクルなしで付与する |

## 作業内容

`src/lib/addon-utils/` に次の関数を追加し、各所の重複を置き換える。

| 関数 | 置き場所 | 置き換え対象 |
| --- | --- | --- |
| `isGroundedForHookshot(player): boolean` | `player/player.utils.ts` | 接地の判定7か所 |
| `isBlockGone(dimension, location): boolean` | `block/block.utils.ts` | cyclone の `isCycloneBlockBroken`、magnet の `isMagnetBlockBroken`、zipline の `isSupportBlockBroken`、anti-gravity の `isAnchorBlockGone`、コアの `isAnchorSupported` の中の判定 |
| `resetFallDistance(player): void` | `player/player.utils.ts` | 低速落下の1tick付与3か所 |

* 関数名は既存の `addon-utils` の命名に合わせて調整してよい。
* `isBlockGone` は今の各実装と同じく「取得できなければ残っているとみなす」にする。
* redstone の `isPassableBlockAt` は「取得できなければ通れる」とみなす別の目的の判定なので、置き換えない。
* 低速落下の付与で、今の各実装の `amplifier` と `showParticles` が同じかを確認し、違う場合は引数で指定できるようにする。

## 完了目標

- [x] 3つの関数が `addon-utils` にあり、`index.ts` から公開されている。
- [x] 上の表の置き換え対象に、同じ判定・操作のコピーが残っていない。
- [x] 型チェックが通る。
- [ ] ゲーム内確認: 次の挙動が変わっていない。
  * bamboo・elastic の空中連続使用（着地でリセットされる）
  * cyclone・magnet・zipline でブロックを壊したときの解除
  * zipline の落下ダメージ保護、magnet の吸着、受け止めサイクロンの成功時の落下ダメージのリセット

## 対象外

* ブロック破壊による解除の仕組みそのものの共通化（`anchorSupport`）。このフェーズでは判定関数をまとめるだけ。

## 実装メモ

* 接地の判定は、bamboo 2か所・elastic 3か所・cyclone 風の余韻 1か所を `isGroundedForHookshot` に置き換えた。cyclone 大砲発射（フェーズ1の発射直後は `isOnGround` だけ判定しない）と受け止めサイクロン（登攀を含めない）は条件が違うため、今の判定のまま残している（06 で余韻エフェクトに移すときに整理する）。
* 低速落下の付与は、3か所とも `amplifier: 0`・`showParticles: false` で同じだった。`resetFallDistance` は引数で変えられるようにしてある。
