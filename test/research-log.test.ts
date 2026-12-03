// 調べもの用の記録 (2.0.3): 店の決算記録 (shop_history) と、期限の来た出来事の控え (logs_archive) の決まり
// This program is free software under the GNU GPL v2 or later. See LICENSE.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_CONFIG as BASE_CONFIG } from '../src/config.js';
import { MAX_ITEM } from '../src/data/catalog.js';
import { openShop } from '../src/engine/actions.js';
import { Game } from '../src/engine/game.js';
import { turnPeriod } from '../src/engine/period.js';
import { seededRng } from '../src/engine/rng.js';
import { SHOP_HISTORY_KEEP, shopPeriodRow, type ShopPeriodRow } from '../src/engine/shop-history.js';
import { newWorld } from '../src/engine/types.js';
import { LOG_ARCHIVE_KEEP_SECONDS, Store } from '../src/store.js';
import { registerShop, startServer } from './helpers.js';

const DEFAULT_CONFIG = { ...BASE_CONFIG, couponTime: 0 };
const T0 = 1_800_000_000;

function town() {
  const world = newWorld(T0, MAX_ITEM);
  const g = new Game(world, DEFAULT_CONFIG, seededRng(1), T0);
  const a = openShop(g, { name: 'a', shopname: 'A商店' });
  const b = openShop(g, { name: 'b', shopname: 'B商店' });
  const c = openShop(g, { name: 'c', shopname: 'C商店' });
  for (const s of [a, b, c]) s.money = 1_000_000;
  return { world, g, a, b, c };
}

test('決算を越えると、営業中の店は1店1行ずつ決算記録に残り、売上や順位はその期の締めの値になる', () => {
  const { g, a } = town();
  a.saletoday = 12345;
  a.itemtoday = { 3: 2 };
  const at = g.nextPeriodTime();
  turnPeriod(g, at);
  assert.equal(g.newShopRows.length, g.allShops.length);
  assert.deepEqual(new Set(g.newShopRows.map((r) => r.shop)), new Set(g.allShops.map((s) => s.id)), '同じ店を二度書かない');
  const row = g.newShopRows.find((r) => r.shop === a.id)!;
  assert.equal(row.at, at);
  assert.equal(row.state, 'open');
  assert.equal(row.sale, a.saleyesterday, '今期の売上は前期へ移したあとの値で書く');
  assert.deepEqual(row.sold, a.itemyesterday);
  assert.equal(row.ranking, a.rankingyesterday);
  assert.equal(row.money, a.money, '資金は決算で引いたあと');
});

test('この決算で倒産した店は closed として1行残り、前から閉じていた店は書かない', () => {
  const { g, a, b } = town();
  g.closeShop(b.id, '自主閉店');
  a.money = 0;
  a.moneystock = 0;
  a.costtoday = 1_000_000;
  turnPeriod(g, g.nextPeriodTime());
  assert.equal(a.status, 0, '倒産した');
  const rows = g.newShopRows;
  assert.ok(!rows.some((r) => r.shop === b.id), '決算の前に閉じた店は書かない');
  const row = rows.find((r) => r.shop === a.id)!;
  assert.equal(row.state, 'closed');
  assert.ok(row.money < 0, '足りなかった額が見える (0 にされる前の資金)');
  assert.ok(row.cost > 0, '引こうとした維持費が残る');
});

test('改装中の店も rest として1行残る', () => {
  const { g, c } = town();
  c.rest = { since: T0 } as unknown as NonNullable<typeof c.rest>;
  turnPeriod(g, g.nextPeriodTime());
  assert.equal(g.newShopRows.find((r) => r.shop === c.id)?.state, 'rest');
});

test('店の決算記録は新しいほうから SHOP_HISTORY_KEEP 期だけ残し、店主の som を付ける', async () => {
  let now = T0;
  const store = new Store(':memory:');
  const { base, server } = await startServer({ clock: () => now, store });
  try {
    const { shopId, auth } = await registerShop(base, 'A商店');
    // 決算を2回越えて、どこかに1回アクセスする
    now += DEFAULT_CONFIG.oneDayTime * 2 + 60;
    assert.equal((await fetch(base + '/api/v1/me?format=json', { headers: auth })).status, 200);
    const h = store.shopHistory(shopId, 100);
    assert.ok(h.length >= 2, '越えた決算ごとに1行');
    assert.ok(h.every((x) => x.som), '店主の som が付く');
    assert.ok(h[0].at > h[1].at, '新しい順');
  } finally {
    server.close();
  }

  const s2 = new Store(':memory:');
  const { a } = town();
  const row = (at: number, shop: number): ShopPeriodRow => ({ ...shopPeriodRow(a, at, 'open'), shop });
  for (let i = 1; i <= SHOP_HISTORY_KEEP + 5; i++) s2.addShopRows([row(i * 100, 1), row(i * 100, 2)], SHOP_HISTORY_KEEP);
  const h1 = s2.shopHistory(1, 1000);
  assert.equal(h1.length, SHOP_HISTORY_KEEP);
  assert.equal(h1[0].at, (SHOP_HISTORY_KEEP + 5) * 100);
});

test('期限の来た出来事は、ゲームの出来事からは今までどおり消え、控えに LOG_ARCHIVE_KEEP_SECONDS だけ残る', () => {
  const store = new Store(':memory:');
  const world = newWorld(T0, MAX_ITEM);
  const keep = DEFAULT_CONFIG.logExpireTime * 2;
  const log = (time: number, msg: string) => ({ time, mode: 0, from: 1, to: 0, msg });
  store.saveWorld(world, [log(T0, '古い')], T0, keep);
  store.saveWorld(world, [log(T0 + keep + 10, '新しい')], T0 + keep + 10, keep);
  const db = store.db;
  const live = () => (db.prepare('SELECT msg FROM logs ORDER BY id').all() as { msg: string }[]).map((r) => r.msg);
  const archived = () => (db.prepare('SELECT msg FROM logs_archive ORDER BY id').all() as { msg: string }[]).map((r) => r.msg);
  assert.deepEqual(live(), ['新しい'], 'ゲームの出来事は期限で消える');
  assert.deepEqual(archived(), ['古い'], '消した出来事は控えに移る');
  // 控えの期限を過ぎたら控えからも消える
  const later = T0 + LOG_ARCHIVE_KEEP_SECONDS + 5;
  store.saveWorld(world, [log(later, 'もっと新しい')], later, keep);
  assert.ok(!archived().includes('古い'), '控えも期限で消える');
  assert.ok(archived().includes('新しい'));
});
