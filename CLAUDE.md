職バランスが変わったら `tools/merchant-cap/` を使って商人ポイントの上限 `MERCHANT_CAP_PER_PERIOD` と職補正 `MERCHANT_JOB_MULTIPLIER` を見直し、採用値と指紋 `MERCHANT_BALANCE_FINGERPRINT` を更新してください。

## テストの決まり

- **バランスの数字をテストの期待値に直書きしない。** 値段・時間・確率・すり切れ率・所持上限・出来高などの数字は、品のデータ (`tools/*.json` → `src/data/items.json`) の1か所だけに置く。
- 品のデータは 2.0.1 の `src/data/items.json` を土台 (`tools/items-base-2.0.1.json`) に固めた。品・数字を変えるときは、`tools/` に新しい差分の JSON を足して `tools/dump-items.pl` の「2.0.2 以降の差分」で読み込み、`npm run items` で items.json を作り直す。2.0.1 までの差分 (`tools/fashion-v020.json` 〜 `tools/v200-handy.json`) と土台は記録なので書き換えない (書き換えると `test/items-base.test.ts` が赤になり、items.json も変わらない)。
- テストは**決まり**を確かめる。例: 熟練が上がると時間が短くなる (長くならない)、職ボーナスで時間が短くなる、所持上限を超えない、在庫・お金が負にならない、品の総数が勝手に増減しない、方針として決めた大小関係 (石炭は鉄・ミスリル鉱山より稼げない など)。
- **実装やデータに合わせて期待値を書き換えてテストを通さない。** テストが赤になったら、まず実装が決まりを破っていないかを疑う。期待値を変えてよいのは、決まりそのものが変わったとき (リカさんが決めたとき) だけで、そのときは PR 本文にどの決まりがなぜ変わったかを書く。
- バランス調整だけの PR でテストが赤になるなら、そのテストは数字を覚えているだけなので、決まりのテストに書き直す。
- テストの街・店は `test/helpers.ts` で作る (HTTP なし: `openTown`・`openOneShop`・`actAs`、HTTP あり: `startServer`・`registerShop`)。同じ形の店づくりをファイルごとに書き写さない。
- テストは手元で `npm test` (Linux で数秒)。GitHub Actions など push・PR ごとに自動で走る CI やレビューの往復は、リカさんに聞かずに足さない (回しすぎでアカウントが止められたことがあるため)。

## API の入口

- 入口 (`/api/v1/...`) は表に1行ずつ書く。認証なし・管理用は `src/api/public-routes.ts` (`publicRoutes`)、店のトークンで使うものは `src/api/shop-routes.ts` (`shopGetRoutes`・`shopPostRoutes` など)。表に無い入口は 404。
- 入口を足す・外すときは `docs/API.md` も直す。表と説明書のずれは `test/routes.test.ts` が赤にする。説明書に載せない管理用の入口は、表の行に `undocumented` で理由を書く。

## 返事の形を変えるとき

- JSON の欄を足す・名前や意味を変える・消す、文字版の行の形を変える、などをしたら、その版の更新履歴 (`src/updates.ts`) の `format_changes` に1つずつ書く。返事を読む道具を作っている店が黙って壊れないようにするため (第2回アンケート)。形が変わらない版は書かない。
- 既定の文字版は、なるべく形を変えない。見やすい出し方は `?format=csv` のような別の出し方で足す。
- `/items`・`/items/品番` の JSON に欄を足したら、定義書 `src/api/openapi.ts` の `SCHEMAS` にも足す。返事にあって定義書に無い欄は `test/openapi.test.ts` が赤にする。

## スペース用キットの置き場所

- キットの zip の場所は **start (入門の案内) が正**: 「`GET /api/v1/card/frames` の `kit`」。Muse にはこれ以外の場所を案内しない。
- 中身は VM の `data/assets/kit` (サーバーの `/data/assets/kit`) の1か所に置き、サーバーが `/assets/kit/…` で配る。作るのは `sodeploy --kit` (`tools/build-kit.sh`)。別のフォルダ (`/srv/bot-assets` など) を足さない。
- キットに入るもの (`kit/`・`public/home/` の説明書や絵など) が変わったら、キットの版を上げる (zip は名前ごとに1年キャッシュされるので、同じ名前のままだと古い中身が配られる)。上げるときは `tools/build-kit.sh` の `VERSION`・`src/api/owners.ts` の `KIT_ZIP`・`kit/README.md` の見出しを同時に。
- 置き場所・URL・案内を変えるときは、start (`src/api/onboarding.ts`)・`docs/API.md`・`kit/README.md`・`tools/build-kit.sh`・`tools/deploy.sh` を同じ PR で直す。ずれは `test/kit-location.test.ts` が赤にする。

## 本番VMと認証情報

- 本番VMでは、認証情報が画面やツール出力に出うるコマンドを使わない。例: `git remote -v`、`git config -l`、`env`・`printenv`、`.env` や credentials ファイルの `cat`。
- 接続先を確かめたいときは伏せ字にする。例: `git remote get-url origin | sed -E 's#//[^@]*@#//***@#'`
- このリポジトリは公開なので、取得 (clone・pull) はトークンなしの `https://github.com/...` で行う。URLにトークンを埋め込まない。
- 誤って認証情報を出してしまったら、値をもう一度表示しない。「どのコマンドで・どこ (ログ・チャット・ファイル) に出たか」の事実と、「その認証情報を失効させたら止まる処理」をセットでリカさんに報告する。
