# すべてのフックショットを MotionSystem に移す計画

> 関連：[motion-system.md](motion-system.md)（設計・「移し方」の 5 段階）・[motion-test-plan.md](motion-test-plan.md)（実機の検証）・
> [motion-test-results.md](motion-test-results.md)（検証の結果）・[motion-test-workflow.md](motion-test-workflow.md)（結果を受けた作業手順）

## 終わりの条件

* プレイヤーを動かすインパルスが、すべて `src/lib/addon-utils/physics` の `motionSystem` を通る。`player.applyImpulse` を呼ぶのは
  `motion-system.ts` だけ（チェックのスクリプトで確かめる）。1 tick に加えるのは 1 回だけ。
* 移した後の動きは、今の動きと同じか、計測で「良くなった」と言えるものだけ違う（違いは結果の md に書く）。

## 進み具合

| 段階 | 状態 |
| --- | --- |
| 0 システム側の準備 | **済み（v1.0.10056）**。0-1〜0-6 すべて（下の「段階 0・1 でやったこと」） |
| 1 橋渡し | **済み（v1.0.10056）**。直接の `applyImpulse` は 0 か所（`node src/dev/check-direct-impulse.mjs`）。実機の手応えの確認と、motiontest の 3-1 は未 |
| 1.5 目標速度の 8 つ | 1-1・2-6 待ち |
| 2 フックごと | magnet の吸着から |
| 3 仕上げ | — |

## 段階 0・1 でやったこと（v1.0.10056）

* 0-1：`solver.ts`。生のインパルスだけの tick は、それをそのまま加える（損失の補正を足さない）。次の速度に生のインパルスの分
  （効き × インパルス）を入れる（予測に使う）。
* 0-2：`motionSystem.addImpulse(player, owner, impulse)`。その tick のシステムの計算がまだなら、生のインパルスとして足して 1 回で加える。
  計算が済んだ後（またはシステムがまだ回っていない最初の 1 回）は、その場で加えて「前の tick に加えたか」に入れる（`lateImpulses` で数える）。
* 0-3：`motionSystem.teleported(player, owner, { velocity? })`。予測の状態を捨てる。`velocity` は次の tick に、次の速度がそれになるように加える。
* 0-4：tick の順番。システムの interval は最初の `addImpulse` で作るので、起動時に作られる機能の interval より後に回る（同じ tick に 1 回で加わる）。
  後から interval を作る機能は late になる（その場で加わるので、tick はずれない）。
* 0-5：`createShadowMotionSystem()`。加えないシステムを作り、その `probe` で結果を受ける（今の計算で動かしながら比べる）。
* 0-6：`src/dev/check-direct-impulse.mjs`（`--strict` で 1 か所でも残っていれば失敗）。
* 1：9 か所を `addImpulse`・`teleported` に置き換えた（owner は `src/modules/motion-owners.ts`）。
  * hookshot-system（全部のフックの `calculateImpulse`）・anti-gravity（ホバー・ワープ）・cyclone（落下のブレーキ・外した後）・elastic（解放）・
    redstone（テレポートの初速）・inertia-flight・burst-charge。
  * redstone の初速は、動きを変えないよう、今までどおりテレポートと同じ tick に加える（`teleported` の `velocity` で次の tick にするのは段階 2）。
  * anti-gravity のワープの `clearVelocity` はそのまま（インパルスではない）。
* 確かめ：ゲームの外で、`addImpulse` が同じ tick に 1 回で、渡したとおりの値で加わる（続けて縦に加えても補正を足さない）。
  `teleported` の初速は次の tick に入る。motiontest 3-1（直接とシステム経由で同じ動きか）はゲームの外で予想どおり。

## 今の状態（v1.0.10055）

プレイヤーにインパルスを加えている所：

| 場所 | 中身 | 計算 |
| --- | --- | --- |
| `hookshot-system.ts` 628 行 | 全部のフックの `calculateImpulse` を毎 tick 加える | フックごと（下の表） |
| `anti-gravity/runtime.ts` 566 | ホバー・自前の移動 | `convertPreciseTargetToImpulse`・`HoldController`・軸モデル |
| `anti-gravity/runtime.ts` 794・798 | テレポート + `clearVelocity` | — |
| `cyclone/fall-brake.ts` 185 | 落下のブレーキ（縦） | 直接 |
| `cyclone/post-release.ts` 63・103 | 外した後の慣性 | `calculateVelocityImpulse` |
| `elastic/runtime-tick.ts` 57 | 解放のショット | `calculateImpulse` を別に呼ぶ |
| `redstone/runtime-tick.ts` 173・183 | テレポート + 同じ tick に初速 | `convertTargetVelocityToImpulse` |
| `inertia-flight-system.ts` 188（フックショット以外） | 慣性飛行 | `calculateVelocityImpulse` |
| `burst-charge-system.ts` 192（フックショット以外） | 縦のバースト | 直接 |

フックごとの `calculateImpulse`：

| フック | 今の計算 | 形 |
| --- | --- | --- |
| rod | 目標速度（剛体棒）→ `convertTargetVelocityToImpulse` | 目標速度 |
| rigid | 目標速度（射影 + Baumgarte・内側スイング・ステアリング・pump）→ 同上 | 目標速度 |
| bone | 支点の数で、rod と同じ棒か先端に固定 → 同上 | 目標速度 |
| bamboo・spring・elastic | ばね・曲げの力 + 長さの上限 → 同上 | 目標速度 |
| zipline | 動くアンカー（レール）+ ステアリング → 同上 | 目標速度 |
| redstone | 0（テレポートは runtime-tick） | — |
| magnet | 吸着中は `HoldController`、それ以外は引く・押す | 点保持・目標速度 |
| cyclone | 回転の速度を追う（`calculateVelocityImpulse`） | 目標速度 |
| anti-gravity | 0（runtime で加える） | — |

8 つのフックが「目標速度 → `convertTargetVelocityToImpulse`」の同じ形をしている。この変換は、媒質・接地によらず空中の抗力・重力で逆算していて、
古い読み取りの予測も、続けて加えたときの損失の補正もない。

## 方針

2 段階で移す。

1. **橋渡し（動きを変えずに、全部をシステムに通す）**：今の計算はそのまま、加える所だけをシステムに替える。
   これで「1 tick に 1 回」と「計測の Probe」が全部に効く。検証の結果を待たずにできる。
2. **ネイティブに移す（フックごと）**：要求（重力・抗力・目標・制約・追加の力）で書き直す。前提の実機の検証が「予想どおり」になったものから。

橋渡しの後、まず 8 つの「目標速度」のフックをまとめて、変換だけシステムの目標に替える（段階 1.5）。計算の中身には触らないので、
1 回の変更で 8 つが共通の変換（媒質・接地・損失・予測）に乗る。

## 段階 0：システム側の準備

| # | やること | 理由 |
| --- | --- | --- |
| 0-1 | `addImpulseRaw` だけの tick は、インパルスをそのまま通す（損失の補正を足さない） | 今は前の tick に縦に加えていると、生のインパルスにも +0.0032 足される（ゲームの外で確かめた）。橋渡しで動きが変わってしまう |
| 0-2 | tick の途中から 1 回だけ加える口：`motionSystem.addImpulse(player, owner, impulse)` | フックの runtime・外した後・フックショット以外は、毎 tick の contribute ではなく、出来事で加える。次のシステムの tick の生のインパルスに足す |
| 0-3 | テレポートの口：`motionSystem.teleported(player, { velocity? })` | 予測の状態を捨て、初速は次の tick に目標で入れる（motiontest で、テレポートと同じ tick に加えたインパルスが打ち消されることがあると分かった。redstone が同じ形） |
| 0-4 | システムの tick と、フックショットの tick の順番を決める | 加える tick が 1 つずれないように。フックショットの interval がシステムより先に走る（または、フックショットの tick からシステムの tick を呼ぶ）ようにする |
| 0-5 | 加えない口（`motionSystem.shadow`）：今の計算で動かし、システムは裏で回すだけ | フックごとに、実機で今の計算との差を記録する（motiontest の shadow と同じ） |
| 0-6 | 直接の `applyImpulse` のチェック：`src/dev/check-direct-impulse.ts`（`motion-system.ts` 以外にあれば失敗） | 終わりの条件。段階ごとに、残りの数を記録する |

## 段階 1：橋渡し

* `hookshot-system.ts`：owner `hookshot` で 1 つ登録し、contribute で `def.calculateImpulse` の結果を `out.addImpulseRaw` に出す。
  628 行の `applyImpulse` を消す。`onImpulseApplied` は、同じインパルスを渡す。
* 表の他の場所（anti-gravity・cyclone・elastic・redstone）は、0-2 の `addImpulse`・0-3 の `teleported` に置き換える。
* 確かめ：
  * ゲームの外：生のインパルスだけの tick は、インパルスが今と同じ（0-1）
  * motiontest の「3-1 橋渡し」（`t3_1`）：同じインパルスを、直接と生のインパルス（システム経由）で加えて、予測と実測の差が同じか
  * 実機：全部のフックを少しずつ使って、手応えが変わらないこと

## 段階 1.5：目標速度の 8 つのフックの変換を替える

* rod・rigid・bone・bamboo・spring・elastic・zipline・redstone の初速：計算の中身はそのまま、`convertTargetVelocityToImpulse(player, v)` の代わりに
  `out.target({ axes: "xyz", approach: () => v })` を出す（`null` なら何も出さない＝自由運動）。
* 変わること（良くなるはず）：水中・接地中の変換が正しくなる、続けて加えたときの損失の補正、古い読み取りの予測。
* 前提：1-1（損失）と 2-6（古い読み取りの予測）が「予想どおり」。どちらかが未解決なら、そのフックの目標で予測・補正を切れる設定
  （目標の `predict: false` など）を先に足して、その状態で移す。
* 確かめ：0-5 の shadow で、空中では今と同じインパルス（差は損失の補正の分だけ）、水中・接地中は違いを記録。

## 段階 2：ネイティブに移す（フックごと）

前提の検証が済んだものから、この順で。

| 順 | フック | 移した後の要求 | 前提の検証 | ゲームの外での比べ方 |
| --- | --- | --- | --- | --- |
| 1 | magnet（吸着） | `holdPoint` + `keepToward`（`ignoreContact`） | 2-7 ✓（済み） | 2-7 と同じ |
| 1 | magnet（引く・押す） | 目標速度、またはアンカーへの追加の力 | 1-4（速い目標の効き） | 1-4 |
| 2 | anti-gravity | 重力（体の重力）・抗力 + `halfSpace`（床 + h）+ 移動は `addAcceleration` | 1-1・1-3・1-5、`aghover system` で precise と比べる | 設計の「反重力のホバー」 |
| 3 | rod | `sphereSurface`（strength 0.15）+ フックの抗力 | 2-1・2-3・2-6 | 2-1 の simulate |
| 3 | bone | 支点 k<3：中心 J_k の `sphereSurface`。k=3：`holdPoint` | rod と同じ + 2-7 | 2-1 |
| 4 | rigid | `sphereInside`（0.18・velocityGain 0.7）・内側スイングは `sphereSurface`・ステアリングと pump は `addAcceleration`・ベストの重力 0.8 倍 | 2-2・2-3・2-5・2-8 ✓ | 設計の「剛体ワイヤーの移し方」 |
| 5 | zipline | 中心が動く `sphereInside`（レールの速度を `velocity` に）+ ステアリング | 2-4（速い中心が未解決） | 2-4 |
| 6 | bamboo・spring・elastic | ばね・曲げの力はフックに残して `addAcceleration`。長さの上限は `sphereInside` | 2-5・2-8 ✓ | 各フックの今の計算との shadow |
| 7 | cyclone | 回転の速度を目標速度。落下のブレーキは縦の目標（`forced` にしない）。外した後は `addImpulse` | 1-4 | shadow |
| 7 | redstone | テレポートは `teleported` + 初速の目標 | 0-3 | 実機 |
| 8 | inertia-flight・burst-charge（フックショット以外） | 追加速度・縦の目標 | 1-4 | shadow |

* 1 つ移すごとに：shadow で今の計算と比べる → 実機で手応え → `npm run all` → コミット（1 フック 1 コミット）。
* 移したフックの `calculateImpulse` は 0 を返し、要求は contribute で出す（`HookshotDefinition` に `contribute?` を足す）。
  全部移したら `calculateImpulse` を定義から消す。
* 遊びの手応え（ステアリング・pump・速さで変わる抵抗・ロープの長さの管理・伸びるロープの力）は、フックの側に残す（設計の「共通化しないもの」）。

## 段階 3：仕上げ

* 0-6 のチェックを `npm run all` の前に走らせる（残りが 0 になってから）。
* `convertTargetVelocityToImpulse`・`predictTickPhysics`・`HoldController` の、フックからの使い道がなくなったら消す
  （計測コマンドが比べる相手として使っている間は残す）。
* `motion-system.md` の「移し方」を済みにする。

## 検証の結果待ちのもの（v1.0.10055 時点）

| 検証 | 今の結果 | 待っている段階 |
| --- | --- | --- |
| 1-1・1-2 損失 | 補正の形が合っていない（向き・軸・媒質で違う） | 1.5、2（全部） |
| 2-6 古い読み取り | 予測した後に 1 tick 分の重力くらいずれる | 1.5、2（全部） |
| 2-1 振り子 | 実機のほうが速く減る（2-6 と同じ原因か） | rod・bone |
| 2-4 中心が動く | 速い中心の超えが未解決 | zipline |
| 1-4 速い目標 | 効きが大きさで変わる | magnet（引く・押す）・cyclone・その他 |

段階 0・1 は、これらを待たずに進められる（動きを変えないため）。

## 危ないところ

* **変換の違い**：今の変換は空中の物理で逆算しているので、水中・接地中で今と違う動きになる（段階 1.5）。直しだが、手応えが変わるので、
  違いを結果の md に書いてから進める。
* **古い読み取りの予測**：今まで予測のなかったフックに予測が入る。2-6 が未解決のうちは、切れる設定を用意しておく。
* **tick の順番**：システムとフックショットの interval の順が逆だと、要求が 1 tick 遅れる（0-4）。
* **フックの同時使用**：両手に別のフックを持ったときの、目標の取り合い（後から来たものが効く）と、制約の重なり。移した後に、実機の組み合わせで確かめる。
