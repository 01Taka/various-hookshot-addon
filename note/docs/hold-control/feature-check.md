# 実際の機能で確かめる（MotionSystem への移し替え）

motiontest（[motion-test-workflow.md](motion-test-workflow.md)）で MotionSystem の補正を確かめ終えた後の段階。
motiontest は v1.0.485 で区切った（残した小さい片寄りは results の「知っていて害のないもの」。ロープ系で見ることも書いてある）。
フックショットの機能を 1 つずつ MotionSystem に移し、**今のコードと切り替えて**実機で比べる。
移す順と中身は [motion-system.md](motion-system.md) の「移し方」2〜5、機能ごとの要求の形は [motion-migration-plan.md](motion-migration-plan.md)。
直接の `applyImpulse` は v1.0.487 で全部 `motionSystem.addImpulse` を通るようにした（橋渡し。今の方式の動きは変わらない）。
切り替えは共通の口（移す計画の 0-7：`motionModes` と `motionmode` コマンド）で持つ。

## 進め方（機能ごとに同じ）

1. 今のコードは残したまま、MotionSystem で動く版を足す。コマンドで「今の方式 ↔ system」を切り替えられるようにする
   （ワールド全体で共通、再読み込みで今の方式に戻る。反重力は `aghover` に `system` を足す）。
2. ゲームの外で確かめる：`npx tsc --noEmit -p .`、`npx tsx src/dev/verify-motion-system.ts`。
   エンジンのシミュレーターで回せるものは、今の方式と同じ（か良い）結果になることを確かめる。
3. 実機で、同じ場所・同じ条件で「今の方式 → system」の順に試してもらう（下の「見ること」）。数値の出る計測があればそれも使う。
4. system のほうが同じか良ければ、既定を system にする。次の版で今の方式のコードを消す。悪ければ原因を results に書いて直す。
5. 結果は下の表に書く（版・条件・どちらが良かったか）。

## 見ること（どの機能でも）

* 震え：止まっているはずのときにガタガタしないか。
* 引っかかり：壁・天井・ブロックの角で止まる、跳ねる、すり抜けるか。
* 落ち方：離した・切れた後の落ち方が自然か（急に速くなる・遅くなるがないか）。
* 媒質：地面・空中・水中・溶岩・はしご・蜘蛛の巣で、浮き方・引かれ方が大きく変わらないか。
* 重いとき：たくさんのエンティティなどで重くした状態（古い読み取りが多い）で、暴れないか。
* 他のフックショットとの組み合わせ：同時に使ったときに、どちらかが打ち消されないか。

## 順番と状態

| 順 | 機能 | 移すもの | 比べ方 | 状態 |
| --- | --- | --- | --- | --- |
| 1 | 反重力の浮き（`anti-gravity/`） | 重力・抗力、`halfSpace` の制約、移動の加速度 | `aghover precise` ↔ `aghover system`、それぞれ `hoverstat`（`e` の `m`・`s`・`pp`、`vn`、`st`・`pr`）。空中・水中・溶岩・横向きの重力 | 未着手 |
| 2 | マグネットの吸着（`magnet/`） | `holdPoint` | 切り替えコマンドを足す。壁・天井に吸着して止まっているときの震え、離したときの落ち方 | 未着手 |
| 3 | 剛体ワイヤー・骨（`rigid/`・`bone/`） | `sphereInside`・`sphereSurface` の制約 | 振り子の長さが保たれるか、振れが減りすぎないか（motiontest 2-1 の実機版） | 未着手 |
| 4 | ジップライン（`zipline/`） | 線の制約 | 線に沿って進むときの揺れ・端での止まり方 | 未着手 |
| 4.5 | ロッド・竹・ばね・伸びるロープ（`rod/`・`bamboo/`・`spring/`・`elastic/`） | `sphereSurface`・`sphereInside` + ばねの力は追加の力 | 伸び縮みの手応えが変わらないこと | 未着手 |
| 5 | サイクロン・レッドストーン・その他の `applyImpulse` | `addVelocity`・`addAcceleration`・目標、テレポートは `teleported` | 今の方式と見た目が変わらないこと | 橋渡し済み（`addImpulse` を通る。v1.0.487） |
| 6 | 直接の `applyImpulse` を禁止 | `src/dev/check-direct-impulse.mjs --strict` | `npm run all` で落ちること | 済み（v1.0.487） |

## 結果

（機能ごとに、新しい版を上に書く）
