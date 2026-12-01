# フックショットの「外れる」と「終わる」の分離（余韻エフェクト）設計書

> **状態**: 設計案（未実装）
>
> **目的**: フックが支点から外れた後も続く処理（格納アニメーション、cyclone の大砲発射・風の余韻・受け止めサイクロン、空中連続使用カウントなど）を、フックごとの独自実装からコアの共通の仕組みへまとめる。
>
> **コンセプト**: 「**外れる（detach）**」と「**完全に終わる（end）**」を分ける。外れた後に続く効果を **余韻エフェクト（after-effect）** としてコアがプレイヤーごとに管理する。

---

## 1. 背景と問題

フックが外れた後も続く処理は、今は持ち方がバラバラになっている。

| 処理 | 今の持ち方 | 終了条件 | その他の個別処理 |
| --- | --- | --- | --- |
| 格納アニメーション | アクティブ状態に `isRetracting` フラグで同居（コア） | 長さが 0 になる | 格納中は撃てない。HUD・bone が `isStateRetracting` を参照 |
| cyclone 大砲発射（`CYCLONE_LAUNCH_KEY`） | 独自キー＋`post-release.ts` の独自ループ | 着地・水中・登攀・滑空・飛行・ディメンション移動・（フェーズ2以降は）アクティブなフックの存在・ステップ完了 | フェーズ1は `registerUseBlocker` で撃てない。`registerSuppressor` で慣性飛行を止める |
| cyclone 風の余韻（`CYCLONE_POST_RELEASE_KEY`） | 独自キー＋同じ独自ループ | アクティブなフックの存在・着地・水中・登攀・滑空・飛行・残りtick 0 | 慣性飛行を止める |
| cyclone 受け止めサイクロン（`CYCLONE_FALL_BRAKE_KEY`） | 独自キー＋同じ独自ループ | 着地・水中・ディメンション移動・時間切れ・減速成功 | 1人1つ（新しく出すと置き換え）。描画あり |
| bamboo 空中連続使用（`BAMBOO_AIR_CHAIN_KEY`） | 独自キー＋独自の着地監視ループ | 空中を経た後の着地 | 次の着弾時にカウントを読む。ピン張り状態はモジュール内の `Map` |
| elastic 空中連続使用（`ELASTIC_AIR_CHAIN_KEY`） | 独自キー＋独自の着地監視ループ | 空中を経た後の着地、または発射から 10tick 経過後の接地 | 巻き取り速度の計算で参照 |
| 死亡時の後片付け | `registerDeathCleanup` で各モジュールが個別登録 | ― | ― |

これによって次の問題が起きている。

* **終了条件の判定が重複している。** 「着地したら終わる」「ディメンション移動で終わる」を各モジュールが自分で書いている。条件が少しずつ違い、書き忘れも起きやすい（死亡時の後片付けは後から追加が必要だった）。
* **毎Tickループが分散している。** フックの更新と余韻の更新の順番が決まっておらず、同じTickに複数の衝撃が加わるときの結果が登録順に依存する。
* **横断的な処理を個別に登録している。** 使用ブロック・慣性飛行の抑制・死亡時の後片付けを、モジュールごとに別々の API で登録している。
* **新しい仕様が書きにくい。** たとえば「anti-gravity の重力場をフックが外れた後もしばらく残す」には、また独自のキーとループを作る必要がある。

---

## 2. 用語

| 用語 | 意味 |
| --- | --- |
| **アクティブなフック** | 今刺さっている（または構え中の）フック。プレイヤーにつき最大1つ。今の `ACTIVE_HOOK_KEY` |
| **外れる（detach）** | アクティブなフックが支点から離れること。今の `unhook` と `onDetach` |
| **余韻エフェクト（after-effect）** | 外れた後も続く効果。プレイヤーごとに複数持てる。**新しく撃ったアクティブなフックと同時に存在できる** |
| **記録（record）** | 効果は持たず、複数回のフックにまたがって覚えておく値（空中連続使用カウントなど）。余韻エフェクトの一種として扱う（§5.6） |
| **完全に終わる（end）** | あるフックショットに由来するアクティブなフックと余韻エフェクトがすべてなくなった状態 |

---

## 3. 要件

1. 余韻エフェクトは、アクティブなフックとは別にプレイヤーごとにリストで持つ。新しいフックを撃っても消えない（終了条件で消すことはできる）。
2. 共通の終了条件をコアが判定する。最低限: 着地、水中、登攀、滑空、飛行、ディメンション移動、新しいフックの使用、死亡、時間切れ。
3. 余韻エフェクトごとに、次を宣言できる。
   * フックを撃てなくする（使用ブロック）
   * 慣性飛行を止める
4. 死亡時はコアがすべての余韻エフェクトを終了させ、後片付けを呼ぶ。各モジュールが死亡を個別に扱う必要をなくす。
5. 同じ種類の余韻エフェクトを重ねて出したときの扱い（置き換え・維持）を宣言できる。
6. 毎Tickの処理順をコアが決める。
7. 既存の挙動を変えずに、段階的に移行できる。

### 対象外

* アクティブなフックの解除そのもの（`unhook`・`UnhookReason`）の仕組みは変えない。
* 慣性飛行システム自体は変えない。止めるかどうかの判定元を余韻エフェクトに移すだけ。
* ブロック破壊判定と枠線表示の共通化（`anchorSupport`）は別の設計で扱う。

---

## 4. 設計

### 4.1 余韻エフェクトの定義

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

* `data` はモジュール内の `Map` ではなくコアが `PlayerStateManager` に保存する。ログアウト時には `PlayerStateManager` の自動クリーンアップで消える（bamboo のピン張り `Map` が残り続ける問題も、`data` に移せば解消する）。
* `onTick` の中で `data` を書き換えたら、コアが保存し直す（`set` の呼び忘れをなくす）。

### 4.2 共通の終了条件

```ts
interface AfterEffectEndConditions<TData> {
  /** 接地で終了。armTicks の間は判定しない（地面近くで発射しても即終了しないように） */
  ground?: boolean | { armTicks?: number; requireAirborneFirst?: boolean };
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
```

* **死亡は宣言不要。** コアが常にすべての余韻エフェクトを `reason: "death"` で終了させる。
* `requireAirborneFirst` は空中連続使用カウント用（「一度空中に出た後の着地」で終わる）。
* 終了理由は次のとおり。

```ts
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

### 4.3 毎Tickの処理順

コアの1つの `runInterval` で、プレイヤーごとに次の順で処理する。

1. **アクティブなフックの更新**（今の処理。入力・`onTick`・衝撃・描画）
2. **余韻エフェクトの終了条件の判定**（共通条件 → 該当すれば `onEnd`）
3. **余韻エフェクトの `onTick` と `render`**（開始した順）

* アクティブなフックを先にするのは、「新しいフックを撃ったら終わる」（`newHook`）を同じTickで判定するため。
* 同じTickに `unhook` から開始された余韻エフェクトは、そのTickから更新する（今の cyclone の大砲発射と同じタイミング）。

### 4.4 横断的な処理の集約

| 処理 | 今 | 移行後 |
| --- | --- | --- |
| 使用ブロック | `registerUseBlocker` を各モジュールが登録 | コアが `blocksUse` を持つ余韻エフェクトを見て判定。`registerUseBlocker` はアクティブなフック由来のもの（bone の設置中）だけに残す |
| 慣性飛行の抑制 | `InertiaFlightSystem.registerSuppressor` を各モジュールが登録 | コアが1つだけ登録し、`suppressesInertia` を持つ余韻エフェクトがあれば抑制 |
| 死亡時の後片付け | `registerDeathCleanup` を各モジュールが登録 | 余韻エフェクトはコアが自動で終了。`registerDeathCleanup` は余韻エフェクト以外の状態（慣性飛行など）にだけ残す |
| ログアウト | `PlayerStateManager` の自動クリーンアップ（`Map` は残る） | `data` が `PlayerStateManager` にあるので一緒に消える |

### 4.5 「完全に終わる」の通知

定義に、そのフックショットに由来するものがすべてなくなったときのフックを追加する。

```ts
/** アクティブなフックと、このフックショット由来の余韻エフェクトがすべてなくなったとき */
onFinish?: (player: Player, reason: AfterEffectEndReason | UnhookReason) => void;
```

* HUD の表示を消すタイミングや、デバッグ記録の確定に使う。
* 必須ではない。最初の実装では入れず、使い道が出てから追加してもよい。

---

## 5. 既存処理の対応付け

### 5.1 cyclone 大砲発射 → `cyclone.launch`

* `onTick`: 今の `processCycloneLaunch` の `stepCycloneLaunch` 以降。
* `endOn`: `ground: { armTicks: 2 }`（フェーズ1のみ。下記）、`water`、`climbing`、`gliding`、`flying`、`dimension`、`newHook: (data) => data.phase !== 1`。
* `blocksUse: (_, data) => data.phase === 1`。
* `suppressesInertia: true`。
* 注意: 今の接地判定は「フェーズ1の発射直後 2tick だけ判定しない」。`armTicks` を「開始からのtick」ではなく「フェーズ1の経過tick」で数える必要があるなら、`ground` を関数でも書けるようにするか、`onTick` 内で判定を続ける。

### 5.2 cyclone 風の余韻 → `cyclone.sling`

* `onTick`: 今の空気抵抗軽減の衝撃と `remainingTicks` の減算。0 で `false` を返す。
* `endOn`: `ground`、`water`、`climbing`、`gliding`、`flying`、`newHook`。
* `suppressesInertia: (_, data) => data.remainingTicks > 0`。
* 開始: `onCycloneBeforeDetach`（手動解除・バーストチャージのとき）。

### 5.3 cyclone 受け止めサイクロン → `cyclone.fallBrake`

* `onTick`: 今の `processCycloneFallBrake`。`render` に描画を分ける。
* `endOn`: `ground`、`water`、`dimension`、`timeoutTicks`（`lifetimeTicks`）。減速に成功したら `onTick` で `false`（低速落下の付与と効果音はその中で行う）。
* `onDuplicate: "replace"`（今の「1人1つ、新しく出すと置き換え」）。

### 5.4 格納アニメーション → `core.retract`

* アクティブ状態から `isRetracting` と格納用のフィールドを外し、余韻エフェクトにする。
* `onTick`: 今の `updateRetractingState`。長さが閾値以下で `false`。
* `endOn`: `dimension`。
* `blocksUse: () => true`（今の「格納中は撃てない」を再現）。
* 影響: `isStateRetracting` を参照している HUD（`hookshot-hud-system.ts`）と bone（`registerUseBlocker`）、`toggleHook` の格納中チェックを書き換える。**影響範囲が広いので最後に移す。**

### 5.5 anti-gravity 重力場の残り → `antiGravity.residualField`（新しい仕様）

* フックが外れた後も、有効だった重力場を一定時間だけ弱めながら残す。
* `onTick`: 重力場の衝撃（強さを時間で減衰）と描画。
* `endOn`: `dimension`、`newHook`、`timeoutTicks`。アンカーブロックが消えたら `onTick` で `false`。
* **仕様（残す時間・減衰のしかた・どの解除理由で残すか）は anti-gravity の仕様書で決める。** この設計では「書けるようになる」ことだけを保証する。

### 5.6 空中連続使用カウント → `bamboo.airChain` / `elastic.airChain`（記録）

* 効果は持たず、`data` に回数やフラグを持つだけの余韻エフェクトとして扱う。
* `endOn`: `ground: { requireAirborneFirst: true }`。elastic は「発射から 10tick 経過後の接地」も条件なので、`onTick` で判定するか、`ground` に条件を足す。
* 参照は `HookshotSystem.getAfterEffect(player, "bamboo.airChain")`。
* bamboo は「フック中は着地しても消さない」（`isHooked && !hasBeenAirborne`）条件がある。`ground` を関数で書けるようにするか、`onTick` で判定する。
* bamboo のピン張り状態（モジュール内 `Map`）は、アクティブなフックの状態に移す。

### 5.7 慣性飛行

* 慣性飛行自体は `InertiaFlightSystem` のまま。
* 抑制の判定元を、cyclone 個別の登録からコアの `suppressesInertia` に移す。
* 死亡時の停止は `registerDeathCleanup` に残す。

---

## 6. 移行計画

既存の挙動を変えずに、1段階ずつ移す。各段階でゲーム内確認をしてから次へ進む。

1. **コアの仕組みを追加する**
   * `registerAfterEffect` / `startAfterEffect` / `getAfterEffect` / `endAfterEffect`。
   * 共通の終了条件、処理順、死亡・ディメンション移動での終了、使用ブロック・慣性飛行抑制の集約。
   * この段階では利用者なし。型チェックのみ。
2. **cyclone を移す**（効果が一番大きく、構造がはっきりしている）
   * `cyclone.launch` / `cyclone.sling` / `cyclone.fallBrake`。
   * `post-release.ts` の独自ループ、`registerUseBlocker`・`registerSuppressor`・`registerDeathCleanup` の個別登録を削除。
3. **空中連続使用カウントを移す**（bamboo・elastic）
   * 独自の着地監視ループを削除。bamboo のピン張り `Map` をアクティブ状態へ。
4. **格納アニメーションを移す**
   * `isRetracting` をアクティブ状態から外す。HUD・bone・`toggleHook` を書き換える。
5. **anti-gravity の重力場の残りを追加する**（新しい仕様。仕様書が決まってから）

---

## 7. 未決事項

1. **終了条件の柔軟さ**: cyclone 大砲の「フェーズ1の最初の 2tick は接地判定しない」、bamboo の「フック中は消さない」、elastic の「10tick 経過後」など、宣言だけでは書けない条件がある。
   * 案A: 終了条件を関数でも書けるようにする（`ground: (player, data) => boolean`）。
   * 案B: 宣言で書けないものは `onTick` で `false` を返して終わらせる。
   * **推奨: 案B。** 宣言は共通のものだけにして、特殊な条件は各エフェクトの `onTick` に残す。宣言の仕組みが複雑になりすぎない。
2. **記録を余韻エフェクトに含めるか**: 空中連続使用カウントは効果を持たない。
   * **推奨: 含める。** 終了条件（着地・死亡）とログアウト時の掃除を共通化できる利点が大きい。`onTick` を持たない種類として扱う。
3. **処理順の細部**: 余韻エフェクト同士の順番は「開始した順」でよいか。衝撃が重なる組み合わせ（大砲発射と風の余韻は同時に存在しない。受け止めサイクロンと他は重なりうる）を確認する。
4. **`onFinish` を最初から入れるか**: 使い道が HUD とデバッグだけなら後回しにする。
5. **`registerDeathCleanup` を残すか**: 余韻エフェクト以外で死亡時に消すものが慣性飛行だけになるなら、慣性飛行システム側で `entityDie` を購読させて `registerDeathCleanup` を削除してもよい。
