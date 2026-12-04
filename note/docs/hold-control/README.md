# 留まる・面を越えない処理の共通化

骨・マグネット・反重力では、「その場に留まる」「高さを保つ」処理がそれぞれ別の方法で書かれていて、ジッター（細かい揺れ）が出ている。作り方のノウハウも共有されていない。そこで、次の 2 つの汎用関数を用意し、各フックはそこから使う形にする。

| 関数 | 制約 | 使う場所 |
| --- | --- | --- |
| 点保持（`holdAtPoint`、仮称） | 3 軸とも目標座標へ戻す（両側） | 骨 k=3、マグネットの吸着（aligning / locked） |
| 面制約（`constrainToPlane`、仮称） | 面の法線方向で、面を越える速度成分だけを止める（片側）。面に沿った移動は自由 | 反重力のホバー（床の面 + h） |

## 進め方

1. **目標速度 0 の計測**（このページの計測コマンド）。「目標速度 → インパルス → 実際の速度」の変換だけで、どれだけ揺れるかを測る。
2. 点保持を作り、骨 k=3 相当の計測をする。
3. 面制約を作り、反重力ホバー相当の計測をする。
4. 骨 → マグネット → 反重力の順に、各フックを汎用関数へ移す。

## ファイル

内容の種類ごとに分けている。

| ファイル | 内容 |
| --- | --- |
| [commands.md](commands.md) | 計測コマンドの使い方と出力の読み方（`jitter`・`gravity`・`gravityscan`・`hold`・`rhold`・`rholdscan`・`magstick`・`magsettle`・`physscan`・`hoverstat`） |
| [design.md](design.md) | 制御の設計とシミュレーション（`calculateHoldImpulse`・`HoldController`・`RobustHoldController`・マグネットの吸着） |
| [constants.md](constants.md) | 一連の計測で分かったプレイヤーの物理の定数のまとめ（抗力・重力・インパルスの効き・状態と効果ごとの値・Script API の読み取りの性質・Java 版との違い） |
| [physics.md](physics.md) | 計測で確かめたプレイヤーの物理（縦・水平の抗力、重力、インパルスの効き、状態・効果ごとの値）と仮説 |
| [motion-system.md](motion-system.md) | 重力・抗力・インパルスの付与を一元管理する仕組みの設計案（要求の登録、優先順位、追加の力・目標・移動制限範囲、移し方） |
| [motion-test-plan.md](motion-test-plan.md) | MotionSystem の実機検証の計画（`motiontest` の各テストの手順・測るもの・予想・ずれたら直すところ） |
| [log.md](log.md) | ゲーム内の検証の記録（版ごとの結果と、それを受けた修正） |
| [motion-migration-plan.md](motion-migration-plan.md) | すべてのフックショットを MotionSystem に移す計画（段階・順番・前提の検証） |
| [motion-test-workflow.md](motion-test-workflow.md) | 実機の `motiontest` の結果を受けた作業手順（ほかのセッションに任せるとき、最初に読む） |
| [motion-test-results.md](motion-test-results.md) | MotionSystem の実機検証（`motiontest`）の結果・確かめ終わったテスト・原因が確定して直したもの |
