# Various Hookshot Addon

Minecraft Bedrock のアドオン（BP: `packs/BP`、RP: `packs/RP`、スクリプト: `src` → esbuild で BP に入る）。

## テスト

- 編集したら `pnpm check`（型チェック＋速いテスト。数秒）。Stop フック（`.claude/hooks/check-on-stop.mjs`）が応答の終わりにも自動で回す。
- `pnpm test:slow` は時間のかかるテスト。まとまった変更の後やコミットの前に回す。
- テストは `tests/` にある。`@minecraft/server` はモック（`src/dev/motiontest-sim/mock-server.cjs`）に差し替わるので、ゲームの API を実際に呼ぶコードはテストできない。そこはゲーム内の motiontest で確かめる。

### テストが落ちたとき

- **まずコードを直す。** テストの期待値・許容誤差・性質を変えてよいのは、仕様が変わったときだけ。変えたら、何をなぜ変えたかを報告する。
- テストを消す・`skip` する・条件を緩めて通すのは、ユーザーに確かめてから。
- 失敗のメッセージに、何を守るテストか・関係する仕様のドキュメントが書いてある。それを読んでから直す。

### テストを書くとき

- 調整値（`config.ts`・`constants.ts` の数値）をそのまま固定する値テストやスナップショットは書かない。調整値を変えるたびに落ち、期待値を書き換えるだけになる。性質（長さが保たれる・範囲に収まる・止まる・旧計算と一致する）を確かめる。
- 乱数は `tests/helpers.ts` の `seededRandom` を使う（`Math.random` は使わない）。
- 失敗のメッセージ（`expect(値, "メッセージ")`）に、何が壊れたかを日本語で書く。
- 速いテストは `*.test.ts`、遅いテストは `*.slow.test.ts`。

## ルール

- プレイヤーへのインパルスは `src/core/physics/motion-system.ts` だけが加える（MotionCore に contribute を登録する）。`tests/rules/direct-impulse.test.ts` が確かめる。
- アイテムを足すときは、`packs/BP/items`・レシピ・`packs/RP/textures/item_texture.json`・画像・両方の `.lang` をそろえる。`tests/pack/pack-consistency.test.ts` が確かめる。
- アイデアは `note/ideas/` に溜める。段階（未検証・深堀り・採用・却下）でフォルダを分ける。AI のアイデアは `1-unverified/` に置き、フォルダを動かすのは人の指示があったときだけ。流れは `note/ideas/README.md`。
- アイテムのアイコンは `art/`（テキストのドット絵）から `pnpm icons` で作る。書き方は `art/README.md`。`art/items/` にあるアイコンの PNG を手で直さない（`tests/pack/pixel-art.test.ts` が食い違いを見つける）。
