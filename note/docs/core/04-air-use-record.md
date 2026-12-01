# 04. 空中使用記録

> **状態**: 実装済み（ゲーム内確認待ち）
> **依存**: 02（接地の判定 `isGroundedForHookshot` を使う）
> **挙動の変化**: ほぼなし（bamboo に小さな差。§未決事項）
> **規模**: 中

## 目的

「最後に着地してから、どのフックショットをどの順番で刺したか」を、すべてのフックショットで共有する **空中使用記録（air-use record）** としてコアが持つ。bamboo・elastic が独自に持っている空中連続使用カウントを置き換え、新しいフックショットでも空中での連続使用を扱えるようにする。

## 現状

| | bamboo（`BAMBOO_AIR_CHAIN_KEY`） | elastic（`ELASTIC_AIR_CHAIN_KEY`） |
| --- | --- | --- |
| 記録するもの | bamboo が**刺さった回数** | elastic の**解除時の射出が起きたか**（フラグ） |
| 使い道 | 2回目以降、刺さったときのしなりボーナスを弱める | 射出後に、チャージの速度を上げる |
| リセット | 一度空中に出た後の着地 | 一度空中に出た後の着地。または射出から10tick後に接地していたとき |
| 特別な条件 | 地上で刺した場合、空中に出るまでは着地してもリセットしない | 地上で射出して飛ばなかったときのため、10tickの猶予がある |
| 実装 | 独自の着地監視ループ、`registerDeathCleanup`、ピン張り状態はモジュール内の `Map` | 独自の着地監視ループ、`registerDeathCleanup` |

問題:

* 着地の監視が2か所に重複している。
* 別のフックショットを挟んだ連続使用を扱えない（竹 → 糸 → 竹と使うと、竹は「2回目」として数えられない）。
* bamboo のピン張り状態の `Map` は、ログアウトしても消えない。

## 設計

### 記録の形

回数ではなく**順序付きの配列**で持つ。合計・フックショットごとの数・連続使用は、すべて配列から求められる。

```ts
interface AirUseEntry {
  /** attach: フックが刺さった / event: 射出などの出来事 */
  kind: "attach" | "event";
  hookshotId: HookshotId;
  /** kind: "event" のときの出来事の名前（例: "elastic.airLaunch"） */
  tag?: string;
  /** 記録したtick */
  tick: number;
}

interface AirUseRecord {
  /** 古い順 */
  entries: AirUseEntry[];
  /** 最後に記録してから、一度空中に出たか */
  hasBeenAirborne: boolean;
}

/** 着地中（記録なし）なら null */
HookshotSystem.getAirUse(player): AirUseRecord | null;
/** 刺した記録とは別の出来事を記録する（elastic の解除時射出など） */
HookshotSystem.markAirEvent(player, hookshotId: HookshotId, tag: string): void;
```

* **tick を持たせる理由**: 「前回から何tick空いたか」で判定する仕様が書ける。最後に記録したtickも最後の要素から求められる。
* **出来事を同じ配列に入れる理由**: 刺した記録と出来事が1本の時系列になり、「射出の後にまた刺したか」のような前後関係も判定できる。
* 記録は `PlayerStateManager` に保存する（ログアウトで自動的に消える）。

### よく使う判定

各フックショットが毎回フィルターを書かなくて済むように、コアに関数を用意する。特殊な判定が必要なときは `entries` を直接読む。

```ts
/** 刺した回数。hookshotId を省略すると全フックショットの合計 */
countAirAttaches(record: AirUseRecord | null, hookshotId?: HookshotId): number;
/** 末尾から、同じフックショットが続けて刺さっている回数 */
getConsecutiveAttaches(record: AirUseRecord | null): { hookshotId: HookshotId; count: number } | null;
/** 出来事が記録されているか */
hasAirEvent(record: AirUseRecord | null, tag: string): boolean;
```

「連続」には2つの意味がある。用途ごとに選ぶ。

* **同じフックショットを続けて刺した回数**: `getConsecutiveAttaches`（別のフックショットを挟むと途切れる）
* **別のフックショットを挟んでも、同じフックショットの合計回数**: `countAirAttaches(record, hookshotId)`（今の bamboo はこちら）

### 記録するタイミング

* **アンカーが確定したとき**（着弾したとき）に、コアが自動で `kind: "attach"` を追加する。各フックショットは何もしなくてよい。
  * 標準の着弾（`applyHitAnchor`）では、`onAttach` の**後**に追加する。`onAttach` の中で読むと「今回を含まない記録」が得られる（今の bamboo と同じ）。
  * `customShot` で独自に着弾するフックショットは、アクティブ状態が初めて着弾状態になったTickに追加する（アクティブ状態に「記録した」フラグを持つ）。
* 空振り・構え中は記録しない。
* 記録がなければ（着地中なら）、追加する時点で新しく作る。`hasBeenAirborne` はそのときに空中にいるかで初期化する。`markAirEvent` も同じ。

### 上限

* 着地すれば空になるので、普通は短い。ただし anti-gravity は空中で何度も撃ち直せるので、長く飛び続けると要素が増え続ける。
* 念のため上限（`AIR_USE_MAX_ENTRIES` = 256）を設け、超えたら古い要素から捨てる。上限に達すると配列の長さは正確な合計ではなくなるが、現実的な遊び方では届かないので許容する。

### リセット（着地）

コアの毎Tick処理で、次のどちらかを満たしたら記録を消す。

* **一度空中に出た後に着地した**: `hasBeenAirborne` が true で、接地している（`isGroundedForHookshot`）。
* **空中に出ないまま一定時間が過ぎた**: アクティブなフックがなく、接地していて、最後の要素の `tick` から `AIR_USE_GROUND_GRACE_TICKS`（10tick）以上たった。

補足:

* 空中にいるTickには `hasBeenAirborne` を true にする。
* 1つめの条件で、地上で刺した場合も空中に出るまでは消えない（今の bamboo の「フック中は消さない」）。
* 2つめの条件で、地上で射出して飛ばなかった場合も記録が残り続けない（今の elastic の10tickの猶予）。
* 死亡とディメンション移動でも消す。ログアウトでは `PlayerStateManager` の自動クリーンアップで消える。

### bamboo・elastic の置き換え

最初の移行では、各フックショットは自分の分だけを読み、今の挙動を変えない。

* **bamboo**
  * `onBambooAttach` の空中使用回数を `countAirAttaches(getAirUse(player), BAMBOO_HOOKSHOT_ID)` に置き換える。
  * `isHooked` は不要になる（リセット条件の「アクティブなフックがない」で代わる）。
  * ピン張り状態（モジュール内の `Map`）は、アクティブなフックの状態に移す。
* **elastic**
  * `markElasticAirLaunch` を `markAirEvent(player, ELASTIC_HOOKSHOT_ID, "elastic.airLaunch")` に置き換える。
  * `isElasticAirChainActive` を `hasAirEvent(getAirUse(player), "elastic.airLaunch")` に置き換える。
* どちらも独自の着地監視ループ、`BAMBOO_AIR_CHAIN_KEY`・`ELASTIC_AIR_CHAIN_KEY`、`registerDeathCleanup` の登録を削除する。

## 完了目標

- [x] コアに `getAirUse`・`markAirEvent`・`countAirAttaches`・`getConsecutiveAttaches`・`hasAirEvent` があり、型が公開されている。
- [x] 標準の着弾と `customShot` の着弾の両方で、刺した記録が1回ずつ追加される。
- [x] 着地（2つの条件）・死亡・ディメンション移動で記録が消える。
- [x] bamboo・elastic の独自の着地監視ループ、専用の状態キー、`registerDeathCleanup` の登録が消えている。
- [x] bamboo のピン張り状態がアクティブなフックの状態に移り、モジュール内の `Map` が消えている。
- [x] 型チェックが通る。
- [ ] ゲーム内確認: bamboo の空中連続使用でしなりボーナスが弱まる挙動と、着地でリセットされる挙動が変わっていない。
- [ ] ゲーム内確認: elastic の射出後にチャージ速度が上がる挙動と、着地・猶予でのリセットが変わっていない。
- [ ] ゲーム内確認: 別のフックショットを挟んでも、bamboo の回数が今と同じ数え方（bamboo の分だけ）になっている。

## 未決事項

1. **bamboo・elastic を合計や連続に切り替えるか**: 最初の移行では自分の分だけを読む。合計（`countAirAttaches(record)`）や同じフックショットの連続（`getConsecutiveAttaches`）に切り替えると、たとえば他のフックショットを使った後の竹のしなりボーナスが弱くなるなど、ゲームバランスが変わる。移行後に別途決める。
2. **空中に出ないままの記録の消え方**: 今の bamboo は、地上で刺して空中に出ないまま外すと、その場ですぐ記録を消す。共通のリセット条件では、外してから10tickたつまで残る。その間に地上でもう一度刺すと「2回目」として数えられる。
   * 案A: この差を受け入れる（地上で10tick以内に刺し直す場面は少ない）。
   * 案B: 猶予tickをフックショットごと（または出来事ごと）に設定できるようにする。
   * **推奨: 案A。** 差が出る場面が限られており、設定を増やすほどの利点がない。

## 実装メモ

* コアの実装は `system/air-use.ts`。`HookshotSystem.getAirUse`・`HookshotSystem.markAirEvent` と、集計関数 `countAirAttaches`・`getConsecutiveAttaches`・`hasAirEvent`（`index.ts` から公開）がある。型 `AirUseEntry`・`AirUseRecord` は `types.ts`。
* ディメンション移動を判定するため、`AirUseRecord` に `dimensionId`（記録を始めたディメンション）を足した。
* `customShot` の着弾の記録には、アクティブ状態の `airUseRecorded` フラグを使う。
* 未決事項 2 は推奨どおり案A（共通の猶予 10tick）で実装した。
* elastic の挙動の小さな差: 今までは「射出から10tick後に接地していれば、フック中でも消す」だったが、共通のリセット条件は「アクティブなフックがない」ことを求める。地上で射出して飛ばずにフックが刺さったままのときは、外すまで（外してから10tick）チャージ速度の上昇が残る。
