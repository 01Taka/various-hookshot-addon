# プレイヤーの運動の一元管理（設計案）

重力・抗力・インパルスの付与を 1 か所で管理する。各機能（反重力・マグネット・点保持・サイクロン・慣性飛行など）は、毎 tick システムから
呼ばれて「どんな重力・抗力にしたいか」「足したい力」「目標」「移動制限範囲」を出すだけにする。システムはそれをまとめ、tick の最後に
1 回だけインパルスを計算して加える。

## なぜ必要か

* `applyImpulse` を直接呼んでいる場所が 10 か所ある（anti-gravity・cyclone・elastic・redstone・hookshot-system・inertia-flight・burst-charge など）。
  同じ tick に複数が加えると、それぞれが「バニラの重力を打ち消す」計算をして二重に打ち消したり、互いの前提（今の速度）を壊したりする。
* 重力の打ち消し（無重力部分）・媒質ごとの抗力・古い読み取りの予測・毎 tick 続けて加えたときの損失の補正が、点保持（`HoldController`）と
  反重力のホバー（`hover-precise.ts`）で別々に書かれている。計測（`zerog` など）で定数を直しても、全部には効かない。
* 1 tick に 1 回だけ加えるので、損失の補正（約 0.003）を「前の tick にも加えたか」で正しく決められる。

## 対象

* 今はプレイヤーだけ。物理のモデル（抗力・重力・インパルスの効き・損失）はプレイヤーで計測した値（`player-physics.ts`・`player-axis-model.ts`）。
  ほかのエンティティに広げるときは、そのエンティティの計測とモデルが要る（システムの形は同じでよい）。

## 全体の流れ（毎 tick、プレイヤーごと）

```text
MotionSystem の tick（runInterval は 1 つだけ）
  1. 読み取り（1 回だけ）：位置・速度・媒質・接地。古い読み取りなら予測で置き換える → snapshot
     前の tick の結果（目標が効いたか・張力・到達・上書き・加えたインパルス）も snapshot に入れる
  2. 登録した機能の contribute を、決まった順番（order）で呼ぶ → 要求を集める
  3. 解決：重力・抗力を優先順位で 1 つに決める
  4. 次の速度を決める：v' = d ⊙ (v + g + Σ加速度) + Σ追加速度。目標がある軸は目標で上書き（その軸の追加の力は無効）
  5. 移動制限範囲：次の位置が範囲の外へ出る成分だけを直す（通常の目標より優先。forced の目標の軸は直さない）
  6. インパルス = 無重力部分 + 制御部分（エンジンの実際の物理を逆算）。介入がなければ 0
  7. 上限・安全の確認 → applyImpulse を 1 回
  8. 結果を覚える（予測・次の tick の snapshot・Probe）
```

エンジンの実際の物理（バニラの重力・抗力）は 6 で逆算するので、各機能は「バニラを打ち消す」ことを考えなくてよい。

## 機能の登録と要求の出し方

各機能は、要求を出す関数を登録する。システムが毎 tick、`order` の小さい順に呼ぶ（同じなら登録した順）。
要求はすべて「この tick だけ」のもので、出さなかった tick には無い（解除し忘れ・`ttl` を考えなくてよい）。

```ts
motion.register(MotionOwner.antiGravity, {
  order: 10,
  contribute(player, snap, out) {
    // snap：この tick の読み取り（予測込み）と、前の tick の結果
    out.gravity({ kind: "vector", value: n·0.08 }, "active");
    out.drag({ kind: "constant", drag: { along: 0.98, across: 0.91, axis: n } }, "active");
    out.addAcceleration(moveAccel);
    out.constraint({ shape: halfSpace(...), maxCorrection: 0.16, brakeAccel: ... });
  },
});
```

```ts
interface MotionSnapshot {
  position: Vector3;          // 予測込み
  velocity: Vector3;          // 予測込み（古い読み取りなら前の tick に狙った速度）
  predicted: boolean;
  medium: PlayerMedium;       // readPlayerMedium を 1 回だけ
  onGround: boolean;
  last: {                     // 前の tick の、この owner の結果
    targetApplied: boolean;   // 目標が効いたか（後から来た目標・forced に負けると false）
    arrived: boolean;         // 到達したか
    constraintImpulse: Vector3; // 制約が直した量（張力）
    constraintOverridden: boolean; // forced の目標で制約が効かなかったか
    impulse: Vector3;         // システムが加えたインパルス（全体）
  };
}
```

* **順番で決まる**：「後から来たもの」は、その tick に後で contribute を呼ばれた owner（`order` が大きい・同じなら後に登録）。毎回同じ結果になる。
* **読み取りは 1 回**：各機能は `getVelocity()`・`readPlayerMedium` を自分で呼ばず、`snap` を使う（古い読み取りの扱いと媒質の判定を全員でそろえる）。
* **結果は次の tick の `snap.last`**：要求が通ったか・張力・到達・上書きは、次の tick の `snap.last` で読む（「効く見込み」を先に返す仕組みは持たない）。
  負けている間は、機能の側で状態を進めない（例：マグネットは吸着の判定を止める）。
* **owner は定数**：`MotionOwner`（`antiGravity`・`magnet`・`rigid` など）の一覧にし、文字列の打ち間違いを防ぐ。
* **接地中に効かせない**：要求ごとに `whenOnGround?: "apply" | "skip"`（省略時 `apply`）。`skip` は接地中だけ、その要求を出さなかったことにする
  （バニラに任せる）。接地中の抗力は、抗力のシチュエーション `ground` で決める。

## 優先順位

| 種類 | 段階 |
| --- | --- |
| 重力・抗力 | `ambient` < `active` の 2 段階 |
| 目標 | 通常 < `forced` |
| 追加の力 | 段階なし（目標がある軸では無効） |
| 移動制限範囲（制約） | 段階なし（通常の目標より優先、`forced` の目標には負ける） |

重力・抗力の段階：

| 段階 | 名前 | 使いどころ |
| --- | --- | --- |
| 1 | `ambient`（常時発動） | 装備・エフェクトなど、ずっと効いている弱い変更（例：低重力のブーツ） |
| 2 | `active`（アクティブ発動） | フックショットの使用中など、操作で効いている変更（反重力の体の重力、マグネットの吸着） |

* 重力・抗力は、高いほうの段階の要求だけが効く（下の段階は無視）。どの要求もなければバニラ。
* **抗力**：同じ段階に複数あれば、軸ごとに抵抗が少ないほう（1 tick に残る割合 d が大きいほう）を選ぶ。
* **重力**：同じ段階に複数あれば、一番新しく出し始めたもの（owner ごとに、続けて出し始めた tick をシステムが覚える）が効く。
  同じ tick に出し始めたものどうしは、後から来たもの。それが出されなくなると、次に新しいものに戻る。
* 追加の力は段階に関係なく全部足す。ただし目標がある軸では、全部無効になる。
* 目標は 1 つだけ。`forced` が通常より優先し、同じなら後から来たものが効く。

## 重力の指定

```ts
type GravitySpec =
  | { kind: "vanilla" }                        // 媒質ごとのバニラの重力（計測値）
  | { kind: "none" }                           // 無重力
  | { kind: "y"; value: number }               // y だけ変える（例 −0.04 で半分。x・z は 0）
  | { kind: "vector"; value: Vector3 }         // 向きも変える（反重力の体の重力）
  | { kind: "scale"; factor: number }          // 媒質ごとのバニラの重力に倍率をかける（水中でも半分、など）
  | { kind: "situational"; gravity: Partial<Record<Situation, GravitySpec>>; fallback?: GravitySpec }; // シチュエーション別（省略時バニラ）
```

* 重力は「1 tick の加速度（抗力の前に足す）」で表す。バニラの空中は v' = 0.98·(v − 0.08) なので g = (0, −0.08, 0)。
  バニラの媒質ごとの値は、計測した offset と抗力 d から g = offset / d で求める。
* `vanilla`・`scale` は媒質で変わる（水中・溶岩・低速落下・浮遊の計測値。`getPlayerStep`）。`y`・`vector`・`none` は媒質に関係なく一定。
* `situational` の中に `situational` は入れない。

> **実装での形（2026-12-12〜）**：上の `kind` の形は設計案。実装（`src/core/physics/motion/types.ts`）は `{ value, method, situation, effects, systemEffects }`。
> `method` の既定は `"relative"`：`value` を**空気中での値**とみなし、今の媒質（水・溶岩・クモの巣・粉雪）での値に換算する。
> 換算するのは媒質だけ（エフェクト・接地・滑空は換算しない。エフェクトは `effects`・`systemEffects` で扱う）。空気中では `value` そのもの。
>
> * 重力：媒質のバニラの重力 ÷ 空気のバニラの重力（0.08）を掛ける。水は 0.00625、溶岩は 0.04。
> * 抗力：失う割合（1 − d）に、媒質で失う割合 ÷ 空気で失う割合を掛ける。0〜1 に収まり、空気より抵抗が弱くなることはない。
>   重力の向きを縦として比べる（重力を横に向けても、重力に沿った軸どうし・横の軸どうしで換算する）。
> * 空気のバニラの値を渡すと、その媒質のバニラの値になる。どの媒質でも同じ値にしたいときだけ `"override"` と書く。
> * 自分で先を読む計算に使うときは、同じ式の `relativeDragFromAir`・`relativeGravityFromAir`（`resolve.ts`）を使う。媒質を見て数値を自分で決めない。
> * テスト：`tests/motion/relative-method.test.ts`。

## 抗力の指定

1 tick に残る割合 d（v' = d·v）で指定する。抵抗が少ない = d が大きい。

```ts
type AxisDrag =
  | { y: number; xz: number }                       // 縦と水平で指定
  | { x: number; y: number; z: number }             // 軸ごとに指定
  | { along: number; across: number; axis: Vector3 }; // 軸に沿った成分と垂直な成分（反重力：重力の向き 0.98、垂直 0.91）

type DragSpec =
  | { kind: "vanilla" }                        // 媒質ごとのバニラの抗力（計測値）
  | { kind: "constant"; drag: AxisDrag }       // シチュエーションに関わらず一定
  | { kind: "situational"; drag: Partial<Record<Situation, AxisDrag>>; fallback?: AxisDrag | "vanilla" };
```

* `Situation`：`air`・`ground`・`water`・`lava`・`cobweb`・`powder_snow`・`ladder`・`ice`・`blue_ice`・`levitation`・`slow_falling`（`snap.medium`・`snap.onGround` で判定）。
  指定のないシチュエーションは `fallback`（省略時バニラ）。接地中の抗力は `ground`（氷の上は `ice`・`blue_ice`）。
* `along`・`across` の `axis` は世界の軸（±x・±y・±z）に限る（世界の軸ごとの d に直せるので、同じ段階の比較が軸ごとにできる）。
* 抗力を選ぶとき（同じ段階で少ないほう）は、その tick のシチュエーションで各要求の値を出し、世界の軸ごとに比べる。

## 追加の力

全部足す（目標がある軸では無効）。

| 要求 | 意味 |
| --- | --- |
| `out.addVelocity(v)` | 次の速度にそのまま足す（インパルスと同じ。抗力がかからない）。1 回だけの強い力（ジャンプ台・反発・発射） |
| `out.addAcceleration(a)` | 重力と同じく抗力の前に足す。続けて効く力（推進・吸引・移動の入力） |
| `out.addImpulseRaw(i)` | まだ移していない機能のための、生のインパルス（システムのインパルスに足して 1 回で加える） |

## 目標

速度か位置の目標。プレイヤーごとに 1 つだけ効く。

```ts
out.target({
  axes: "xyz" | "y" | { dir: Vector3 } | ...,   // 制御する軸
  approach: ApproachFn,                          // どう近づくか（下の「到達の仕方」）
  forced?: boolean,                              // 強制（演出・ワープなど。制約より優先。ほとんど使わない）
  arrival?: { error: number; speed: number; ticks: number }, // 到達の通知（下）
});
```

よく使う形は、`out.target` を包んだ関数として用意する。

| 要求 | 意味 | 軸 | 到達の仕方 |
| --- | --- | --- | --- |
| `out.setVelocity(v, axes)` | 次の速度を v にする | 指定した軸 | `rampVelocity`（省略時は 1 tick で） |
| `out.holdPoint(target, options)` | 位置を保つ（今の点保持） | 3 軸 | `proportional` |

* **軸を指定して持つ**：目標は「どの軸を制御するか」を持つ（世界の軸か、任意の向き。点保持は 3 軸、速度の目標は指定した軸）。
  任意の向きのときは、その向きの成分だけを目標で決め、垂直な成分は普通に計算する。
* **無効化はその軸の追加の力だけ**：目標がある間、その軸の成分の追加の力（`addVelocity`・`addAcceleration`・`addImpulseRaw`）は捨てる。
  ほかの軸は普通に足す。重力・抗力は目標があっても効く（重力の打ち消しはシステムがする。目標の計算に使う）。
* **毎 tick 出し直す**：出されなかった tick には消える（フックが外れた tick に自然に解ける）。目標の中の状態（点保持の予測・brake・`ctx.state`）は、
  同じ owner が続けて出している間だけ持ち越す。
* **効いたかは次の tick の `snap.last.targetApplied`**：後から来た目標・`forced` に負けると false。
* **目標にしないもの**：範囲の中ならほかの力を自由に通したいもの（反重力のホバー・ワイヤー・ジップライン）は、目標ではなく
  移動制限範囲（下）で表す。
* **無効化できるのはこのシステムを通る力だけ**：爆発・ノックバック・水流・ピストンなどエンジンが加える力と、まだ直接 `applyImpulse` を
  呼んでいる機能の力は止められない（乱れとして入る。点保持は位置で戻し、目標速度は毎 tick 上書きする）。
* **`forced`（強制）**：演出・ワープ・決まった道を動かすなど、動きを完全に決めたいときの目標。通常の目標より優先し、
  移動制限範囲（制約）よりも優先する（ワープの途中でワイヤー・ジップラインの範囲を越えて動かせる）。指定した軸の追加の力が
  無効になるのは通常の目標と同じ。目標のない軸の追加の力は、`forced` の目標があっても普通に足す。
  * 解決した重力・抗力は `forced` でもコールバックの `ctx` に渡る。使うかどうかはコールバック次第（演出中だけ無重力にする、なども表せる）。

## 到達の仕方（approach）

目標を「どこへ」（目標）と「どう近づくか」（到達の仕方）に分ける。到達の仕方は、各フックが渡すコールバックにする。
共通のパターンは、そのコールバックを作る関数としてライブラリに置く。

```ts
type ApproachFn = ((ctx: ApproachContext) => Vector3) & { label?: string };

interface ApproachContext {
  position: Vector3;          // 位置（予測込み）
  velocity: Vector3;          // 速度（予測込み）
  free: Vector3;              // 目標がなければなる次の速度（解決した重力・抗力と、目標のない軸の追加の力で計算済み）
  gravity: Vector3;           // 解決した重力（1 tick の加速度）
  drag: Vector3;              // 解決した抗力（世界の軸ごと）
  medium: PlayerMedium;
  onGround: boolean;
  ticks: number;              // 同じ owner が続けて目標を出している tick 数（0 で最初）
  state: Record<string, unknown>; // owner ごとの置き場所（続けて出している間だけ持ち越す）
}
```

```ts
// 各フックが自由に書く
out.target({ axes: "xyz", approach: named("magnet.center", (ctx) => ...) });
// 共通のパターンを組み合わせる
out.target({
  axes: "xyz",
  approach: keepToward(contactDir, proportional(target, { gain: 0.2, maxSpeed: 0.5, velocityGain: 0.5 })),
});
```

### コールバックの決まり

1. **返すのは次の速度だけ**：制御する軸の、次の tick の速度を返す（インパルスは返さない）。重力の打ち消し・エンジンの物理の逆算は
   システムがする（各自が書くと、二重の打ち消し・定数のばらつきに戻る）。
2. **材料はシステムが渡す**：`ctx` の速度・位置（予測込み）を使い、`getVelocity()` などを自分で読まない。
3. **副作用を起こさない**：解決の途中で呼ばれるので、中で `applyImpulse`・ほかの要求を出さない（しても無視する）。
4. **状態は `ctx.state` に置く**：毎 tick 作り直したコールバックは前の tick を覚えていないので、積分などは `ctx.state` に置く
   （同じ owner が続けて目標を出している間だけ持ち越す。途切れたら空に戻る）。フックの側で持ってもよい。
5. **失敗しても止めない**：例外・NaN・Infinity を返したら、その tick は目標なし（`free`）として続け、Probe に記録する。
6. **名前を付ける**：`label`（例 `magnet.center`）を付け、Probe・計測コマンドで「どのフックのどの動きか」が分かるようにする。
7. **共通にする目安**：同じ書き方が 2 つ以上のフックに出てきたら、共通のパターンにする（少しずつ違う定数でコピーされるのを防ぐ）。

### 共通のパターン（コールバックを作る関数）

| パターン | 動き | 使いどころ |
| --- | --- | --- |
| `proportional(target, opts)` | 戻る速度 v_des = clamp(gain·誤差, ±maxSpeed) に、velocityGain の割合で近づく（今の点保持） | 点保持・マグネットの吸着 |
| `arrive(target, opts)` | v_des = √(2·a_max·\|誤差\|)（最大の減速でちょうど止まれる速さ）。行きすぎない | 行きすぎずに一番速く着きたい移動 |
| `spring(target, opts)` | 固有振動数と減衰比を指定（臨界減衰なら行きすぎない） | 柔らかく追従する演出 |
| `timed(target, ticks)` | 残りの誤差 ÷ 残りの tick 数 | ワープの演出・決まった時間での移動 |
| `instant(target)` | 1 tick で到達（速度 = 誤差） | 小さな補正のスナップ |
| `rampVelocity(v, opts)` | 速度の目標へ、1 tick に変えられる量に上限（加速度の上限）、または一次遅れで近づく | 推進・目標速度への滑らかな加速 |

### 修飾（コールバックを包む関数）

| 修飾 | 意味 | 例 |
| --- | --- | --- |
| `limit(fn, { maxSpeed, maxAccel })` | 速さの上限・`free` からどれだけ変えてよいか | 推進の最高速度・加速の上限 |
| `oneSided(fn, dir)` | `free` より dir の向きにだけ変える（押す向きだけ） | 面へ押し付けるだけで引き離さない |
| `keepToward(dir, fn)` | dir の向きには減速しない | マグネットの吸着（くっついた面の向き） |
| `ignoreContact(fn, error)` | 押しても動かない軸を、予測と誤差の判定から外す | マグネットの `contactError` |
| `blend(fn, strength)` | 0〜1 で `free` と混ぜる | 効き始め・効き終わりをなめらかにする |

* 今あるものを当てはめる：点保持 → `proportional`、マグネットの吸着 → `keepToward` + `ignoreContact` + `proportional`
  （ホバーは移動制限範囲で表す）。移すときは、エンジンのシミュレーター（「共通の仕組み」）で今と同じインパルスになることを
  確かめてから入れ替える（`HoldController` を分割したときと同じやり方）。

### 到達の通知

* 目標に `arrival: { error, speed, ticks }` を付けると、誤差と速さが許容値より小さい状態が `ticks` 続いたときに、次の tick の
  `snap.last.arrived` が true になる。マグネットの吸着開始・ワープの終わりなど、着いたら次へ進む処理が共通で使える。

## 移動制限範囲（制約）

範囲の中ならほかの力（追加の力・目標）を自由に通し、範囲の外へ出る向きの成分にだけ介入する。通常の目標とぶつかったときは制約が優先
（ロッド・ワイヤーは物理的に破れないものなので）。`forced` の目標がある軸では、制約は効かない。

```ts
out.constraint({
  shape: ConstraintShape,
  strength?: number,        // 0〜1。範囲の外に出てしまった分を 1 tick にどれだけ戻すか（1 で 1 tick で境界へ。省略時 1）
  velocityGain?: number,    // 0〜1。ぶつかった勢い（外向きの速さ）を 1 tick に何割削るか（省略時 1。剛体ワイヤーは 0.7）
  restoreTangent?: number,  // 0〜1。球の制約で削った速さを、接線の速さへ戻す割合（円運動で速さが減るのを防ぐ。省略時 0）
  maxCorrection?: number,   // 1 tick に直してよい速度の上限（加速度の上限。省略時は制限なし）
  brakeAccel?: number,      // 境界へ向かう速さを、この減速でちょうど止まれる速さ √(2·brakeAccel·距離) までに抑える（省略時は抑えない）
});
```

| 形 | 制限 | 使い道 |
| --- | --- | --- |
| `sphereInside(center, radius, velocity?)` | 中心から radius より離れない | 剛体ワイヤー、ジップライン（中心が動く） |
| `sphereSurface(center, radius, velocity?)` | 中心からの距離を radius に保つ（近づくのも離れるのも止める） | ロッド |
| `sphereOutside(center, radius, velocity?)` | 中心に radius より近づかない | 近づきすぎない |
| `halfSpace(point, normal, velocity?)` | 面より normal の反対側へ行かない | 地面からの高さ（反重力のホバー） |
| `segment(a, b, radius, velocity?)` | 線分から radius より離れない（端で止まる） | 今は使わない（用意だけ） |
| `box(min, max, velocity?)`・`cylinder(...)` | 範囲の外へ出ない | エリアの制限 |

* `velocity`：形そのものが動く速さ（1 tick あたり。ジップラインの中心・動く相手へのワイヤー）。省略時 0。

### 直し方（Baumgarte と同じ考え方）

境界の外向きの法線 n、今の位置での「範囲の外にはみ出た量」C（中なら負）、次の速度の候補 v' の外向きの成分 v'_n、形の動く速さ u の外向きの成分 u_n について
（形と一緒に動く座標で見る。相対速度 v'_n − u_n で判定する）：

* 中にいる（C ≤ 0）：v'_n − u_n ≤ −C（次の位置がちょうど境界に止まるまで。それより外へは出さない）。
* 外にいる（C > 0）：v'_n − u_n ≤ −strength·C（はみ出た分を 1 tick に strength の割合で戻す）。
* 形が動くのに相対速度で見ないと、中心が動く分だけ毎 tick はみ出し、その戻しが遅れて揺れる。
* 球の形は、円弧のずれも見込む：中心に対する接線の速さ w で 1 tick まっすぐ進むと距離が √(R² + w²) に増えるので、
  上限を R − √(R² − w²)（≈ w²/2R）だけ動かす（内側の行は締め、外側の行は緩める。この分は velocityGain で残さない）。
  見込まないと、速く回るほど毎 tick 外へ出た（振り子の長さの誤差 平均 37、中心 0.6 で +261。v1.0.465〜）。
* 直すのは v'_n だけ（接線の成分はそのまま。ワイヤーの先で振り子のように回る）。直す量は「上限を超えた分 × velocityGain」で、maxCorrection まで。
  velocityGain を 1 より小さくするのは、同期の遅れで揺れ続けるのを防ぐため（点保持でも、1 で全部打ち消すと一度入った乱れが同じ大きさで
  揺れ続けた。剛体ワイヤーの `radialCorrectionGain` 0.7 と同じ）。
  velocityGain で残すのは、その tick の初めから持っていた外向きの速さ（ぶつかった勢い）の分だけ。その tick の重力・加速度で外へ出る分は
  全部削る（v1.0.10055〜。全体にかけると、ぶら下がっているだけで重力の 3 割が残り、約 0.19 伸びたままになった。今の剛体ワイヤーも同じ。
  [motion-test-results.md](motion-test-results.md) の 2-4）。
* `restoreTangent`：離散的な tick で円を描くと、接線の速さの一部が外向きに逃げ、それを削ると速さが減る。削った分のうち円弧の分
  （接線の速さ² / 半径 まで）を、割合 restoreTangent で接線の速さに戻す（剛体ワイヤーのステアリング中の処理）。
* `brakeAccel` があれば、境界へ向かう速さ（相対速度）も √(2·brakeAccel·残りの距離) までに抑える（境界でいきなり止めず、手前から減速する）。
* 重力などで毎 tick 外へ押されても、その tick の分は全部打ち消すので、strength が小さくても境界より外に沈み続けない
  （strength が効くのは、ぶつかった・押し込まれたなどで既に外に出てしまった分の戻り方だけ）。

### 決まり

* **強さは数値で指定する**：固い・やわらかいの区別はしない。strength（戻す割合）・velocityGain・maxCorrection（1 tick の上限）・brakeAccel（手前の減速）で、
  ワイヤー（strength 1）からゆっくり戻る範囲まで表す。
* **毎 tick 出し直す**：中心が動くもの（ジップライン・動く相手へのワイヤー）は、その tick の位置と速さで出し直す。
* **予測込みの位置で判定する**：古い読み取りの tick は予測した位置を使う（同じ補正が 2 回かかって揺れないように）。
* **複数の制約**：重なったら数回くり返して全部を満たすように直す（例：ジップラインと地面）。
* **直した量を返す**：直した速度（境界で受けた力。張力）を、次の tick の `snap.last.constraintImpulse` で返す。ワイヤーが切れる・音を鳴らす、などに使う。
* **`forced` に上書きされたことを返す**：`forced` の目標で制約が効かなかった tick は、次の tick の `snap.last.constraintOverridden` が true になる。
  例：ワイヤーはワープの後に、ロープの長さを今の距離に合わせる。
* **伸びるロープ（リードのフックショット）は制約にしない**：伸び縮みの手応えが遊びの触感を決める独自の計算なので、共通化せず、
  そのフックが追加の力（`addAcceleration`・`addVelocity`）で表す。

### 剛体ワイヤーの移し方

剛体ワイヤー（`hookshot/hooks/rigid`）のジッター防止策のうち、ロープの長さを超えないように直す計算は共通の制約に入れる。
いつ・どの強さで効かせるかの判断と、遊びの手応えはワイヤーに残す。

| 剛体ワイヤーの処理 | 扱い |
| --- | --- |
| 速度の射影 + Baumgarte（内側はロープの長さにちょうど止まるまで、外側ははみ出た分 × `baumgarteFactor` 0.18 で戻す） | 共通：`sphereInside` の `strength` 0.18 |
| `radialCorrectionGain` 0.7（超えた外向きの速度を 1 tick に 7 割だけ削る） | 共通：制約の `velocityGain` |
| たるんでいる間は `null`（インパルスを加えない） | 共通：「介入がなければインパルスを加えない」 |
| （今は無い）古い読み取りの予測 | 共通の仕組みで新しく入る（今は `getVelocity()` をそのまま使っている） |
| 古い変換 `convertTargetVelocityToImpulse` | 共通の変換（無重力部分 + 制御部分）に置き換わる（接地中の水平の抗力のずれなどが直る） |
| 内側スイング継続ゾーン（`innerSwingMargin` 2・`innerBaumgarteFactor` 0.08・下側ほど強い二乗の重み・`inwardEscapeThreshold` 0.45） | 判断はワイヤー、計算は共通：「下側・内側 2 ブロック以内・内向きに速く動いていない」間は、形を `sphereSurface` にして `strength` 0.08·重み・`velocityGain` 0.7·重み で出す（張る・たるむの切り替わりで揺れないため） |
| ステアリング中の、円弧で外向きに逃げた接線の速さの回収 | 判断はワイヤー、計算は共通：制約の `restoreTangent` に `steerRatio` を渡す |
| エアロベストで巻き取り中の重力 0.8 倍（`reelGravityScaleVest`） | 判断はワイヤー、計算は共通：重力（`scale` 0.8）を出す |
| ステアリング・3D の遠心力・上向きの傾き・アンカーより上での減衰と回復・振り子の加速（pump） | ワイヤーに残す：追加の力（`addAcceleration`・`addVelocity`）で渡す |
| 速さで強くなる空気抵抗（`getAirDrag`）・遠心力で接線の抵抗を減らす処理 | ワイヤーに残す：速さで変わる抵抗は抗力の指定（d の定数）で表せないので、減速の加速度（追加の力）で渡す |
| ロープの長さの管理（`stallReelStop`・`reelLengthDiffLimit`・`autoTakeUp`・`tautMargin`・`minRopeLength`） | ワイヤーに残す：制約の半径として渡す。`stallReelStop`（壁に押し付けて止まったら巻き取りをやめる）は、`snap.last.constraintImpulse`（張力）で判定できるか試す |

* 順番は今と同じ（ステアリング・振り子の加速を足す → 制約で直す）。共通の流れ（追加の力 → 制約）のまま移せる。
* 移す前に、エンジンのシミュレーターで、今のワイヤーと共通版の次の速度を同じ入力で比べる（違いは変換を替えた分だけのはず）。

### 反重力のホバー

* ホバーは「体の重力で床へ落ちる」と「床から離れる向きだけ押す」の組み合わせなので、重力 + `halfSpace`（床の面 + h）で表す。
  strength・maxCorrection（今の 2g）・brakeAccel（今の接近ブレーキ）を合わせ、エンジンのシミュレーターで precise と比べてから移す。
* 目標ではないので、床の法線の軸でもほかの力を無効にしない。ほかのフックショットで床から離れる向きに引っ張るのは自由に通り、
  床へ向かう引っ張りは浮く高さの近くでだけ止まる（以前の「接続中は差分だけ足す」という例外が要らなくなる）。
* 接地中は、反重力の重力・抗力は効かせたまま（体の重力で床に押し付ける）、接地中の抗力は `ground` で決める。制約は `whenOnGround: "skip"`。

## 共通の仕組み

1. **古い読み取りの予測**：位置が前の tick とまったく同じなら、前の tick に狙った速度を今の速度、それで動いたとした位置を今の位置とみなす
   （続けて 5 tick まで）。今は `HoldController` と `hover-precise.ts` に別々にある。システムが 1 回だけやれば、どの機能でも同じ補正が
   2 回かかって揺れることがない。
2. **損失の補正は続けて加えたときだけ**：毎 tick 続けてインパルスを加えると約 0.003 失われ、間をあけて加えると失われない（計測）。
   無重力部分の補正（空中の縦の `holdGravityBias` −0.0032）は、前の tick にその軸へインパルスを加えていたときだけ入れる
   （システムが前の tick のインパルスを覚えている）。制約がときどきだけ効く場面（ワイヤーが張った最初の tick）で、1 tick 目に 0.0032 多すぎない。
   空中の水平も、前の tick に同じ軸へ加えていたら、向きと逆に 0.0023 失われる分（`HORIZONTAL_CONSECUTIVE_LOSS`）を足す（v1.0.471〜。
   入れないと、毎 tick 抗力を打ち消す振り子が実機で ×0.843 ずつ減った。理想のエンジンにこの損失を入れると同じ値になる）。
3. **介入がなければインパルスを加えない**：重力・抗力がバニラで、追加の力・目標・制約が何も変えなければ、インパルスは計算せず 0 にする
   （剛体ワイヤーのたるんでいる間の自由落下と同じ）。
4. **接触（面に当たって動けない軸）**：目標に向かって押しても動かない軸（壁・床）は、予測と誤差の判定から外す（`HoldController` の
   `contactError`・`keepToward` を共通にする。修飾 `ignoreContact`・`keepToward`）。
5. **安全装置**：インパルスの大きさの上限、NaN・Infinity の確認、クモの巣など効きが 1 より小さい状態で何十倍のインパルスにしない
   （今の `amplifyResistance: false` の規則）。上限で切ったら Probe に記録。
6. **定数の一か所化**：重力の打ち消しの補正・媒質ごとの計測値は `player-axis-model.ts`・`player-physics.ts` だけに置く。
   `zerog`・`physscan` の結果はここを直す。
7. **計測の Probe**：tick ごとに「snapshot・解決した重力・抗力・どの要求が勝ったか・要求の合計・予測を使ったか・加えたインパルス」を流す。
   計測コマンド（physics-debug）は受け取るだけ（依存は「計測 → システム」の向き）。「今どの要求が効いているか」を出すデバッグ表示も作れる。
8. **他の applyImpulse の受け口**：まだ移していない機能は `out.addImpulseRaw` を使い、システムのインパルスに足して 1 回で加える
   （直接の `applyImpulse` と同じ tick に混ざらないように）。目標がある軸では無効。
9. **エンジンのシミュレーター（試験の道具）**：エンジンの物理（媒質ごとの抗力・重力・効き、続けて加えたときの損失、古い読み取り、
   乱れ）を真似した純粋関数のシミュレーターを lib に置く（`@minecraft/server` を読み込まない）。今まで場面ごとに書いてきたシミュレーション
   （ホバー・壁・zerog）をこれにまとめ、どの機能を移すときも「今と同じインパルスか」「揺れないか」を同じ道具で比べる。
   計測で定数が変わったら、シミュレーターも同じ定数を使う（6 と同じ場所）。

## 共通化しないもの

* **自前の移動（重力の向きに合わせた WASD）・落下ダメージのリセット**：地面から浮いている（反重力の体の重力）ことを前提にした処理なので、
  反重力の側に残す。反重力は、自前の移動の加速度を `addAcceleration` で渡すだけにする（入力の許可を切るのも反重力の側）。
* **伸びるロープ（リードのフックショット）**：伸び縮みの手応えが遊びの触感を決める独自の計算なので、そのフックの側に残し、
  追加の力で渡す。

## 解く式（軸ごと）

1. 解決した重力 g・抗力 d・加速度の合計 a・追加速度の合計 Δv から、次の速度の候補 v' = d·(v + g + a) + Δv（v は予測込み）。
2. 目標がある軸は、追加の力を除いて計算し直し、目標のコールバックが返す速度で上書きする（点保持は今の `calculateHoldImpulse` と同じ：
   v_des = clamp(0.2·誤差, ±0.5) に 0.5 の割合で近づける）。任意の向きの軸は、その向きの成分だけを置き換える。
3. 移動制限範囲で、外へ出る向きの成分だけを直す（「直し方」。通常の目標で決めた軸も直す＝制約が優先。`forced` の目標の軸は直さない）。
4. インパルス I = 無重力部分（−offset / 効き。エンジンの媒質ごとの重力を全量打ち消す。損失の補正は「共通の仕組み」2）+
   制御部分（(v' − drag_engine·v) / 効き）。ここでの drag_engine・offset は、エンジンの実際の物理（計測値）。1 の d・g は、機能が指定した「こうしたい物理」。

要求が何もなければ v' はバニラと同じになり、インパルスは 0 になる（「共通の仕組み」3）。

## 移し方

1. `MotionSystem` を lib（`src/lib/addon-utils/physics/motion-system.ts`）に作る。解く部分は純粋関数にする。あわせてエンジンのシミュレーターを作り、
   今の `calculateHoldImpulse`・precise のホバーと同じインパルスになることを確かめる。
   **済み（v1.0.10052）**：純粋な部分は `physics/motion/`（`solver.ts` の `solveMotion`、`core.ts` の `MotionCore`、
   `approach.ts`・`constraints.ts`・`resolve.ts`・`predict.ts`、シミュレーターは `engine-simulator.ts`）、実行の部分は
   `physics/motion-system.ts`（`motionSystem`・`motionProbe`。登録があるときだけ runInterval を回す）。
   `pnpm test`（tests/motion/solver-equivalence.test.ts）で確かめる：点保持 3600 通り・precise のホバー 3600 通り（媒質 9 種 × 接地の有無）で
   インパルスが一致（差 ≤ 2.2e-16）。シミュレーターでは、空中の点保持（古い読み取りが 4 tick に 1 回でも）・ホバーが誤差 1e-12 以下で止まる。
   水中の点保持は 0.032 下がる（シミュレーターは水中にも続けて加えたときの損失 0.0032 を入れているが、補正は空中の縦だけのため。
   水中で損失があるかは未計測）。
2. 反重力を移す（重力・抗力 + `halfSpace` の制約 + 移動の加速度）。`aghover` に `system` を足して、今の precise と比べられるようにする。
3. マグネットの吸着（`holdPoint`）・骨・剛体ワイヤー（`sphereInside`・`sphereSurface` の制約。「剛体ワイヤーの移し方」）を移す。
4. サイクロン・慣性飛行・その他の `applyImpulse` を、`addVelocity`・`addAcceleration`・`addImpulseRaw` に置き換える。
   （フックごとの順番・前提の検証・橋渡しの段階は [motion-migration-plan.md](motion-migration-plan.md)）
5. 全部移したら、直接の `applyImpulse` を禁止する（lint か grep のチェック）。

   **橋渡しは済み（v1.0.487）**：直接の `applyImpulse` は全部 `motionSystem.addImpulse`・`teleported` を通る（計算は今のまま）。
   チェックは `node src/dev/check-direct-impulse.mjs`。2〜4 のネイティブに移す段階と順番は [motion-migration-plan.md](motion-migration-plan.md)。

## 決めたこと

* 各機能は要求を出す関数を登録し、システムが毎 tick 決まった順番で呼ぶ。要求はすべて毎 tick 出し直す（重力・抗力も）。
  読み取りは tick の最初に 1 回だけ（snapshot）。要求の結果は次の tick の `snap.last` で返す。owner は定数の一覧。
* 重力・抗力の段階は `ambient` < `active` の 2 つ。同じ段階の重力は、一番新しく出し始めたものが効く。同じ段階の抗力は、抵抗が少ないほう。
* `forced` は目標の性質にする（重力・抗力からは外す）。`forced` の目標は通常の目標と制約より優先し、制約には上書きされたことを返す。
* 目標（速度・位置）はプレイヤーごとに 1 つ。`forced` が優先、同じなら後から来たものが効く。
* 目標がある軸では、追加の力を全部無効にする（軸を指定して持ち、無効化もその軸だけ）。目標のない軸の追加の力は、`forced` の目標があっても普通に足す。
* 移動制限範囲（制約）を足す。通常の目標とぶつかったら制約が優先（`forced` の目標には負ける）。強さは数値（strength・velocityGain・maxCorrection・brakeAccel）で指定する。
  動く形は相対速度で判定する。ジップラインは中心が動く球の内側。線分は用意するが今は使わない。反重力のホバーは制約（`halfSpace`）で表す。
* 接地中の抗力はシチュエーション `ground` で決め、要求ごとの `whenOnGround`（`apply`・`skip`）で接地中に効かせないものを選ぶ。
* 重力・抗力の `method` の既定は `"relative"`（空気中での値を媒質に換算する）。フックショットは空気中での値だけを書き、水中・溶岩中は自動で決まる。
  状態を見て振る舞いを変えるのはよいが、抵抗と重力の数値をフックショットが媒質から計算しない（2026-12-12）。
* 損失の補正は、前の tick にその軸へインパルスを加えていたときだけ入れる。介入がなければインパルスを加えない。
* エンジンのシミュレーターを lib に置き、移すときの比べる道具にする。
* 対象は今のところプレイヤーだけ。
* 剛体ワイヤーのジッター防止策は、直す計算（Baumgarte・`velocityGain`・自由落下・円弧の回収）を共通の制約に入れ、
  判断（内側スイング継続ゾーン・いつ回収するか・重力の倍率）と手応え（ステアリング・振り子の加速・速さで変わる抵抗・ロープの長さの管理）はワイヤーに残す。
* 自前の移動と落下ダメージのリセット、伸びるロープ（リード）は共通化しない。
* 到達の仕方は各フックが渡すコールバック（次の速度を返す）。共通のパターン・修飾は、コールバックを作る・包む関数としてライブラリに置く。
