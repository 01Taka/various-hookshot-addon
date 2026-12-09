# Bedrock `minecraft:use_modifiers` 長押しイベント計測と実装知見

`elastic`・`rigid`・`bone` フックショットに「1.0 秒長押し中の視線接続（`holdRaycast`）」を実装した際、実機計測コマンド（`/various_hookshot_addon:usedebug`）で判明した Minecraft Bedrock Script API のイベント発火仕様と、その設計上の対策をまとめます。

---

## 1. 実機計測で判明したイベント発火仕様

対象アイテムの JSON に以下を設定した状態で右クリックを押し続けた場合の実測挙動です（`use_duration: 1.0` = 20 ticks）。

```json
"minecraft:use_modifiers": {
  "use_duration": 1.0,
  "movement_modifier": 1.0
}
```

### 1-1. 押し始め（同一 Tick に `itemUse` と `itemStartUse` が両方発火）
実測ログ（`t=1080949`）：
```text
[UseDbg t=1080949] evt.itemUse item=various_hookshot_addon:elastic_hookshot
[UseDbg t=1080949] evt.itemStartUse item=various_hookshot_addon:elastic_hookshot dur=20
```
- `use_modifiers` を持つアイテムでも、押し始めに `itemUse` が発火し、同じ Tick で `itemStartUse`（`useDuration=20`）も発火する。
- ブロックを向いている場合は `itemStartUseOn` も発火するため、Script 側では **`holdRaycast` 対象アイテムの `itemUse` を無視** し、`itemStartUse` / `itemStartUseOn` を同一 Tick 重複ガード（`LAST_USE_TICK_KEY`）付きで処理する必要がある。

### 1-2. 1.0 秒到達（`itemCompleteUse`）と押しっぱなし時の自動再サイクル
実測ログ：
```text
[UseDbg t=1080949] evt.itemStartUse ... dur=20
[UseDbg t=1080968] evt.itemCompleteUse ... dur=0   (19 ticks 後)
[UseDbg t=1080968] evt.itemStopUse ... dur=0
[UseDbg t=1080969] evt.itemUse ...                  (1 tick 後に次サイクル開始)
[UseDbg t=1080969] evt.itemStartUse ... dur=20

[UseDbg t=1080988] evt.itemCompleteUse ... dur=0   (19 ticks 後)
[UseDbg t=1080988] evt.itemStopUse ... dur=0
[UseDbg t=1080990] evt.itemUse ...                  (2 ticks 後に次サイクル開始)
[UseDbg t=1080990] evt.itemStartUse ... dur=20
```
- **`itemReleaseUse` は途中でボタンを離したときだけ発火**し、`use_duration` 完了時（`itemCompleteUse`）には発火しない。
- 右クリックを押しっぱなしにしていると、`itemCompleteUse` の **1〜2 Tick 後**（固定 1 Tick ではなく 2 Tick 空くことがある）に、自動的に次の使用サイクル（`itemUse` + `itemStartUse`）が開始される。
- `itemStopUse` は「途中離し（`itemReleaseUse`）」と「完了（`itemCompleteUse`）」の**両方**で発火する。

### 1-3. `system.runInterval` と `afterEvents` の同一 Tick 内実行順
実測ログ（`t=1080990`）：
```text
[UseDbg t=1080990] clearHoldBlock reason=tick_completeTimeout
[UseDbg t=1080990] evt.itemUse item=various_hookshot_addon:elastic_hookshot
[UseDbg t=1080990] evt.itemStartUse item=various_hookshot_addon:elastic_hookshot dur=20
```
- 同一 Tick 内では **`system.runInterval` が `world.afterEvents` より先に実行される**。
- そのため、`itemCompleteUse` から次サイクルの `itemStartUse` までの間隔を `>= 2` tick でタイムアウト判定すると、2 Tick 後に再開したケース（`1080988` → `1080990`）で `runInterval` が `evt.itemStartUse` の直前にブロックを解除してしまい、直後の `evt.itemStartUse` が通過して着脱ループが発生する。
- **対策**: `itemCompleteUse` 後の再開待ちタイムアウトは **5 Tick 以上（`>= 5`）** に設定し、1〜2 Tick 以上の揺らぎを吸収する。
- ただし、このタイムアウトの間に離して押し直すと、押し直しが自動再サイクルと区別できずに無視される（2-1 参照）。

---

## 2. 右クリック再入力ブロックが必要となる 3 つの契機

`use_duration` による自動再サイクルが存在するため、「一度操作が確定したら右クリックを離すまで次の入力を受け付けない（`blockRightClickUntilRelease`）」制御を以下の 3 箇所すべてで行う必要がある。

| 契機 | ブロックしない場合に起きる問題 | 実装箇所 |
| :--- | :--- | :--- |
| **1. 接続成功時**（即着弾 / 長押し中着弾） | 押しっぱなしによる次サイクルの `itemStartUse` でトグル解除され、着脱を繰り返す | [shot.ts](file:///c:/ai/projects/under-development/minecraft-addons/various-hookshot-addon/src/modules/hookshot/system/shot.ts) |
| **2. 手動解除時**（`unhook reason=manual`） | 解除操作のまま 1.0 秒押し続けると、次サイクルの `itemStartUse` で即再発射する | [hookshot-system.ts](file:///c:/ai/projects/under-development/minecraft-addons/various-hookshot-addon/src/modules/hookshot/hookshot-system.ts) |
| **3. 1.0 秒未着弾終了時**（`itemCompleteUse` ミス音） | ミス音が鳴った後も押しっぱなしにすると、次の 1.0 秒探索サイクルが無限に再開される | [hookshot-system.ts](file:///c:/ai/projects/under-development/minecraft-addons/various-hookshot-addon/src/modules/hookshot/hookshot-system.ts) / [raycast-grace.ts](file:///c:/ai/projects/under-development/minecraft-addons/various-hookshot-addon/src/modules/hookshot/system/raycast-grace.ts) |

ブロックの解除は以下のいずれかで行う：
- `itemReleaseUse` 発火時（即解除）
- `itemCompleteUse` 発火後、5 Tick 以内に次の `itemStartUse` が来なかった場合（`itemCompleteUse` とほぼ同時に離されたケース）
- `itemCompleteUse` 発火後、**3 Tick 以上空いてから** `itemStartUse` が来た場合（離してから押し直した新しい押下とみなす。2-1 参照）
- 持ち替え・次元移動・死亡時

### 2-1. 1.0 秒到達直後に離して押し直すと解除できない不具合

**症状**: 接続後もしばらく右クリックを押し続け、離してすぐ押し直すと、解除されないことがある。

**起きる条件**（`itemCompleteUse` の Tick を `tc` とする）:
1. `tc` 〜 `tc+2` の、次サイクルがまだ始まっていない隙間で右クリックを離す（1-2 の通り `itemReleaseUse` は来ないので、ブロックが残る）。サーバー側で 1.0 秒到達が先に処理されれば、その少し前に離した場合も同じになる。
2. 5 Tick のタイムアウトで解除される前（`tc+1` 〜 `tc+4`、約 50〜200ms 以内）に押し直す。
3. 押し直しの `itemStartUse` は、押しっぱなしによる自動再サイクルと **イベント上まったく同じ形**（`itemUse` + `itemStartUse`）なので、旧実装は自動再開として扱い、ブロックを継続していた。タイムアウト待ちも打ち切られ、その押下を離すまで入力が無視される。

長押しの途中で離した場合は `itemReleaseUse` が来るので起きない。離すタイミングが 1 秒の区切り（`use_duration` の倍数）の直後に重なったときだけ起きる。

**対策**（`raycast-grace.ts` の `onHoldItemStartUse`）:
- イベントの種類では区別できないため、`itemCompleteUse` から `itemStartUse` までの **間隔** で区別する。
  - `HOLD_RESTART_MAX_DELAY_TICKS = 2` 以内 → 自動再サイクル（実測 1〜2 Tick）としてブロック継続。
  - 3 Tick 以上 → 新しい押下としてブロックを解除し、そのまま `handleUse`（トグル）へ進める。トグル後は再び「離すまでブロック」に入るため、長押し中の着脱ループは起きない。
- `tc+1` 〜 `tc+2` の押し直し（離して押し直すまで 100ms 以内）は区別できず、引き続き無視される。人の操作ではまず起きない速さのため許容する。
- **注意**: 判定の余裕は 0 Tick。サーバー負荷で自動再サイクルが 3 Tick 以上遅れると、押しっぱなしでも 1 回トグル（解除）される。遅れが毎サイクル続くと、1 秒ごとの着脱になりうる。発生する場合は `HOLD_RESTART_MAX_DELAY_TICKS` を 3 に上げる（その場合、救えるのは `tc+4` の押し直しだけになる）。
- 確認には `usedebug` のログ `holdStart.newPress sinceComplete=N` を見る（新しい押下と判定されたときだけ出る）。

---

## 3. 関連実装・デバッグコマンド

- 状態管理・タイムアウト制御: [raycast-grace.ts](file:///c:/ai/projects/under-development/minecraft-addons/various-hookshot-addon/src/modules/hookshot/system/raycast-grace.ts)
- イベント購読・フックシステム連携: [hookshot-system.ts](file:///c:/ai/projects/under-development/minecraft-addons/various-hookshot-addon/src/modules/hookshot/hookshot-system.ts)
- 発射・長押し中着弾判定: [shot.ts](file:///c:/ai/projects/under-development/minecraft-addons/various-hookshot-addon/src/modules/hookshot/system/shot.ts)
- イベント計測ログ: [use-debug.ts](file:///c:/ai/projects/under-development/minecraft-addons/various-hookshot-addon/src/modules/hookshot/system/use-debug.ts) / [usedebug-command.ts](file:///c:/ai/projects/under-development/minecraft-addons/various-hookshot-addon/src/modules/physics-debug/usedebug-command.ts)
  - ゲーム内で `/various_hookshot_addon:usedebug` を実行すると、各イベントの発火 Tick・`useDuration`・ブロック状態の遷移をチャットで確認できる。
