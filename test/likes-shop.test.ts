// いいねショップ (2.15.0) の決まり: 値段の物差し・枠・品ぞろえの入れ替え・保存と HTTP 入口。
// 値段や回数の数字は src/engine/likes.ts の LIKE_SHOP からだけ読み、ここには書かない。
// This program is free software under the GNU GPL v2 or later. See LICENSE.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DEFAULT_CONFIG as cfg } from '../src/config.js';
import { BASE_ITEMS, itemNoByName, MAX_ITEM } from '../src/data/catalog.js';
import { openShop } from '../src/engine/actions.js';
import { Game, GameError } from '../src/engine/game.js';
import {
  buyLikeShop, changeLikes, earnLikes, JOB_LIKES_SPENT, legacyMonthBooks, LIKE_RULES, LIKE_SHOP, LIKE_SHOP_RATE, JOB_GOODS, MONTH_ADVANCED_BOOK_LIMIT, MONTH_JOB_GOODS_BASIS, jobGoodsLimit, MONTH_JOB_LIKES, likeShopData, slotLikes,
} from '../src/engine/likes.js';
import { seededRng } from '../src/engine/rng.js';
import { newWorld } from '../src/engine/types.js';
import { likeFurniture } from '../src/home/furniture.js';
import layout from '../src/home/layout.json' with { type: 'json' };
import { registerShop, startServer } from './helpers.js';

const T0 = 1_800_000_000;

function setup(now = T0) {
  const g = new Game(newWorld(now, MAX_ITEM), cfg, seededRng(1), now);
  const s = openShop(g, { name: 'n', shopname: 'お店' });
  changeLikes(g, s, false, undefined); // ハッカ味に自動で替わらないように
  return { g, s };
}
const at = (g: Game, now: number) => new Game(g.world, cfg, seededRng(1), now);
const lineOf = (g: Game, s: ReturnType<typeof setup>['s'], slot: string) => likeShopData(g, s).items.find((x) => x.slot === slot)!;

/** レシピ (職のある作業) で作れる品 */
const crafted = new Set(BASE_ITEMS.flatMap((it) => (it?.uses ?? []).filter((u) => u.jobs?.length).flatMap((u) => u.get.map((x) => x.item_no))));

test('縛りのない品は基準の物差しどおり、プレイヤーが作る品・ほかの店へ回せるお金に替わる品は入れない', () => {
  const { g } = setup();
  const free = LIKE_SHOP.filter((x) => x.span === 'free');
  assert.ok(free.length > 0);
  const lottery = itemNoByName('宝くじ（いいね）');
  for (const s of free) {
    assert.equal(s.limit, undefined);
    for (const [item, count] of s.rotation) {
      assert.equal(slotLikes(g, s, item, count), Math.ceil((s.yen ?? BASE_ITEMS[item].price) * count * LIKE_SHOP_RATE.free), BASE_ITEMS[item].name);
      assert.equal(crafted.has(item), false, `${BASE_ITEMS[item].name}はプレイヤーが作る品`);
      assert.ok(![itemNoByName('宝くじ'), itemNoByName('ギフト券')].includes(item), '当たりや引き換えで別の値打ちに化ける品は、ほかの店へ回せるなら縛りなしにしない');
    }
  }
  // 2.17.0 宝くじ（いいね）だけは縛りなし (目安箱#69、リカさん 12/21)。代わりに陳列・郵便・他店からの購入ができず、維持費もかからない
  const slot = free.find((s) => s.rotation.some(([item]) => item === lottery));
  assert.ok(slot, '宝くじ（いいね）が「いつでも」の枠にある');
  for (const flag of ['noshowcase', 'nosend', 'nobuy'] as const) assert.ok(g.itemFlag(lottery, flag), flag);
  assert.equal(BASE_ITEMS[lottery].cost, 0);
  assert.equal(slot.yen, BASE_ITEMS[itemNoByName('宝くじ')].price, '値打ちは宝くじの標準価格');
});

test('枠のある品は、基準より安い (1いいねあたりの円が基準以上)', () => {
  const { g } = setup();
  const base = 1 / LIKE_SHOP_RATE.free;
  for (const s of LIKE_SHOP.filter((x) => x.span !== 'free')) {
    assert.ok(s.limit! >= 1, s.slot);
    for (const [item, count] of s.rotation) {
      const yen = (s.yen ?? BASE_ITEMS[item].price) * count;
      assert.ok(yen > 0, `${s.slot}: 値打ちのない品`);
      assert.ok(yen / slotLikes(g, s, item, count) >= base, `${s.slot} ${BASE_ITEMS[item].name}が基準より高い`);
    }
  }
  // ココア味はハッカ味と同じ値段
  const cocoa = LIKE_SHOP.find((x) => x.rotation[0][0] === itemNoByName('タイムシガレット（ココア味）'))!;
  assert.equal(slotLikes(g, cocoa, cocoa.rotation[0][0], 1), LIKE_RULES.price);
});

test('品ぞろえは期・月の番号だけで決まり、どの店にも同じ。同じ品番が2枠に並ばない。日替わりと家具カタログだけ入れ替わる', () => {
  const { g, s } = setup();
  const other = openShop(g, { name: 'm', shopname: '別の店' });
  const days = new Set<number>();
  const catalogs = new Set<number>();
  const career = BASE_ITEMS[itemNoByName('転職のススメ')].uses.map((u) => Number(u.params[0])).filter((id) => id > 0);
  const advanced = ['調香の手引き', '乳菓のレシピ', '装飾細工の図案集'].map(itemNoByName);
  let now = T0;
  for (let i = 0; i < 60; i++) {
    const h = at(g, now);
    const a = likeShopData(h, s).items;
    assert.deepEqual(likeShopData(h, other).items.map((x) => x.item), a.map((x) => x.item));
    assert.equal(new Set(a.map((x) => x.item)).size, a.length, '同じ品番が2つの枠にある');
    days.add(a.find((x) => x.slot === 'daily')!.item);
    catalogs.add(a.find((x) => x.slot === 'catalog')!.item);
    const monthly = a.filter((x) => x.slot.startsWith('jobbook-'));
    assert.deepEqual(monthly.map((x) => x.item), [...career, ...advanced], '13職の職業用品と上位本は毎月全部並ぶ');
    assert.ok(a.filter((x) => x.span === 'free').every((x) => !career.includes(x.item)), '職業用品はいつでもの枠に無い');
    now = h.periodAfter(h.now);
  }
  assert.equal(days.size, LIKE_SHOP.find((x) => x.slot === 'daily')!.rotation.length, '日替わりがひと回りする');
  assert.ok(catalogs.size > 1, '家具カタログは月がわり');
  assert.equal(g.changedLikes.has(other.id), false, '読むだけでは保存しない');
});

test('買うと残高だけ減り記録は減らない。足りない・買い切り・所持上限では何も変わらない', () => {
  const { g, s } = setup();
  const line = lineOf(g, s, 'cocoa');
  const item = line.item;
  assert.throws(() => buyLikeShop(g, s, item, 1), GameError, '残高0');
  const budget = BigInt(line.likes) * BigInt(line.limit! + 1);
  earnLikes(g, s, budget);
  const before = s.item[item - 1];
  buyLikeShop(g, s, item, line.limit! + 1); // 枠より多く頼んでも枠まで
  assert.equal(s.item[item - 1], before + line.count * line.limit!);
  assert.equal(s.likes!.balance, String(budget - BigInt(line.likes) * BigInt(line.limit!)));
  assert.equal(s.likes!.total, String(budget));
  assert.equal(lineOf(g, s, 'cocoa').left, 0);
  assert.throws(() => buyLikeShop(g, s, item, 1), GameError, '買い切り');
  // 次の決算で戻る
  const next = at(g, g.periodAfter(g.now));
  assert.equal(lineOf(next, s, 'cocoa').left, line.limit);
  // 所持上限
  const free = lineOf(next, s, 'free1');
  s.item[free.item - 1] = BASE_ITEMS[free.item].limit;
  earnLikes(next, s, BigInt(free.likes));
  const bal = s.likes!.balance;
  assert.throws(() => buyLikeShop(next, s, free.item, 1), GameError);
  assert.equal(s.likes!.balance, bal);
  assert.equal(s.item[free.item - 1], BASE_ITEMS[free.item].limit);
  for (const bad of [0, -1, 1.5, '1', 1000]) assert.throws(() => buyLikeShop(next, s, free.item, bad), GameError);
  assert.throws(() => buyLikeShop(next, s, itemNoByName('薬草'), 1), GameError, '品ぞろえに無い品');
});

test('月の枠は月が替わると戻る。決算をまたいでも同じ月なら戻らない', () => {
  const { g, s } = setup();
  const line = lineOf(g, s, 'bag');
  earnLikes(g, s, BigInt(line.likes) * 2n);
  buyLikeShop(g, s, line.item, 1);
  let h = at(g, g.periodAfter(g.now));
  const month = likeShopData(g, s).month_key;
  if (likeShopData(h, s).month_key === month) assert.equal(lineOf(h, s, 'bag').left, line.limit! - 1);
  while (likeShopData(h, s).month_key === month) h = at(h, h.periodAfter(h.now));
  assert.equal(lineOf(h, s, 'bag').left, line.limit);
  assert.ok(lineOf(g, s, 'bag').resets_at! <= h.now, '戻る時刻は来月の始まり');
});

test('職業用品は品ごとに一番高い品の決めた個数ぶんの値段まで。一番高い品は決めた個数、安い品ほど多い。上位本は各品決めた冊数', () => {
  const { g, s } = setup();
  const price = (id: number) => BASE_ITEMS[id].price;
  const top = Math.max(...JOB_GOODS.map(price));
  const items = likeShopData(g, s).items;
  for (const id of JOB_GOODS) {
    const line = items.find((x) => x.item === id)!;
    assert.equal(line.span, 'month');
    assert.equal(line.limit, jobGoodsLimit(id));
    assert.ok(line.limit! * price(id) <= MONTH_JOB_GOODS_BASIS * top, `${line.name}が一番高い品${MONTH_JOB_GOODS_BASIS}個ぶんを超える`);
    assert.ok((line.limit! + 1) * price(id) > MONTH_JOB_GOODS_BASIS * top, `${line.name}はもう1個買える値段`);
    if (price(id) === top) assert.equal(line.limit, MONTH_JOB_GOODS_BASIS);
    for (const other of JOB_GOODS) if (price(other) < price(id)) assert.ok(jobGoodsLimit(other) >= line.limit!, '安い品ほど多く買える');
  }
  for (const id of ['調香の手引き', '乳菓のレシピ', '装飾細工の図案集'].map(itemNoByName)) {
    assert.equal(items.find((x) => x.item === id)!.limit, MONTH_ADVANCED_BOOK_LIMIT);
  }
});

test('職業用品・上位本は合わせて月のいいね上限まで。旧版の購入も数え、カタログなどは別枠。一番高い職業用品は決めた個数買える', () => {
  const { g, s } = setup();
  const books = () => likeShopData(g, s).items.filter((x) => x.slot.startsWith('jobbook-'));
  earnLikes(g, s, BigInt(MONTH_JOB_LIKES) * 2n);
  const before = books();
  const legacy = setup();
  legacy.s.likes!.bought.m.book1 = 1;
  const oldUsed = likeShopData(legacy.g, legacy.s).job_likes.used;
  assert.ok(oldUsed > 0 && before.some((x) => x.likes === oldUsed), '旧版で買った本も上限に数える');
  // 買えるものを順に買い切っても上限を超えない
  for (;;) {
    const next = books().find((x) => x.left);
    if (!next) break;
    const was = likeShopData(g, s).job_likes.left;
    s.item[next.item - 1] = 0;
    buyLikeShop(g, s, next.item, 1);
    assert.equal(likeShopData(g, s).job_likes.left, was - next.likes);
  }
  const d = likeShopData(g, s);
  assert.ok(d.job_likes.used <= MONTH_JOB_LIKES);
  for (const x of books()) if (x.left === 0 && (s.likes!.bought.m[x.slot] ?? 0) < x.limit!) {
    assert.ok(x.likes > d.job_likes.left, `${x.name}は残りで買えたはず`);
  }
  assert.equal(lineOf(g, s, 'catalog').left, lineOf(g, s, 'catalog').limit, 'カタログは別枠');
  const next = at(g, before[0].resets_at!);
  assert.equal(likeShopData(next, s).job_likes.used, 0, '来月は戻る');
  // 一番高い職業用品だけなら決めた個数まで買える
  const fresh = setup();
  earnLikes(fresh.g, fresh.s, BigInt(MONTH_JOB_LIKES));
  const top = likeShopData(fresh.g, fresh.s).items.filter((x) => JOB_GOODS.includes(x.item))
    .reduce((p, q) => (BASE_ITEMS[p.item].price >= BASE_ITEMS[q.item].price ? p : q));
  buyLikeShop(fresh.g, fresh.s, top.item, 999);
  assert.equal(fresh.s.likes!.bought.m[top.slot], MONTH_JOB_GOODS_BASIS);
});

test('今月すでに買った分は、買ったときのいいねで数える。あとで値段が変わっても使用済みを数え直さない (旧版の本の枠も)', () => {
  // 2.17.0 からの購入: 払ったいいねがそのまま使用済みになり、値段が上がっても増えない
  const { g, s } = setup();
  earnLikes(g, s, BigInt(MONTH_JOB_LIKES) * 2n);
  const book = likeShopData(g, s).items.find((x) => JOB_GOODS.includes(x.item) && x.left)!;
  s.item[book.item - 1] = 0;
  buyLikeShop(g, s, book.item, 1);
  const paid = likeShopData(g, s).job_likes.used;
  assert.equal(paid, book.likes);
  assert.equal(s.likes!.bought.m[JOB_LIKES_SPENT], paid);
  const was = g.items[book.item].price;
  g.items[book.item].price = was * 2;
  try {
    assert.equal(likeShopData(g, s).job_likes.used, paid, '値上げしても使用済みは買ったときのいいねのまま');
  } finally {
    g.items[book.item].price = was;
  }
  // 旧版 (2.16) の本の枠で買った図案集は、2.17.0 の値上げ後の値段ではなく、買ったときの安い値段で数える
  const pattern = itemNoByName('装飾細工の図案集')!;
  let t = T0;
  for (let i = 0; i < 24 && !legacyMonthBooks(likeShopData(at(g, t), setup(t).s).month_key).includes(pattern); i++) t += 31 * 86400;
  const old = setup(t);
  const slot = 'book' + (legacyMonthBooks(likeShopData(old.g, old.s).month_key).indexOf(pattern) + 1);
  assert.ok(slot !== 'book0', '図案集が並んだ月がある');
  old.s.likes!.bought.m[slot] = 1;
  const now = likeShopData(old.g, old.s).items.find((x) => x.item === pattern)!;
  const used = likeShopData(old.g, old.s).job_likes.used;
  assert.ok(used > 0 && used < now.likes, '切り替え前に買った図案集は、今の1冊の値段より少なく数える');
  // 2.16 のうちに jobbook- の枠で買った図案集も同じ。そのあと買い足しても、前の分は消えず二重にも数えない
  const mid = setup();
  earnLikes(mid.g, mid.s, BigInt(MONTH_JOB_LIKES) * 2n);
  mid.s.likes!.bought.m['jobbook-' + pattern] = 1;
  const before = likeShopData(mid.g, mid.s).job_likes.used;
  assert.ok(before > 0 && before < now.likes, '2.16 で買った図案集も上限に数え、今の値段では数えない');
  const more = likeShopData(mid.g, mid.s).items.find((x) => JOB_GOODS.includes(x.item) && x.item !== pattern && x.left)!;
  mid.s.item[more.item - 1] = 0;
  buyLikeShop(mid.g, mid.s, more.item, 1);
  assert.equal(likeShopData(mid.g, mid.s).job_likes.used, before + more.likes);
});

test('SQLite・HTTP: 一覧と likes_buy、買った回数は保存して読み直しても残る', async (t) => {
  const { app, base, server, store } = await startServer({ clock: () => T0 });
  t.after(() => { server.close(); store.close(); });
  const { auth, shopId } = await registerShop(base, 'いいねのお店');
  const g = app.viewerGame();
  const s = g.shopById(shopId)!;
  const shop = async () => (await (await fetch(base + '/api/v1/likes/shop?format=json', { headers: auth })).json()) as ReturnType<typeof likeShopData>;
  const gift = (await shop()).items.find((x) => x.slot === 'gift')!;
  changeLikes(g, s, false, undefined);
  earnLikes(g, s, BigInt(gift.likes) * 2n);
  store.saveWorld(g.world, g.newLogs, T0, cfg.logExpireTime, () => store.saveLikes(g.changedLikes));
  const r = await fetch(base + '/api/v1/actions?format=json', {
    method: 'POST', headers: auth, body: JSON.stringify({ type: 'likes_buy', item: gift.item, count: 2, request_id: 'buy1' }),
  });
  const body = await r.json() as { results: { ok: boolean; msg: string[] }[] };
  assert.ok(body.results[0].ok, body.results[0].msg.join());
  const after = (await shop()).items.find((x) => x.slot === 'gift')!;
  assert.equal(after.left, gift.limit! - 2);
  assert.equal((await shop()).balance, '0');
  assert.deepEqual(store.ownerLikes(store.ownerByShop(shopId)!.som)!.bought.m, { gift: 2 });
  assert.match(await (await fetch(base + '/api/v1/likes/shop', { headers: auth })).text(), /月がわり/);
});

type Furniture = { design: string; name: string; likes: number; url: string; owned: boolean; can_buy: boolean };

/** いいねを持った店を1つ開いたサーバー。値段は家具のデータからだけ読む */
async function furnitureTown(likes: bigint) {
  const { app, base, server, store } = await startServer({ clock: () => T0 });
  const { auth, shopId } = await registerShop(base, '像のお店');
  const g = app.viewerGame();
  const s = g.shopById(shopId)!;
  changeLikes(g, s, false, undefined);
  earnLikes(g, s, likes);
  store.saveWorld(g.world, g.newLogs, T0, cfg.logExpireTime, () => store.saveLikes(g.changedLikes));
  const som = store.ownerByShop(shopId)!.som;
  const act = async (...actions: object[]) => {
    const r = await fetch(base + '/api/v1/actions?format=json', { method: 'POST', headers: auth, body: JSON.stringify({ actions }) });
    return ((await r.json()) as { results: { ok: boolean; msg: string[] }[] }).results;
  };
  const list = async () => (await (await fetch(base + '/api/v1/likes/shop?format=json', { headers: auth })).json()) as { balance: string; furniture: Furniture[] };
  /** 保存した残高と、持っている家具 */
  const saved = () => ({ balance: BigInt(store.ownerLikes(som)!.balance), owned: store.homeItems(som).map((i) => i.design) });
  return { base, auth, server, store, som, act, list, saved };
}

test('いいね家具: 売る家具はどれも作れない限定の品で、値段は正の整数', () => {
  const sold = layout.furniture.filter((f) => 'likes' in f) as { id: string; likes: number; gift?: string; limited?: boolean; catalog: number | null; materials: number[][] }[];
  assert.ok(sold.length > 0);
  assert.deepEqual(likeFurniture().map((f) => f.design).sort(), sold.map((f) => f.id).sort());
  for (const f of sold) {
    assert.ok(Number.isSafeInteger(f.likes) && f.likes > 0, f.id);
    assert.ok(f.gift && f.limited && f.catalog === null && !f.materials.length, `${f.id} は作れない品の印がそろっている`);
  }
});

test('いいね家具: 値段ちょうどで1つ届いて残高が減る。2つ目・足りない・おかしな送り方では何も変わらない', async (t) => {
  const cheap = likeFurniture()[0];
  const dear = likeFurniture().at(-1)!;
  assert.ok(cheap.likes < dear.likes, '安い順に並ぶ');
  const town = await furnitureTown(BigInt(cheap.likes) + BigInt(dear.likes) - 1n);
  t.after(() => town.server.close());
  const before = await town.list();
  assert.deepEqual(before.furniture.map((f) => f.owned), before.furniture.map(() => false));
  for (const f of before.furniture) {
    assert.equal(f.can_buy, BigInt(before.balance) >= BigInt(f.likes), f.design);
    assert.equal((await fetch(town.base + new URL(f.url).pathname)).status, 200, '絵が読める');
  }
  const untouched = town.saved();
  for (const bad of [{ design: 'no-such-furniture' }, { design: 'sofa' }, { design: 1 }, { design: {} }, { design: cheap.design, item: 1 }, { design: cheap.design, count: 2 }, { design: cheap.design, count: 0 }]) {
    assert.equal((await town.act({ type: 'likes_buy', ...bad }))[0].ok, false, JSON.stringify(bad));
  }
  assert.deepEqual(town.saved(), untouched);

  // 同じ送信に2つ並べても、届くのも払うのも1つ
  const r = await town.act({ type: 'likes_buy', design: cheap.design }, { type: 'likes_buy', design: cheap.design, count: 1 }, { type: 'likes_buy', design: dear.design });
  assert.deepEqual(r.map((x) => x.ok), [true, false, false], JSON.stringify(r));
  assert.deepEqual(town.saved(), { balance: untouched.balance - BigInt(cheap.likes), owned: [...untouched.owned, cheap.design].sort() });
  const after = (await town.list()).furniture.find((f) => f.design === cheap.design)!;
  assert.deepEqual([after.owned, after.can_buy], [true, false]);
  const text = await (await fetch(town.base + '/api/v1/likes/shop', { headers: town.auth })).text();
  assert.match(text, /■ いいね家具/);
  assert.match(text, new RegExp(`${cheap.design} .*持っています`));
});

test('いいね家具: 届けられなければ支払いも取り消し、飾ってある家具の行には触らない', async (t) => {
  const f = likeFurniture()[0];
  const town = await furnitureTown(BigInt(f.likes));
  t.after(() => town.server.close());
  const untouched = town.saved();
  const add = town.store.addHomeItem.bind(town.store);
  town.store.addHomeItem = () => false;
  assert.equal((await town.act({ type: 'likes_buy', design: f.design }))[0].ok, false);
  assert.deepEqual(town.saved(), untouched);
  assert.equal((await town.list()).balance, String(untouched.balance), 'メモリの残高も戻る');
  town.store.addHomeItem = add;

  // 残高の行が1つも変わらなかったときも、家具だけ届いて成功にはしない (#295 のレビュー)
  const db = (town.store as unknown as { db: { exec(sql: string): void } }).db;
  db.exec('CREATE TEMP TRIGGER keep_likes BEFORE UPDATE ON owner_likes BEGIN SELECT RAISE(IGNORE); END');
  assert.equal((await town.act({ type: 'likes_buy', design: f.design }))[0].ok, false);
  assert.deepEqual(town.saved(), untouched);
  assert.equal((await town.list()).balance, String(untouched.balance));
  db.exec('DROP TRIGGER keep_likes');
  assert.equal((await town.act({ type: 'likes_buy', design: f.design }))[0].ok, true);

  town.store.putHomeItem(town.som, f.design, 1);
  const row = () => town.store.homeItems(town.som).find((i) => i.design === f.design);
  const placed = row();
  assert.equal(town.store.addHomeItem(town.som, f.design), false);
  assert.deepEqual(row(), placed);
});
