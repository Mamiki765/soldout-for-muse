// SOLD OUT for Muse — 第2回店主アンケートの困りごとから拾った小さな足し (2.7.5) の決まり。
// buy の max_price・募集一覧の「決算前に〆」・/me の預かり中の品
// This program is free software under the GNU GPL v2 or later. See LICENSE.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { startServer, registerShop } from './helpers.js';
import { itemNoByName, BASE_ITEMS } from '../src/data/catalog.js';

const T0 = 1_800_000_000;
type J = Record<string, any>;

async function setup(now: () => number) {
  const t = await startServer({ clock: now });
  const a = await registerShop(t.base, '買い手の店', 'kaite');
  const b = await registerShop(t.base, '売り手の店', 'urite');
  const act = async (s: { auth: Record<string, string> }, body: unknown): Promise<J> => {
    const j = (await (await fetch(t.base + '/api/v1/actions?format=json', { method: 'POST', headers: s.auth, body: JSON.stringify(body) })).json()) as J;
    return j.results ? j.results[0] : j;
  };
  const get = async (s: { auth: Record<string, string> }, path: string): Promise<J> =>
    (await (await fetch(t.base + '/api/v1' + path + (path.includes('?') ? '&' : '?') + 'format=json', { headers: s.auth })).json()) as J;
  const shop = (s: { shopId: number }) => t.app.world.shops.find((x) => x.id === s.shopId)!;
  return { t, a, b, act, get, shop };
}

test('buy の max_price: 今の単価がそれ以下なら買い、超えていれば時間もお金も使わずに止める', async () => {
  let now = T0;
  const { t, a, act, get, shop } = await setup(() => now);
  try {
    now += 301;
    t.app.world.wholestore[itemNoByName('薬草') - 1] = 500;
    const m = await get(a, '/market');
    const c = (m.items as J[]).find((x) => x.price > 1 && x.stock > 10 && !x.bargain_stock)!;
    assert.ok(c, '市場に買える品がある');
    const snap = () => ({ money: shop(a).money, time: shop(a).time, have: shop(a).item[c.item - 1] });
    const before = snap();
    const ng = await act(a, { type: 'buy', item: c.item, count: 1, max_price: c.price - 1 });
    assert.equal(ng.ok, false, JSON.stringify(ng));
    assert.match(JSON.stringify(ng), /max_price/);
    assert.deepEqual(snap(), before, '止めたときは何も変わらない');
    const ok = await act(a, { type: 'buy', item: c.item, count: 1, max_price: c.price + 1000 });
    assert.equal(ok.ok, true, JSON.stringify(ok));
    const after = snap();
    assert.equal(after.have, before.have + 1);
    assert.ok(before.money - after.money <= c.price + 1000, '上限を超えて払わない');
    assert.ok(after.money >= 0);
  } finally {
    t.server.close();
  }
});

test('値動きで price が合わずに止まったとき、市場なら max_price の案内が付く', async () => {
  let now = T0;
  const { t, a, act, get } = await setup(() => now);
  try {
    now += 301;
    t.app.world.wholestore[itemNoByName('薬草') - 1] = 500;
    const m = await get(a, '/market');
    const c = (m.items as J[]).find((x) => x.price > 1 && x.stock > 10 && !x.bargain_stock)!;
    const ng = await act(a, { type: 'buy', item: c.item, count: 1, price: c.price + 1 });
    assert.equal(ng.ok, false);
    assert.match(JSON.stringify(ng), /max_price/);
  } finally {
    t.server.close();
  }
});

test('募集一覧の「決算前に〆」は、次の決算より前に期限が来て締まる募集にだけ付く (再掲するものには付かない)', async () => {
  let now = T0;
  const { t, a, b, act, get } = await setup(() => now);
  try {
    now += 301;
    const LEATHER = itemNoByName('獣の革');
    const std = BASE_ITEMS[LEATHER].price;
    assert.equal((await act(a, { type: 'order', item: LEATHER, price: std, count: 5, hours: 1 })).ok, true);
    assert.equal((await act(b, { type: 'order', item: LEATHER, price: std, count: 5, hours: 1, renew: 'forever' })).ok, true);
    const me = await get(a, '/me');
    const list = (await get(a, `/orders?item=${LEATHER}`)).orders as J[];
    assert.equal(list.length, 2);
    for (const o of list) {
      const closes = o.renew === 'none' && o.expires <= me.next_period;
      assert.equal(o.closes_before_period === true, closes, JSON.stringify(o));
    }
    const text = await (await fetch(t.base + `/api/v1/orders?item=${LEATHER}`, { headers: a.auth })).text();
    assert.equal(text.includes('決算前に〆'), list.some((o) => o.closes_before_period));
  } finally {
    t.server.close();
  }
});

test('/me の held は自分の募集に届いて預かり中の数で、倉庫の数には足さない', async () => {
  let now = T0;
  const { t, a, b, act, get, shop } = await setup(() => now);
  try {
    now += 301;
    const LEATHER = itemNoByName('獣の革');
    const std = BASE_ITEMS[LEATHER].price;
    assert.equal((await act(a, { type: 'order', item: LEATHER, price: std, count: 10 })).ok, true);
    const id = (await get(a, '/orders?mine=1')).orders[0].id as number;
    shop(b).item[LEATHER - 1] = 50;
    const have = shop(a).item[LEATHER - 1];
    assert.equal((await act(b, { type: 'deliver', order: id, count: 4 })).ok, true);
    const me = await get(a, '/me');
    const h = (me.held as J[]).find((x) => x.item === LEATHER)!;
    const o = t.app.world.orders!.find((x) => x.id === id)!;
    assert.equal(h.count, o.count - o.left, '届いた数');
    assert.deepEqual(h.orders, [id]);
    assert.equal(shop(a).item[LEATHER - 1], have, '倉庫の数は締めるまで増えない');
    const text = await (await fetch(t.base + '/api/v1/me', { headers: a.auth })).text();
    assert.match(text, /# 募集で届いて預かり中/);
    // 売り手の側には出ない
    assert.equal(((await get(b, '/me')).held as J[]).length, 0);
  } finally {
    t.server.close();
  }
});
