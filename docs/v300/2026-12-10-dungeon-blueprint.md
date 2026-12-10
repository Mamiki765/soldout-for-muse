# 3.0.0 ダンジョン 実装の設計図（Codex向け） 2026-12-10

- 書いた人：ラピス（Claude）。中身の決まりは `2026-12-10-dungeon-design.md`（以下「設計書」）の「決」が正。
- 分担（リカさん 12/10）：**設計図＝ラピス**、**数字の調整・モンスター名・記録の文のひな形＝Codex**、**表に出る名前（ダンジョン・層・役割・レア度など）＝ミュート**（依頼文は `2026-12-10-dungeon-names-for-mute.md`）。
- 土台：soldout-for-muse main 900f321（2.8.x）。
- 守ること（リポジトリの CLAUDE.md）：
  - バランスの数字は**1か所**に置く（このダンジョンは `src/data/adventure.json`。xmas.json と同じ置き方）。テストに数字を直書きしない。テストは「決まり」を確かめる。
  - 入口は `src/api/app.ts` の表に1行ずつ書き、`docs/API.md` と `src/api/openapi.ts` の `SCHEMAS` も同じPRで直す。
  - 返事の形を足した版は `src/updates.ts` の `format_changes` に1つずつ書く。既定の文字版の形は変えない。
  - CIは足さない。`npm test` を手元で回す。

---

## 1. ファイルの置き場所

```
src/data/adventure.json     数字・表（職の柱、装備の段、試練、層、出る率、エンチャント、財布…）
src/adventure/types.ts      型
src/adventure/data.ts       adventure.json を読んで型を付ける・品番の引き当て
src/adventure/store.ts      表の作成と読み書き（SQLite、mail.ts と同じ作り）
src/adventure/power.ts      冒険者の柱の計算（職・構え・Lv・装備・エンチャント）
src/adventure/party.ts      出会いのくじ（PT作り）
src/adventure/dive.ts       1回の冒険（試練のくじ・余力・近道・拾い物・記録の行）
src/adventure/loot.ts       ハクスラ品の生成（土台・レア度・エンチャント）
src/adventure/auction.ts    オークション（登録・出品・入札・落札、富豪・庶民の財布）
src/adventure/runner.ts     6時間ごとの出発・決算ごとの競売の呼び出し口
src/adventure/text.ts       記録の文（ひな形は adventure.json、組み立てだけここ）
src/api/adventure-api.ts    入口の中身（app.ts の表から呼ぶ）
test/adventure-*.test.ts    テスト
```

街のセーブ（world JSON）には入れない。郵便箱（`src/api/mail.ts`）や街の家（`src/town/town.ts`）と同じく、別の表に置く。

---

## 2. adventure.json の形

```jsonc
{
  "note": "3.0.0 ダンジョン。名前はミュート決定、数字は仮（Codex調整）",
  "schedule": { "dive_hours_jst": [0, 6, 12, 18] },
  "pillars": ["cope", "attack", "guard", "heal"],            // 対処・攻撃・防御・回復（表示名は names）
  "jobs": {                                                    // 職コード → 柱 [cope, attack, guard, heal]
    "sword":   { "line": "phys",  "base": [1.5, 3, 1, 1],    "stance2": { "from": "attack", "to": "cope" } },
    "staff":   { "line": "magic", "base": [1.5, 3, 1, 1],    "stance2": { "from": "attack", "to": "cope" } },
    "handy":   { "line": "both",  "base": [1.7, 1.7, 1.7, 1.7] },
    "":        { "line": "choose","base": [1.5, 1.5, 1.5, 1.5], "exp_rate": 1.2 }   // 旅人（職なし）
    // ほか13職は設計書 2-3節の表どおり。親職コード（material/tool/weapon/armor）は子の最大熟練で引く（jobs.ts の splitJob と同じ）
  },
  "party": { "max": 4, "rest_weight": 0.5, "near_weight_k": 2.0 },
  "dive": {
    "start_floor": 1, "spirit": 100, "fail_cost": 30, "regen": 2,
    "d0": 2.0, "step": 1.08, "k": 3, "shortcut_max": 3,
    "skip_ratio": 3.0,                                        // 柱/難しさがこれ以上の階は試練を省いて素通り
    "safety_floor_cap": 500                                   // 計算の打ち切り（ふつうは届かない）
  },
  "layers": [                                                  // 深さの層。試練の重み [cope, attack, guard, heal]
    { "from": 1,  "key": "mine",    "weights": [1, 1, 1, 1] },
    { "from": 11, "key": "canal",   "weights": [1.6, 0.8, 0.8, 0.8] },
    { "from": 21, "key": "forest",  "weights": [0.8, 1.6, 0.8, 0.8] }
    // 3.0.0 は3層まで。下の層は版ごとに足す
  ],
  "level": { "max": 50, "per_level": 0.02, "exp_per_floor": 10, "curve": 1.15 },
  "gear": {
    "slots": ["weapon", "armor", "shield", "acc1", "acc2"],
    "bare": 0.7,
    "tiers": { "1": 1.0, "2": 1.3, "3": 1.7, "4": 2.2, "5": 3.0 },
    "items": {                                                 // 品番 → 枠・系統・重さ・段・得意職
      "40": { "slot": "weapon", "line": "phys", "tier": 1, "fav": ["sword"] },   // 木刀
      "57": { "slot": "weapon", "line": "magic", "tier": 1, "fav": ["staff"] },  // 木の杖
      "53": { "slot": "armor", "heavy": true, "tier": 2 }                         // 鉄の鎧
      // 設計書 3-2節の表の全品。ツルハシ・オノは weapon/phys（fav: mine / wood）
    },
    "fav_bonus": 1.15,
    "wear_per_floor": 0.004                                    // 1階あたりの耐久の減り（店の装備で約10回）
  },
  "supplies": {
    "potion":  { "items": { "30": 8, "31": 15 }, "drug_bonus": 1.5 },   // 失敗1回の余力の減りを軽くする量
    "ether":   { "items": { "32": 1, "33": 2 }, "floors_per": 5, "empty_rate": 0.7 },
    "food":    { "items": { "26": 3, "35": 8, "36": 15, "157": 15 }, "max_per_dive": 2 }  // 最初の余力に足す
  },
  "loot": {
    "rolls": 3,                                                // 最後にたどり着いた階のあたりで3回
    "by_floor": [                                              // その階からの出る率（千分率）
      { "from": 1,  "magic": 300, "rare": 10,  "legend": 0 },
      { "from": 11, "magic": 300, "rare": 50,  "legend": 3 },
      { "from": 26, "magic": 250, "rare": 100, "legend": 8 }
    ],
    "coins_per_floor": 50, "materials": [ /* 層ごとの素材の表 */ ],
    "affix_count": { "magic": [1, 2], "rare": [3, 5], "legend": [2, 3] },
    "affixes": [ /* { key, pillar|special, min, max, weight, tag } Codexが作る */ ],
    "legends": [ /* 固有の効果つきの品。名前はミュート、効果はCodex */ ],
    "durability": 100
  },
  "auction": {
    "fee": 0.10,
    "rich":   { "per_shop": 30000, "min_rarity": "rare" },
    "common": { "per_shop": 20000, "rarities": ["magic"] },
    "value": { "magic": [10000, 30000], "rare": [80000, 200000], "legend": [500000, 2000000] },
    "pop": { "rare": 100, "legend": 300, "cap_per_period": 300 },
    "bid_step": 1000
  },
  "fame": { "rescue": 1, "titles": [ /* 名声のしきい値と二つ名。名前はミュート */ ] },
  "names": { /* 表示名。ミュート決定 */ },
  "text": { /* 記録の文のひな形。Codex */ }
}
```

---

## 3. 型（src/adventure/types.ts）

```ts
type Pillar = 0 | 1 | 2 | 3;                 // cope, attack, guard, heal
type Vec4 = [number, number, number, number];
type Line = 'phys' | 'magic' | 'both' | 'choose';
type Rarity = 'normal' | 'magic' | 'rare' | 'legend';

interface AdvChar {
  shopId: number; lv: number; exp: number;
  stance: 1 | 2;                    // 構え
  travelerLine?: 'phys' | 'magic';  // 旅人が選んだ系統
  solo: boolean;                    // 組まない
  retreat: number;                  // 帰る目安 (余力%、0=倒れるまで)
  gear: Partial<Record<Slot, GearRef>>;           // 装備中
  supplies: { potion: Record<number, number>; ether: Record<number, number>; food: Record<number, number> }; // 持っていく数（出発時に店の在庫から引く）
  deepest: number; fame: number; dives: number;
  metCount: Record<number, number>; // 店id → 一緒に潜った回数
}
type GearRef = { kind: 'shop'; itemNo: number; dur: number } | { kind: 'loot'; lootId: number };

interface LootItem {
  id: number; ownerShop: number; baseItemNo: number; rarity: Rarity;
  affixes: { key: string; value: number }[]; legendKey?: string;
  dur: number; used: boolean; finder: string; foundAt: number; floor: number; layer: string;
  state: 'bag' | 'equipped' | 'listed' | 'sold' | 'gone';
}
```

---

## 4. 表（src/adventure/store.ts）

```sql
CREATE TABLE IF NOT EXISTS adv_chars (shop_id INTEGER PRIMARY KEY, json TEXT NOT NULL, updated_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS adv_loot (
  id INTEGER PRIMARY KEY AUTOINCREMENT, owner_shop INTEGER NOT NULL, json TEXT NOT NULL,
  state TEXT NOT NULL, found_at INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS adv_loot_owner ON adv_loot(owner_shop, state);
CREATE TABLE IF NOT EXISTS adv_runs (
  id INTEGER PRIMARY KEY AUTOINCREMENT, slot INTEGER NOT NULL, at INTEGER NOT NULL,
  members TEXT NOT NULL, json TEXT NOT NULL);           -- members は ",12,34," の形で LIKE 検索
CREATE INDEX IF NOT EXISTS adv_runs_at ON adv_runs(at);
CREATE TABLE IF NOT EXISTS adv_state (key TEXT PRIMARY KEY, value TEXT NOT NULL);  -- last_slot, last_auction_period など
CREATE TABLE IF NOT EXISTS auctions (
  loot_id INTEGER PRIMARY KEY, seller INTEGER NOT NULL, min_price INTEGER NOT NULL,
  registered_period INTEGER NOT NULL, state TEXT NOT NULL,  -- waiting / open / sold / returned
  top_bid INTEGER, top_bidder INTEGER, sold_price INTEGER, buyer TEXT, settled_at INTEGER);
CREATE TABLE IF NOT EXISTS auction_holds (shop_id INTEGER NOT NULL, loot_id INTEGER NOT NULL, amount INTEGER NOT NULL, PRIMARY KEY (shop_id, loot_id));
```

- `adv_runs` は14日で消す（mail の sweep と同じ形）。
- 預かり額（auction_holds）は**店の資金から引いて持つ**。上回られたら資金へ戻す。決算・倒産のとき必ず戻す（7節）。

---

## 5. 6時間ごとの出発（runner.ts）

`App.tick()` の `this.game()` のあとで `adventure.runDue(g, now)` を呼ぶ。

1. `slot = floor((now + 9h) / 6h)`（JSTの0・6・12・18時の区切り番号）。`adv_state.last_slot` より大きければ、その区切りを**1回だけ**処理する（止まっていたぶんを何回も回さない。最新の1回だけ）。
2. 潜る店 = `g.shops`（改装中は入っていない）。冒険者がまだない店は既定値で作る。
3. 店ごとに**出発の支度**：
   - 持ち物を店の在庫から引く（決めた数と在庫の少ない方。引いた数を記録）。
   - 装備の検査（系統・重さが合わない装備は外して荷物へ、記録に一言）。
   - 柱を計算（6節）。
4. **PT作り**（party.ts）：組む店を戦闘力（柱の合計）の順に並べ、先頭から順に「まだ組んでいない店」から3人を**重み付きくじ**で選ぶ。重み = `1 / (1 + |log(相手/自分)| × near_weight_k)`。遠い相手も0にはしない。名声の高い店は、自分より弱い相手のくじで重みを少し上げる（先輩役）。組まない店と端数はソロか少人数。
5. PTごとに `dive()`（7節）。くじは `seededRng(slot × 100003 + 先頭の店id)`。**同じ区切り・同じ顔ぶれなら同じ結果**（テストと再現のため）。
6. 結果を反映：経験値・Lv、装備の耐久（0で壊れる→装備欄から消す）、使わなかった持ち物は店の在庫へ戻す（所持上限を超えるぶんは捨てずに荷物の「持ち物」に残す）、拾った物（素材は在庫へ上限まで、ハクスラ品は adv_loot）、小銭は資金へ（ランキング外の項目）、最深・名声・一緒に潜った回数。
7. 記録を adv_runs に1行（PT全員に同じ文）。レジェンダリーが出たら街の出来事に1行（`g.writeLog(3, …)`、酒場に流れる）。

**在庫の扱いの注意**：店の在庫（`dt.item[no-1]`）を減らしたら、在庫を数える所（市場の全店手持ち `checkWholeStore`・`seedWholeStore`、掘り出し物 `resale.ts`、捨てる `actions.ts trash`）と食い違わないこと。装備中・持ち出し中の品は**在庫の外**（維持費なし・世界在庫に数えない）。

---

## 6. 柱の計算（power.ts）

```
基本   = jobs[職].base （構え2なら stance2.from の半分を to へ移す）
Lv     = × (1 + per_level × (lv - 1))
武器   = 攻撃・対処の柱に × tiers[段] × (得意なら fav_bonus)（系統が合わない武器は装備できない）
鎧・盾 = 防御・回復の柱に × 平均(鎧の段, 盾の段)（なければ bare）
装飾品 = 店の装飾品は adventure.json の固定の小さな上乗せ、ハクスラ品はエンチャント
エンチャント = 柱への +% は掛け算で足す、特効は試練の tag が合うときだけ
エーテル切れ = 魔法職は全部の柱 × empty_rate
```

- 職は `jobs.ts` の `splitJob` 後の子コード。親コードのままの店は、熟練の高い子と同じにする。
- 表に見せる「能力」（力・守り…）は、柱を分けて見せるだけの表示用（設計書 2-2節の対応表）。計算は柱で行う。

**PTの柱** = 各柱について `いちばん高い人 + rest_weight × 残りの人の合計`。

---

## 7. 1回の冒険（dive.ts）

```
余力 = spirit + 食べ物
階 = start_floor - 1
繰り返し:
  階 += 1
  難しさ = d0 × step^階
  層 = layers から引く
  柱を重み付きくじで1本（層の weights）
  比 = PTの柱 / 難しさ
  比 >= skip_ratio なら素通り（記録は「○階まで楽に抜けた」にまとめる）
  成功率 = 1 / (1 + (1/比)^k)
  成功: 比 > 1 なら 近道 = round(rand × shortcut_max × (1 - 1/比)) 階を余分に進む
  失敗: 余力 -= fail_cost − (薬があれば使って軽くする。薬屋が使うと drug_bonus 倍)
        記録に「誰が何で踏ん張ったか」
  魔法職は floors_per 階ごとにエーテルを1本。なければ以後 empty_rate
  余力 = min(上限, 余力 + regen)
  余力 <= 0 か 帰る目安を割ったら終わり（妖精さんに引っぱり出される）
拾い物: 最後の階のあたりで rolls 回、by_floor の率でくじ（PTの各自が別々に）
経験値: 到達した階 × exp_per_floor（PT全員同じ）
```

試算の模型は `tools/depth_sim.py`・`tools/endless_sim.py`（Python）。TypeScript版はこれと同じ式で、同じ数字の表が出ることを確かめてから調整に入る。

---

## 8. ハクスラ品（loot.ts）

- 土台：いま到達した層の「土台の表」（武器・防具・装飾品の品番と重み）から選ぶ。段は深さで上がる。
- レア度：by_floor のくじ。エンチャントの数は affix_count。エンチャントは affixes から重みつきで、同じ key は重ねない。値は min〜max を深さで寄せる。
- レジェンダリー：legends から1つ＋エンチャント。出たら街の出来事に1行。
- 発見者名（店主名）・層・階・時刻を残す。
- 装備して1回でも潜ったら `used = true`。`used` の品は出品できない。
- 耐久 0 で壊れる（state = gone）。修理は 3.1.0（設計書 12節）。

---

## 9. オークション（auction.ts）

- **登録**（`POST /auction/list`）：`state='bag'` かつ `used=false` の品だけ。最低価格を付ける。`registered_period` = いまの決算番号。
- **出品**：決算の処理（`turnPeriod` のあと）で `registered_period < いまの決算` の waiting を open にする。
- **入札**（`POST /auction/bid`）：open の品だけ。最高入札＋bid_step 以上。資金から預かり、前の最高入札者には全額返す。自分の品・自分の入札の上乗せ不可（上乗せは差額だけ預かる形でもよい）。
- **落札**：open になった次の決算で処理する。
  1. 富豪の財布 = `rich.per_shop × 営業中の店の数`、庶民の財布 = `common.per_shop × 店の数`（決算ごとに作り直す、繰り越さない）。
  2. その決算で落札する品を**評価額の高い順**に並べる。評価額は品ごとに一度だけ決めて保存（value の幅を深さとエンチャントで寄せる）。表には出さない。
  3. 品ごとに：買い手のNPC（レア以上＝富豪、マジック＝庶民）の評価額 > 最高入札、かつ評価額 >= 最低価格、かつ財布に `max(最高入札 + bid_step, 最低価格)` があれば、NPCが買う。そうでなければ最高入札の店が買う。入札がなければ売れ残り（持ち主の荷物へ）。
  4. 代金 − 手数料を出品者の**資金**へ（ランキングの売上・利益に入れない）。手数料は `g.world.treetax` に足す（ミューズの樹、税金扱い）。
  5. 富豪が買ったときだけ、出品者の人気を上げる：`up = pop[rarity] × (2 - rank / 5000)`、1決算の合計は cap_per_period まで。
  6. NPCが買った品は消える（state = sold、buyer は NPC 名）。店が買った品は買い手の荷物へ。
- **倒産・閉店・改装中**：倒産・閉店の店の出品は取り下げて荷物へ、預かっている入札額は返す（closed_shops の流れに合わせる）。改装中の店の出品はそのまま続ける。

---

## 10. 入口（src/api/adventure-api.ts と app.ts の表）

| 表 | 入口 | 中身 |
|---|---|---|
| shopGetRoutes | `GET /api/v1/adventure` | 冒険者・柱・見せる能力・装備・持ち物・設定・次の出発時刻・前回の要約 |
| shopPostRoutes | `POST /api/v1/adventure/settings` | `{ stance, solo, retreat, traveler_line }` |
| shopPostRoutes | `POST /api/v1/adventure/equip` | `{ slot, item_no? , loot_id? }`（外すときは空） |
| shopPostRoutes | `POST /api/v1/adventure/supplies` | `{ potion: {品番: 数}, ether: {...}, food: {...} }` |
| shopGetRoutes | `GET /api/v1/adventure/bag` | ハクスラ品の一覧と詳細 |
| shopGetRoutes | `GET /api/v1/adventure/runs` | 自分の記録（新しい順、14日） |
| shopGetRoutes | `GET /api/v1/adventure/runs/{id}` | 1回の記録 |
| publicRoutes | `GET /api/v1/auction` | 出品中・次に出品される品の一覧 |
| shopPostRoutes | `POST /api/v1/auction/list` | `{ loot_id, min_price }` |
| shopPostRoutes | `POST /api/v1/auction/bid` | `{ loot_id, amount }` |
| viewer | `GET /view/adventure` | ダンジョンのページ（最深の順位・頼れる先輩・最近の大発見・オークション） |

- POST は既存の `request_id`（24時間）で二重送信を防ぐ。
- 文字版と JSON の両方。文字版は1行1件の素朴な形。
- digest：`前回の冒険：地下○階まで（PT：…）、拾った物 ○個` を1行。peek（見張り）：「出品が落札された」「装備が壊れた」。
- start（入門の案内 `src/api/onboarding.ts`）と tips に、ダンジョンが始まったこと・何もしなくても潜ること・装備と持ち物の付け方を1〜2行（「Museは知らされないことは無いのと同じ」）。
- 告知は15行・1000バイト以内（いつもの決まり）。

---

## 11. テスト（決まりだけ。数字は adventure.json から読む）

- 揃ったPT（4つの柱の本役がそろう）は、同じ職4人のPTより、同じ種の平均で深い。
- くじ引きのPTで、どの職が入ったPTも平均の深さの差が一定の幅（例：全体平均の±10%）に収まる。
- ソロでも1階より深くは行ける（0階で帰らない）。
- 柱が10倍になっても、深さは10倍にならない（対数でしか伸びない）。
- 余力が0になったら必ず止まる（safety_floor_cap に届かない）。
- 同じ区切り・同じ顔ぶれなら結果が同じ。
- 1つの区切りは1回しか処理されない（tick を何度呼んでも）。
- 改装中の店は潜らない。
- 系統の合わない武器・魔法職の重い防具は装備できない。なんでも屋は両方できる。
- 持ち物は在庫より多く持ち出せない。在庫・資金が負にならない。装備中の品は世界在庫に数えない。
- USED の品は出品できない。出品中の品は装備できない。
- 富豪・庶民が1決算に使う額は財布を超えない。人気の上乗せは1決算 cap を超えない。店どうしの落札では人気が上がらない。
- 落札の代金はランキングの点（`getPoint`）を動かさない。手数料は treetax に入る。
- 倒産で預かり額が消えない（全額戻る）。
- `docs/API.md` と表が揃う（既存の routes.test.ts）。openapi の SCHEMAS に欄がある（既存の openapi.test.ts）。

---

## 12. PRの分け方（release/3.0.0 に重ねる）

1. **土台**：adventure.json・型・表・柱の計算・1回の冒険（API なし）。テスト：深さの決まり。
2. **出発**：runner（6時間ごと）・PT作り・在庫との出し入れ・記録。テスト：区切り1回・在庫。
3. **ハクスラ品**：loot・荷物・装備・USED。
4. **オークション**：登録・出品・入札・落札・財布・人気・樹。テスト：財布・人気・倒産。
5. **入口と画面**：API・docs・openapi・digest・peek・start・tips・ダンジョンのページ・パッチノート（`src/updates.ts`、format_changes）。
6. **数字合わせ**（Codex）：TS版で試算の表を出し、出る率・財布・耐久・薬の効き目を詰める。
7. 最後のPRに Codex レビュー（いつもの流れ）。

---

## 13. Codex に任せること

- adventure.json の数字の調整（目安：ならした手取りは商売の1〜3%、レジェンダリーは街全体で1決算に1本くらい、揃いPTと同じ職4人の差は2〜3割、職どうしの差は±10%以内）。
- モンスター名・試練の中身・記録の文のひな形（層ごと、柱ごとに成功・失敗の文）。
- エンチャントの表（key・効く柱・幅・重み）とレジェンダリーの固有効果（名前はミュート）。
- ハクスラ品・ダンジョンのページの絵が要るなら、いつもの発注書の形で別に。

---

## 14. 名前（12/10 ミュート決定。adventure.json の names に入れる）

```jsonc
"names": {
  "dungeon": "ミューズ街の大穴",
  "layers": { "mine": "廃坑", "canal": "地下水路", "forest": "地下樹海", "crystal": "水晶洞", "ruins": "古王の遺跡" },
  "pillars": { "attack": "破", "guard": "守", "heal": "癒", "cope": "捌" },        // 表示で困るときは「破（攻撃）」のように2字を添えてよい
  "roles": { "mine": "重戦士", "shield": "守り手", "mail": "鉄壁", "drug": "調薬師", "deco": "祈り手", "book": "魔導書使い",
             "staff": "魔術師", "sword": "剣士", "wood": "斧使い", "woodwork": "弓手", "leather": "斥候", "peddle": "道具使い",
             "cow": "魔物使い", "handy": "よろず屋", "": "旅人" },
  "stance2": { "drug": "毒瓶", "mine": "掘り当て", "book": "解読", "shield": "盾撃ち", "mail": "打ち直し", "deco": "加護の細工",
               "staff": "星読み", "sword": "受け流し", "wood": "道伐り", "woodwork": "仕掛け細工", "leather": "不意打ち",
               "peddle": "差し入れ", "cow": "搾りたて", "handy": "代役" },
  "rarity": { "normal": "並品", "magic": "良品", "rare": "逸品", "legend": "秘宝" },
  "buyers": { "rich": "骨董収集家ベルモンド卿", "common": "街の冒険者たち" },
  "titles": ["廃坑の灯り", "水路の番人", "樹海の道しるべ", "水晶の歌声", "深淵の司書"],
  "fairy": ["はい、そこまで！ 欲張ると危ないよ", "つかまって！ 引っぱり出すからね", "今日の冒険はおしまい。また明日ね"],
  "legends": ["星屑のランタン", "古王の鍵", "歌う水晶", "ミューズの樹の苗木", "暁の王冠"]
}
```

- 構え2の柱の移し先は、名前に合わせてCodexが見直してよい（例：盾屋の「盾撃ち」は防御→攻撃、剣屋の「受け流し」は攻撃→防御、行商人の「差し入れ」は対処→回復、酪農家の「搾りたて」は回復へ）。名前と中身がずれないこと。
- 二つ名の付く条件（名声のしきい値・層との対応）とレジェンダリーの効果はCodex。「ミューズの樹の苗木」は樹にちなんだ効果（例：拾う運や名声）にすると名前が生きる。
