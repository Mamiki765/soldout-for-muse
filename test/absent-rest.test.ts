// 2.31.0 経営者不在の自動の休業の決まり: 閉店の前に休業をはさむ。行動すればすぐ再開し、戻らなければ1回の休業のあとで閉店する。
// This program is free software under the GNU GPL v2 or later. See LICENSE.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { digestData, meData } from '../src/api/views.js';
import { DEFAULT_CONFIG } from '../src/config.js';
import { itemNoByName } from '../src/data/catalog.js';
import { enterShop } from '../src/engine/actions.js';
import { Game } from '../src/engine/game.js';
import { createOrder, orders } from '../src/engine/orders.js';
import { ABSENT_REST_DAYS, restGuard } from '../src/engine/rest.js';
import { seededRng } from '../src/engine/rng.js';
import { turn } from '../src/engine/turn.js';
import type { World } from '../src/engine/types.js';
import { closingAt, peekData } from '../src/engine/watch.js';
import { openTown, registerShop, startServer } from './helpers.js';

const T0 = 1_800_000_000;
const DAY = 86400;
const HERB = itemNoByName('薬草');

/** a は来ない店、b は毎日来る店 */
function setup(money = 1_000_000) {
  const { world, shops: [a, b] } = openTown({ now: T0, shops: [['aki', 'アキ商店'], ['mute', 'ミュート堂']], each: { money } });
  return { world, a: a.id, b: b.id };
}

/** b だけが来ている街を at まで進める */
function pass(world: World, b: number, at: number): Game {
  let g = new Game(world, DEFAULT_CONFIG, seededRng(3), world.lasttime);
  while (g.now < at) {
    g = new Game(world, DEFAULT_CONFIG, seededRng(3), Math.min(at, g.now + DAY));
    world.shops.find((s) => s.id === b)!.lastlogin = g.now;
    turn(g);
  }
  return g;
}

/** a が自動の休業に入ったところまで進める */
function absent(money?: number) {
  const s = setup(money);
  const limit = closingAt(new Game(s.world, DEFAULT_CONFIG, seededRng(3), T0), s.world.shops.find((x) => x.id === s.a)!);
  const before = pass(s.world, s.b, limit - 1);
  assert.equal(before.shopById(s.a)!.rest, undefined, '期限までは営業中');
  const g = pass(s.world, s.b, limit + DEFAULT_CONFIG.updateTime + 1);
  return { ...s, g };
}

test('不在の期限が来たら、閉店せずに休業に入る。街の出来事も休業の文', () => {
  const { a, g } = absent();
  const me = g.shopById(a)!;
  assert.ok(me.rest?.auto);
  assert.equal(me.rest.until, me.rest.since + ABSENT_REST_DAYS * DAY);
  assert.equal(g.shopIndex(a), -1, '順位と店数から外れる');
  assert.ok(g.newLogs.some((l) => l.from === 0 && /アキ商店が経営者不在により休業に入りました/.test(l.msg)));
  assert.ok(!g.newLogs.some((l) => /閉店しました/.test(l.msg)));
  // 本人には、戻り方と閉店の時刻が digest・peek で分かる
  assert.match(digestData(g, me, 0 as never, null as never).warnings.join(), /自動で休業中.*再開しないと閉店/);
  assert.equal(meData(g, me).closing_at, me.rest.until);
  const peek = peekData(g, me);
  assert.deepEqual(peek.alerts.map((x) => x.type), ['closing_soon'], '休業中に鳴るのは閉店の予告だけ');
  assert.ok(peek.next_timed! < me.rest.until, '閉店より前に、もう一度鳴る時刻がある');
});

test('戻って行動すると、決算を待たずにすぐ再開し、不在の時計も数え直す', () => {
  const { a, world, g } = absent();
  const me = g.shopById(a)!;
  assert.deepEqual([restGuard(g, me, 'reopen'), restGuard(g, me, 'close')], [[], []], '再開と店じまいは、その行動に任せる');
  const kept = { rank: me.rank, money: me.money, moneystock: me.moneystock, item: [...me.item] };
  enterShop(g, me, true);
  assert.match(restGuard(g, me, 'comment')[0], /再開/, 'ひとことだけでも戻ってきた印');
  assert.equal(me.rest, undefined);
  assert.deepEqual({ rank: me.rank, money: me.money, moneystock: me.moneystock, item: [...me.item] }, kept);
  assert.ok(closingAt(g, me) >= g.now + DEFAULT_CONFIG.expireTime);
  const next = new Game(world, DEFAULT_CONFIG, seededRng(3), g.now + DAY);
  turn(next);
  assert.equal(next.shopById(a)!.rest, undefined, '再開のあと、すぐ休業に戻らない');
});

test('休業の期限まで戻らなければ、再開せずにそこで閉店する', () => {
  const { a, b, world, g } = absent();
  const until = g.shopById(a)!.rest!.until;
  const money = g.shopById(a)!.money;
  g.shopById(a)!.moneystock = 1_000_000; // 入金庫だけは閉じても残るので、閉じた店がもう一度休業に回されないかも見る
  let now = pass(world, b, until - 1);
  assert.ok(now.shopById(a)!.rest?.auto, '期限までは休業のまま');
  assert.equal(now.shopById(a)!.money, money, '休業中は維持費がかからない');
  now = pass(world, b, until + DEFAULT_CONFIG.updateTime + 1);
  assert.equal(now.shopById(a), undefined);
  assert.ok(now.newLogs.some((l) => l.msg === 'アキ商店が経営者不在により閉店しました'));
  assert.ok(!now.newLogs.some((l) => /再開しました|休業に入りました/.test(l.msg)), '閉店と食い違う知らせを出さない');
  const copy = now.closedShops.find((s) => s.id === a)!;
  assert.equal(copy.closed!.reason, '経営者不在');
  assert.equal(copy.rest, undefined, '写しに休業の印を残さない (救済で戻せるように)');
});

test('募集の預かり金は戻り、預かり金を足せば今期の分を払える店も休業に入れる', () => {
  const { world, a, b } = setup();
  let g = new Game(world, DEFAULT_CONFIG, seededRng(3), T0);
  const me = g.shopById(a)!;
  const limit = closingAt(g, me);
  g = pass(world, b, limit - 1);
  const dt = g.shopById(a)!;
  enterShop(g, dt, false);
  dt.time = g.now - DEFAULT_CONFIG.maxStockTime;
  createOrder(g, dt, { itemno: HERB, count: 100, price: g.items[HERB].price, hours: 48 });
  const escrow = orders(g).find((o) => o.shop === a)!.escrow;
  dt.costtoday = escrow - 1000;
  dt.money = dt.moneystock = 0;
  const after = pass(world, b, limit + DEFAULT_CONFIG.updateTime + 1);
  assert.ok(after.shopById(a)!.rest?.auto);
  assert.ok(!orders(after).some((o) => o.shop === a));
  assert.ok(after.shopById(a)!.money + after.shopById(a)!.moneystock > 0);
});

test('今期の分を払いきれない店は、休業のせいで倒産させない', () => {
  const { world, a, b } = setup();
  const g = new Game(world, DEFAULT_CONFIG, seededRng(3), T0);
  const limit = closingAt(g, g.shopById(a)!);
  const dt = pass(world, b, limit - 1).shopById(a)!;
  dt.money = dt.moneystock = 0;
  dt.costtoday = 1000;
  const now = new Game(world, DEFAULT_CONFIG, seededRng(3), limit + DEFAULT_CONFIG.updateTime + 1);
  assert.ok(now.now < now.nextPeriodTime(), '決算をまたがない');
  turn(now);
  assert.ok(now.shopById(a), '閉じていない');
  assert.equal(now.shopById(a)!.rest, undefined, '営業のまま決算を待つ');
});

test('API: 休業中の店が行動すると再開し、自分で休むときの確認も出せる', async (t) => {
  let now = T0;
  const { base, server, app } = await startServer({ clock: () => now });
  t.after(() => server.close());
  const { auth, shopId } = await registerShop(base, 'るすばん商店');
  const shop = () => app.world.shops.find((s) => s.id === shopId)!;
  const act = async (body: unknown) => (await fetch(base + '/api/v1/actions', { method: 'POST', headers: auth, body: JSON.stringify(body) })).text();
  now += DEFAULT_CONFIG.expireTime + DEFAULT_CONFIG.updateTime + 1;
  const digest = await (await fetch(base + '/api/v1/digest', { headers: auth })).text();
  assert.match(digest, /自動で休業中/);
  assert.ok(shop().rest?.auto, '見るだけでは再開しない');
  const town = (await (await fetch(base + '/api/v1/town?format=json', { headers: auth })).json()) as { resting: { id: number; auto: boolean }[] };
  assert.equal(town.resting.find((r) => r.id === shopId)!.auto, true);
  assert.match(await act({ type: 'rest', days: 10 }), /確認:/);
  assert.ok(shop().rest?.auto, '失敗した行動では再開しない');
  assert.match(await act({ type: 'reopen' }), /OK reopen/);
  assert.equal(shop().rest, undefined);
});
