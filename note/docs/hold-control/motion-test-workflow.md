# motiontest の結果を受けた作業手順（ほかのセッション向け）

> ユーザーが実機の `motiontest` の結果（チャットのスクリーンショットか、コンテンツログの `[MT …]` 行）を貼ったら、
> この手順だけで進める。ユーザーには聞かずに最後まで進めてよい。返事は日本語。

## 0. 読む量を減らす決まり（トークン節約）

* **最初に読むのはこのファイルだけ。** 他は必要になった所だけ、見出しや `grep` で場所を絞って読む。
* 大きいファイル（`tests-model.ts`・`tests-constraint.ts`・`harness.ts`・`motion-system.md`・`commands.md`）は全体を読まない。
  テストの場所は `grep -n 'tag: "2-4"' src/modules/physics-debug/motiontest/tests-*.ts` で探し、その `report` の前後 80 行だけ読む。
* `motion-test-plan.md` は、予想と違ったテストの節だけ読む（`grep -n '^### ' note/docs/hold-control/motion-test-plan.md` で行を探す）。
* `motion-test-results.md` は、先頭（確かめ終わったテスト・原因が確定したもの）と、いちばん新しい版の節だけ読む。
* ゲームの外での確認は、出力を絞って読む（下の「コマンド」）。全部の出力は読まない。
* 推測の確認は、ゲームを動かさずに `hypothesis.ts`（理想のエンジン）で数秒で済ませる。
* ファイルの書き換えは Edit で小さく。同じファイルを何度も読み直さない。
* 説明の多い調査は要らない。結論と数値だけ md に書く。

## 1. 手順（毎回この順。ユーザーが決めた順）

1. **結果をまとめる**：`note/docs/hold-control/motion-test-results.md` に `## v1.0.xxxxx（日付、テスト数、秒）` の節を足す
   （新しい版を上に）。予想どおり／予想と違う（表：テスト・結果・見立て）／この結果を受けて直したこと／次に見るもの。
   スクリーンショットから版が分からないときは、`packs/BP/manifest.json` の今の版を使う。
2. **確かめ終わったテストを `all` から外す**：予想どおりで、これ以上見なくてよいテストに `settled: "v1.0.xxxxx で …"` を書く
   （`MotionTest` の `title` の次の行）。results の「確かめ終わったテスト」の表に足す。
3. **システム側で原因が確定したもの**：直して、results の「原因が確定したもの」に「見えたもの・原因・直したこと・確かめ」を書き、
   そのテストに `settled` を付けて `all` から外す（まだ説明のつかない部分が残るテストは外さない。その旨を書く）。
   設計が変わったら `motion-system.md` の該当の 1〜2 行も直す（`grep -n` で探す）。
4. **システム側の問題の可能性が高いものを直す**：`src/lib/addon-utils/physics/motion/`（solver・constraints・predict・core）。
   直したら `npx tsx src/dev/verify-motion-system.ts`（ホールド・ホバーの等価。"all equivalence checks passed" が出ること）。
5. **テスト側の問題を直す（調整も）**：判定の基準・計測の式・比べる相手が誤っていそうなもの。
   まず「理想のエンジンでも同じ値になるか」を見る（`simulate: true` のケースは判定がシミュレーターと比べる。そうでなければ `hypothesis.ts`）。
   理想でも同じ値 → 予想・判定の誤り（テスト側）。理想と実機が違う → エンジンの見込み違い（システム側か、物理モデル）。
6. **確認とコミット**：
   * `npx tsc --noEmit -p .`（出力なしなら成功）
   * ゲームの外で全部が最後まで動くか（下の「コマンド」。まとめが出ればよい。値はミニエンジンのもの）
   * コミットは 2 つ：
     1. 変更のコミット（例：`fix(motion): …` / `feat(physics-debug): …`。本文に何を直したか。最後に `Co-Authored-By` の行）
     2. `npm run all`（ビルドと版の更新）→ `packs/BP/manifest.json`・`packs/RP/manifest.json` を
        `chore: bump this branch's pack version to 1.0.xxxxx` でコミット
   * push はしない。
7. **返事**：直したこと・直していないこと・次に実機で走らせるコマンドを短く。

## 2. コマンド

```bash
# ゲームの外で all を走らせ、まとめだけ読む（約 15 秒、50 行ほど）
npx esbuild src/dev/motiontest-sim/runner.ts --bundle --platform=node --format=cjs --outfile=<scratchpad>/mt.cjs \
  --alias:@minecraft/server=./src/dev/motiontest-sim/mock-server.cjs --log-level=warning \
  && node <scratchpad>/mt.cjs all | sed -n '/まとめ（判定だけ）/,$p'

# 1 つのテストだけ（t2_5 など。20〜60 行）
node <scratchpad>/mt.cjs t2_5

# 仮説の確認（CASES を書き足して使う）
npx tsx src/dev/motiontest-sim/hypothesis.ts

# ホールド・ホバーの等価の確認（solver・制約を変えたら）
npx tsx src/dev/verify-motion-system.ts

# 直接の applyImpulse が残っていないか（移す計画の終わりの条件。0 か所のはず）
node src/dev/check-direct-impulse.mjs
```

* `<scratchpad>` はセッションの一時フォルダー（絶対パス。esbuild の出力先は相対パスだと解決できないことがある）。
* ミニエンジンの値は実機と違う（10% の古い読み取り・縦の損失 0.0032 だけを真似している）。動くかの確認に使い、値で判定しない。

## 3. 場所の地図

| もの | 場所 |
| --- | --- |
| フックショットを MotionSystem に移す計画・進み具合 | `note/docs/hold-control/motion-migration-plan.md` |
| 結果・確かめ終わったテスト・原因が確定したもの | `note/docs/hold-control/motion-test-results.md` |
| 各テストの手順・予想・ずれたら直すところ | `note/docs/hold-control/motion-test-plan.md`（節ごとに読む） |
| MotionSystem の設計 | `note/docs/hold-control/motion-system.md`（`grep` で該当だけ） |
| 解く部分（純粋関数） | `src/lib/addon-utils/physics/motion/`：`solver.ts`（1 tick の解決）・`constraints.ts`（制約）・`predict.ts`（古い読み取り）・`core.ts`（要求を集める）・`engine-simulator.ts`（理想のエンジン） |
| 実行の部分 | `src/lib/addon-utils/physics/motion-system.ts`（`tickMotionPlayer`） |
| 物理モデル（効き・抗力・損失） | `src/lib/addon-utils/physics/player-axis-model.ts`・`player-physics.ts` |
| 物理演算に必要な定数（実機で測った補正・読み取りのしきい値：続けて加えたときの損失、古い読み取りの判定、ゼロとみなす量など） | `src/lib/addon-utils/physics/correction.constants.ts`（値を変えたら results に理由を書く） |
| システム要件の定数（安全・バランス：インパルスの上限、予測を続ける tick 数、制約のくり返し回数、点保持の既定の強さ） | `src/lib/addon-utils/physics/tuning.constants.ts` |
| テストの共通部分 | `src/modules/physics-debug/motiontest/harness.ts`（ケースの流れ・kick・`simulate`）・`suite.ts`（`all`・まとめ）・`analysis.ts`（集計の道具）・`scenes.ts`（ブロック） |
| テスト | `tests-model.ts`（1-1〜1-5・2-6・P-1）・`tests-constraint.ts`（2-1〜2-8・P-2・P-3） |
| 今のフックショットの計算（比べる相手） | `src/modules/hookshot/hooks/rod/math.ts`・`hooks/rigid/math.ts` |

## 4. 知っておくこと（読み直さなくて済むように）

* 値は ×1000 で出す。「予想と違う → 〜」の「〜」は、そのテストを作ったときの直す候補で、確定ではない。
* 判定の行は見出しが「判定」で始まる節に出す（`suite.ts` の `judgementLines` がまとめに拾う）。まとめだけで分かるよう、判定の行に数値を入れる。
* `simulate: true` のケースは、計測の最初の tick の位置・速度から理想のエンジンで回し、`run.sim` に残る（空中だけ）。
* kick は、テレポートしない tick に「次の速度が kick になる」インパルスで入れる。入らなければ note に「初速が入らなかった」（その結果は使わない）。
* 物理：v' = 抗力·v + 重力の分 + 効き·インパルス。続けて縦に加えたときの損失 0.0032（`holdGravityBias`）。フックショットの抗力は横 0.99・縦 0.98（ロープのテストは `hookDrag` で同じ抗力を指定）。
* 古い読み取り：位置が前の tick とまったく同じで、速さが 0.001 より大きいか速度もまったく同じ tick。集計から外す。
* 機能のコードは physics-debug を import しない（計測は probe 経由だけ）。
* 古い読み取りがどのテストでも半分を超え、初速も入らないときは、クライアントが止まっている（v1.0.464・v1.0.466。パソコンのスリープの後）。ワールドに入り直してもらう。
  その回の実機の値で何かを直さない。今は飛行中は実行できず、そういうケースは「結果を使わない」と判定に出る。
* チャットは遡れる行数に限りがあるので、`all` はチャットに進み具合（テストごとに 1 行）とまとめ（判定だけ。番号を行の頭に付け、
  「予想どおり」のケースは 1 行にまとめる）しか出さない（v1.0.474〜。8 テストで約 26 行）。本文（ケースごとの数値）はコンテンツログの
  `[MT …]` の行にだけ出る。数値が要るときは、ログのファイルを貼ってもらうか、そのテストを単独で（`motiontest t2_4` など）走らせてもらう（単独ではチャットにも全部出る）。
* コミットメッセージの最後：`Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`

* ミニエンジンは既定で古い読み取りを「クライアントがその tick を進めない」（skip、v1.0.478 の実機と同じ）にする。`MT_STALE=show` で「表示だけ」（物理は進む）、`MT_STALE=mix` で半分ずつの世界にできる（`MT_STALE=show node …/mt.cjs t2_4`）。

## 5. 区切り（motiontest の繰り返しを終える。2026-12-04 に決めた）

残りの `all`（1-1・1-2・1-4・2-1・2-4）は、落ち着いた回（ワールドに入り直した直後、「判定：古い読み取りが多い回」が出ない）を **1 回だけ** 見て区切る。
重い回（古い読み取りが 15% 超え）しか取れなかったときは、その回では何も直さず、もう 1 回だけ頼む。

| テスト | 区切りの決め方 |
| --- | --- |
| 1-1 | 縦の続が「予想どおり（前の tick の向きに逆らう約 3.2）」、横・水中が予想どおりなら settled。外れても標準誤差の 2 倍以内なら settled（値は直さない） |
| 1-2・1-4 | 小さい片寄り（回ごとに符号が変わる ±10 程度）は「知っていて害のないもの」として results に書き、settled |
| 2-1・2-4 | 「古い読み取りの見方」でいちばん良い重みを見る。show（0）がいちばん良いか「どちらとも言えない」なら show のまま settled。mix・skip がはっきり良いときだけ `STALE_SKIP_WEIGHT` を変えて settled |

**v1.0.485 で区切った（`all` は空。走らせると「走らせるテストはありません」と出る）。**
全部 settled にしたら `all` は空になり、motiontest の繰り返しは終わり。以後は `feature-check.md`（実際の機能で確かめる）に移る。
MotionSystem を直したときの確かめは `npx tsx src/dev/verify-motion-system.ts` と、関係するテストの単独実行（`motiontest t2_4` など）だけにする。
