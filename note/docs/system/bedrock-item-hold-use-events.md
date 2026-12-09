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
- 持ち替え・次元移動・死亡時

---

## 3. 関連実装・デバッグコマンド

- 状態管理・タイムアウト制御: [raycast-grace.ts](file:///c:/ai/projects/under-development/minecraft-addons/various-hookshot-addon/src/modules/hookshot/system/raycast-grace.ts)
- イベント購読・フックシステム連携: [hookshot-system.ts](file:///c:/ai/projects/under-development/minecraft-addons/various-hookshot-addon/src/modules/hookshot/hookshot-system.ts)
- 発射・長押し中着弾判定: [shot.ts](file:///c:/ai/projects/under-development/minecraft-addons/various-hookshot-addon/src/modules/hookshot/system/shot.ts)
- イベント計測ログ: [use-debug.ts](file:///c:/ai/projects/under-development/minecraft-addons/various-hookshot-addon/src/modules/hookshot/system/use-debug.ts) / [usedebug-command.ts](file:///c:/ai/projects/under-development/minecraft-addons/various-hookshot-addon/src/modules/physics-debug/usedebug-command.ts)
  - ゲーム内で `/various_hookshot_addon:usedebug` を実行すると、各イベントの発火 Tick・`useDuration`・ブロック状態の遷移をチャットで確認できる。
