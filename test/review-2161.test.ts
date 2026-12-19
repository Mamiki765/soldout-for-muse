// SOLD OUT for Muse — 6.2 Ultra 点検 (12/18) で直したところの決まり:
// 決算中に取り下げた募集の明細は店だけのもの (観戦側の「前回の決算」に出さない)・決算と同じ00分の自動納品も順位に入る。
// This program is free software under the GNU GPL v2 or later. See LICENSE.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_CONFIG as BASE_CONFIG } from '../src/config.js';
import { BASE_ITEMS, itemNoByName, MAX_ITEM } from '../src/data/catalog.js';
import { enterShop, openShop } from '../src/engine/actions.js';
import { Game } from '../src/engine/game.js';
import { AUTO_RULES, cancelOrdersToPay, createOrder, staleAt } from '../src/engine/orders.js';
import { addReserveAction, createAutoOrder, editAutoDeliver } from '../src/engine/autoorders.js';
import { turn } from '../src/engine/turn.js';
import { seededRng } from '../src/engine/rng.js';
import { newWorld, type Shop, type World } from '../src/engine/types.js';

const CFG = { ...BASE_CONFIG, couponTime: 0 };
const T0 = Math.floor(1_800_000_000 / 3600) * 3600;
const HOUR = 3600;
const LEATHER = itemNoByName('獣の革');
const STD = BASE_ITEMS[LEATHER].price;

function setup() {
  const world = newWorld(T0, MAX_ITEM);
  const g0 = new Game(world, CFG, seededRng(1), T0);
  const buyer = openShop(g0, { name: 'ruri', shopname: '瑠璃のしおり堂' });
  const seller = openShop(g0, { name: 'yama', shopname: '山師の店' });
  const other = openShop(g0, { name: 'kawa', shopname: '革屋' });
  for (const s of [buyer, seller, other]) {
    s.time = T0 - 48 * HOUR;
    s.money = 1_000_000;
    s.showcasecount = 4;
  }
  return { world, buyer, seller, other };
}

const shop = (world: World, id: number): Shop => world.shops.find((s) => s.id === id)!;

function act<T>(world: World, dt: Shop, now: number, fn: (g: Game, me: Shop) => T): T {
  const g = new Game(world, CFG, seededRng(2), now);
  const me = g.shopById(dt.id)!;
  enterShop(g, me, true);
  return fn(g, me);
}

test('決算の支払いが足りず取り下げた募集・休ませた自動募集の明細 (数量・返金額) は、観戦側も読む「前回の決算」に載らず、本人の明細には残る', () => {
  const { world, buyer } = setup();
  act(world, buyer, T0, (g, me) => createOrder(g, me, { itemno: LEATHER, price: STD, count: 10, hours: 48 }));
  act(world, buyer, T0, (g, me) => addReserveAction(g, me, 'max'));
  act(world, buyer, T0, (g, me) => createAutoOrder(g, me, { itemno: LEATHER, price: STD, keep: 5 }));
  const g = new Game(world, CFG, seededRng(3), T0 + HOUR);
  const me = g.shopById(buyer.id)!;
  // 決算の中 (turnPeriod と同じ印) で、払えない額を払おうとする
  g.periodMode = true;
  g.world.periodLog = [];
  const n = cancelOrdersToPay(g, me, me.money + me.moneystock + 10_000_000);
  g.periodMode = false;
  assert.ok(n >= 1, '取り下げ・休ませが起きている');
  assert.deepEqual(world.periodLog.filter((l) => /募集#/.test(l.msg)), [], '前回の決算には出さない');
  const own = g.newLogs.filter((l) => l.from === buyer.id && /募集#/.test(l.msg));
  assert.equal(own.length, n, '本人の明細には1件ずつ残る');
});

test('決算と同じ00分の自動納品で増えた売上も、その決算の順位 (優勝店) に入る', () => {
  const { world, buyer, seller, other } = setup();
  const g0 = new Game(world, CFG, seededRng(1), T0);
  const P = g0.nextPeriodTime();
  // P の00分にちょうど新鮮でなくなる (自動納品の相手になる) 募集。P より後まで開いている
  let created = P - AUTO_RULES.staleHours * HOUR;
  while (staleAt(created) > P) created -= HOUR;
  for (const s of [buyer, seller, other]) s.time = created - 48 * HOUR;
  const count = 100;
  act(world, buyer, created, (g, me) => createOrder(g, me, { itemno: LEATHER, price: STD, count, hours: 48 }));
  const s = shop(world, seller.id);
  s.item[LEATHER - 1] = count;
  act(world, seller, created, (g, me) => addReserveAction(g, me, 'max'));
  act(world, seller, created, (g, me) => editAutoDeliver(g, me, { item: LEATHER, keep: 0, minPrice: STD }));
  // 前期の順位はみな同じ扱い・同じ格。革屋は納品が無ければ山師の店より上、納品の売上が入れば下
  const o = shop(world, other.id);
  for (const [i, x] of [buyer, seller, other].entries()) {
    const sh = shop(world, x.id);
    sh.rankingyesterday = i + 1;
    sh.saletoday = sh.taxtoday = sh.saleyesterday = sh.taxyesterday = sh.profitstock = 0;
  }
  o.saletoday = Math.floor((count * STD) / 4);
  world.lasttime = P - 10 * 60;
  const g = new Game(world, CFG, seededRng(1), P + 60);
  assert.equal(turn(g), true);
  assert.equal(s.item[LEATHER - 1], 0, '決算と同じ00分に納めている');
  const win = world.periodLog.find((l) => /今期の優勝店は/.test(l.msg));
  assert.match(win?.msg ?? '', /山師の店/, '納品の売上が入った店が優勝');
  assert.equal(s.rankingcount, 1);
  assert.equal(o.rankingcount, 0);
});
