# 反重力の軸と円を、進む向きへずらして描く（2026-12-13）

反重力の重力場の、軸の直線と流れる円（円柱の範囲）を描く範囲を、軸に沿った速さに応じて進む向きへずらした。

- 今の仕様: [anti-gravity-hookshot-spec-latest.md](../docs/specs/anti-gravity-hookshot-spec-latest.md) の「空間エフェクト」
- コード: `src/modules/hookshot/hooks/anti-gravity/math.ts`（`getLookaheadAlong`）、`runtime.ts`（`getViewCenterAlong`・`renderAxisLine`・`renderRings`）、`config.ts`・`type.ts` の `effects.axisLookahead*`
- テスト: `tests/hookshot/anti-gravity-warp-timer.test.ts` の「軸の直線・流れる円を描く範囲の中心」

## 発端

人が TODO に挙げていた：「外側の円柱の範囲と軸のパーティクルを、移動の速さに合わせて進む向きへずらす。進む先の情報を早く見られるようにする。」
人の指示：「円柱と軸のパーティクルを軸方向の速度に応じて進む向きへずらす修正を行って」。

始めた時点の形：軸の直線と流れる円は、プレイヤー（胸の位置）を中心に、軸に沿って前後 100m ずつ描いていた。

## 試した案

### 1. 描く範囲の中心を、速さ × 20 tick だけ先へずらす

- **出した人**: 人（ずらす量の決め方と値は AI）
- **狙い**: 進む先の情報を早く見られるようにする
- **形**:
  - 描く範囲の中心を、軸に沿った速さで 20 tick（1 秒）進む分だけ進む向きへずらす。速さ 2 なら 40m 先が中心になり、140m 先まで見える。
  - ずらすのは範囲の半分の 8 割（80m）まで。プレイヤーは描く範囲の中に残る。
  - 粒子は軸の上の決まった位置に置いたままなので、ずらしても範囲の端が動くだけでちらつかない。
  - アンカーの面に描くものと、円柱の側面に近づいたときの「境界の近くの詳しい点」はずらしていない。
- **結果**: 採用（実機ではまだ見ていない）

## 今の形

- 止まっていれば今までどおりプレイヤーが中心。動くと、速さに応じて進む向きへずれる。
- 調整値は `effects.axisLookaheadTicks`（20）・`axisLookaheadMaxRatio`（0.8）。
- 確かめたこと：テスト（止まっていればずれない・進む向きへずれる・速いほど大きい・プレイヤーは範囲の中に残る）、速いテスト 985 件。実機はまだ。

## コミット

- `1503d5d` feat(anti-gravity): draw the axis line and rings ahead along the axis
- `303b386` chore: bump pack manifests to v1.0.729
