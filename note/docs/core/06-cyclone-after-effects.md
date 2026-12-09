# 06. cyclone の余韻エフェクト化

> **状態**: 実装済み（ゲーム内確認待ち）
> **依存**: 05（余韻エフェクトのコア）
> **挙動の変化**: なし
> **規模**: 中

## 目的

cyclone のフックが外れた後に続く3つの効果（大砲発射・風の余韻・受け止めサイクロン）を、05 の余韻エフェクトに移す。cyclone 独自の毎Tickループと、使用ブロック・慣性飛行の抑制・死亡時の後片付けの個別登録をなくす。

## 現状

`hooks/cyclone/post-release.ts` の `initCycloneHookshotTracking` が、次をすべて自分で行っている。

* 独自の `runInterval` で、大砲発射（`processCycloneLaunch`）・受け止めサイクロン（`processCycloneFallBrake`）・風の余韻を毎Tick処理する。
* `HookshotSystem.registerUseBlocker` で、大砲のフェーズ1中はフックショットを撃てなくする。
* `InertiaFlightSystem.registerSuppressor` で、風の余韻中と大砲発射中は慣性飛行を止める。
* `HookshotSystem.registerDeathCleanup` で、死亡時に3つの状態キー（`CYCLONE_LAUNCH_KEY`・`CYCLONE_POST_RELEASE_KEY`・`CYCLONE_FALL_BRAKE_KEY`）を消す。

## 作業内容

### 大砲発射 → `cyclone.launch`

* 開始: `handleCycloneEvent` の `"cannonFire"`（今の `startCycloneLaunch`）。開始時に風の余韻（`cyclone.sling`）を終了させる（今の `startCycloneLaunch` が `CYCLONE_POST_RELEASE_KEY` を消しているのと同じ）。
* `onTick`: 今の `processCycloneLaunch` の `stepCycloneLaunch` 以降。
* `endOn`: `water`・`climbing`・`gliding`・`flying`・`dimension`・`newHook: (data) => data.phase !== 1`。
* 接地: 今は「フェーズ1の発射直後2tickだけ判定しない」。`armTicks` が「開始からのtick」で数えるなら `ground: { armTicks: 2 }` で同じになる。フェーズの経過tickで数える必要があれば、`onTick` で判定を続ける。
* `blocksUse: (_, data) => data.phase === 1`。
* `suppressesInertia: true`。

### 風の余韻 → `cyclone.sling`

* 開始: `onCycloneBeforeDetach`（手動解除・バーストチャージのとき）。
* `onTick`: 今の空気抵抗軽減の衝撃と `remainingTicks` の減算。0 で `false` を返す。
* `endOn`: `ground`・`water`・`climbing`・`gliding`・`flying`・`newHook`。
* `suppressesInertia: (_, data) => data.remainingTicks > 0`。

### 受け止めサイクロン → `cyclone.fallBrake`

* 開始: `startCycloneFallBrake`（クールダウンの開始と効果音はそのまま）。
* `onTick`: 今の `processCycloneFallBrake`。減速に成功したら、低速落下の付与と効果音の後に `false` を返す。
* `render`: 今の描画部分を分ける。
* `endOn`: `ground`・`water`・`dimension`・`timeoutTicks`（`lifetimeTicks`）。
* `onDuplicate: "replace"`（今の「1人1つ、新しく出すと置き換え」）。
* デバッグ記録（`fall-brake-debug.ts`）の呼び出しは、`onTick` と `onEnd`（終了理由ごと）に振り分ける。（2026-12 に `fall-brake-debug.ts` と `onEnd` は消した。[removed-code-notes-2026-12.md](../system/removed-code-notes-2026-12.md) の 4 章）

### 削除するもの

* `post-release.ts` の独自の `runInterval`。
* cyclone の `registerUseBlocker`・`registerSuppressor`・`registerDeathCleanup` の登録。
* 3つの状態キー（`CYCLONE_LAUNCH_KEY`・`CYCLONE_POST_RELEASE_KEY`・`CYCLONE_FALL_BRAKE_KEY`）と、それを読み書きする関数（`getLaunch`・`getPostRelease`・`getFallBrake`・`clearCycloneFallBrake` など）。

## 完了目標

- [x] `cyclone.launch`・`cyclone.sling`・`cyclone.fallBrake` が余韻エフェクトとして登録されている。
- [x] 上の「削除するもの」がすべて消えている。
- [x] 型チェックが通る。
- [ ] ゲーム内確認: 次の挙動が変わっていない。
  * 大砲発射のフェーズ1中に撃てないこと、フェーズ2以降に撃つと発射効果が終わること、着地・水中などで終わること
  * 旋回中の手動解除・バーストチャージで風の余韻が付くこと、着地や次のフックで終わること
  * 速く落ちながら刺したときに受け止めサイクロンが出て、減速の成功・着地・時間切れで消えること
  * 大砲発射中・風の余韻中に慣性飛行が始まらないこと
  * 各効果の途中で死亡したとき、リスポーン後に効果が残っていないこと
- [x] 05 の未決事項 2（余韻エフェクト同士の処理順）を、受け止めサイクロンと他の効果が重なる場面で確認し、結論を 05 に書き戻す。

## 未決事項

1. **`registerDeathCleanup` を残すか**: このフェーズと 04 を終えると、`registerDeathCleanup` を使うのは慣性飛行の停止だけになる。慣性飛行システム側で `entityDie` を購読させて `registerDeathCleanup` を削除してもよい。

## 実装メモ

* 3つの余韻エフェクトの登録は `initCycloneHookshotTracking`（`post-release.ts`）で行う。受け止めサイクロンの登録は `fall-brake.ts` の `registerCycloneFallBrakeEffect`。
* 大砲発射の接地は `ground: { armTicks: 2 }` で書けた（05 で `armTicks` を「更新回数」で数えるようにしたため、旧実装の「フェーズ1の発射直後2回の更新では判定しない」と同じになる。フェーズ1は2tickより長いので、フェーズの経過tickで数える必要はない）。
* 受け止めサイクロンの状態から `dimensionId` と `ticks` を削除した（ディメンション移動と時間切れはコアが判定する）。
* `HookshotSystem.registerUseBlocker` は利用者がいなくなったので削除した。
* 未決事項 1: `registerDeathCleanup` は、慣性飛行の停止をコアが登録する拡張口として残した。
* 05 の未決事項 2（処理順）: 同時に存在しうるのは、大砲発射のフェーズ2以降に受け止めサイクロンが出る場合。旧実装の処理順は「大砲発射 → 受け止めサイクロン → 風の余韻」で、新しい実装の「開始した順」でもこの場面では大砲発射が先になるので、処理順は変わらない（コード上の確認。ゲーム内確認は未実施）。
