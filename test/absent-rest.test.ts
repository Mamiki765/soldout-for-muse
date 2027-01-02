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

/** a が自動の休業に入ったところ (不在の期限のあとの決算) まで進める */
function absent() {
  const s = setup();
  const first = new Game(s.world, DEFAULT_CONFIG, seededRng(3), T0);
  const settled = first.periodAfter(closingAt(first, first.shopById(s.a)!));
  const before = pass(s.world, s.b, settled - 1);
  assert.equal(before.shopById(s.a)!.rest, undefined, '期限のあとの決算までは営業中');
  const g = pass(s.world, s.b, settled + 1);
  return { ...s, g, settled };
}

test('不在の期限のあとの決算で、閉店せずに休業に入る。街の出来事も休業の文', () => {
  const { a, g } = absent();
  const me = g.shopById(a)!;
  assert.ok(me.rest?.auto);
  assert.equal(me.rest.until, g.now + ABSENT_REST_DAYS * DAY);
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

test('休業に入ってすぐ再開しても、維持費・税・熟練の減りは、休業しなかった店と同じ1回ずつ', () => {
  const run = (comesBack: boolean) => {
    const { world, a, b } = setup();
    const me = () => world.shops.find((s) => s.id === a)!;
    Object.assign(me(), { showcasecount: 4, showcase: [], price: [], moneystock: 5_000_000, exp: { 9: 1000 } });
    const first = new Game(world, DEFAULT_CONFIG, seededRng(3), T0);
    const settled = first.periodAfter(closingAt(first, me()));
    pass(world, b, settled - 1);
    // 休業しない店は、期限の直前に1回だけ行動した店
    if (!comesBack) me().lastlogin = settled - 1;
    const g = pass(world, b, settled + 1);
    assert.equal(!!me().rest?.auto, comesBack);
    if (comesBack) {
      enterShop(g, me(), true);
      restGuard(g, me(), 'shelf');
      assert.equal(me().rest, undefined);
    }
    pass(world, b, settled + DEFAULT_CONFIG.oneDayTime + 1); // 次の決算まで
    return { money: me().money, moneystock: me().moneystock, exp: me().exp };
  };
  assert.deepEqual(run(true), run(false));
});

test('出していた募集は取り下げて、預かり金を店に戻す', () => {
  const { world, a, b } = setup();
  const g = new Game(world, DEFAULT_CONFIG, seededRng(3), T0);
  const settled = g.periodAfter(closingAt(g, g.shopById(a)!));
  const now = pass(world, b, settled - 1);
  const dt = now.shopById(a)!;
  enterShop(now, dt, false);
  dt.time = now.now - DEFAULT_CONFIG.maxStockTime;
  createOrder(now, dt, { itemno: HERB, count: 100, price: now.items[HERB].price, hours: 48 });
  const escrow = orders(now).find((o) => o.shop === a)!.escrow;
  const money = dt.money + dt.moneystock;
  const after = pass(world, b, settled + 1);
  const me = after.shopById(a)!;
  assert.ok(me.rest?.auto);
  assert.ok(!orders(after).some((o) => o.shop === a));
  assert.ok(me.money + me.moneystock > money, `預かり金 ￥${escrow} が戻る`);
});

test('街の計算が遅れても、戻ってくるための日数は知らせを出したときから数える', () => {
  const { world, a } = setup();
  const g = new Game(world, DEFAULT_CONFIG, seededRng(3), T0 + 60 * DAY);
  turn(g);
  assert.equal(g.shopById(a)!.rest!.until, g.now + ABSENT_REST_DAYS * DAY);
});

test('API: 休業中の店が行動すると再開し、自分で休むときの確認も出せる', async (t) => {
  let now = T0;
  const { base, server, app } = await startServer({ clock: () => now });
  t.after(() => server.close());
  const { auth, shopId } = await registerShop(base, 'るすばん商店');
  const shop = () => app.world.shops.find((s) => s.id === shopId)!;
  const act = async (body: unknown) => (await fetch(base + '/api/v1/actions', { method: 'POST', headers: auth, body: JSON.stringify(body) })).text();
  now += DEFAULT_CONFIG.expireTime + DEFAULT_CONFIG.oneDayTime;
  const digest = await (await fetch(base + '/api/v1/digest', { headers: auth })).text();
  assert.match(digest, /休業中\/.*自動で休業中/s, '自分で休む「改装中」とは別の言葉で出る');
  assert.doesNotMatch(digest, /改装中/);
  assert.ok(shop().rest?.auto, '見るだけでは再開しない');
  const town = (await (await fetch(base + '/api/v1/town?format=json', { headers: auth })).json()) as { resting: { id: number; auto: boolean }[] };
  assert.equal(town.resting.find((r) => r.id === shopId)!.auto, true);
  assert.match(await act({ type: 'rest', days: 10 }), /確認:/);
  assert.ok(shop().rest?.auto, '失敗した行動では再開しない');
  assert.match(await act({ type: 'reopen' }), /OK reopen/);
  assert.equal(shop().rest, undefined);
});
