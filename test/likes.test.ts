// 納品いいね: 店主への保存・決算・毎月の境目と、実際の HTTP 入口。
// This program is free software under the GNU GPL v2 or later. See LICENSE.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setViewerKey } from '../src/api/viewer.js';
import { DEFAULT_CONFIG as cfg } from '../src/config.js';
import { BASE_ITEMS, itemNoByName, MAX_ITEM } from '../src/data/catalog.js';
import { openShop } from '../src/engine/actions.js';
import { Game, GameError } from '../src/engine/game.js';
import {
  awardLikes, changeLikes, earnLikes, exchangeCarried, LIKE_PRIZES, LIKE_RULES, likeData, likeRanking, standardLikes,
} from '../src/engine/likes.js';
import { orderStats } from '../src/engine/orders.js';
import { seededRng } from '../src/engine/rng.js';
import { newWorld } from '../src/engine/types.js';
import { registerShop, startServer } from './helpers.js';

const T0 = 1_800_000_000;
const { mint, perPeriod, winners } = LIKE_RULES;
const cost = BigInt(LIKE_RULES.price);
const slot = mint - 1;

function setup(n = 1, now = T0) {
  const g = new Game(newWorld(now, MAX_ITEM), cfg, seededRng(1), now);
  const shops = Array.from({ length: n }, (_, i) => openShop(g, { name: 'n' + i, shopname: 'お店' + i }));
  return { g, shops };
}

test('旧版の今期の受取分だけ枠を引き継ぎ、交換しきれない残高は次の決算へ', () => {
  const { g, shops: [s] } = setup();
  orderStats(g).thanked = { [s.id]: 1 };
  s.item[slot] = 1;
  assert.equal(likeData(g, s).left, perPeriod - 1);
  assert.equal(likeData(g, s).total, '0');
  assert.equal(g.changedLikes.size, 0, '読むだけでは移行しない');
  const earned = cost * BigInt(perPeriod);
  earnLikes(g, s, earned);
  assert.equal(s.item[slot], perPeriod);
  assert.equal(likeData(g, s).balance, String(cost));
  assert.equal(likeData(g, s).left, 0);
  const at = g.nextPeriodTime();
  exchangeCarried(g, s, at);
  exchangeCarried(g, s, at);
  const next = new Game(g.world, cfg, seededRng(1), at);
  assert.equal(s.item[slot], perPeriod + 1);
  assert.equal(likeData(next, s).balance, '0');
  assert.equal(likeData(next, s).period, '0');
  assert.equal(likeData(next, s).total, String(earned));
});

test('満杯なら枠も残高も減らさず、手動・自動を合わせて入った本数だけを引く', () => {
  const { g, shops: [s] } = setup();
  const limit = BASE_ITEMS[mint].limit;
  s.item[slot] = limit;
  const amount = cost * BigInt(perPeriod + 1);
  earnLikes(g, s, amount);
  assert.throws(() => changeLikes(g, s, undefined, 1), GameError);
  assert.equal(likeData(g, s).balance, String(amount));
  assert.equal(likeData(g, s).left, perPeriod);
  changeLikes(g, s, false, undefined);
  s.item[slot]--;
  changeLikes(g, s, undefined, perPeriod);
  assert.equal(s.item[slot], limit);
  assert.equal(likeData(g, s).balance, String(amount - cost));
  assert.equal(likeData(g, s).auto, false);
  s.item[slot] = 0;
  earnLikes(g, s, 1n);
  assert.equal(s.item[slot], 0);
  changeLikes(g, s, true, undefined);
  assert.equal(s.item[slot], perPeriod - 1);
  assert.equal(likeData(g, s).balance, String(cost + 1n));
  assert.equal(likeData(g, s).total, String(amount + 1n));
  for (const count of [0, -1, 0.5, '1', perPeriod + 1]) assert.throws(() => changeLikes(g, s, undefined, count), GameError);
  assert.throws(() => changeLikes(g, s, false, 1), GameError);
  assert.throws(() => changeLikes(g, s, 'true', undefined), GameError);
});

test('決算の表彰は1回だけ。境界ぴったりの納品は新しい期、同数は店id順、獲得なしは除外', () => {
  const { g, shops } = setup(winners + 2);
  for (const s of shops.slice(0, winners + 1).reverse()) earnLikes(g, s, cost);
  const last = shops.at(-1)!;
  const end = g.nextPeriodTime();
  earnLikes(g, shops[0], 1n, end);
  earnLikes(g, last, cost * 2n, end);
  awardLikes(g, end);
  awardLikes(g, end);
  // 花印は1位だけの名誉 (12/17 リカさん)
  for (const [i, s] of shops.entries()) assert.equal(likeData(g, s).flowers, i === 0 ? '1' : '0');
  const next = new Game(g.world, cfg, seededRng(1), end);
  assert.deepEqual(likeRanking(next, 'period').map((r) => r.shop_id), [last.id, shops[0].id]);
  assert.equal(likeRanking(next, 'total')[0].shop_id, last.id);
  awardLikes(next, end);
  assert.equal(likeData(next, shops[0]).flowers, '1');
  awardLikes(next, end + cfg.oneDayTime);
  assert.equal(likeData(next, last).flowers, '1', '次の期の1位');
  assert.equal(likeData(next, shops[0]).flowers, '1', '2位には花印なし');
  assert.equal(likeData(next, shops[1]).flowers, '0', '累計で表彰しない');
});

test('上位3店に順位ごとの一覧から賞品を1つずつ、4位以下と獲得なしには無し。決算は1回だけ', () => {
  const prized = (i: number) => new Set(LIKE_PRIZES[i].flatMap((p) => p.pick.map(([no]) => no)));
  for (let seed = 1; seed <= 20; seed++) {
    const now = T0;
    const g = new Game(newWorld(now, MAX_ITEM), cfg, seededRng(seed), now);
    const shops = Array.from({ length: winners + 2 }, (_, i) => openShop(g, { name: 'n' + i, shopname: 'お店' + i }));
    // 自動交換を止め、交換で増えるハッカ味と賞品を分ける
    for (const s of shops) changeLikes(g, s, false, undefined);
    shops.slice(0, winners + 1).forEach((s, i) => earnLikes(g, s, cost * BigInt(winners + 1 - i)));
    const before = shops.map((s) => [...s.item]);
    const end = g.nextPeriodTime();
    awardLikes(g, end);
    awardLikes(g, end);
    shops.forEach((s, i) => {
      const diff = s.item.map((v, k) => [k + 1, v - before[i][k]] as const).filter(([, d]) => d > 0);
      if (i >= winners) return assert.deepEqual(diff, [], `${i + 1}位には賞品なし`);
      assert.equal(diff.length, 1, `${i + 1}位は1種類だけ`);
      assert.ok(prized(i).has(diff[0][0]), `${i + 1}位の一覧の品`);
    });
  }
});

test('日本時間の月が替わっても所持・累計には影響しない', () => {
  const midnight = Date.parse('2027-01-01T00:00:00+09:00') / 1000;
  const { g, shops: [s] } = setup(1, midnight - 1);
  earnLikes(g, s, 1n);
  assert.equal(likeData(g, s).month_key, '2026-12');
  const next = new Game(g.world, cfg, seededRng(1), midnight);
  assert.equal(likeData(next, s).month_key, '2027-01');
  assert.deepEqual(likeRanking(next, 'month'), []);
  earnLikes(next, s, 2n);
  assert.equal(likeData(next, s).month, '2');
  assert.equal(likeData(next, s).balance, '3');
  assert.equal(likeData(next, s).total, '3');
});

test('HTTP: 倉庫に入った数×標準価格。失敗・DB巻戻し・再送・建て直し・決算でも二重加算なし', async (t) => {
  let now = T0;
  const { app, base, server, store } = await startServer({ clock: () => now, prepare: (store) => setViewerKey({ store }, 'key') });
  t.after(() => { server.close(); store.close(); });
  const seller = await registerShop(base, '革屋さん', 'seller');
  const buyer = await registerShop(base, '仕立屋さん', 'buyer');
  const som = store.ownerByShop(seller.shopId)!.som;
  store.addViewKey(seller.shopId, 'vk_test_likes', 0, 'fixed');
  const viewer = { authorization: 'Bearer vk_test_likes' };
  assert.equal((await fetch(base + '/api/v1/likes', { headers: viewer })).status, 403);
  const raw = (body: object, headers = seller.auth) => fetch(base + '/api/v1/actions?format=json', { method: 'POST', headers, body: JSON.stringify(body) });
  const send = async (body: object, headers = seller.auth) => {
    const r = await raw(body, headers);
    assert.equal(r.status, 200);
    return await r.json() as { results: { ok: boolean; msg: string[] }[]; replayed: number };
  };
  const data = async () => (await (await fetch(base + '/api/v1/likes?format=json', { headers: seller.auth })).json()) as
    ReturnType<typeof likeData> & { ranking: { total: ReturnType<typeof likeRanking> } };
  const item = itemNoByName('獣の革');
  const { price, limit } = BASE_ITEMS[item];
  const actual = Math.ceil(LIKE_RULES.price / price) + 1;
  const count = actual + 1;
  const shop = (id: number) => app.world.shops.find((s) => s.id === id)!;
  assert.equal((await data()).auto, true);
  assert.equal(store.ownerLikes(som), undefined);
  assert.equal((await raw({ type: 'likes', auto: false }, viewer)).status, 403);
  assert.ok((await send({ type: 'likes', auto: false })).results[0].ok);
  shop(seller.shopId).item[item - 1] = count;
  shop(buyer.shopId).money = 1_000_000;
  const created = (await send({ type: 'order', item, price: price * 2, count }, buyer.auth)).results[0];
  assert.ok(created.ok, created.msg.join());
  const order = app.world.orders!.at(-1)!.id;
  shop(buyer.shopId).item[item - 1] = limit - actual;
  const bad = await send({ type: 'deliver', items: [{ order, count }, { order, count }] });
  assert.equal(bad.results[0].ok, false);
  assert.equal(shop(seller.shopId).item[item - 1], count);
  assert.equal((await data()).total, '0');
  const req = { type: 'deliver', order, count, request_id: 'credit' };
  store.db.exec("CREATE TRIGGER fail_credit BEFORE UPDATE ON owner_likes BEGIN SELECT RAISE(ABORT,'test rollback'); END");
  assert.equal((await raw(req)).status, 500);
  store.db.exec('DROP TRIGGER fail_credit');
  assert.equal(shop(seller.shopId).item[item - 1], count);
  assert.equal(store.ownerLikes(som)!.total, '0');
  assert.equal(store.loadWorld(now).orders![0].left, count);
  const result = (await send(req)).results[0];
  assert.ok(result.ok, result.msg.join());
  assert.equal((await send(req)).replayed, 1);
  assert.equal(shop(seller.shopId).item[item - 1], count - actual);
  const earned = String(actual * price);
  const d = await data();
  assert.deepEqual([d.balance, d.period, d.month, d.total], [earned, earned, earned, earned]);
  assert.equal(d.ranking.total[0].likes, earned);
  assert.equal(store.ownerLikes(store.ownerByShop(buyer.shopId)!.som), undefined);
  const exchange = { type: 'likes', count: 1, request_id: 'exchange' };
  assert.ok((await send(exchange)).results[0].ok);
  assert.equal((await send(exchange)).replayed, 1);
  assert.equal(shop(seller.shopId).item[slot], 1);
  const after = await data();
  assert.equal(after.balance, String(BigInt(earned) - cost));
  assert.equal(after.total, earned);
  assert.match(await (await fetch(base + '/api/v1/likes', { headers: seller.auth })).text(), /自動交換オフ/);
  const cookie = (await fetch(base + '/?k=key')).headers.get('set-cookie')!.split(';')[0];
  const page = async (path: string) => (await fetch(base + path, { headers: { cookie } })).text();
  assert.match(await page('/'), new RegExp('<span class="likes" title="今期の納品いいね">👍' + earned.replace(/\B(?=(\d{3})+(?!\d))/g, ',') + '</span>'));
  assert.match(await page('/view/ranking'), /納品いいね.*花印/);
  assert.doesNotMatch(await page('/view/owner/' + som), /所持いいね|自動交換オフ/);
  assert.ok((await send({ type: 'close', confirm: 'closeshop' })).results[0].ok);
  const reopened = await fetch(base + '/api/v1/register?format=json', {
    method: 'POST', headers: seller.auth, body: JSON.stringify({ name: 'seller', shopname: '新革屋さん' }),
  });
  assert.equal(reopened.status, 201);
  const newId = (await reopened.json() as { shop_id: number }).shop_id;
  assert.equal(store.ownerByShop(newId)!.som, som);
  const carried = await data();
  assert.deepEqual([carried.balance, carried.auto, carried.left], [after.balance, false, after.left]);
  now = app.viewerGame().nextPeriodTime();
  const settled = await data();
  assert.deepEqual([settled.period, settled.total, settled.flowers], ['0', earned, '1']);
  assert.equal(store.loadWorld(now).shops.find((s) => s.id === newId)!.likes!.flowers, '1');
  assert.match(await page('/view/owner/' + som), /花印 1個/);
  assert.equal((await data()).flowers, '1');
});

test('SQLite・HTTP: 安全整数を超えても1の位を保持し、int64の上限で止まる。店とsomは索引で引く', async (t) => {
  const { app, base, server, store } = await startServer({ clock: () => T0 });
  t.after(() => { server.close(); store.close(); });
  const { auth, shopId } = await registerShop(base, '数字のお店');
  const g = app.viewerGame();
  const s = g.shopById(shopId)!;
  const big = standardLikes(Number.MAX_SAFE_INTEGER, 3);
  assert.equal(big, BigInt(Number.MAX_SAFE_INTEGER) * 3n);
  assert.throws(() => standardLikes(Number.MAX_SAFE_INTEGER + 1, 1), GameError);
  changeLikes(g, s, false, undefined);
  earnLikes(g, s, big);
  store.saveWorld(g.world, g.newLogs, T0, cfg.logExpireTime, () => store.saveLikes(g.changedLikes));
  assert.equal(store.loadWorld(T0).shops[0].likes!.total, String(big));
  const json = await (await fetch(base + '/api/v1/likes?format=json', { headers: auth })).json() as ReturnType<typeof likeData>;
  assert.equal(json.total, String(big));
  const max = (1n << 63n) - 1n;
  earnLikes(g, s, max - big);
  assert.throws(() => earnLikes(g, s, 1n), GameError);
  assert.equal(s.likes!.total, String(max));
  store.saveWorld(g.world, [], T0, cfg.logExpireTime, () => store.saveLikes(g.changedLikes));
  assert.equal(store.loadWorld(T0).shops[0].likes!.total, String(max));
  for (const sql of ['SELECT som FROM owners WHERE shop_id = ?', 'SELECT total FROM owner_likes WHERE som = ?']) {
    const plan = store.db.prepare('EXPLAIN QUERY PLAN ' + sql).all(1) as { detail: string }[];
    assert.match(plan[0].detail, /SEARCH .* USING .*INDEX/);
  }
});

test('旧版から最初の操作が店じまいでも、建て直しで今期の配布済み枠を戻さない', async (t) => {
  const { app, base, server, store } = await startServer({ clock: () => T0 });
  t.after(() => { server.close(); store.close(); });
  const { auth: headers, shopId } = await registerShop(base, '元の店');
  orderStats(app.viewerGame()).thanked = { [shopId]: perPeriod };
  const post = (path: string, body: object) => fetch(base + '/api/v1/' + path, {
    method: 'POST', headers, body: JSON.stringify(body),
  });
  assert.equal((await post('actions', { type: 'close', confirm: 'closeshop' })).status, 200);
  assert.equal((await post('register', { name: 'again', shopname: '新しい店' })).status, 201);
  const d = await (await fetch(base + '/api/v1/likes?format=json', { headers })).json() as ReturnType<typeof likeData>;
  assert.deepEqual([d.left, d.auto, d.balance, d.total], [0, true, '0', '0']);
});
