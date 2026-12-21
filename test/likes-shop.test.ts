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
  buyLikeShop, changeLikes, earnLikes, LIKE_RULES, LIKE_SHOP, LIKE_SHOP_RATE, JOB_GOODS, MONTH_ADVANCED_BOOK_LIMIT, MONTH_JOB_GOODS_BASIS, jobGoodsLimit, likeShopData, slotLikes,
} from '../src/engine/likes.js';
import { seededRng } from '../src/engine/rng.js';
import { newWorld } from '../src/engine/types.js';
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

test('縛りのない品は基準の物差しどおり、プレイヤーが作る品・お金に替わる品は入れない', () => {
  const { g } = setup();
  const free = LIKE_SHOP.filter((x) => x.span === 'free');
  assert.ok(free.length > 0);
  for (const s of free) {
    assert.equal(s.limit, undefined);
    for (const [item, count] of s.rotation) {
      assert.equal(slotLikes(g, s, item, count), Math.ceil(BASE_ITEMS[item].price * count * LIKE_SHOP_RATE.free), BASE_ITEMS[item].name);
      assert.equal(crafted.has(item), false, `${BASE_ITEMS[item].name}はプレイヤーが作る品`);
      assert.ok(![itemNoByName('宝くじ'), itemNoByName('ギフト券')].includes(item), '当たりや引き換えで別の値打ちに化ける品は縛りなしにしない');
    }
  }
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

test('職業用品の月枠は品ごと。旧版の購入を引き継ぎ、ほかの品の枠は減らない', () => {
  const { g, s } = setup();
  const books = () => likeShopData(g, s).items.filter((x) => x.slot.startsWith('jobbook-'));
  earnLikes(g, s, books().reduce((sum, x) => sum + BigInt(x.likes) * BigInt(x.limit!), 0n));
  s.likes!.bought.m.book1 = 1;
  const before = books();
  const old = before.find((x) => x.left !== x.limit)!;
  assert.equal(old.left, old.limit! - 1, '旧版で買った分はその品の枠から引く');
  const choice = before.find((x) => x.left === x.limit && x.item !== old.item)!;
  const item = choice.item;
  s.item[item - 1] = 0;
  buyLikeShop(g, s, item, 999);
  const got = Math.min(choice.limit!, BASE_ITEMS[item].limit);
  assert.equal(s.likes!.bought.m[choice.slot], got);
  for (const x of books()) if (x.item !== item) assert.equal(x.left, before.find((y) => y.item === x.item)!.left, 'ほかの品の枠は減らない');
  assert.equal(lineOf(g, s, 'catalog').left, lineOf(g, s, 'catalog').limit);
  const next = at(g, choice.resets_at!);
  assert.equal(lineOf(next, s, choice.slot).left, choice.limit);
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
