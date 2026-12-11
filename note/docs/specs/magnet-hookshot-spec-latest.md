# マグネットフックショット（magnet）最新仕様書

> 実装コード（`src/modules/hookshot/hooks/magnet/`）に基づく最新の仕様書です。
> 調整可能なパラメータ（射程・減衰距離・速度・クールダウン・SE など）の具体値は記載せず、`config.ts` を参照する形で記述しています。
> 装置を山なりに発射する前（即着弾していたとき）の仕様は [magnet-hookshot-pre-ballistic-spec.md](../design/magnet/magnet-hookshot-pre-ballistic-spec.md) に残しています。

## 1. 基本仕様・定義

* **位置づけ**: ブロック中心に磁化ノードを置き、**吸引・ブロック吸着固定・反発**を切り替えて立体的に移動する中〜長距離フックショット。
* **識別子**: Hookshot ID `"magnet"`（`MAGNET_HOOKSHOT_ID`）、アイテム ID `"various_hookshot_addon:magnet_hookshot"`（`MAGNET_ITEM_ID`）。
* **発射・設置タイプ**: 発射 `"ballistic"`（山なり）、設置 `"block"`（ブロック）。タイプごとの共通の振る舞いは `src/modules/hookshot/README.md` の「発射・設置・解除」を参照。
* **射程**: 山なり発射（`config.ts` の `ballistic`）の飛翔時間（`maxFlightTicks`）だけで決まる。`maxDistance` は持たない（山なりタイプには書けない）。HUD に狙い先までの距離は出さない。設置はできても、一定距離以遠は磁力が減衰し、限界距離以上で効果ゼロになる。
* **アンカー・破壊検知**: 設置タイプ `"block"` なので着弾したブロックの中心に設置し、`stepMagnetState` 内で `isBlockGone` により毎 tick 破壊を監視する（コアのアンカー消失判定は使わない）。
* **クールダウン**: `"magnet_hookshot"` カテゴリ。ノードが飛んでいる間だけ付く（山なり発射の飛翔時間）。解除・回収そのものにはクールタイムはない（空振りで回収したときは、ノードが手元へ戻るまでの短いクールタイム `ballistic.maxReturnTicks` まで）。
* **耐久消費**: 他のフックショットと同じく**解除時に** `1` 消費する（`consumeDurabilityOnDetach: true`。入力を離した・次のノードの着弾や飛翔中の入力解除で回収した・空振りで回収したなど）。外れたノードは消費しない。
* **壊れるときは次を撃てない**: 接続中に、今のノードを解除したらアイテムが壊れる（耐久値が残り1回）ときは、次のノードを撃たない（`breakBlockedSoundId` を鳴らす）。撃つと前のノードの回収でアイテムが壊れ、次のノードが持ち主のないまま着弾するため。空振りでの回収だけはできる。
* **モーションシステム**: `registerMagnetMotion()` で `motionSystem` に登録（`order: 20`）。
* **フックブレース**: 持ち替え中も Jump・Sneak（吸引・反発）を操作でき、Shift では解除しない（`brace.release: "none"`）。

## 2. 操作・入力

* **使用（右クリック）**:
  * 未接続時（`onMagnetShot`）: 磁化ノードを山なりに発射する（`system/ballistic-shot.ts`。即着弾しない）。着弾したブロックの中心へ設置する。飛んでいる間はクールタイムで撃てない。
  * 接続中（`onMagnetToggleWhileActive`）: 着弾できる軌道なら新しいノードを発射する。前のノードは、飛翔中に `Jump` も `Sneak` も離したらその時点で回収し、押し続けていたら着弾と同時に必ず入れ替える。着弾できない軌道なら、撃たずに今のノードを回収（手動解除 `"manual"`）する。
* **モード入力（`resolveDesiredMagnetMode`）**:
  * `Jump` のみ: **吸引（`attract`）**
  * `Sneak` のみ: **反発（`repel`）**
  * 両方同時押し: **吸引（`attract`）**（`Jump` を優先）
  * 無入力: **待機（`none`）**
* **入力を離したら即時解除**: `attract` か `repel` の効果を実際に受けたら（効果の割合が `activationEffectRatio` を超えたら）その効果を起動したとみなし（`activatedMode`）、以後その入力を離す（`none` になる、またはもう片方の入力に変わる）と即時解除する。戻る見た目・回収のクールタイムはない。
  * 効果範囲の外でジャンプ・Shift を押しても起動しない（移動中のジャンプでノードが外れないように）。
  * 起動していないノード（着弾しただけ）は、入力の有無では解除しない。
* **効果範囲外の入力**: 効果の割合が `activationEffectRatio` 以下の所で `Jump`・`Sneak` を押すと、押した瞬間に `outOfRangeSound` を鳴らす。範囲外の間は、入力していてもノードの枠線・方向線の色は無入力（待機）のまま変えない（`isOutOfRange`）。
* **Shift の先行入力**: ノードの飛翔中、フックショットが1つも接続されていない間に `Sneak` を押したら記録し、着弾後 `preInputRepelTicks` の間は `Sneak` を離していても反発を入れたことにする（初回インパルスを与える）。その後に離していれば、起動後に離したのと同じく即時解除する。発射のたびに記録を消す。

## 3. 物理・移動仕様（`math.ts`, `runtime-tick.ts`, `hold-stick.ts`）

### 3.1 距離減衰（`calculateMagnetEffectRatio`）
* `physics.fullEffectDistance` 以内は効果 100%、`zeroEffectDistance` までは smoothstep で滑らかに減衰し、`zeroEffectDistance` 以上は効果 0%（待機ゾーン）となる。

### 3.2 吸引（`attract`）
* 初速 `attractInitialSpeed` から毎 tick `attractAccel` で加速し、`attractMaxSpeed` まで達する。接近時は `MAGNET_ARRIVAL_MIN_SPEED` / `MAGNET_ARRIVAL_STOP_OFFSET` でオーバーシュートを抑える。
* 開始時から一部の重力を相殺し、`attractGravityCancelRampTicks` かけて完全相殺（× `effectRatio`）へ近づける。

### 3.3 吸着固定（`stick`）
* `attract` 中に頭・足元がアンカー付近（`MAGNET_HEAD_STICK_RADIUS`）に入るか、胸位置から接触主軸方向へのレイキャストでアンカーブロックに接触すると吸着状態（`isStuck = true`）になる。
* 吸着中は **Jump のバニラ入力をロック**（共通の入力ロック、持ち主 `"magnet.stick"`＝`MAGNET_JUMP_LOCK_OWNER`）し、最初の tick で速度をゼロにしたのち `keepToward` で空間固定する。浮遊はコア共通の `levitation`（`mode: "whenLaggy"`、`shouldApply` で吸着中に限る。空中・ラグいときだけ）で付与する。
* 固定位置から `MAGNET_HOLD_RELEASE_RADIUS` 以上離れて非接触になると吸着を解除し、吸引へ戻る。`attract`（`Jump`）を離すと、吸着ごとノードを即時解除する（§2「入力を離したら即時解除」）。

### 3.4 反発（`repel`）
* 距離に応じた逆比スケーリング（`repelRefDistance` 基準）で力を計算する。
* **反発バースト（モード突入 tick）**: クールダウン（`repelBurstCooldownTicks`）経過済みなら強い押し出し速度を加算する（起動後に入力を離すと解除されるので、実際には最初に反発を入れた tick の1回）。落下中に反発を入れ、反発後の上下速度が `repelSlowFallMinPostVelY` 以上（落下がほぼ止まった）なら落下距離をリセットする。
* **持続反発**: `repelSustainDelayTicks` 経過後、距離の逆二乗に比例した持続加速を加える。

## 4. 解除条件

* アンカーブロック破壊、ディメンション不一致、起動後に入力を離した・切り替えた、空振りトグル、次のノードの着弾・飛翔中の入力解除による回収、持ち替え、死亡により解除し、Jump の入力ロックと浮遊を確実に解除する。

## 5. 描画・サウンド・HUD

* **山なり発射の軌跡**: 飛んでいるノードは、通った順に銅色の点を残し、手前から描かれて手前から消える（予測線はない）。プレイヤーの近くの点は小さくする（`ballistic.trail.nearSize`）。外れたときは消える印と `ballistic.missSoundId` を出す。
* **ガイド点・枠線・帯電**: 手元〜アンカー間の 4 点ガイド（待機/吸引/反発で粒子切替）、ブロック枠線（待機＝光っていない銅の電球の赤茶・半透明/吸引＝酸化した銅の青緑/反発＝光っている銅の電球の黄色。ガイド点・帯電も同じ色）、および発動中の帯電パーティクルを描画する。効果範囲外では、入力していても待機の色のまま。
* **HUD（`formatMagnetHudText`）**: 距離・磁力効果率（%）と現在の状態（`吸着:保持(Jump)` / `吸引(Jump)` / `反発(Shift)` / `待機ゾーン` / `待機`）を表示する。

## 6. 実装ファイル一覧

* [type.ts](../../../src/modules/hookshot/hooks/magnet/type.ts)
* [config.ts](../../../src/modules/hookshot/hooks/magnet/config.ts)
* [math.ts](../../../src/modules/hookshot/hooks/magnet/math.ts)
* [hold-stick.ts](../../../src/modules/hookshot/hooks/magnet/hold-stick.ts)
* [stick-probe.ts](../../../src/modules/hookshot/hooks/magnet/stick-probe.ts)
* [runtime-shot.ts](../../../src/modules/hookshot/hooks/magnet/runtime-shot.ts)
* [runtime-tick.ts](../../../src/modules/hookshot/hooks/magnet/runtime-tick.ts)
* [runtime-render.ts](../../../src/modules/hookshot/hooks/magnet/runtime-render.ts)
* [index.ts](../../../src/modules/hookshot/hooks/magnet/index.ts)
