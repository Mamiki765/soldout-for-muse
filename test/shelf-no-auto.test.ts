// 2.13.1 自分の棚をほかの店の自動買取に出さない設定 (目安箱#61) のテスト。数字は品のデータと AUTO_RULES から取り、決まりを確かめる
// This program is free software under the GNU GPL v2 or later. See LICENSE.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_CONFIG as BASE_CONFIG } from '../src/config.js';
import { BASE_ITEMS, itemNoByName, MAX_ITEM } from '../src/data/catalog.js';
import { enterShop, openShop } from '../src/engine/actions.js';
import { Game, GameError } from '../src/engine/game.js';
import { staleAt } from '../src/engine/orders.js';
import { addReserveAction, autoOrdersTick, autoSetting, createAutoOrder, shelfAutoAllowed } from '../src/engine/autoorders.js';
import { seededRng } from '../src/engine/rng.js';
import { newWorld, type Shop, type World } from '../src/engine/types.js';
import { ordersData } from '../src/api/views.js';

const CFG = { ...BASE_CONFIG, couponTime: 0 };
const T0 = Math.floor(1_800_000_000 / 3600) * 3600;
const STALE = staleAt(T0);
const LEATHER = itemNoByName('獣の革');
const HERB = itemNoByName('薬草');
const STD = BASE_ITEMS[LEATHER].price;

function setup() {
  const world = newWorld(T0, MAX_ITEM);
  const g0 = new Game(world, CFG, seededRng(1), T0);
  const buyer = openShop(g0, { name: 'ruri', shopname: '買い手' });
  const seller = openShop(g0, { name: 'stia', shopname: '売り手' });
  for (const s of [buyer, seller]) {
    s.time = T0 - 48 * 3600;
    s.money = 1_000_000;
    s.showcasecount = 4;
  }
  return { world, buyer, seller };
}

function shop(world: World, id: number): Shop {
  return world.shops.find((s) => s.id === id)!;
}

function act<T>(world: World, dt: Shop, now: number, fn: (g: Game, me: Shop) => T): T {
  const g = new Game(world, CFG, seededRng(2), now);
  const me = g.shopById(dt.id)!;
  enterShop(g, me, true);
  return fn(g, me);
}

/** 売り手の棚に革を並べ、買い手が単価以上の自動募集を出して、自動買取の時刻まで進める。売り手の棚に残った数を返す */
function run(setSeller?: (g: Game, me: Shop) => unknown): { left: number; count: number } {
  const { world, buyer, seller } = setup();
  const s = shop(world, seller.id);
  const count = 10;
  s.item[LEATHER - 1] = count;
  s.showcase[0] = LEATHER;
  s.price[0] = STD;
  if (setSeller) act(world, seller, T0, setSeller);
  act(world, buyer, T0, (g, me) => addReserveAction(g, me, 600));
  act(world, buyer, T0, (g, me) => createAutoOrder(g, me, { itemno: LEATHER, price: STD, keep: count }));
  autoOrdersTick(new Game(world, CFG, seededRng(3), STALE), STALE - 60, STALE);
  return { left: shop(world, seller.id).item[LEATHER - 1], count };
}

test('何も設定しない店の棚は今までどおり自動買取の相手になる', () => {
  const r = run();
  assert.ok(r.left < r.count, '既定では買われる');
});

test('棚すべてを出さない (shelf:false) と、自動買取で買われない。true で元に戻る', () => {
  const off = run((g, me) => autoSetting(g, me, { shelf: false }));
  assert.equal(off.left, off.count, '1個も減らない');
  const back = run((g, me) => {
    autoSetting(g, me, { shelf: false });
    return autoSetting(g, me, { shelf: true });
  });
  assert.ok(back.left < back.count, '戻せば買われる');
});

test('品ごとに出さない (shelf:false, item) と、その品だけ買われない。ほかの品は出したまま', () => {
  const off = run((g, me) => autoSetting(g, me, { shelf: false, shelfItem: LEATHER }));
  assert.equal(off.left, off.count);
  const other = run((g, me) => autoSetting(g, me, { shelf: false, shelfItem: HERB }));
  assert.ok(other.left < other.count, '別の品を止めても革は買われる');
  const { world, seller } = setup();
  act(world, seller, T0, (g, me) => {
    autoSetting(g, me, { shelf: false, shelfItem: LEATHER });
    assert.equal(shelfAutoAllowed(me, LEATHER), false);
    assert.equal(shelfAutoAllowed(me, HERB), true);
    autoSetting(g, me, { shelf: true, shelfItem: LEATHER });
    assert.equal(shelfAutoAllowed(me, LEATHER), true);
    assert.equal(me.shelfNoAuto, undefined, '全部戻したら設定は残らない');
  });
});

test('棚の設定は自分の自動買取・自動納品のオン・オフを変えない (予備時間を初めて入れたときのオンも今までどおり)', () => {
  const { world, seller } = setup();
  act(world, seller, T0, (g, me) => {
    autoSetting(g, me, { shelf: false });
    assert.equal(me.auto, undefined, '棚の設定だけでは自動の設定を作らない');
    addReserveAction(g, me, 60);
    const a = me.auto as Shop['auto'];
    assert.deepEqual([a?.buy, a?.deliver], [true, true]);
  });
});

test('item だけ (shelf なし) はまちがいとして止める', () => {
  const { world, seller } = setup();
  assert.throws(() => act(world, seller, T0, (g, me) => autoSetting(g, me, { shelfItem: LEATHER })), GameError);
});

test('一覧の JSON に棚を自動買取に出すかと出さない品が出る (既定は出す・出さない品なし)', () => {
  const { world, seller } = setup();
  act(world, seller, T0, (g, me) => {
    const before = ordersData(g, me, {}).today!;
    assert.equal(before.shelf_auto, true);
    assert.deepEqual(before.shelf_auto_off, []);
    autoSetting(g, me, { shelf: false, shelfItem: LEATHER });
    const after = ordersData(g, me, {}).today!;
    assert.equal(after.shelf_auto, true);
    assert.deepEqual(after.shelf_auto_off.map((x) => x.item), [LEATHER]);
    autoSetting(g, me, { shelf: false });
    assert.equal(ordersData(g, me, {}).today!.shelf_auto, false);
  });
});
