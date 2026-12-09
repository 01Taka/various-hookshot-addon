# すべてのフックショットを MotionSystem に移す計画

> 関連：[feature-check.md](feature-check.md)（機能ごとに切り替えて実機で比べる進め方・順番・結果）・
> [motion-system.md](motion-system.md)（設計）・[motion-test-results.md](motion-test-results.md)（motiontest の結果。v1.0.485 で区切り）

この md は「どう移すか（段階・フックごとの要求の形）」を書く。**機能ごとの進め方・順番・実機の結果は [feature-check.md](feature-check.md) が正**。

## 終わりの条件

* プレイヤーを動かすインパルスが、すべて `src/lib/addon-utils/physics` の `motionSystem` を通る。`player.applyImpulse` を呼ぶのは
  `motion-system.ts` だけ（`node src/dev/check-direct-impulse.mjs`。`npm run all` の前にも走る）。
* 各機能は、今の計算をシステムの要求（重力・抗力・目標・制約・追加の力）で書き直し、実機で今の方式と比べて同じか良いことを確かめてから既定にする。

## 方針（v1.0.487 で見直し）

main の motiontest が v1.0.485 で区切られた（全テストを確かめ終わり、`all` は空）のを受けて、次のように変えた。

* **検証の結果待ちはなくなった**：続けて加えたときの損失（縦・空中の横・水中の強まり）と古い読み取りの扱いは solver に入って確かめ済み。
  以前この md に書いた「1-1・2-6 待ち」は外した。残した小さい片寄りは results の「知っていて害のないもの」（ロープ系を移すときに見る点も書いてある）。
* **一度にまとめて替えず、機能ごとに切り替えて比べる**（feature-check の進め方）：以前の「段階 1.5（目標速度の 8 つのフックの変換をまとめて替える）」はやめ、
  フックごとに「今の方式 ↔ system」を切り替えられるようにして、実機で比べてから既定を替える。
* **橋渡し（段階 0・1）はそのまま使う**：直接の `applyImpulse` は全部 `addImpulse` を通っているので、今の方式でもシステムの「1 tick に 1 回」に乗っている。
  今の方式のインパルスは生のインパルスとしてそのまま通す（損失の補正・古い読み取りの差し引きはしない。今と同じ動きのため）。
  損失の補正などは、system 版（要求で書き直したもの）に切り替えたときに入る。
* **順番は feature-check の表**：反重力 → マグネット → 剛体ワイヤー・骨（+ ロッド）→ ジップライン → 伸びるロープ系 → サイクロン・その他。

## 進み具合

| 段階 | 状態 |
| --- | --- |
| 0 システム側の準備 | **済み**（0-1〜0-6）。0-7（切り替えの共通の口）は未 |
| 1 橋渡し | **済み**。直接の `applyImpulse` は 0 か所。motiontest 3-1（直接とシステム経由で同じ動きか）はゲームの外で予想どおり、実機は未 |
| 2 機能ごとに移す | 未着手。最初は反重力（[feature-check.md](feature-check.md) の 1） |
| 3 仕上げ | 直接の `applyImpulse` の禁止は済み（`npm run all` の前のチェック）。今の方式のコードを消すのは、機能ごとに既定を替えた次の版 |

（段階 0・1 はこのブランチで v1.0.10056 として作った。main の番号では v1.0.487 から入る）

## 段階 0・1 でやったこと

* 0-1：`solver.ts`。生のインパルスだけの tick は、それをそのまま加える（損失の補正・まだ効いていない分の差し引きをしない）。
  次の速度に生のインパルスの分（効き × インパルス）を入れる（予測に使う）。
* 0-2：`motionSystem.addImpulse(player, owner, impulse)`。その tick のシステムの計算がまだなら、生のインパルスとして足して 1 回で加える。
  計算が済んだ後（またはシステムがまだ回っていない最初の 1 回）は、その場で加えて、この tick に加えた分に入れる（`lateImpulses` で数える）。
* 0-3：`motionSystem.teleported(player, owner, { velocity? })`。予測の状態を捨てる。`velocity` は次の tick に、次の速度がそれになるように加える。
* 0-4：tick の順番。システムの interval は最初の `addImpulse` で作るので、起動時に作られる機能の interval より後に回る（同じ tick に 1 回で加わる）。
  後から interval を作る機能は late になる（その場で加わるので、tick はずれない）。
* 0-5：`createShadowMotionSystem()`。加えないシステムを作り、その `probe` で結果を受ける（今の方式で動かしながら、system 版のインパルスを記録して比べる）。（2026-12 に関数は消した。`new MotionSystem(options, { apply: false })` で同じものを作れる）
* 0-6：`src/dev/check-direct-impulse.mjs`（`--strict` で 1 か所でも残っていれば失敗。`npm run all` の前に走る）。
* 1：9 か所を `addImpulse`・`teleported` に置き換えた（owner は `src/modules/motion-owners.ts`）。
  * hookshot-system（全部のフックの `calculateImpulse`）・anti-gravity（ホバー・ワープ）・cyclone（落下のブレーキ・外した後）・elastic（解放）・
    redstone（テレポートの初速）・inertia-flight・burst-charge。
  * redstone の初速は、動きを変えないよう、今までどおりテレポートと同じ tick に加える（次の tick にするのは system 版で）。
  * anti-gravity のワープの `clearVelocity` はそのまま（インパルスではない）。

## 0-7 切り替えの共通の口（次にやる）

feature-check の「今の方式 ↔ system」を、機能ごとに同じ形で持つ。

* lib：`motionModes`（機能の名前 → `"legacy" | "system"`。ワールド全体で共通、再読み込みで既定に戻る）。機能は毎 tick これを見て、
  今の方式なら今の `calculateImpulse` → `addImpulse`、system なら contribute で要求を出す（`calculateImpulse` は 0）。
* physics-debug：`/various_hookshot_addon:motionmode <機能> <legacy|system>`（反重力は今ある `aghover` に `system` を足す形でもよい）。
* 比べる数値：0-5 の shadow で、今の方式で動かしている間の system 版のインパルスとの差も出せる。

## 段階 2：機能ごとの要求の形

| 順 | 機能 | system 版の要求 | 実機で比べること（feature-check の「見ること」に加えて） |
| --- | --- | --- | --- |
| 1 | anti-gravity | 重力（体の重力）・抗力 + `halfSpace`（床 + h）+ 移動は `addAcceleration`。ワープは `teleported` | `aghover precise ↔ system`、`hoverstat` |
| 2 | magnet（吸着） | `holdPoint` + `keepToward`（`ignoreContact`）。motiontest 2-7 で今の HoldController に近いと確かめ済み | 吸着中の震え、離したときの落ち方 |
| 2 | magnet（引く・押す） | 目標速度、またはアンカーへの追加の力 | 引かれ方の速さ |
| 3 | rod | `sphereSurface`（strength 0.15）+ フックの抗力 | 長さ・振れの減り方（2-1 の実機版）。2-1 の震え 12 を見る |
| 3 | bone | 支点 k<3：中心 J_k の `sphereSurface`。k=3：`holdPoint` | rod と同じ |
| 3 | rigid | `sphereInside`（0.18・velocityGain 0.7）・内側スイングは `sphereSurface`・ステアリングと pump は `addAcceleration`・ベストの重力 0.8 倍 | 設計の「剛体ワイヤーの移し方」 |
| 4 | zipline | 中心が動く `sphereInside`（レールの速度を `velocity` に）+ ステアリング | 線に沿うときの揺れ、端での止まり方（2-4 の実機版） |
| 5 | bamboo・spring・elastic | ばね・曲げの力はフックに残して `addAcceleration`。長さの上限は `sphereInside` | 伸び縮みの手応えが変わらないこと |
| 6 | cyclone | 回転の速度を目標速度。落下のブレーキは縦の目標。外した後は `addImpulse` のまま | 見た目が変わらないこと |
| 6 | redstone | `teleported` + 初速の目標（次の tick） | テレポートの後の初速 |
| 6 | inertia-flight・burst-charge（フックショット以外） | 追加速度・縦の目標 | 見た目が変わらないこと |

* 遊びの手応え（ステアリング・pump・速さで変わる抵抗・ロープの長さの管理・伸びるロープの力）は、機能の側に残す（設計の「共通化しないもの」）。
* ロープ系がラグのときに震えるなら、`STALE_SKIP_WEIGHT` を 0.5 にして比べる（results の「知っていて害のないもの」）。

## 今の計算（移す前の記録）

| フック | 今の計算 |
| --- | --- |
| rod・rigid・bone・bamboo・spring・elastic・zipline | 目標速度 → `convertTargetVelocityToImpulse`（媒質・接地によらず空中の物理で逆算、予測・損失の補正なし） |
| redstone | テレポートと同じ tick に初速（同上の変換） |
| magnet | 吸着中は `HoldController`、それ以外は引く・押す |
| cyclone | 回転の速度を追う（`calculateVelocityImpulse`）、落下のブレーキ、外した後の慣性 |
| anti-gravity | `convertPreciseTargetToImpulse`・`HoldController`・軸モデル（runtime で加える） |
| inertia-flight・burst-charge | `calculateVelocityImpulse`・縦の直接のインパルス |

## 危ないところ

* **変換の違い**：今の変換は空中の物理で逆算しているので、system 版は水中・接地中で今と違う動きになる（直しだが手応えが変わる。違いは feature-check の結果に書く）。
* **tick の順番**：後から interval を作る機能は late（その場で加わる）。`motionSystem.lateImpulses` が増え続けるなら、その機能の tick をシステムより前にする。
* **フックの同時使用**：両手に別のフックを持ったときの、目標の取り合い（後から来たものが効く）と、制約の重なり。

## 移行完了後の構造整理（予定）

すべての `migration/*` ブランチを `main` へマージして実機検証を終えたあと、散在している共通システムを `src/core/` へ集約し、依存方向を `src/modules/*` → `src/core/` → `src/lib/addon-utils/` へ揃える。

* **`src/core/` へ移す候補**：`motionSystem`・`motion-owners.ts`・`PlayerStateManager`・`TemporaryLevitationManager`・`input-lock.ts`・`render/` など、アドオン全体で共有するランタイム基盤。
* **`src/lib/addon-utils/` に残すもの**：純粋な汎用ユーティリティ（`math/`・`block/`・`item/`・`player/`）。
* **実施タイミング**：未マージの移行ブランチとのインポートコンフリクトを避けるため、全フックの移行マージ完了後に実施する。
