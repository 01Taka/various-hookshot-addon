# プレイヤーの運動の一元管理（設計案）

重力・抗力・インパルスの付与を 1 か所で管理する。各機能（反重力・マグネット・点保持・サイクロン・慣性飛行など）は
「どんな重力・抗力にしたいか」と「足したい速度」を宣言するだけで、毎 tick の最後にシステムが 1 回だけインパルスを計算して加える。

## なぜ必要か

* `applyImpulse` を直接呼んでいる場所が 10 か所ある（anti-gravity・cyclone・elastic・redstone・hookshot-system・inertia-flight・burst-charge など）。
  同じ tick に複数が加えると、それぞれが「バニラの重力を打ち消す」計算をして二重に打ち消したり、互いの前提（今の速度）を壊したりする。
* 重力の打ち消し（無重力部分）・媒質ごとの抗力・古い読み取りの予測・毎 tick 続けて加えたときの損失の補正が、点保持（`HoldController`）と
  反重力のホバー（`hover-precise.ts`）で別々に書かれている。計測（`zerog` など）で定数を直しても、全部には効かない。
* 1 tick に 1 回だけ加えるので、損失の補正（約 0.003）が「1 回分」として正しく効く。

## 全体の流れ（毎 tick、プレイヤーごと）

```text
各機能のフック ──宣言──▶ MotionSystem（レイヤーと、この tick の要求を持つ）
                                   │ tick の最後に flush
                                   ▼
  1. 読み取り：位置・速度・媒質・接地（古い読み取りなら予測で置き換え）
  2. 解決：重力・抗力をレイヤーの優先順位で 1 つに決める
  3. 次の速度を決める：v' = d ⊙ (v + g + Σ加速度) + Σ追加速度、目標速度・位置保持で軸を上書き
  4. インパルス = 無重力部分 + 制御部分（player-axis-model.ts。エンジンの実際の物理を逆算）
  5. 上限・安全の確認 → applyImpulse を 1 回
  6. 予測のために覚える・計測へ流す（Probe）
```

エンジンの実際の物理（バニラの重力・抗力）は 4 で逆算するので、各機能は「バニラを打ち消す」ことを考えなくてよい。

## 優先順位

| 段階 | 名前 | 使いどころ |
| --- | --- | --- |
| 1 | `ambient`（常時発動） | 装備・エフェクトなど、ずっと効いている弱い変更（例：低重力のブーツ） |
| 2 | `active`（アクティブ発動） | フックショットの使用中など、操作で効いている変更（反重力の体の重力、マグネットの吸着） |
| 3 | `forced`（強制発動） | 演出・ワープ・カットシーンなど、他を全部上書きしたいとき（ほとんど使わない） |

* 重力・抗力は、一番高い段階のレイヤーだけが効く（下の段階は無視）。どのレイヤーもなければバニラ。
* **抗力**：同じ段階に複数あれば、軸ごとに抵抗が少ないほう（1 tick に残る割合 d が大きいほう）を選ぶ。
* **重力**：同じ段階に複数あれば、大きさが小さいほうを選ぶ（抗力と同じ「穏やかなほう」の考え方。同じなら先に登録したほう）。
  **要相談**：足し合わせたい場面（2 つの引力）があるなら、レイヤーに `combine: "sum"` を持たせる案もある。
* 追加速度・加速度は段階に関係なく全部足す。目標速度・位置保持は、軸ごとに一番高い段階のものが効く（同じ段階なら後で説明する規則）。

## 重力の指定

```ts
type GravitySpec =
  | { kind: "vanilla" }                        // 媒質ごとのバニラの重力（計測値）
  | { kind: "none" }                           // 無重力
  | { kind: "y"; value: number }               // y だけ変える（例 −0.04 で半分。x・z は 0）
  | { kind: "vector"; value: Vector3 }         // 向きも変える（反重力の体の重力）
  | { kind: "scale"; factor: number }          // 媒質ごとのバニラの重力に倍率をかける（水中でも半分、など）
```

* 重力は「1 tick の加速度（抗力の前に足す）」で表す。バニラの空中は v' = 0.98·(v − 0.08) なので g = (0, −0.08, 0)。
* `vanilla`・`scale` は媒質で変わる（水中・溶岩・低速落下・浮遊の計測値。`getPlayerStep`）。`y`・`vector`・`none` は媒質に関係なく一定。
* 媒質ごとに変えたいときは、抗力と同じ「シチュエーション別」の指定にする（下）。

## 抗力の指定

1 tick に残る割合 d（v' = d·v）で指定する。抵抗が少ない = d が大きい。

```ts
type AxisDrag =
  | { y: number; xz: number }                  // 縦と水平で指定
  | { x: number; y: number; z: number };       // 軸ごとに指定

type DragSpec =
  | { kind: "vanilla" }                        // 媒質ごとのバニラの抗力（計測値）
  | { kind: "constant"; drag: AxisDrag }       // シチュエーションに関わらず一定
  | { kind: "situational"; drag: Partial<Record<Situation, AxisDrag>>; fallback?: AxisDrag | "vanilla" };
```

* `Situation`：`air`・`ground`・`water`・`lava`・`cobweb`・`powder_snow`・`ladder`・`ice`・`blue_ice`・`levitation`・`slow_falling`（`readPlayerMedium` で判定）。
  指定のないシチュエーションは `fallback`（省略時バニラ）。
* 軸ごとの指定は、世界の軸（x・y・z）。重力の向きに沿った軸で指定したい（反重力：重力の向き 0.98、それに垂直 0.91）ときのために、
  `{ along: number; across: number; axis: Vector3 }` も入れる（軸に沿った成分と垂直な成分に分けて掛ける）。
* 抗力を選ぶとき（同じ段階で少ないほう）は、その tick のシチュエーションで各レイヤーの値を出してから、軸ごとに比べる。

## 追加速度と、その他の要求

この tick だけの要求（毎 tick 出し直す）。

| 要求 | 意味 | 合わせ方 |
| --- | --- | --- |
| `addVelocity(v)` | 次の速度にそのまま足す（インパルスと同じ。抗力がかからない） | 全部足す |
| `addAcceleration(a)` | 重力と同じく抗力の前に足す（移動の入力など、続けて効くもの） | 全部足す |
| `setVelocity(v, axes?)` | 次の速度を v にする（指定した軸だけ） | 軸ごとに一番高い段階。同じ段階なら後から来たほう |
| `holdPoint(target, options)` | 位置を保つ（点保持。今の `HoldController` を中に持つ） | 一番高い段階の 1 つ |
| `constrainPlane(normal, distance, options)` | 面から一定の距離を保つ（反重力のホバー。片側だけ・法線の軸だけ） | 法線の軸を上書き |

* 1 回だけの強い力（ジャンプ台・反発・発射）は `addVelocity`。続けて効く力（推進・吸引）は `addAcceleration`。
* `setVelocity`・`holdPoint`・`constrainPlane` は、重力・抗力を考えたうえで軸を上書きする（重力の打ち消しはシステムがする）。

## レイヤーの持ち方

```ts
const handle = motion.setGravity(player, { owner: "antiGravity", priority: "active", spec: { kind: "vector", value: n·0.08 } });
motion.setDrag(player, { owner: "antiGravity", priority: "active", spec: { kind: "constant", drag: { along: 0.98, across: 0.91, axis: n } } });
// 毎 tick
motion.addAcceleration(player, "antiGravity", moveAccel);
motion.constrainPlane(player, "antiGravity", { normal: n, distance: h, ... });
// 終わるとき
handle.release();   // または motion.clear(player, "antiGravity")
```

* 重力・抗力のレイヤーは解除するまで残る（owner ごとに 1 つ。同じ owner がもう一度設定すると置き換え）。`ttlTicks` を付けると自動で切れる
  （解除し忘れたときの保険。フックが外れた・死んだ・ディメンションを移った・ログアウトしたときは全部消す）。
* この tick だけの要求は、flush の後に消える。

## 追加したほうがよい仕組み

1. **古い読み取りの予測（共通）**：位置が前の tick とまったく同じなら、前の tick に狙った速度を今の速度とみなす（続けて 5 tick まで）。
   今は `HoldController` と `hover-precise.ts` に別々にある。システムが 1 回だけやれば、どの機能でも同じ補正が 2 回かかって揺れることがない。
2. **接地と、バニラに任せるモード**：接地中は地面の摩擦（0.546）と、着地の衝撃の扱いが要る。今の反重力は「接地中・他のフックに接続中は
   バニラとの差分だけ足す」。これをレイヤーの `onGround: "replace" | "additive" | "vanilla"` として持つ。
3. **接触（面に当たって動けない軸）**：目標に向かって押しても動かない軸（壁・床）は、予測と誤差の判定から外す（`HoldController` の
   `contactError`・`keepToward` を共通にする）。
4. **移動の入力**：バニラの移動（WASD）は、重力・抗力を変えると合わなくなる。レイヤーに `movement: "vanilla" | "custom"` を持たせ、
   custom なら入力の許可を切って、重力の向きに合わせた移動の加速度をシステムが `addAcceleration` する（今の反重力の自前の移動）。
5. **落下ダメージ**：重力を弱めた・向きを変えたときは、落下距離をリセットする（今は反重力・マグネットが別々にやっている）。
   レイヤーに `resetFallDistance: true`。
6. **安全装置**：インパルスの大きさの上限、NaN・Infinity の確認、クモの巣など効きが 1 より小さい状態で何十倍のインパルスにしない
   （今の `amplifyResistance: false` の規則）。上限で切ったら Probe に記録。
7. **定数の一か所化**：重力の打ち消しの補正（`holdGravityBias` −0.0032）・媒質ごとの計測値は `player-axis-model.ts`・`player-physics.ts`
   だけに置く。`zerog`・`physscan` の結果はここを直す。
8. **計測の Probe**：flush ごとに「解決した重力・抗力・どのレイヤーが勝ったか・要求の合計・予測を使ったか・加えたインパルス」を流す。
   計測コマンド（physics-debug）は受け取るだけ（依存は「計測 → システム」の向き）。「今どのレイヤーが効いているか」を出すデバッグ表示も作れる。
9. **実行の順番**：Script API の `runInterval` どうしの順番は決まっていないので、各機能の tick の後に flush を明示的に呼ぶ
   （メインの tick ループの最後に `motion.flush()`）。どの tick にも 1 回だけ。
10. **他の applyImpulse の受け口**：まだ移していない機能のために `motion.addImpulseRaw(player, owner, impulse)` を用意し、
    システムのインパルスに足して 1 回で加える（直接の `applyImpulse` と同じ tick に混ざらないように）。

## 解く式（軸ごと）

1. 解決した重力 g・抗力 d・加速度の合計 a・追加速度の合計 Δv から、次の速度の候補 v' = d·(v + g + a) + Δv。
2. 目標速度・位置保持・面の制約がある軸は上書き（点保持は今の `calculateHoldImpulse` と同じ：v_des = clamp(0.2·誤差, ±0.5) に 0.5 の割合で近づける）。
3. インパルス I = 無重力部分（−offset / 効き。エンジンの媒質ごとの重力を全量打ち消す）+ 制御部分（(v' − drag_engine·v) / 効き）。
   ここでの drag_engine・offset は、エンジンの実際の物理（計測値）。1 の d・g は、機能が指定した「こうしたい物理」。

レイヤーが何もなければ v' はバニラと同じになり、インパルスは 0 になる（何もしない）。

## 移し方

1. `MotionSystem` を lib（`src/lib/addon-utils/physics/motion-system.ts`）に作る。解く部分は純粋関数にして、計測なしのシミュレーションで
   今の `calculateHoldImpulse`・precise のホバーと同じインパルスになることを確かめる。
2. 反重力を移す（重力・抗力のレイヤー + `constrainPlane` + 移動の加速度）。`aghover` に `system` を足して、今の precise と比べられるようにする。
3. マグネットの吸着（`holdPoint`）・骨を移す。
4. サイクロン・慣性飛行・その他の `applyImpulse` を、`addVelocity`・`addAcceleration`・`addImpulseRaw` に置き換える。
5. 全部移したら、直接の `applyImpulse` を禁止する（lint か grep のチェック）。

## 決めたいこと

* 同じ段階の重力の合わせ方（小さいほう／足す）。
* `setVelocity` が同じ段階で重なったとき（後から来たほう／平均）。
* `forced` のときに、下の段階の追加速度も止めるか（演出中にほかの力を全部止めたいなら、`forced` は追加速度も上書きにする）。
