# 反重力の TP の面（アンカーの面）のパーティクル（2026-12-13）

反重力の重力場の、TP の面（アンカーがある面）に描くパーティクルを変えた。
自分の影を面に落とす形を入れたが、人が却下したので取り消し、同心円を回転する十字に変えた。

- 今の仕様: [anti-gravity-hookshot-spec-latest.md](../docs/specs/anti-gravity-hookshot-spec-latest.md) の「空間エフェクト」の「TP の面」
- コード: `src/modules/hookshot/hooks/anti-gravity/math.ts`（`getRotatingCrossOffsets`）、`runtime.ts`（`renderAnchorCross`）、`config.ts`・`type.ts` の `effects.anchorCross*`、`packs/RP/particles/anti_gravity_anchor_cross.particle.json`
- テスト: `tests/hookshot/anti-gravity-warp-timer.test.ts` の「TP の面の、回転する十字の棒」

## 発端

TODO にあった：「中央の TP の面のパーティクルが見づらく、どこが面か分からない。見やすいパーティクルを検討する。」
人が挙げた：「TP 面のパーティクルの間隔が開いているため、遠くから見たときに遠近感が分からず見づらい。パーティクル数をあまり増やさず、距離感が分かりやすくする改善点はあるか」。

始めた時点の形：面に、今の半径の円と、最大の半径（50m）を 5 等分した 10・20・30・40m の同心円（アンカーリング）を描いていた。各円 30 点。

## AI の分析

- 粒子の大きさを円の半径に比例させているので、外側の遠い円ほど粒が大きい。「遠いほど小さく見える」手がかりが打ち消される。
- どの円も 30 点なので、点の間隔が内側は約 2m、外側は約 10m になり、模様の細かさで距離をつかめない。
- 面のどこに自分が向かっていて、あとどれくらいかを示すものがない。

## 試した案

AI が A〜D の 4 案を出し、A と B の組み合わせを勧めた。

### A. 自分の影を面に落とす

- **出した人**: AI（採るのは人が決めた。「A のみ実装して。現在あるパーティクルも消して」）
- **狙い**: 自分との関係で、面までの距離を示す
- **形**:
  - 同心円と、面の上の今の半径の円を消した。
  - 胸を軸に沿って面へ写した点を中心に、12 点の円を毎 tick 描く。面まで 60m 以上で半径 3m・紫、2m 以内で半径 0.5m・明るい黄色。円柱の中にいるときだけ描く。
- **結果**: 反映後に撤回（コミットしてから revert）
- **理由**（人）：遠くから見づらいわりに距離感もつかみにくく、地面に置いたときにずっとついてきて視界の邪魔になる

### B. 粒子の大きさをそろえ、点を円周に沿って等間隔に置く

- **出した人**: AI
- **結果**: 不採用
- **理由**: 明示されていない

### C. 中心から外へ向かう放射状の線を足す

- **出した人**: AI
- **結果**: 不採用
- **理由**: 明示されていない

### D. 中心から広がる波

- **出した人**: AI
- **結果**: 不採用
- **理由**: 明示されていない

### E. 交差した 2 本の棒が回転する十字

- **出した人**: 人（「2 本の交差した棒が回転するようなアニメーションに変えて」）
- **AI が決めた細部**:
  - 同心円を十字に置き換え、今の半径の円（面の外周）は残した（指示は同心円の置き換えと読んだ）。
  - 2 本の棒はアンカーの中心で直角に交わり、今の半径の円の両端まで伸びる（重力場が広がると棒も伸びる）。
  - 3 度/tick（6 秒で 1 周）で回す。1 本の棒の片側に 10 点、2 本で 41 点（同心円は最大 120 点）。
  - 回るので、パーティクルの寿命を 0.25 秒から 0.1 秒（2 tick）にし、2 tick ごとに描く。名前を `anti_gravity_anchor_ring` から `anti_gravity_anchor_cross` に変えた。粒の大きさは円と同じく半径で決める。
- **理由**: 明示されていない
- **結果**: 採用（実機ではまだ見ていない）

## 今の形

- TP の面には、今の半径の円と、回る十字を描く。
- 調整値は `effects.anchorCrossDegPerTick`（3）・`anchorCrossPointsPerHalf`（10）・`anchorCrossIntervalTicks`（2）。
- 確かめたこと：テスト（点が直交する 2 本の棒の上に乗り円の中に収まる・両端が円の上・角度を変えても形を保って回る）、速いテスト 987 件。実機はまだ。

## コミット

- `823dc96` feat(anti-gravity): show a shadow on the TP face instead of rings（A）
- `38dd68a` chore: bump pack manifests to v1.0.730
- `3ece295` revert(anti-gravity): bring back the TP-face rings instead of the shadow
- `74758bd` feat(anti-gravity): turn a crossed pair of bars on the TP face（E）
- `ecb8e06` chore: bump pack manifests to v1.0.731
