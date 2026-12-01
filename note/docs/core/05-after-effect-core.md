# 05. 余韻エフェクトのコア

> **状態**: 実装済み（ゲーム内確認待ち）
> **依存**: 03（推奨。分割後の `hookshot-system.ts` に追加する方が見通しがよい）
> **挙動の変化**: なし（このフェーズでは利用者がいない）
> **規模**: 中

## 目的

「**外れる（detach）**」と「**完全に終わる（end）**」を分け、フックが外れた後も続く効果を **余韻エフェクト（after-effect）** としてコアがプレイヤーごとに管理する仕組みを作る。このフェーズでは仕組みだけを作り、既存の処理は 06（cyclone）・07（格納アニメーション）で移す。

## 現状と問題

フックが外れた後も続く処理は、持ち方がバラバラになっている。

| 処理 | 今の持ち方 | 終了条件 | その他の個別処理 |
| --- | --- | --- | --- |
| 格納アニメーション | アクティブ状態に `isRetracting` フラグで同居（コア） | 長さが 0 になる | 格納中は撃てない |
| cyclone 大砲発射 | 独自キー＋独自ループ | 着地・水中・登攀・滑空・飛行・ディメンション移動・（フェーズ2以降は）アクティブなフックの存在・ステップ完了 | フェーズ1は撃てない。慣性飛行を止める |
| cyclone 風の余韻 | 独自キー＋独自ループ | アクティブなフックの存在・着地・水中・登攀・滑空・飛行・残りtick 0 | 慣性飛行を止める |
| cyclone 受け止めサイクロン | 独自キー＋独自ループ | 着地・水中・ディメンション移動・時間切れ・減速成功 | 1人1つ（新しく出すと置き換え） |

* **終了条件の判定が重複している。** 各モジュールが「着地したら終わる」などを自分で書いていて、条件が少しずつ違い、書き忘れも起きやすい（死亡時の後片付けは後から追加が必要だった）。
* **毎Tickループが分散している。** フックと余韻の更新順が決まっておらず、同じTickに複数の衝撃が加わるときの結果が登録順に依存する。
* **横断的な処理を個別に登録している。** 使用ブロック・慣性飛行の抑制・死亡時の後片付けを、モジュールごとに別々の API で登録している。
* **新しい仕様が書きにくい。** 外れた後も効果を残すには、毎回独自のキーとループが必要になる。

## 用語

| 用語 | 意味 |
| --- | --- |
| **アクティブなフック** | 今刺さっている（または構え中の）フック。プレイヤーにつき最大1つ |
| **外れる（detach）** | アクティブなフックが支点から離れること。今の `unhook` と `onDetach` |
| **余韻エフェクト（after-effect）** | 外れた後も続く効果。プレイヤーごとに複数持てる。**新しく撃ったアクティブなフックと同時に存在できる** |
| **完全に終わる（end）** | あるフックショットに由来するアクティブなフックと余韻エフェクトがすべてなくなった状態 |

## 要件

1. 余韻エフェクトは、アクティブなフックとは別にプレイヤーごとにリストで持つ。新しいフックを撃っても消えない（終了条件で消すことはできる）。
2. 共通の終了条件をコアが判定する。最低限: 着地、水中、登攀、滑空、飛行、ディメンション移動、新しいフックの使用、死亡、時間切れ。
3. 余韻エフェクトごとに、フックを撃てなくする（使用ブロック）・慣性飛行を止める、を宣言できる。
4. 死亡時はコアがすべての余韻エフェクトを終了させ、後片付けを呼ぶ。
5. 同じ種類の余韻エフェクトを重ねて出したときの扱い（置き換え・維持）を宣言できる。
6. 毎Tickの処理順をコアが決める。

## 設計

### 余韻エフェクトの定義

余韻エフェクトの「種類」をコアに登録する。種類は id で区別する。

```ts
interface AfterEffectType<TData> {
  /** 種類のID（例: "cyclone.launch"）。フックショットIDを接頭辞にする */
  id: string;
  /** 由来するフックショットID（完全終了の判定・デバッグ表示に使う） */
  hookshotId: HookshotId;

  /** 毎Tickの更新。false を返すと終了（reason: "completed"） */
  onTick?: (player: Player, data: TData, ctx: AfterEffectContext) => boolean | void;
  /** 毎Tickの描画（onTick の後） */
  render?: (player: Player, data: TData) => void;
  /** 終了時の後片付け。どの理由で終わっても必ず呼ばれる（ログアウトを除く） */
  onEnd?: (player: Player, data: TData, reason: AfterEffectEndReason) => void;

  /** コアが判定する共通の終了条件 */
  endOn?: AfterEffectEndConditions<TData>;
  /** 同じ種類をもう一度開始したときの扱い（デフォルト: "replace"） */
  onDuplicate?: "replace" | "keep";

  /** true の間はフックショットを撃てない */
  blocksUse?: (player: Player, data: TData) => boolean;
  /** true の間は慣性飛行を止める */
  suppressesInertia?: boolean | ((player: Player, data: TData) => boolean);
}
```

開始・取得・終了はコアの API で行う。

```ts
HookshotSystem.registerAfterEffect(type);
HookshotSystem.startAfterEffect(player, typeId, data);
HookshotSystem.getAfterEffect<TData>(player, typeId): TData | null;
HookshotSystem.endAfterEffect(player, typeId, reason?);
```

* `data` はコアが `PlayerStateManager` に保存する（ログアウトで自動的に消える）。
* `onTick` の中で `data` を書き換えたら、コアが保存し直す（`set` の呼び忘れをなくす）。

### 共通の終了条件

```ts
interface AfterEffectEndConditions<TData> {
  /** 接地で終了。armTicks の間は判定しない（地面近くで発射しても即終了しないように） */
  ground?: boolean | { armTicks?: number };
  water?: boolean;
  climbing?: boolean;
  gliding?: boolean;
  flying?: boolean;
  /** 開始時と違うディメンションに移動したら終了 */
  dimension?: boolean;
  /**
   * アクティブなフックが存在したら終了（data を見て条件付きにできる）。
   * 今の cyclone と同じく、構え中・格納中を含むアクティブ状態の有無で判定する
   */
  newHook?: boolean | ((data: TData) => boolean);
  /** 開始から指定tickで終了 */
  timeoutTicks?: number;
}

type AfterEffectEndReason =
  | "completed"   // onTick が false を返した
  | "ground" | "water" | "climbing" | "gliding" | "flying"
  | "dimension"
  | "newHook"
  | "timeout"
  | "replaced"    // 同じ種類を開始して置き換えられた
  | "manual"      // endAfterEffect で明示的に終了した
  | "death";
```

* **死亡は宣言不要。** コアが常にすべての余韻エフェクトを `reason: "death"` で終了させる。
* 宣言で書けない特殊な条件は、各エフェクトの `onTick` で `false` を返して終わらせる（§未決事項 1）。

### 毎Tickの処理順

コアの1つの `runInterval` で、プレイヤーごとに次の順で処理する。

1. **アクティブなフックの更新**（今の処理。入力・`onTick`・衝撃・描画）
2. **余韻エフェクトの終了条件の判定**（共通条件 → 該当すれば `onEnd`）
3. **余韻エフェクトの `onTick` と `render`**（開始した順）

* アクティブなフックを先にするのは、「新しいフックを撃ったら終わる」（`newHook`）を同じTickで判定するため。
* 開始したTickには更新せず、次のTickから更新する。移行前の cyclone の独自ループはコアのループより先に登録されていて、コアのループ（`unhook`）で開始した効果は次のTickから更新されていたため、それに合わせる（実装時に訂正）。

### 横断的な処理の集約

| 処理 | 今 | 移行後 |
| --- | --- | --- |
| 使用ブロック | `registerUseBlocker` を各モジュールが登録 | コアが `blocksUse` を持つ余韻エフェクトを見て判定。06 の後に `registerUseBlocker` の利用者がいなくなれば削除する |
| 慣性飛行の抑制 | `InertiaFlightSystem.registerSuppressor` を各モジュールが登録 | コアが1つだけ登録し、`suppressesInertia` を持つ余韻エフェクトがあれば抑制 |
| 死亡時の後片付け | `registerDeathCleanup` を各モジュールが登録 | 余韻エフェクトはコアが自動で終了 |
| ログアウト | `PlayerStateManager` の自動クリーンアップ | `data` が `PlayerStateManager` にあるので一緒に消える |

### 「完全に終わる」の通知（任意）

```ts
/** アクティブなフックと、このフックショット由来の余韻エフェクトがすべてなくなったとき */
onFinish?: (player: Player, reason: AfterEffectEndReason | UnhookReason) => void;
```

* HUD の表示を消すタイミングや、デバッグ記録の確定に使う。最初の実装では入れなくてよい（§未決事項 3）。

## 完了目標

- [x] `registerAfterEffect`・`startAfterEffect`・`getAfterEffect`・`endAfterEffect` と、`AfterEffectType`・`AfterEffectEndConditions`・`AfterEffectEndReason` の型がある。
- [x] 共通の終了条件（着地・水中・登攀・滑空・飛行・ディメンション移動・新しいフック・時間切れ）をコアが判定し、`onEnd` に理由を渡す。
- [x] 死亡時にすべての余韻エフェクトが `reason: "death"` で終了する。
- [x] `onDuplicate` の「置き換え」「維持」が動く。
- [x] `blocksUse` と `suppressesInertia` がコアの使用処理と慣性飛行の抑制に反映される（コアが慣性飛行の抑制を1つだけ登録している）。
- [x] 毎Tickの処理順が上のとおりになっている。
- [x] 型チェックが通る。
- [ ] 動作確認: デバッグ用の仮の余韻エフェクト（一定tick表示するだけ、など）で、開始・終了条件・死亡・置き換えが動くことを確認し、確認後に削除する。
- [ ] ゲーム内確認: 既存のフックショットの挙動が変わっていない（このフェーズでは利用者がいないため）。

## 未決事項

1. **終了条件の柔軟さ**: cyclone 大砲の「フェーズ1の最初の2tickは接地判定しない」など、宣言だけでは書けない条件がある。
   * 案A: 終了条件を関数でも書けるようにする（`ground: (player, data) => boolean`）。
   * 案B: 宣言で書けないものは `onTick` で `false` を返して終わらせる。
   * **推奨: 案B。** 宣言は共通のものだけにして、宣言の仕組みが複雑になりすぎないようにする。
2. **余韻エフェクト同士の処理順**（06 で確認: 「開始した順」のままでよい。06 の実装メモを参照）: 「開始した順」でよいか。衝撃が重なる組み合わせ（大砲発射と風の余韻は同時に存在しない。受け止めサイクロンと他は重なりうる）を 06 の移行時に確認する。
3. **`onFinish` を最初から入れるか**: 使い道が HUD とデバッグだけなら後回しにする。

## 実装メモ

* 実装は `system/after-effect.ts`。`HookshotSystem` に `registerAfterEffect`・`startAfterEffect`・`getAfterEffect`・`endAfterEffect` を追加した。型は `types.ts`。
* `onTick` の第3引数 `AfterEffectContext` は `{ startTick, elapsedTicks }`。`elapsedTicks` はそれまでに更新した回数（最初の更新で 0）。`ground.armTicks`・`timeoutTicks` もこの更新回数で数える。
* `startAfterEffect` は開始したら `true` を返す（`onDuplicate: "keep"` で無視したときは `false`）。
* 終了条件の判定順: ディメンション → 時間切れ → 接地 → 水中 → 登攀 → 滑空 → 飛行 → 新しいフック。
* 未決事項 1 は推奨どおり案B（宣言は共通のものだけ。特殊な条件は `onTick` で `false`）。未決事項 3 の `onFinish` は入れていない。
* 動作確認用の仮の余韻エフェクトは作っていない（ゲーム内で確認できないため）。06 の cyclone の移行で実際の利用者ができるので、そこで開始・終了条件・死亡・置き換えをまとめて確認する。
