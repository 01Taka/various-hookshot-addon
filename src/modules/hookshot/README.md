# Hookshot モジュール構成

`src/modules/hookshot/` は、汎用的なフックショットエンジン（コア）と、プラグイン形式で登録される個別フックショット実装（`hooks/`）で構成されています。

## ディレクトリ構成

```text
src/modules/hookshot/
├── constants.ts            # モジュール全体で共有する物理・判定・サウンド定数
├── types.ts                # 最小限の共通型、ケーパビリティ定義、ライフサイクルフック型
├── hookshot-system.ts      # 汎用フックショットエンジンの調整役（登録・入力・解除・毎Tickループ）
├── index.ts                # エントリーポイント（定義登録・初期化・公開エクスポート）
├── system/                 # hookshot-system.ts から呼ばれる機能ごとの処理（関数）
│   ├── active-state.ts     # アクティブなフックの状態の保存・取得・判定、効果音の安全な再生
│   ├── after-effect.ts     # 余韻エフェクト（外れた後も続く効果）の登録・開始・終了条件・毎Tick更新
│   ├── air-use.ts          # 空中使用記録（最後に着地してから刺したフックショットと出来事の順序付きの記録）
│   ├── input-lock.ts       # 入力の許可（ジャンプ・移動など）の共通ロック（持ち主ごとに数え、全員が外すと戻す。死亡・再スポーン・読み込み直しで自動で戻す）
│   ├── shot.ts             # 標準の発射・着弾（基本状態の作成・アンカー確定・onAttach）
│   ├── targeting.ts        # 視線の先の狙い先（設置タイプで決まる刺す位置）。即着弾の発射と HUD の距離表示で共通
│   ├── hook-types.ts       # 発射タイプ・設置タイプから決まる振る舞い（刺す位置・アンカー消失での解除）と、定義の整合性の確認
│   ├── anchor.ts           # アンカー座標の計算・アンカー点の支えの判定
│   ├── raycast-grace.ts    # 外れたときに右クリックの長押しの間レイキャストを続ける処理（holdRaycast）と、長押しの押し直しの区別
│   ├── ballistic-shot.ts   # 山なり発射（装置系）の飛翔・着弾・軌跡・回収
│   ├── hook-input.ts       # フックショット用の Jump / Sneak の読み取り（readHookInput。フックブレースなどのフィルタを通す）
│   ├── usage-gate.ts       # 使えるか・解除できるか・持ち替えで残すかのルール（格納中の使用禁止・フックブレースなどが登録）
│   ├── usage-cooldown-sync.ts # 使えないフックショットのアイテムにクールタイム表示を同期する
│   ├── levitation.ts       # 定義の levitation による浮遊（ラグ補償）の付与・解除
│   ├── glide-boost.ts      # 滑空中にバニラのエリトラ挙動へ戻すかの判定（registerVanillaElytraCheck）と W 加速
│   ├── glide-boost-state.ts # 滑空中の W 加速の切り替え（ヒステリシス）
│   ├── pole-snap.ts        # 棒系（rod・bamboo・bone）の高速着弾による折れ・負荷の警告・折れた後の減速
│   ├── mining-haste.ts     # 空中での採掘速度の低下を補う採掘速度上昇
│   ├── use-debug.ts        # 使用イベントのデバッグログ
│   ├── air-probing.ts      # 構え（未着弾・自動伸長）
│   ├── reel.ts             # 巻き取り（入力・連続式・ステップ式・長さの適用）
│   ├── retract.ts          # 格納アニメーション（余韻エフェクト core.retract）・長さを時間で進める共通処理
│   └── durability.ts       # 耐久値の消費・持ち替えの判定
├── math/                   # 共通の物理・ステアリング計算ユーティリティ
│   ├── physics-utils.ts    # 空気抵抗・予測物理・ベクトル分解・インパルス変換
│   ├── ballistic-math.ts   # 山なり発射の軌道（放物線と当たり判定の折れ線）
│   └── steering-math.ts    # 視線ステアリング・振り子ポンプ・減衰計算
└── hooks/                  # 個別フックショット実装（プラグイン群）
    ├── anti-gravity/       # 反重力（刺したブロックから自分の側へ押し出す重力場がラグの後に切り替わる）フックショット
    ├── rod/                # 棒（剛体ロッド）フックショット
    ├── rod-tutorial/       # チュートリアル用の棒フックショット（rod と同じ設定・挙動）
    ├── bamboo/             # 竹（しなる弾性ポール）フックショット
    ├── rigid/              # 糸（剛体ロープ・スリングショット）フックショット
    ├── spring/             # スライムボール（双方向バネ）フックショット
    ├── elastic/            # リード（伸縮ゴム・チャージ射出）フックショット
    ├── magnet/             # マグネット（吸引・反発・吸着）フックショット
    ├── redstone/           # レッドストーン（跳弾・通電TP）フックショット
    ├── bone/               # 骨（多関節・固定と回転・振り子）フックショット
    ├── cyclone/            # サイクロン（渦の旋回・大砲射出・受け止めサイクロン）フックショット
    └── zipline/            # ジップライン（支柱レール滑走）フックショット
```

---

## コアファイル

| ファイル             | 役割                                                                                                                                                                                                                          |
| -------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `constants.ts`       | 許容誤差 `EPSILON`、空気抵抗・重力補正、格納距離閾値、効果音間隔などの共通定数。                                                                                                                                              |
| `types.ts`           | `BaseHookshotState` / `BaseHookshotDefinition` などの最小共通型、`ReelCapable` / `AirProbingCapable` / `RetractCapable` / `HoldRaycastCapable` / `SteeringCapable` ケーパビリティ、および `HookshotContext`・解除理由 `UnhookReason` と各種ライフサイクルフックの型定義。 |
| `hookshot-system.ts` | フック定義の登録、使用入力とトグル、解除（死亡時の強制解除と後片付けを含む）、毎Tickの更新ループを受け持つ調整役。発射・巻き取り・構え・格納などは `system/` の関数へ委譲する。公開メソッドは `system/` への委譲として残している。 |
| `system/*.ts`        | `HookshotSystem` の private メソッドだった処理を機能ごとに分けた関数群。状態の保存は `active-state.ts`、定義側へ渡す操作は引数の `HookshotContext` で受け取る。 |
| `index.ts`           | 全フックショット（`hooks/` の12種類。rod-tutorial を含む）を `HookshotSystem` へ登録する `initHookshotSystem()` と、外部モジュール向けの再エクスポートを提供。                                                                                                     |

## 共通計算 (`math/`)

| ファイル                | 役割                                                                                                                   |
| ----------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| `math/physics-utils.ts` | 方向・距離取得、法線成分分解、1Tick自由運動予測、外向き速度クランプ、目標速度から `applyImpulse` 用ベクトルへの変換。  |
| `math/steering-math.ts` | エアロベスト判定（`canUseGazeSteering`）、視線ステアリング加速度・遠心力による巻き取り減速・アンカー上滞在減衰の計算。 |

## 発射・設置・解除

フックショットの定義は、発射と設置の方法をそれぞれ1つ選びます（`shotType`・`placementType`。どちらも必須）。コアはこの2つで振る舞いを決め、定義の他の項目の有無からは決めません。

組み合わせは型で確かめます。各フックショットの定義の型は `BaseHookshotDefinition<id, 状態, 発射タイプ, 設置タイプ>` で作り、タイプに必要な項目（下の表）が必須に、合わない項目が書けなく（`never`）なります。設定の `shotType`・`placementType` も、渡したタイプと一致しなければ型エラーです。設定（`config.ts`）は `customShot`・`onBallisticLand` などを `index.ts` で足すので、`Omit<定義の型, "customShot" | ...>` で型を付けます。型の変換（`as unknown as` など）で検査を通り抜けた定義は、`tests/hookshot/shot-placement-types.test.ts` が `system/hook-types.ts` の `validateShotAndPlacement` で見つけます（ゲームの中では呼ばない）。

**発射**（`shotType`）は、右クリックしてから設置するまでを担当します。何をどう設置するかは担当しません。

| shotType    | 撃ち方                                                                                       | 必要な項目                         | フックショット            |
| ----------- | -------------------------------------------------------------------------------------------- | ---------------------------------- | ------------------------- |
| `instant`   | 視線の先へレイキャストして即着弾。`holdRaycast` なら、外れても長押しの間は探し続ける           | なし（`customShot` は不可）        | rigid・elastic            |
| `stance`    | 着弾する前から構えて伸ばし、一部が当たったらそこへつなぐ                                     | `airProbing`                       | rod・spring・bamboo       |
| `ballistic` | 山なりに飛ばし、着弾した瞬間につなぐ。コアが撃つ（撃つ前の確認が要るなら `customShot` の中で撃つ） | `ballistic`・`onBallisticLand`     | magnet・cyclone・anti_gravity |
| `custom`    | 撃ち方が丸ごと独自。`holdRaycast` なら、外れても長押しの間 `customShot` を呼び直す           | `customShot`                       | bone・zipline・redstone   |

**設置**（`placementType`）は、何をどこに置くかです。

| placementType | 置き方                                                                                     | フックショット                 |
| ------------- | ------------------------------------------------------------------------------------------ | ------------------------------ |
| `point`       | ブロック表面の点につなぐ。点に接するブロックがすべてなくなったら、コアが解除する（下の「アンカーブロックの破壊による解除」） | rigid・elastic・bone・rod・spring・bamboo |
| `block`       | 当たったブロックの中心につなぐ。ブロックが壊れたときの解除は各フックショットが行う           | magnet・cyclone                |
| `custom`      | 独自（レールを作る・接続状態を作らないなど）。刺す位置は `anchorMode`（省略時は表面）で選べる | anti_gravity・zipline・redstone |

**解除**はタイプに分けません。共通なのは次だけで、それ以外（入力・時間などによる解除）は各フックショットが行います。

- もう一度使うと解除する（`onToggleWhileActive` で上書きできる。magnet は次を撃つ）
- コアが必ず行う解除：死亡・ディメンション移動・持ち替え・設置タイプ `point` のアンカー消失

## 狙い先（発射と HUD の距離表示）

視線の先から狙い先を求める判定は `system/targeting.ts` にまとめてあり、即着弾の発射と HUD の距離表示で同じものを使います。刺す位置は設置タイプで決まります。

射程 `maxDistance` は山なり以外の発射タイプで必須で、山なりには書けません（射程は飛んでいられる時間で決まる）。コアで読むときは `shotMaxDistance`（`system/hook-types.ts`）を使います。HUD は、山なりのフックショットには狙い先までの距離を出しません（照準と着弾点が一致しないため）。

| 定義の項目       | 役割                                                                                           |
| ---------------- | ---------------------------------------------------------------------------------------------- |
| `anchorMode`     | 設置タイプ `custom` のときだけ指定できる刺す位置。`"surface"`（省略時。視線とブロック表面の交点）か `"blockCenter"`（ブロックの中心。anti_gravity）。`point` は表面、`block` は中心に決まっている |

山なり発射のフックは、着弾先を `onBallisticLand` の `target`（`hit`・`anchor`・`blockPos`・`point`・`slotIndex`）で受け取ります。

## 山なり発射（装置系）

装置系のフック（magnet・cyclone・anti_gravity）は、視線の先へ即着弾せず、放物線を描いて飛びます（`system/ballistic-shot.ts`・`math/ballistic-math.ts`）。

- 定義を `shotType: "ballistic"` にして `ballistic`（`BallisticShotConfig`）を設定すると、コアが撃ちます。撃つ前の確認が要るフック（magnet・anti_gravity）は、`customShot` の中で `HookshotSystem.launchBallisticShot(player, def)` を呼びます。着弾できるブロックに当たると `onBallisticLand` が呼ばれ、そのブロックへつないだのと同じ扱いにします（発射時の値を参照する処理は、ここで着弾時の値に置き換える）。
- 最初の `straightDistance` (blocks) は重力を受けずにまっすぐ飛び、その先から放物線になります。
- 軌道は放物線そのものではなく、放物線の上に頂点を置いた折れ線です（`buildBallisticPolyline`）。辺の長さは、本来の放物線から `pathTolerance` (blocks) より離れない範囲でできるだけ長くし、傾きが急な所ほど長くなります（上限 `maxSegmentLength`。最も高い点には必ず頂点を置く）。当たり判定のレイキャストは辺1本につき1回で、発射時にまとめて行います（magnet の 0.25m なら、平地で水平に撃って3本、45°で12本。折れ線は弧の内側＝下側を通るので、見た目では越えた壁の上の角に当たることがあり、そのずれの上限がこの値）。
- 飛んでいる間はレイキャストし直さず、着弾する直前に着弾するブロックが残っているかだけを確かめます。壊されていたら、そこから先をたどり直します。飛んでいる間に軌道上へ置かれたブロックには当たりません。
- 軌道の曲がり具合は `curvatureRange`（R = v²/g。平らな地面で45°に撃って届く距離）だけで決まり、速さ `speed` とは別に決められます。射程の制限は `maxFlightTicks`（飛んでいられる時間）だけで、`maxDistance` は使いません。建築上限より上も飛び続けます。シミュレーション距離の外では getBlockFromRay がブロックを取りこぼすので（`note/docs/system/bug.md` §4）、プレイヤーから水平に 40m より遠い辺だけ `scanMissed` で 0.5m 刻みに調べ直し、ブロックが読める（見えている）範囲なら着弾します。`getBlock` でも読めない、本当に読み込まれていないチャンクは何もない空間として通り抜けます。
- 奈落の高度（`dimension.heightRange.min`。これより下にブロックはない）まで落ちたら、届いたその tick に即時回収します（戻る見た目はなく、クールタイムもその場で終わる）。
- 飛んでいる間はクールタイムで撃てません（取り消し・回収もできない）。クールタイムは発射時に予測した飛翔時間で、予測より長く飛んだときは延ばします。
- 外れ（何にも当たらない・着弾できない・持ち替えた・別のフックを使っていた）は耐久値を消費しません。magnet は他のフックショットと同じく解除時に消費し（`consumeDurabilityOnDetach: true`）、今のノードを解除したらアイテムが壊れるときは次のノードを撃てません（回収だけはできる）。
- 軌道は通過した順にパーティクル（`various_hookshot_addon:ballistic_trail`）を1回ずつ出して描きます。どの点も同じ寿命で消えるので、手前から描かれ、手前から消えます。予測線は出しません。軌跡は当たり判定の折れ線ではなく本来の放物線に沿って描き、着弾点の手前 1 tick 分だけ折れ線へなめらかに寄せて終わりを着弾点に合わせます（角が見えないように）。撃ったプレイヤーの目に近い点だけ小さく描きます（`trail.nearSize`。遠くの点は見やすい大きさのまま）。
- 回収は `HookshotSystem.startBallisticReturn(player, def, from)` で、装置が手元へまっすぐ戻る見た目と、戻るまでのクールタイム（`maxReturnTicks` が上限。0 なら即時回収）を始めます。つながりの解除は呼び出し側で行います。
  - magnet・anti-gravity: 次の装置を撃っても、前の装置はすぐには回収しません（回収のタイミングは下記）。magnet は、着弾できない軌道で再使用したときは撃たずに回収します。
  - magnet は、次の装置の飛翔中に Shift も Jump も離したら（none になったら）、その時点で前の装置を回収します。押し続けている間は前の装置が効いたままで、着弾したら必ず入れ替えます。
  - magnet は、効果を実際に受けて起動した後に、その入力（Jump・Shift）を離す（もう片方に変えるのも含む）と即時解除します（戻る見た目・クールタイムなし）。効果範囲の外で押しても起動せず、押した瞬間に効果音で知らせ、色も変えません。飛翔中（何も接続していない間）に Shift を押していたら、着弾後に反発の初回インパルスを与えます（先行入力）。core の `onBallisticFlightTick` で記録します。
  - cyclone は、着弾した瞬間にプレイヤーが底面半径（`captureMaxRadius`）以内なら起動し、外なら外れ（着弾と同時に外れの音を鳴らして消える。耐久値は減らない）にします。
  - anti_gravity は、接続状態を作らないので、着弾したときに持ち替え・他のフックショットの使用を外れにしません（`ballistic.landRegardlessOfHookState`）。重力の向きは撃ったときの視線で決め、前の重力場は着弾した瞬間に入れ替えます。Shift の長押しで全部消すときは、飛んでいる反重力も取り消します（`HookshotSystem.cancelBallisticShot`）。
  - cyclone: 設置と回収が別の操作です（回収の操作のときだけ呼ぶ）。
- HUD の距離表示は、照準と着弾点が一致しないため出しません（コアが山なりの発射タイプで出さない）。
- 回収で手元へ戻す見た目（`returnSpeed`・`maxReturnTicks`）は、回収（`startBallisticReturn`）を使うフック（magnet）だけが設定します。省略すると即時回収です。

## クールダウン

定義に `cooldownCategory`（アイテムの `minecraft:cooldown` のカテゴリ）を設定すると、クールダウン中はコアが撃たせません。確認はコアの発射（`shot`。`customShot` を含む）と `onToggleWhileActive` の前に行い、`cooldownBlockedSoundId` があれば鳴らします（redstone の中断ペナルティ）。クールダウンの開始は `ctx.startCooldown(player, hookshotId, ticks)` で行います（anti-gravity のラグ、cyclone の受け止めサイクロン、redstone の中断ペナルティ）。フックショット以外からは `addon-utils` の `isItemOnCooldown`・`startItemCooldownSafe` を使います（burst-charge）。

## フックブレース（持ち替え中の接続維持）

オフハンドにフックブレース（`sub-items/hook-brace`）を持っていると、フックショットを持ち替えても接続を維持します。持ち替え中の挙動は、定義の**必須**項目 `brace` で決めます（書き忘れると型エラーになり、`register` でも確認します）。

| 定義の項目      | 役割                                                                                                                         |
| --------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| `brace.input`   | 持ち替え中も Jump / Shift を受け付けるか（`{ jump, sneak }`）。反重力の効果中はどちらも無効                                   |
| `brace.release` | Shift による解除方法。`"none"`（解除しない）・`"sneakTap"`（押した瞬間）・`"sneakHold"`（長押し）・`"stagedSneakHold"`（2段階の長押し） |
| `braceStage`    | `"stagedSneakHold"` のときに必須。固定状態の判定 `isLocked` と、固定を外す `unlock`（bone）                                   |

フック側で Jump / Shift を読むときは、直接読まずに `HookBraceSystem.readHookInput(player, def, state.slotIndex)` を通します（`def` はフックショットの設定オブジェクト）。直接読むと、持ち替え中や反重力中の入力ルールが効きません（手に持っているときだけ読む、発射時の押下記録などは例外）。

## 解除と死亡時の後片付け

フックの解除はすべて `HookshotSystem.unhook(player, options)`（フック定義内からは `ctx.unhook`）を通ります。`options.reason` に解除の呼び出しソース（`UnhookReason`）を渡します。他モジュールから解除する場合は、`burstCharge` のように専用の理由を追加します。

| `reason`     | 呼び出し元                                                               |
| ------------ | ------------------------------------------------------------------------ |
| `manual`     | 同じフックショットの再使用による手動解除                                 |
| `switchHook` | 別のフックショットを使用したことによる解除                               |
| `switchItem` | スロット変更・アイテム持ち替えによる解除                                 |
| `dimension`  | ディメンション移動による解除                                             |
| `hook`       | フック定義側の条件（`shouldDetach` / `ctx.unhook`）による解除。省略時の値 |
| `anchorBroken` | アンカー点に接するブロックがすべて空気・液体になったことによる解除    |
| `burstCharge` | バーストチャージによる解除（解除時アクションは手動解除と同じ扱い）     |
| `death`      | プレイヤー死亡による強制解除（コアが `entityDie` で発行）                |

### ライフサイクルフックの使い分け

| フック           | 用途                                                       | 死亡時                     |
| ---------------- | ---------------------------------------------------------- | -------------------------- |
| `onBeforeDetach` | 解除に伴うアクション（射出・余韻・ペナルティ）。`false` で解除を拒否 | 呼ばれない                 |
| `onDetach`       | 後片付け。第4引数で `reason` を受け取る                    | 呼ばれる（`reason: "death"`） |

- 解除に伴うアクションは `reason` で絞り込みます。手動解除と同じ扱いにする理由（`manual` / `burstCharge`）は `HookshotSystem.isManualRelease(reason)` で判定します（例: cyclone の風の余韻と elastic の解除時射出はこれが true のときだけ発動）。
- 後片付けは必ず `onDetach` に書きます。`onBeforeDetach` に書くと死亡時に実行されません。
- 死亡時はコアが次を保証するため、フック側で `death` を判定する必要はありません: 解除拒否の無視、`onBeforeDetach`・効果音・耐久値消費・格納アニメーションの省略。格納中に死亡した場合は、格納アニメーションの余韻エフェクトが `reason: "death"` で終わります。

### アンカーブロックの破壊による解除

設置タイプが `"point"` のフックショットは、着弾中に毎Tick `HookshotSystem.isAnchorSupported` でアンカー点を調べ、点に接するブロックがすべて空気・液体になったら `reason: "anchorBroken"` で解除します。

- どのブロックに刺さっているかを1つに決めず、「点にまだ何か触れているか」で判定します。面の中央なら刺したブロック1つ、辺や角ならそこに接するすべてのブロックを壊すと外れます。
- ハーフブロックやフェンスなどもアンカーは1ブロック分の立方体の面上に置かれ、残っている限り刺さったままです。ブロックを取得できない（チャンク未読み込みなど）場合も残っているとみなします。
- 有効: rigid・rod・spring・bamboo・elastic・bone。独自に破壊判定する cyclone・magnet・zipline・redstone・anti-gravity は無効のままです。
- `onBeforeDetach` で拒否された場合は通常どおり更新を続け、次Tickで再判定します。

### 余韻エフェクト（after-effect）

フックが外れた後も続く効果は、余韻エフェクトとしてコアがプレイヤーごとに管理します（`system/after-effect.ts`）。アクティブなフックとは別のリストで持ち、新しく撃ったフックと同時に存在できます。

- 種類を `HookshotSystem.registerAfterEffect(type)` で登録し、`startAfterEffect`・`getAfterEffect`・`endAfterEffect` で扱います。`data` は `PlayerStateManager` に保存されるので、ログアウトで一緒に消えます。
- 共通の終了条件（`endOn`）: 接地（`armTicks` で開始直後は判定しない）・水中・登攀・滑空・飛行・ディメンション移動・新しいフック（アクティブ状態の有無）・時間切れ。宣言で書けない条件は `onTick` で `false` を返して終わらせます（`reason: "completed"`）。
- 死亡時はコアがすべての余韻エフェクトを `reason: "death"` で終了させます（宣言不要）。`onEnd` はどの理由でも必ず呼ばれます（ログアウトを除く）。
- `onDuplicate`: 同じ種類をもう一度開始したとき、`"replace"`（デフォルト。古い方は `reason: "replaced"`）か `"keep"`（新しい方を無視）。
- `blocksUse` はコアの使用処理で、`suppressesInertia` はコアが1つだけ登録した慣性飛行の抑制で反映されます。
- 毎Tickの処理順: 空中使用記録 → アクティブなフック → 余韻エフェクト（開始した順に、終了条件の判定 → `onTick` → `render`）。

格納アニメーション（bamboo・bone・rod・spring の `retract`）も余韻エフェクト `core.retract` です。解除時にアクティブなフックの状態は消え、格納はアクティブなフックとは別に進みます。格納中は撃てず（`blocksUse`）、ディメンション移動・死亡で終わります。格納中かどうかは `HookshotSystem.isRetracting(player)` で判定します。

### 空中使用記録

「最後に着地してから、どのフックショットをどの順番で刺したか」を、全フックショットで共有する記録としてコアが持ちます（`system/air-use.ts`）。

- 着弾したとき、コアが自動で `kind: "attach"` を追加します。標準の着弾では `onAttach` の**後**に追加するので、`onAttach` の中で読むと今回を含まない記録が得られます。`customShot` のフックは、初めて着弾状態になったTickに追加します。
- 刺した記録とは別の出来事（elastic の解除時射出など）は `HookshotSystem.markAirEvent(player, hookshotId, tag)` で追加します。
- 読むときは `HookshotSystem.getAirUse(player)` と、集計関数 `countAirAttaches`（回数。ID 指定で絞り込み）・`getConsecutiveAttaches`（末尾から同じフックショットが続けて刺さった回数）・`hasAirEvent`（出来事の有無）を使います。
- 記録は次のときに消えます: 一度空中に出た後の着地／空中に出ないまま、アクティブなフックがなく、最後の記録から `AIR_USE_GROUND_GRACE_TICKS`（10tick）が過ぎた／ディメンション移動／死亡。要素数は `AIR_USE_MAX_ENTRIES`（256）まで。

### 解除後も残る状態の後片付け

フックの解除後も動き続ける状態は、できるだけ余韻エフェクト（死亡時にコアが自動で終了させる）か空中使用記録（死亡時にコアが消す）で持ちます。それ以外の状態を持つモジュールは `HookshotSystem.registerDeathCleanup(fn)` で破棄処理を登録します。登録した処理は、アクティブなフックの有無にかかわらず、死亡時の `unhook` と余韻エフェクトの終了の後に呼ばれます。

| 登録元               | 破棄する状態                      |
| -------------------- | --------------------------------- |
| `hookshot-system.ts` | 慣性飛行（`InertiaFlightSystem`） |

---

## 個別フックショット (`hooks/<name>/`)

各フックショットは **純粋データ・計算（`config.ts`, `math.ts`）** と **Minecraft API を使う副作用処理（`runtime.ts` またはフェーズ別ファイル）** を分離し、`index.ts` を唯一の公開窓口としています。

### 基本ファイルの役割

| ファイル                                                    | 役割                                                                                                         |
| ----------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| `type.ts`                                                   | 固有の `State`、`Definition`、物理・挙動パラメータの型定義および ID 定数。                                   |
| `config.ts`                                                 | アイテム ID、射程、物理定数、効果音 ID などの純粋な設定値オブジェクト（バランス調整用）。                    |
| `math.ts`                                                   | プレイヤーやワールドを変更しない純粋な物理・幾何計算関数。                                                   |
| `runtime.ts`                                                | 毎Tick更新・装着/解除フック・HUD整形など、`Player` や `Dimension` を扱う副作用処理。                         |
| `runtime-shot.ts` / `runtime-tick.ts` / `runtime-render.ts` | 規模が大きいフックショット（`magnet`, `redstone`, `zipline`。`elastic` は `runtime-tick.ts` のみ）で `runtime.ts` をフェーズ別に分割したファイル。 |
| `index.ts`                                                  | `config`・`math`・`runtime`（または各フェーズ）を組み合わせて `HookshotDefinition` をエクスポートする窓口。  |

### 各フックショット固有ファイル

- **`hooks/rod/`**（最小構成）
  - `type.ts`, `config.ts`, `index.ts` — 固有ランタイム処理を持たない双方向剛体棒。拘束・摩擦は `index.ts` で `motionSystem` に登録し、折れる処理は `system/pole-snap.ts` を使う。`hooks/rod-tutorial/` は同じ設定（`createRodHookshotConfig`）と挙動（`createRodHookshotDefinition`）を使う。
- **`hooks/bamboo/`**（標準構成）
  - `type.ts`, `config.ts`, `math.ts`, `runtime.ts`, `index.ts` — `runtime.ts` で着弾時の速度しなりボーナス（空中使用記録の bamboo の着弾回数で弱める）、ピン張り SE を管理。
  - rod・bamboo 共通: アンカーへ近づく向きの動径方向の速さが `snap.radialSpeedThreshold` 以上なら折れる（`system/pole-snap.ts`）。格納アニメーションなしで即時解除し、破片パーティクル・クールタイム・低速落下1tick（落下ダメージの蓄積リセット）を適用する。
    - rod: 着弾時に判定する。折れた後、着弾時の近づく速さを4tickで25%ずつ打ち消す（余韻エフェクト `core.poleSnapBrake`、`snap.brake`）。
    - bamboo: 着弾時には判定せず、通常どおりしならせて、底打ち（圧縮が `maxCompression` を超えた）時点で判定する。減速はしなりで済んでいるので、折れた後の減速はしない。
    - bone も同じ仕組みを使い、rod と同じく着弾時に判定して折れた後に減速する（`BONE_CONFIG.snap`）。
- **`hooks/rigid/`**（標準構成）
  - `type.ts`, `config.ts`, `runtime.ts`, `index.ts` — `runtime.ts` で着弾直後の高速自動巻き取り（`autoTakeUp`）、失速停止（`stallReelStop`）、アンカー上滞在減衰、HUD 整形、`motionSystem` への出力（`contributeRigidMotion`）を管理。
- **`hooks/spring/`**（標準構成）
  - `type.ts`, `config.ts`, `math.ts`, `runtime.ts`, `index.ts` — `runtime.ts` で `minRopeLength` 未満着弾時の自動伸長、圧縮ブレーキ、外向き追従伸長、曲げ基準軸解決、HUD 整形を管理。
- **`hooks/elastic/`**（フェーズ分割）
  - `type.ts`, `config.ts`, `math.ts`, `runtime-tick.ts`, `index.ts` — `runtime-tick.ts` で空中使用記録への射出の記録（`elastic.airLaunch`）、パチンコ射出ステートマシン、追加チャージ、マイルストーン SE、HUD 整形を管理。
- **`hooks/magnet/`**（フェーズ分割）
  - `type.ts`, `config.ts`, `math.ts`, `hold-stick.ts`, `stick-probe.ts`, `runtime-shot.ts`, `runtime-tick.ts`, `runtime-render.ts`, `index.ts` — 山なり発射・着弾時の状態生成・回収・Shift の先行入力（`runtime-shot.ts`）、ブロック破断監視・吸引/反発・吸着固定・HUD 整形（`runtime-tick.ts`）、ガイド点・ブロック枠線・帯電パーティクル描画（`runtime-render.ts`）に分割。吸着の保持は `hold-stick.ts`、吸着の計測用の値の受け渡しは `stick-probe.ts`。
- **`hooks/redstone/`**（フェーズ分割）
  - `type.ts`, `config.ts`, `math.ts`, `runtime-shot.ts`, `runtime-tick.ts`, `runtime-render.ts`, `index.ts` — 発射起点・目線記録（`runtime-shot.ts`）、跳弾の飛行・テザー距離と上下移動の制限・通電TP・飛行中の中断ペナルティ（`cancelPenaltyTicks` のクールダウン）・HUD 整形（`runtime-tick.ts`）、折れ線導線・通電ハイライト描画（`runtime-render.ts`）に分割。
- **`hooks/zipline/`**（フェーズ分割）
  - `type.ts`, `config.ts`, `math.ts`, `runtime-shot.ts`, `runtime-tick.ts`, `runtime-render.ts`, `index.ts` — 4点接地判定と支柱・レール生成（`runtime-shot.ts`）、レール上1次元移動・支持ブロック破壊検知・落下ダメージ保護・HUD 整形（`runtime-tick.ts`）、レールと鎖の専用描画（`runtime-render.ts`）に分割。
- **`hooks/bone/`**（標準構成）
  - `type.ts`, `config.ts`, `math.ts`, `runtime.ts`, `mode.ts`, `index.ts` — `runtime.ts` で即着弾の発射（`customShot`）、骨の段階展開と詰まりによる骨折れ、関節の固定・回転・振り子の切り替え、描画、HUD 整形を管理。`math.ts` は関節の配置と回転の計算。`mode.ts` の設定はどこからも使われていない。
- **`hooks/cyclone/`**（標準構成＋分割）
  - `type.ts`, `config.ts`, `math.ts`, `runtime.ts`, `fall-brake.ts`, `post-release.ts`, `index.ts` — `runtime.ts` で着弾・起動フェーズ・旋回・描画・HUD 整形、`fall-brake.ts` で受け止めサイクロン・上昇気流・不発の余韻エフェクト、`post-release.ts` で解除時の大砲飛行・接線スリングの余韻エフェクトを管理。
- **`hooks/anti-gravity/`**（標準構成＋分割）
  - `type.ts`, `config.ts`, `math.ts`, `runtime.ts`, `movement.ts`, `hover-target.ts`, `hover-probe.ts`, `index.ts` — 接続状態を作らず、余韻エフェクト `antiGravity.field` で重力場・体の重力を管理（`runtime.ts`）。`movement.ts` は重力面に沿った WASD 移動、`hover-target.ts` はホバーの目標速度（床へ向かう成分）の純粋計算、`hover-probe.ts` は体の重力で与えた力の値を計測コマンド（hoverstat）へ渡す。
