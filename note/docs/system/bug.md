# レイキャスト（`getBlockFromRay`）の仕様・既知バグと回避策

### 1. `hit.faceLocation` の「1m過剰見積もり」バグ（MCPE-223452）

- **前提仕様（注意点）**
  - `hit.faceLocation` はワールド座標ではなく、衝突ブロックの北西下隅（`block.location`）を原点 $(0,0,0)$ とした**ブロック内ローカル相対座標（$0.0 \sim 1.0$）**です。
- **バグの内容**
  - Mojangの既知の不具合（**MCPE-223452**）により、ワールド座標や面の向きによって、本来 $0.0$ であるべき面が $1.0$ になるなど、**1ブロック分（1.0m）奥にズレた座標を返す**現象が発生します。
  - このため、`block.location + hit.faceLocation` でワールド座標を復元しても 1m 奥にズレてしまいます。
- **回避策**
  - `hit.faceLocation` を使わず、`hit.block.location` と衝突面 `hit.face`（`Direction`）から**面のワールド平面座標を直接計算**します。
    - **北面（`Direction.North`）**: $Z = block.location.z$
    - **南面（`Direction.South`）**: $Z = block.location.z + 1.0$
    - **西面（`Direction.West`）**: $X = block.location.x$
    - **東面（`Direction.East`）**: $X = block.location.x + 1.0$
  - 進行方向単位ベクトル $\vec{dir}$ と始点 $\vec{pos}$ から交差距離 $t$ を算出します：
    $$t = \frac{\text{平面座標} - pos_{\text{axis}}}{dir_{\text{axis}}}$$

---

### 2. 密着・境界接触時のトンネリング（すり抜け）現象

- **バグ・不具合の内容**
  - レイの始点がブロックの表面（境界面）上にある、または浮動小数点誤差でブロック内部に微小に入り込んでいる場合、`getBlockFromRay` がそのブロックを認識できず、**手前のブロックをすり抜けて背後のブロックを検知する、または `undefined` を返します**。
- **回避策**
  - レイの始点を進行方向と逆向きに微小量（例: `0.05m`）だけ後退（Back-Offset）させて照射します。
    $$\vec{startPos} = \vec{pos} - \vec{dir} \times 0.05$$
  - 算出した交差距離 $t$ を $\max(0, t)$ でクランプすることで、密着時でも距離 $0.0\text{m}$ として確実に捉えられます。

---

### 3. 短距離レイキャストの不発現象（DDA・丸め誤差）

- **バグ・不具合の内容**
  - `getBlockFromRay` の `maxDistance` に `0.35m` や `0.40m` などの微小な値を指定すると、ブロック境界付近の浮動小数点丸め誤差によりボクセル進入（DDA走査）とみなされず、**衝突対象が存在するのに `undefined` が返される**ことがあります。
- **回避策**
  - レイキャスト自体の探索距離（`maxDistance`）は **`1.2m` 等（1.0m以上）の余裕を持った長さ**を指定してブロック面を確実に捕捉し、実際の密着・衝突判定（$\le 0.41\text{m}$ など）は、算出した幾何学的交差距離 $t$ の値を使って判定します。

---

## レッドストーン跳弾フック（`redstone`）で判明した仕様・対処

> 実装参照: `src/modules/hookshot/hooks/redstone/runtime-shot.ts` / `math.ts` / `config.ts`

### 4. 長距離レイキャストの取りこぼし・シミュレーション距離外・未ロードチャンク対応（`scanAlongMissedRay`）

- **仕様・問題の内容（実測で判明した Bedrock の挙動）**
  - `getBlockFromRay` に長距離（例: `maxSegmentDistance = 80`）を指定すると、**描画距離内（`dimension.getBlock` で取得可能）であっても、シミュレーション距離外に入ったブロックを検知せず `undefined` を返す**ことがある（実際にネザー天井などを貫通して埋まる不具合が発生）。
  - **水平距離と垂直距離の違い**:
    - チャンクは水平方向（XZ）にのみ区切られており、垂直方向（Y）は全高度が同じチャンクに属する。そのため**真上（Y方向）へ `70〜80m` 撃つ場合は同じチャンク内に留まり、長距離 `getBlockFromRay` がヒットしやすい**。
    - 一方、標準シミュレーション距離（4チャンク = 軸方向最大 `64m`、斜め45°方向では 2+2 チャンク ≒ `45〜55m` 付近）を超えるとシミュレーション対象外となり、実測では **`54.56m`〜`77.01m` の固体ブロックが長距離レイで取りこぼされた**。
  - **注意点（`getBlock !== undefined` だけの判定の罠）**:
    - 未ロードチャンク対策として `dimension.getBlock(...) !== undefined` だけを確認すると、シミュレーション距離外で `getBlockFromRay` が取りこぼした固体ブロックも「ロード済み」と通過判定してしまい、ブロック内部まで導線が伸びて埋まる原因になる。
  - また、未ロードチャンクやディメンション高さ範囲外（`dimension.heightRange` の `min`〜`max` 外）への `getBlock` 参照は `undefined` や例外となるため、安全な打ち切り距離の判定が必要。
- **回避策（`scanAlongMissedRay`）**
  - `getBlockFromRay` が未到達（`undefined`、または AABB 交差距離が `maxSegmentDistance` 超過）となった場合、レイに沿って **`0.5m` 刻み**で補間スキャンを行います。
  - **未ロードチャンク境界の特定**: `dimension.getBlock` が `undefined` / 例外となる、または `pos.y < min || pos.y >= max` となった場合、直前のロード済み距離 `lastSafe` との間を **6 回反復の二分探索**で絞り込み、ロード済み境界距離 `safeDist` で打ち切ります（末端 `maxDist` 到達時も同様にチェック）。
  - **取りこぼしブロックの再捕捉**: 空気・液体以外のブロック（`!block.isAir && !block.isLiquid`）を検出した場合、検出距離 `d` の手前 `1.5m`（`Math.max(0, d - 1.5)`）を始点に `maxDistance: 2.5` の近距離 `getBlockFromRay`（`includeLiquidBlocks: false`, `includePassableBlocks: false`）を再照射し、`recoveredHit` を回収します（近距離レイであればシミュレーション距離外のブロックでも捕捉して反射を継続できることが実測で確認済み）。
  - **透過ブロックの素通り**: 近距離再照射でもヒットしない場合（草や花など `includePassableBlocks: false` で無視される透過ブロック）は素通りさせて走査を継続します。

---

### 5. 3軸 AABB スラブ法による交点・進入面法線の算出（`computeBlockAabbIntersection`）

- **仕様・問題の内容**
  - `hit.faceLocation` のズレ（MCPE-223452）に加え、斜め入射時の面判定誤差によってブロック貫通や内部反射が起きる恐れがあります。
- **回避策（`computeBlockAabbIntersection`）**
  - ヒットしたブロックの `block.location` が表す $1 \times 1 \times 1$ の AABB（$[x, x+1] \times [y, y+1] \times [z, z+1]$）に対して 3 軸のスラブ法を適用し、交差距離 $t$（`Math.max(0, tMin)`）と進入面法線 `entryNormal`（`-Math.sign(d)`）を算出します。
  - 進行方向成分の絶対値が `EPSILON` 以下の軸はスキップし、`entryNormal` が得られない場合は `getDirectionVector(effectiveHit.face)` にフォールバックします。

---

### 6. 跳弾時の法線方向への微小押し出し（`REDSTONE_RAY_EPSILON`）

- **仕様・問題の内容**
  - 反射点（ブロック表面）をそのまま次セグメントのレイ始点にすると、浮動小数点誤差でブロック境界上または内部にめり込み、セクション 2 のトンネリングや自己衝突・内部反射が発生します。
- **回避策**
  - 反射後の次セグメント始点を、算出された進入面法線方向へ微小距離（`REDSTONE_RAY_EPSILON = 0.025` blocks）だけ押し出してから次の `getBlockFromRay` を実行します。
    $$\vec{nextOrigin} = \vec{hitPos} + \vec{hitNormal} \times 0.025$$

---

### 7. `maxDistance` のマンハッタン距離仕様（斜め方向の射程短縮）

- **仕様・問題の内容**
  - `getBlockFromViewDirection` および `getBlockFromRay` に渡す `maxDistance` は、直線距離（ユークリッド距離）ではなく**マンハッタン距離（$|dx| + |dy| + |dz|$、すなわちグリッドのステップ数合計）**で判定されます。
  - そのため、斜め方向へ撃つほど直線距離ベースの実質射程が短くなります：
    - **水平 45° 方向**: 直線距離 $d$ に対してマンハッタン距離を $\sqrt{2}\,d$ 消費するため、到達距離は最大 $maxDistance \div \sqrt{2}$（例: `80m` 設定で実測約 `56m`）。
    - **3D 対角方向**: 最大で $maxDistance \div \sqrt{3}$（約 `0.577` 倍）まで短くなる。
  - **HUD との食い違いの要因**: プレビュー HUD（`HookshotHudSystem`）が `maxDistance` より大きな値（例: `250`）でレイキャストしてからユークリッド距離を表示している場合、HUD 上は射程内（`xm < ym`）に見えても、実際の発射側レイキャスト（`maxDistance = ym`）ではマンハッタン距離超過で空振りすることがあります（あわせて HUD が足元 `player.location` 基準・レイキャストが目線 `getHeadLocation()` 基準である点も最大 `1.62m` のズレを生みます）。
- **回避策（案）**
  - 正確なユークリッド距離 `D` まで確実に飛ばしたい場合は、レイキャストの `maxDistance` に `Math.ceil(D * Math.SQRT3)`（または十分大きな値）を指定して捕捉し、ヒット後に `Vector3Utils.distance(head, hitPos) <= D` で自前判定を行います。
