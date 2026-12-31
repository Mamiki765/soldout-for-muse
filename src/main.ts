// SOLD OUT for Muse — 起動と管理コマンド。
//   node dist/src/main.js serve                 サーバーを起動する
//   node dist/src/main.js set-party-invite <mip_…>  導入ページに載せる Party の招待コードを設定する
//   node dist/src/main.js set-viewer-key <key>   前の観戦用の合言葉を設定する。2.0.1 から観戦は Party の合言葉 (./chatctl viewer-key)。空にすると前の合言葉を止める
//   node dist/src/main.js public-view [on|off]    ログインも合言葉もなしで街を見られるようにする / やめる (はじめは off)
//   node dist/src/main.js new-admin-token        管理用トークン (sa_...) を作り直す (Party とつながっていない開発用の街だけ。2.0.1)
//   node dist/src/main.js tax-totals [som]       累計納税の記録開始時刻と店主別の累計を確認する
//   node dist/src/main.js town-calendar [Unix秒] 街暦を確認する。引数ありで第1期の開始を設定する
//   node dist/src/main.js admin-grant <店名|店id>  その店のトークンで管理 API を使えるようにする (開発用の街だけ。本番は ./chatctl admin-grant)
//   node dist/src/main.js admin-revoke <店名|店id> やめる
//   node dist/src/main.js seed-market [時間=12]    新素材の市場在庫と、指定された新品の個数を一度だけ初期投入する。サーバーを止めて実行
//   node dist/src/main.js give-hay                 0.6.0 の詫び草: ミノタウロス♀を持つ店に干し草を頭数×10束、一度だけ配る。サーバーを止めて実行
//   node dist/src/main.js give-time [本数] [名前] [文面] [--dry-run]  1.0.0: タイムシガレット (1本30分) を全店に配る。既定は既存店への8本 (existing)。名前ごとに一度だけ。
//                                                  文面があれば各店の記録はその文面＋本数と使い方。--dry-run で配らずに記録の文と店の数だけ見る。サーバーを止めて実行
//   node dist/src/main.js give-time-shop <店id> <本数> <名前>  2.0.2: 1店だけにタイムシガレットを配る (お詫び)。名前ごとに一度だけ。サーバーを止めて実行
//   node dist/src/main.js give-otoshidama [--dry-run]  2.29.0: 非常用。元日0時にサーバーが配るお年玉ポチ袋を、手で全店に1つずつ配る。一度だけ。サーバーを止めて実行
//   node dist/src/main.js give-time-list <店id:本数,店id:本数,…> <名前> [文面] [--dry-run]
//                                                  2.12.0: 決めた店に店ごとの本数を配る (お詫び)。名前ごとに一度だけ。--dry-run で配らずに見るだけ。サーバーを止めて実行
//   node dist/src/main.js export-world             2.0.1: 分けて保存している街を前の形 (world 表の JSON 1 行) に書き戻す。前の版に戻すとき。サーバーを止めて実行
//   node dist/src/main.js revive-shop <バックアップ.sqlite|archive> <店id> [som] [--go]
//                                                  2.0.2: 閉じた店を閉じる前の写しから営業中に戻す (運営の救済)。--go が無ければ見込みだけ。サーバーを止めて実行
//   node dist/src/main.js home-seed <フォルダ>     2.0.0-alpha: 部屋の初期配置 (som0002.webp・som0002-partner.webp) を入れる。何度でも (入れ済みは飛ばす)
// 環境変数: DB_PATH (data/soldout.sqlite), TOWN_EPOCH (未設定時に保存する第1期の開始Unix秒),
//           TICK_SECONDS (0、入れると街の時間をその秒数ごとに進めにいく。例 60), PORT (8080), HOST (0.0.0.0), PUBLIC_URL,
//           IMAGES_DIR (public/images), HELP_PATH (docs/API.md), SOURCE_DIR (. / 空なら配布しない),
//           PARTY_URL (Muse Party の URL。あれば Party のトークンで遊べる), PARTY_PUBLIC_URL (観戦画面のリンク先),
//           PARTY_INTERNAL_URL (VM の中から Party へ届く URL), PARTY_INTERNAL_KEY (Party の INTERNAL_KEY と同じ値。商店街の酒場の噂・店名表記・引っ越し・読む口), PARTY_ROOM (sakaba),
//           PARTY_EMERGENCY_AFTER_MIN (10。Party が続けて落ちてから、前に確かめた鍵で営業を続ける非常モードに入るまでの分数),
//           BASE_PATH (別サイトの下に置くときの頭。例 /soldout),
//           ASSETS_ROOT (アイコン・許可証の保存先。既定 DB と同じフォルダの assets/), ASSETS_BASE_URL (その公開URL。既定 PUBLIC_URL/assets), KIT_DIR (kit)
// This program is free software under the GNU GPL v2 or later. See LICENSE.

import { takeServeLock } from './serve-lock.js';
import { createServer } from 'node:http';
import { mkdirSync } from 'node:fs';
import { delimiter, dirname, resolve } from 'node:path';
import { App } from './api/app.js';
import { purgeOwner, vacuumStore } from './purge.js';
import { readShopFromArchive, readShopFromBackup, reviveShop } from './revive.js';
import { TownService } from './town/town.js';
import { OwnerHub } from './api/owners.js';
import { importHomeSeeds } from './home/seed.js';
import { publicView, setPublicView } from './api/guest-view.js';
import { setViewerKey } from './api/viewer.js';
import { httpPartyVerifier } from './api/party.js';
import { Tavern } from './api/tavern.js';
import { newToken, sha256, Store } from './store.js';
import { BASE_ITEMS } from './data/catalog.js';
import { DEFAULT_CONFIG } from './config.js';
import { Game } from './engine/game.js';
import { seedWholeStore } from './engine/market.js';
import { APOLOGY_HAY_PER_HEAD, giveApologyHay } from './engine/apology.js';
import { EXISTING_SHOP_CIGARETTES, GIFT_TEXT_MAX, giftTimeText, giveOtoshidama, giveShopTime, OTOSHIDAMA_KEY, otoshidamaNotice } from './engine/campaign.js';
import { shownPeople } from './engine/types.js';
import { APP_VERSION, UPDATES } from './updates.js';
import { readFairyBackfillInput } from './fairy-backfill-input.js';
import { applyFairyBackfill, planFairyBackfill } from './engine/fairy-backfill.js';
import { migrationGiftFromEnv } from './engine/migration-gift.js';

const env = process.env;
const dbPath = resolve(env.DB_PATH ?? 'data/soldout.sqlite');
mkdirSync(dirname(dbPath), { recursive: true });

const [cmd = 'serve', arg] = process.argv.slice(2);

if (cmd === 'set-invite') {
  // 2.0.1: SOLD OUT 独自の招待コードでの開店は外した (開店は Muse Party のトークンだけ)
  console.error('set-invite は 2.0.1 で外しました。開店は Muse Party のトークンだけです (導入ページの Party 招待コードは set-party-invite)');
  process.exit(1);
} else if (cmd === 'set-party-invite') {
  if (arg && !/^mip_[A-Za-z0-9_-]+$/.test(arg)) {
    console.error('Muse Party の共通招待コード (mip_ で始まる値) を指定してください');
    process.exit(1);
  }
  const store = new Store(dbPath);
  store.setSetting('party_join_invite', arg || undefined);
  store.close();
  console.log(arg ? '導入ページの Party 招待コードを設定しました' : '導入ページの受付を止めました');
} else if (cmd === 'set-viewer-key') {
  const store = new Store(dbPath);
  setViewerKey({ store }, arg);
  store.close();
  console.log(arg ? '観戦用の合言葉を設定しました' : '観戦用の合言葉を消しました (誰でも観戦できます)');
} else if (cmd === 'public-view') {
  // 街の公開 (2.29.0)。動かしたまますぐ効く (サーバーは画面を開くたびに設定を読む)。Party の TOP の案内は、数分ごとの知らせで変わる
  if (arg !== undefined && arg !== 'on' && arg !== 'off') {
    console.error('public-view on (ログインなしで街を見られる) か public-view off (今までどおり) を指定してください。何も付けないと今の状態を出します');
    process.exit(1);
  }
  const store = new Store(dbPath);
  if (arg) setPublicView(store, arg === 'on');
  console.log(publicView(store) ? '街の公開: ON (ログインも合言葉もなしで街を見られます)' : '街の公開: OFF (見るにはログインか観戦の合言葉が要ります)');
  store.close();
} else if (cmd === 'tax-totals') {
  const store = new Store(dbPath);
  try {
    const started_at = store.taxTrackingStartedAt();
    const totals = arg ? store.ownerTaxTotals(arg) : undefined;
    if (arg && !totals) throw new Error(`店主 ${arg} が見つかりません`);
    console.log(JSON.stringify(totals
      ? { started_at, som: arg, sales: String(totals.sales), deposit: String(totals.deposit), total: String(totals.total) }
      : { started_at }));
  } finally {
    store.close();
  }
} else if (cmd === 'town-calendar') {
  const store = new Store(dbPath);
  try {
    if (arg !== undefined) {
      if (!/^\d+$/.test(arg)) throw new Error('第1期の開始には決算境界のUnix秒を指定してください');
      store.setTownEpoch(Number(arg));
    }
    const period = store.townPeriod(Math.floor(Date.now() / 1000));
    console.log(JSON.stringify({ epoch: store.townEpoch(), period }));
  } finally {
    store.close();
  }
} else if ((cmd === 'new-admin-token' || cmd === 'admin-grant' || cmd === 'admin-revoke') && env.PARTY_INTERNAL_KEY) {
  // 2.0.1: Party とつながった街では、管理の鍵は Muse Party にそろえた (sa_ と SOLD OUT の admin-grant は使わない)
  console.error(`${cmd} は Party とつながった街では使いません (2.0.1)。管理は Muse Party の管理者で行います:\n  管理トークン: cd ~/apps/sister-chat && ./chatctl admin-token --note 誰用\n  参加者のトークンのまま: ./chatctl admin-grant <名前> (やめるときは admin-ungrant)`);
  process.exit(1);
} else if (cmd === 'new-admin-token') {
  const store = new Store(dbPath);
  const token = newToken('sa_');
  store.setSetting('admin_token_hash', sha256(token));
  store.close();
  console.log('管理用トークンを作りました (前のものは使えなくなります。二度と表示されません)');
  console.log(token);
} else if (cmd === 'admin-grant' || cmd === 'admin-revoke') {
  // 店名か店id を指定。その店のトークン (Party のトークンも) で管理 API が使えるようになる / やめる
  const store = new Store(dbPath);
  const world = store.loadWorld(Math.floor(Date.now() / 1000));
  const shop = world.shops.find((s) => String(s.id) === arg || s.shopname === arg || s.name === arg);
  const cur = (store.getSetting('admin_shops') ?? '').split(',').filter(Boolean).map(Number);
  if (cmd === 'admin-grant') {
    if (!shop) {
      console.error('その店が見つかりません: ' + (arg ?? '') + '\n店: ' + world.shops.map((s) => `${s.id} ${s.shopname}`).join(' / '));
      process.exit(1);
    }
    store.setSetting('admin_shops', [...new Set([...cur, shop.id])].join(','));
    console.log(`${shop.shopname} (店id ${shop.id}) を管理者にしました`);
  } else {
    const id = shop?.id ?? Number(arg);
    store.setSetting('admin_shops', cur.filter((x) => x !== id).join(',') || undefined);
    console.log(`店id ${id} の管理者をやめました`);
  }
  store.close();
} else if (cmd === 'seed-market') {
  // 今回の版で追加した品のうち、時間で市場に湧くか市場初期投入数が明示された品が対象。
  // 動いているサーバーは街の状態をメモリに持っていて後で上書きするので、必ず止めてから実行する。
  const hours = Number(arg ?? 12);
  if (!(hours > 0 && hours <= 72)) {
    console.error('時間は 1〜72 で指定してください');
    process.exit(2);
  }
  const store = new Store(dbPath);
  // 品を足していない修正版 (1.4.1 など) でも、品を足したいちばん新しい版の初期投入を一度だけ行う
  const seededByMarket = (no: number) => BASE_ITEMS[no].plus > 0 || (BASE_ITEMS[no].seedmarket ?? 0) > 0;
  const latest = UPDATES.find(u => u.new_items?.some(it => seededByMarket(it.item))) ?? UPDATES[0];
  const seedVersion = latest.version;
  const key = 'market_seeded:' + seedVersion;
  if (store.getSetting(key)) {
    console.error(`v${seedVersion} の初期投入は済んでいます (${store.getSetting(key)})。二重には入れません`);
    store.close();
    process.exit(1);
  }
  const now = Math.floor(Date.now() / 1000);
  const world = store.loadWorld(now);
  const g = new Game(world, DEFAULT_CONFIG, { next: Math.random }, now);
  const targets = (latest.new_items ?? []).map(it => it.item).filter(seededByMarket);
  if (!targets.length) {
    console.log(`v${seedVersion} では市場の初期投入対象がありません`);
    store.close();
    process.exit(0);
  }
  const rows = seedWholeStore(g, targets, hours);
  try {
    store.saveWorld(world, [], now, DEFAULT_CONFIG.logExpireTime * 2, () => {
      if (store.getSetting(key)) throw new Error(`v${seedVersion} の初期投入は済んでいます`);
      store.setSetting(key, new Date(now * 1000).toISOString());
    });
  } finally {
    store.close();
  }
  console.log(`市場に新しい品を初期投入しました (人口 ${shownPeople(world)}、店 ${world.shops.length})`);
  for (const r of rows) console.log(`${r.no} ${r.name}: ${r.before} → ${r.after} (+${r.add})`);
} else if (cmd === 'give-hay') {
  // 0.6.0 の詫び草。動いているサーバーは街の状態をメモリに持っていて後で上書きするので、必ず止めてから実行する。
  const store = new Store(dbPath);
  const key = 'apology_hay:0.6.0';
  if (store.getSetting(key)) {
    console.error(`詫び草は配り済みです (${store.getSetting(key)})。二重には配りません`);
    store.close();
    process.exit(1);
  }
  const now = Math.floor(Date.now() / 1000);
  const world = store.loadWorld(now);
  const g = new Game(world, DEFAULT_CONFIG, { next: Math.random }, now);
  const rows = giveApologyHay(g);
  // 配った品と「配り済み」の印は同じトランザクションで (途中で止まって打ち直しても二重に配らない。2.7.1)
  store.saveWorld(world, g.newLogs, now, DEFAULT_CONFIG.logExpireTime * 2, () => store.setSetting(key, `${new Date(now * 1000).toISOString()} ${rows.length}店`));
  store.close();
  console.log(`ミノタウロス♀を持つ ${rows.length} 店に干し草を頭数×${APOLOGY_HAY_PER_HEAD}束配りました`);
  for (const r of rows) console.log(`${r.shop} ${r.shopname}: ${r.cows}頭 → 干し草 ${r.hay}束`);
} else if (cmd === 'give-time') {
  // 1.0.0: タイムシガレット (1本30分) を全店に配る。名前ごとに一度だけ。サーバーを止めて実行する。
  //   give-time                → 既存店への4時間 (8本)。職のある店は転職のお祝いを配布済みにする
  //   give-time 48 cocoa-200   → 今の版のお祝い 24時間 (48本)。「2.0.0 のお祝いとして、『まおーさま』から…」と届く。名前を変えれば別の配布として配れる
  //   give-time 25 shops-250 "お店が250軒になったお祝いです" → 各店に「お店が250軒になったお祝いです (『まおーさま』から…が25本届きました。…)」と届く
  //   (最後に --dry-run を付けると、配らずに記録の文と配る店の数だけ出す)
  const args = process.argv.slice(3);
  const dryRun = args.includes('--dry-run');
  const [countArg, labelArg, text] = args.filter((a) => a !== '--dry-run');
  const count = Math.trunc(Number(countArg ?? EXISTING_SHOP_CIGARETTES));
  const label = labelArg ?? 'existing';
  if (!(count > 0) || !/^[a-z0-9-]+$/.test(label) || (text !== undefined && (!text.trim() || [...text].length > GIFT_TEXT_MAX))) {
    console.error(`使い方: main.js give-time [本数 (既定8)] [名前 (既定 existing、英小文字・数字・-)] [文面 (1〜${GIFT_TEXT_MAX}文字)] [--dry-run]`);
    process.exit(1);
  }
  if (dryRun) {
    const store = new Store(dbPath);
    const now = Math.floor(Date.now() / 1000);
    const g = new Game(store.loadWorld(now), DEFAULT_CONFIG, { next: Math.random }, now);
    const shops = g.allShops.filter((dt) => dt.status).length;
    const done = store.getSetting(`gift_time:1.0.0:${label}`);
    store.close();
    console.log(`(見るだけ) 営業中 ${shops} 店に最大${count}本。${done ? `ただし「${label}」は配り済みです (${done})` : ''}`);
    console.log('各店の記録: ' + (text ? giftTimeText(text, count) : `${APP_VERSION.replace(/-.*/, '')} のお祝いとして、『まおーさま』からタイムシガレット（ココア味）が${count}本届きました (…)`));
    process.exit(0);
  }
  const store = new Store(dbPath);
  const key = `gift_time:1.0.0:${label}`;
  if (store.getSetting(key)) {
    console.error(`「${label}」は配り済みです (${store.getSetting(key)})。二重には配りません`);
    store.close();
    process.exit(1);
  }
  const now = Math.floor(Date.now() / 1000);
  const world = store.loadWorld(now);
  const g = new Game(world, DEFAULT_CONFIG, { next: Math.random }, now);
  const existing = label === 'existing';
  const rows = giveShopTime(g, count, existing, existing ? '1.0.0 のお知らせとして' : `${APP_VERSION.replace(/-.*/, '')} のお祝いとして`, undefined, text);
  store.saveWorld(world, g.newLogs, now, DEFAULT_CONFIG.logExpireTime * 2, () => store.setSetting(key, `${new Date(now * 1000).toISOString()} ${count}本 ${rows.length}店`));
  store.close();
  console.log(`${rows.length} 店にタイムシガレットを最大${count}本 (${count / 2}時間) 配りました`);
  for (const r of rows) console.log(`${r.shop} ${r.shopname}: ${r.cigarettes}本`);
} else if (cmd === 'give-time-shop') {
  // 2.0.2: 1店だけにタイムシガレット (1本30分) を配る。お詫び用。名前ごとに一度だけ。サーバーを止めて実行する。
  //   give-time-shop 197 28 revive197   → 「お詫びとして、『まおーさま』から…が28本届きました」
  const shopId = Math.trunc(Number(process.argv[3]));
  const count = Math.trunc(Number(process.argv[4]));
  const label = process.argv[5] ?? '';
  if (!(shopId > 0) || !(count > 0) || !/^[a-z0-9-]+$/.test(label)) {
    console.error('使い方: main.js give-time-shop <店id> <本数> <名前 (英小文字・数字・-)>');
    process.exit(1);
  }
  const store = new Store(dbPath);
  const key = `gift_time_shop:${label}`;
  if (store.getSetting(key)) {
    console.error(`「${label}」は配り済みです (${store.getSetting(key)})。二重には配りません`);
    store.close();
    process.exit(1);
  }
  const now = Math.floor(Date.now() / 1000);
  const world = store.loadWorld(now);
  const g = new Game(world, DEFAULT_CONFIG, { next: Math.random }, now);
  const rows = giveShopTime(g, count, false, 'お詫びとして', shopId);
  if (!rows.length) {
    console.error(`店id ${shopId} は営業していません (配っていません)`);
    store.close();
    process.exit(1);
  }
  store.saveWorld(world, g.newLogs, now, DEFAULT_CONFIG.logExpireTime * 2, () => store.setSetting(key, `${new Date(now * 1000).toISOString()} 店${shopId} ${rows[0].cigarettes}本`));
  store.close();
  console.log(`${rows[0].shop} ${rows[0].shopname} にタイムシガレットを${rows[0].cigarettes}本配りました`);
} else if (cmd === 'give-time-list') {
  // 2.12.0: 決めた店に、店ごとの本数のタイムシガレットを配る (お詫び。リカさん 12/13 大理石を掘った店へ)。名前ごとに一度だけ。サーバーを止めて実行する。
  //   give-time-list 112:123,309:58 marble-212 "大理石の取れ高を見直したお詫びです" --dry-run
  // 営業していない店は飛ばす (配った店だけ出す)。同じ店を2回書いたら断る
  const args = process.argv.slice(3);
  const dryRun = args.includes('--dry-run');
  const [listArg, label, text] = args.filter((a) => a !== '--dry-run');
  const pairs = (listArg ?? '').split(',').map((x) => x.trim()).filter(Boolean).map((x) => x.split(':').map((y) => Math.trunc(Number(y))));
  const ids = pairs.map(([id]) => id);
  const ok = pairs.length > 0 && pairs.every((p) => p.length === 2 && p[0] > 0 && p[1] > 0) && new Set(ids).size === ids.length;
  if (!ok || !label || !/^[a-z0-9-]+$/.test(label) || (text !== undefined && (!text.trim() || [...text].length > GIFT_TEXT_MAX))) {
    console.error(`使い方: main.js give-time-list <店id:本数,店id:本数,…> <名前 (英小文字・数字・-)> [文面 (1〜${GIFT_TEXT_MAX}文字)] [--dry-run]`);
    process.exit(1);
  }
  const store = new Store(dbPath);
  const key = `gift_time_list:${label}`;
  if (store.getSetting(key)) {
    console.error(`「${label}」は配り済みです (${store.getSetting(key)})。二重には配りません`);
    store.close();
    process.exit(1);
  }
  const now = Math.floor(Date.now() / 1000);
  const world = store.loadWorld(now);
  const g = new Game(world, DEFAULT_CONFIG, { next: Math.random }, now);
  if (dryRun) {
    store.close();
    const open = new Map(g.allShops.filter((dt) => dt.status).map((dt) => [dt.id, dt.shopname]));
    for (const [id, n] of pairs) console.log(`${id} ${open.get(id) ?? '(営業していないので飛ばす)'}: ${n}本`);
    const total = pairs.filter(([id]) => open.has(id)).reduce((a, [, n]) => a + n, 0);
    console.log(`(見るだけ) ${pairs.filter(([id]) => open.has(id)).length} 店に計${total}本`);
    console.log('各店の記録の例: ' + (text ? giftTimeText(text, pairs[0][1]) : `お詫びとして、『まおーさま』からタイムシガレット（ココア味）が${pairs[0][1]}本届きました (…)`));
    process.exit(0);
  }
  const rows = pairs.flatMap(([id, n]) => giveShopTime(g, n, false, 'お詫びとして', id, text));
  store.saveWorld(world, g.newLogs, now, DEFAULT_CONFIG.logExpireTime * 2, () => store.setSetting(key, `${new Date(now * 1000).toISOString()} ${rows.length}店 計${rows.reduce((a, r) => a + r.cigarettes, 0)}本`));
  store.close();
  console.log(`${rows.length} 店にタイムシガレットを配りました`);
  for (const r of rows) console.log(`${r.shop} ${r.shopname}: ${r.cigarettes}本`);
} else if (cmd === 'give-otoshidama') {
  // 2.29.0: 非常用 (ふだんは元日0時にサーバーが配る)。お年玉ポチ袋を営業中の全店 (改装中も) に1つずつ配る。一度だけ。サーバーを止めて実行する (--dry-run は止めなくてよい)。
  // 配り済みでも失敗にしない (貼り直しても、続きの起動まで進むように)
  // 2.29.0 以降のサーバーが動いている間は断る (メモリの街の上書きで、袋が一部の店だけ消えるため)
  const dryRun = process.argv.includes('--dry-run');
  const unlock = dryRun ? undefined : takeServeLock(dbPath);
  if (!dryRun && !unlock) {
    console.error('サーバーが動いているので配りません (何も変えていません)。docker compose stop で止めてから、もう一度どうぞ');
    process.exit(1);
  }
  const store = new Store(dbPath);
  const now = Math.floor(Date.now() / 1000);
  const world = store.loadWorld(now);
  const g = new Game(world, DEFAULT_CONFIG, { next: Math.random }, now);
  const rows = giveOtoshidama(g, dryRun);
  if (rows && !dryRun) store.saveWorld(world, g.newLogs, now, DEFAULT_CONFIG.logExpireTime * 2);
  store.close();
  unlock?.();
  if (!rows) console.log(`お年玉ポチ袋は配り済みです (${world.gifted?.[OTOSHIDAMA_KEY]})。二重には配りません`);
  else {
    console.log(`${dryRun ? '(見るだけ) 配る予定' : '配りました'}: お年玉ポチ袋 ${rows.length}店に1つずつ`);
    console.log('各店の記録: ' + otoshidamaNotice(g));
  }
} else if (cmd === 'export-world') {
  // 2.0.1: 分けて保存している街を、前の形 (world 表の JSON 1 行) に書き戻す。前の版に戻すときに使う。サーバーを止めて実行する。
  // また新しい版で起動すると、world 表から分けた形へ移し直す
  const store = new Store(dbPath);
  const count = store.exportLegacyWorld(Math.floor(Date.now() / 1000));
  store.close();
  console.log(`街を前の形 (world 表) に書き戻しました (店 ${count})。前の版のイメージで起動できます`);
} else if (cmd === 'fairy-backfill') {
  // 1.4.1: 1.4.0 より前の働きを職・商人ポイントに足す。サーバーを止めて実行する。1店1回きり (二度目は足さない)。
  //   fairy-backfill /data/fairy/1.4.0前.sqlite [/data/fairy/11期.sqlite ...]
  const files = process.argv.slice(3);
  if (!files.length) {
    console.error('使い方: main.js fairy-backfill 1.4.0前のバックアップ.sqlite [古いバックアップ.sqlite ...]');
    process.exit(1);
  }
  const backups = files.map((file) => readFairyBackfillInput(file));
  const store = new Store(dbPath);
  const now = Math.floor(Date.now() / 1000);
  const world = store.loadWorld(now);
  const totals = (id: number) => {
    const owner = store.ownerByShop(id);
    return owner ? store.ownerTaxTotals(owner.som) : undefined;
  };
  const rows = planFairyBackfill({
    world,
    salesTax: (id) => totals(id)?.sales ?? 0n,
    depositTax: (id) => totals(id)?.deposit ?? 0n,
  }, DEFAULT_CONFIG, backups);
  const count = applyFairyBackfill(world, rows, now);
  if (count) store.saveWorld(world, [], now, DEFAULT_CONFIG.logExpireTime * 2);
  store.close();
  const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);
  console.log(`${count} 店に足しました (職ポイント ${sum(rows.map((r) => sum(Object.values(r.joblvpt ?? {}))))}秒・商人ポイント ${sum(rows.map((r) => r.merchantpt ?? 0))}点)`);
  for (const r of rows) console.log(`${r.id} ${r.shopname}: 職 +${sum(Object.values(r.joblvpt ?? {}))}秒 商人 +${r.merchantpt ?? 0}点`);
} else if (cmd === 'revive-shop') {
  // 2.0.2: 閉じた店を、閉じる前の写し (バックアップの DB か、closed_shops 表) から営業中に戻す。サーバーを止めて実行する。
  //   revive-shop /data/revive/soldout.sqlite 197         見込みを出すだけ (保存しない)
  //   revive-shop /data/revive/soldout.sqlite 197 --go    戻す
  //   revive-shop archive 197 --go                         2.0.2 以後に閉じた店は closed_shops 表から
  const args = process.argv.slice(3).filter((x) => x !== '--go');
  const go = process.argv.includes('--go');
  const [src, idText, somArg] = args;
  const shopId = Number(idText);
  if (!src || !Number.isInteger(shopId)) {
    console.error('使い方: main.js revive-shop <バックアップ.sqlite|archive> <店id> [som] [--go]');
    process.exit(2);
  }
  const store = new Store(dbPath);
  try {
    const snap = src === 'archive' ? readShopFromArchive(store, shopId) : readShopFromBackup(src, shopId);
    const town = new TownService(store, DEFAULT_CONFIG.oneDayTime);
    const r = reviveShop(store, town, DEFAULT_CONFIG, snap, Math.floor(Date.now() / 1000), { som: somArg, dry: !go });
    console.log(`${go ? '戻しました' : '見込み (まだ戻していません。戻すなら --go を付けて)'}: 店id ${r.id} ${r.shopname} (店主 ${r.som})`);
    console.log(`写し ${snap.from} の街の時刻 ${new Date(snap.at * 1000).toISOString()}`);
    for (const l of r.lines) console.log('  ' + l);
    console.log(`抜けた決算 ${r.periods}回・支払い計 ${r.paid}円 → 資金 ${r.money}円 入金庫 ${r.moneystock}円`);
  } catch (e) {
    console.error('戻せません: ' + (e instanceof Error ? e.message : String(e)));
    process.exitCode = 1;
  } finally {
    store.close();
  }
} else if (cmd === 'purge-owner') {
  // 2026-12-15: 退会した店主のデータを実際に消す (本人の依頼があったときだけ)。サーバーを止めて実行する。
  //   purge-owner som0187         見込み (消すものの数と残るもの) を出すだけ
  //   purge-owner som0187 --go    消す (営業中なら店を閉じてから)
  const go = process.argv.includes('--go');
  const som = process.argv.slice(3).find((x) => x !== '--go');
  if (!som || !/^som\d+$/.test(som)) {
    console.error('使い方: main.js purge-owner <som> [--go]');
    process.exit(2);
  }
  const store = new Store(dbPath);
  try {
    const assetsDir = env.ASSETS_ROOT === '' ? undefined : resolve(env.ASSETS_ROOT ?? resolve(dirname(dbPath), 'assets'));
    const r = purgeOwner(store, DEFAULT_CONFIG, som, Math.floor(Date.now() / 1000), { dry: !go, assetsDir });
    console.log(`${go ? '消しました' : '見込み (まだ消していません。消すなら --go を付けて)'}: 店主 ${r.som} 店 ${r.shopname ?? 'なし'} (店id ${r.shopId ?? '-'})${r.closedNow ? ' ※営業中なので先に閉じます' : ''}`);
    console.log('消す行:');
    for (const [t, n] of Object.entries(r.deleted)) if (n) console.log(`  ${t}: ${n}`);
    console.log(`画像ファイル: ${r.files.length ? r.files.join(' ') : 'なし'}`);
    console.log('他の人の文で置き換える:');
    for (const [t, n] of Object.entries(r.rewritten)) if (n) console.log(`  ${t}: ${n}`);
    console.log('残るもの:');
    for (const k of r.kept) console.log('  - ' + k);
  } catch (e) {
    console.error('消せません: ' + (e instanceof Error ? e.message : String(e)));
    process.exitCode = 1;
  } finally {
    store.close();
  }
} else if (cmd === 'vacuum') {
  // DB を詰める (purge-owner のあと、消した行がファイルの空きに残らないように)。サーバーを止めて実行する
  const store = new Store(dbPath);
  try {
    vacuumStore(store);
    console.log('DB を詰めました');
  } finally {
    store.close();
  }
} else if (cmd === 'home-seed') {
  if (!arg) {
    console.error('使い方: main.js home-seed <フォルダ> (som0002.webp・som0002-partner.webp を可逆 WebP で)');
    process.exit(2);
  }
  const store = new Store(dbPath);
  try {
    const owners = new OwnerHub(store, {
      assetsDir: env.ASSETS_ROOT === '' ? undefined : resolve(env.ASSETS_ROOT ?? resolve(dirname(dbPath), 'assets')),
      assetsBaseUrl: '',
    });
    const r = await importHomeSeeds(owners, resolve(arg), Math.floor(Date.now() / 1000));
    console.log(`入れた ${r.added.length} / 入れ済み ${r.exists.length} / 店主なし ${r.noOwner.length} / 断った ${r.bad.length} / 対象外 ${r.ignored.length}`);
    for (const b of r.bad) console.log(`  断った ${b.file}: ${b.error}`);
    if (r.noOwner.length) console.log(`  店主なし: ${r.noOwner.join(' ')}`);
  } finally {
    store.close();
  }
} else if (cmd === 'serve') {
  // 本番での移し替えは試算を確認したうえで、このフラグを指定した起動時だけ行う。
  const fairyBackfill = env.FAIRY_BACKFILL === '1'
    ? (env.FAIRY_BACKFILL_BACKUPS ?? '').split(delimiter).filter(Boolean).map((file) => readFairyBackfillInput(file))
    : undefined;
  // 動いている間の印 (2.29.0)。街を読む前に取り、止まるまで持つ。配っている途中なら終わるのを待つ
  // 錠を試せないとき (I/O の不良など) も、投げたまま起動しない (錠なしで動くと、動いている間に配れてしまう)
  const unlock = takeServeLock(dbPath, 10_000);
  if (!unlock) {
    console.error('同じ DB を使うサーバーか配布のコマンドが動いているので、起動しません (serve-lock.sqlite)');
    process.exit(1);
  }
  const store = new Store(dbPath);
  if (env.TOWN_EPOCH) {
    const configured = Number(env.TOWN_EPOCH);
    store.setTownEpoch(configured, true);
    const saved = store.townEpoch();
    if (saved === null) throw new Error('保存済みの街暦の起点が無効です。town-calendar で確認・設定してください');
    if (saved !== configured) console.warn(`街暦は保存済みの起点 ${saved} を使います (TOWN_EPOCH=${configured})`);
  }
  const app = new App({
    store,
    publicUrl: env.PUBLIC_URL ?? '',
    imagesDir: resolve(env.IMAGES_DIR ?? 'public/images'),
    sourceDir: env.SOURCE_DIR === '' ? undefined : resolve(env.SOURCE_DIR ?? '.'),
    partyVerifier: env.PARTY_URL ? httpPartyVerifier(env.PARTY_URL) : undefined,
    partyPublicUrl: env.PARTY_PUBLIC_URL ?? env.PARTY_URL ?? '',
    // Party が続けて落ちてから非常モードに入るまでの分数 (2.24.0)。空・0以下・数でなければ既定
    partyEmergencyAfterMinutes: Number(env.PARTY_EMERGENCY_AFTER_MIN) > 0 ? Number(env.PARTY_EMERGENCY_AFTER_MIN) : undefined,
    basePath: env.BASE_PATH ?? '',
    assetsDir: env.ASSETS_ROOT === '' ? undefined : resolve(env.ASSETS_ROOT ?? resolve(dirname(dbPath), 'assets')),
    assetsBaseUrl: env.ASSETS_BASE_URL || undefined,
    kitDir: resolve(env.KIT_DIR ?? 'kit'),
    fairyBackfill,
    // 3.0.0 アカウント統一の移行のお礼。MIGRATION_GIFT=on と MIGRATION_GIFT_BEFORE (この日時より前に開いた店が対象) で配る。既定は止める
    migrationGift: migrationGiftFromEnv(env),
    // 2.8.0 自動買取・自動納品 (お試し機能)。AUTO_TRADE=off で街全体を止める
    // 2.19.0 部屋の自由配置。FREE_LAYOUT=off で標準の配置だけに戻す (保存した並びは残る)
    config: { ...(env.AUTO_TRADE === 'off' ? { autoTrade: false } : {}), ...(env.FREE_LAYOUT === 'off' ? { freeLayout: false } : {}) },
    // 1.8.0: 井戸端・掲示板は Muse Party の「商店街の酒場」へ。PARTY_URL は VM の中の Party (docker のネットワーク) を指す
    tavern: env.PARTY_URL
      ? new Tavern({
          partyUrl: env.PARTY_INTERNAL_URL || env.PARTY_URL,
          publicUrl: env.PARTY_PUBLIC_URL ?? env.PARTY_URL,
          room: env.PARTY_ROOM || 'sakaba',
          internalKey: env.PARTY_INTERNAL_KEY || undefined,
        })
      : undefined,
  });
  app.startTavern();
  app.scheduleOtoshidama();
  // TICK_SECONDS を入れると、誰もアクセスしなくても街の時間がその間隔で確かめられ、5分刻みで進む。
  // 既定は 0 (止める): 今はアクセスだけで5分ごとに進んでいるので、番犬運用で止まると分かってから入れる (リカさん 2026-11-15)
  const tickSeconds = Number(env.TICK_SECONDS ?? 0);
  if (tickSeconds > 0) setInterval(() => app.tick(), tickSeconds * 1000).unref();
  await app.loadHelp(resolve(env.HELP_PATH ?? 'docs/API.md')).catch(() => console.warn('API.md が読めませんでした'));
  const server = createServer((req, res) => {
    app.handle(req, res).catch((e) => {
      console.error(e);
      if (!res.headersSent) res.writeHead(500);
      res.end();
    });
  });
  const port = Number(env.PORT ?? 8080);
  server.listen(port, env.HOST ?? '0.0.0.0', () => console.log(`SOLD OUT for Muse: http://${env.HOST ?? '0.0.0.0'}:${port}/ (db ${dbPath})`));
  const stop = (): void => {
    server.close(() => {
      store.close();
      unlock();
      process.exit(0);
    });
    setTimeout(() => process.exit(0), 3000).unref();
  };
  process.on('SIGTERM', stop);
  process.on('SIGINT', stop);
} else {
  console.error('使い方: main.js [serve | set-party-invite <mip_…> | set-viewer-key <key> | public-view [on|off] | new-admin-token | admin-grant <店> | admin-revoke <店> | seed-market [時間] | give-hay | give-time [本数] [名前] | give-otoshidama [--dry-run] | home-seed <フォルダ> | export-world | tax-totals [som] | town-calendar [Unix秒]]');
  process.exit(2);
}
