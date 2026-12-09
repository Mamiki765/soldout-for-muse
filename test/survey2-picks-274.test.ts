// SOLD OUT for Muse — 第2回店主アンケートの要望から拾った小さな足し (2.7.4) の決まり。
// 募集の単価の付け替え・digest の売り切れ見込みと聖夜の市・品名の確かめ・アンケートの見張り・足りない材料の数
// This program is free software under the GNU GPL v2 or later. See LICENSE.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { startServer, registerShop } from './helpers.js';
import { itemNoByName, BASE_ITEMS, CATALOG } from '../src/data/catalog.js';
import { shelfTime } from '../src/home/fixed.js';
import { ORDER_RULES } from '../src/engine/orders.js';

const T0 = 1_800_000_000;
type J = Record<string, any>;

async function setup(now: () => number) {
  const t = await startServer({ clock: now });
  const a = await registerShop(t.base, '買い手の店', 'kaite');
  const b = await registerShop(t.base, '売り手の店', 'urite');
  /** 1つの行動の結果 ({ok, msg, ...}) */
  const act = async (s: { auth: Record<string, string> }, body: unknown): Promise<J> => {
    const j = (await (await fetch(t.base + '/api/v1/actions?format=json', { method: 'POST', headers: s.auth, body: JSON.stringify(body) })).json()) as J;
    return j.results ? j.results[0] : j;
  };
  const get = async (s: { auth: Record<string, string> }, path: string): Promise<J> =>
    (await (await fetch(t.base + '/api/v1' + path + (path.includes('?') ? '&' : '?') + 'format=json', { headers: s.auth })).json()) as J;
  const shop = (s: { shopId: number }) => t.app.world.shops.find((x) => x.id === s.shopId)!;
  return { t, a, b, act, get, shop };
}

test('募集の単価は出したまま変えられる: 残りの分の預かりだけ差額を出し入れし、時間は棚の付け替えと同じ、募集の回数は使わない。範囲外・他店の募集は断る', async () => {
  let now = T0;
  const { t, a, b, act, get, shop } = await setup(() => now);
  try {
    now += 301;
    const LEATHER = itemNoByName('獣の革');
    const std = BASE_ITEMS[LEATHER].price;
    const p1 = std;
    const p2 = Math.round(std * 1.2);
    const r = await act(a, { type: 'order', item: LEATHER, price: p1, count: 10 });
    assert.equal(r.ok, true, JSON.stringify(r));
    const id = (await get(a, '/orders?mine=1')).orders[0].id as number;
    // 5枚だけ先に届く
    shop(b).item[LEATHER - 1] = 50;
    assert.equal((await act(b, { type: 'deliver', order: id, count: 5 })).ok, true);
    const before = { money: shop(a).money, time: shop(a).time, posted: JSON.stringify(t.app.world.orderStats?.posted ?? {}) };
    const up = await act(a, { type: 'reprice_order', order: id, price: p2 });
    assert.equal(up.ok, true, JSON.stringify(up));
    const o = t.app.world.orders!.find((x) => x.id === id)!;
    assert.equal(o.price, p2);
    assert.equal(before.money - shop(a).money, (p2 - p1) * 5, '残り5枚の差額だけ預ける');
    assert.equal(o.escrow, p2 * o.left, '預かりは残りの数×新しい単価');
    const shelfT = shelfTime(shop(a), CATALOG.timeEditShowcase);
    assert.ok(shelfT > 0);
    assert.equal(shop(a).time - before.time, shelfT, '時間は棚の値段の付け替えと同じ');
    assert.equal(JSON.stringify(t.app.world.orderStats?.posted ?? {}), before.posted, '募集の回数は使わない');
    // 下げると戻る。お金は負にならない
    const down = await act(a, { type: 'reprice_order', order: id, price: p1 });
    assert.equal(down.ok, true);
    assert.equal(o.escrow, p1 * o.left);
    assert.ok(shop(a).money >= 0);
    // 範囲外・他店の募集
    const hi = Math.floor((std * ORDER_RULES.maxPercent) / 100) + std;
    assert.equal((await act(a, { type: 'reprice_order', order: id, price: hi })).ok, false);
    assert.equal((await act(b, { type: 'reprice_order', order: id, price: p2 })).ok, false);
    // 新しい単価で届く
    const moneyB = shop(b).moneystock;
    assert.equal((await act(b, { type: 'deliver', order: id, count: 5 })).ok, false, '同じ店へは1期1セット (決まりは変わらない)');
    assert.equal(shop(b).moneystock, moneyB);
  } finally {
    t.server.close();
  }
});

test('digest の棚に peek と同じ売り切れ見込み (empty_in) が付く。見込みがあれば文字版に1行', async () => {
  let now = T0;
  const { t, a, get, shop } = await setup(() => now);
  try {
    now += 301;
    const dt = shop(a);
    const no = itemNoByName('薬草');
    dt.item[no - 1] = 100;
    dt.showcase[0] = no;
    dt.price[0] = BASE_ITEMS[no].price;
    dt.itemyesterday = { [no]: 240 };
    dt.itemtoday = { [no]: 200 };
    const d = await get(a, '/digest');
    const p = await get(a, '/peek?facts=1');
    assert.equal(d.shelves[0].empty_in, p.facts.shelves[0].empty_in);
    assert.ok(d.shelves[0].empty_in > 0);
    const text = await (await fetch(t.base + '/api/v1/digest', { headers: a.auth })).text();
    assert.match(text, /売り切れ見込み 棚1約/);
  } finally {
    t.server.close();
  }
});

test('buy の name・use の make に書いた品が違えば、時間も材料も使わずに止める', async () => {
  let now = T0;
  const { t, a, act, shop } = await setup(() => now);
  try {
    now += 301;
    const dt = shop(a);
    const herb = itemNoByName('薬草');
    const other = itemNoByName('獣の革');
    const t0 = dt.time;
    const ng = await act(a, { type: 'buy', item: herb, count: 1, name: BASE_ITEMS[other].name });
    assert.equal(ng.ok, false);
    assert.match(JSON.stringify(ng), /違います/);
    assert.equal(dt.time, t0);
    // use: 薬調合入門の使い方0で手に入らない品を make に書くと止まる
    const book = itemNoByName('薬調合入門');
    dt.item[book - 1] = 1;
    dt.item[herb - 1] = 100;
    const before = dt.item[herb - 1];
    const u = await act(a, { type: 'use', item: book, use: 0, make: BASE_ITEMS[other].name });
    assert.equal(u.ok, false);
    assert.equal(dt.item[herb - 1], before, '材料は減らない');
    // 品をスクリプトで渡す使い方 (搾乳) は作り方の行に品が無いので、make では止めない
    const cow = itemNoByName('ミノタウロス♀');
    dt.item[cow - 1] = 1;
    const m = await act(a, { type: 'use', item: cow, use: 0, make: 'ミノ牛乳' });
    assert.doesNotMatch(JSON.stringify(m), /と違います/);
  } finally {
    t.server.close();
  }
});

test('受付中でまだ答えていない店主アンケートは、節約の見張りでも peek の知らせになる', async () => {
  let now = T0;
  const { t, a, get } = await setup(() => now);
  try {
    now += 301;
    const p = await get(a, '/peek?facts=1');
    const s = (p.alerts as J[]).filter((x) => x.type === 'survey');
    const d = await get(a, '/digest');
    assert.equal(s.length, (d.surveys as string[]).length);
    assert.ok(s.length > 0);
  } finally {
    t.server.close();
  }
});

test('作れないとき、1回分に足りない材料があといくつかを理由に書く', async () => {
  let now = T0;
  const { t, a, get, shop } = await setup(() => now);
  try {
    now += 301;
    const dt = shop(a);
    const book = itemNoByName('薬調合入門');
    dt.item[book - 1] = 1;
    dt.item[itemNoByName('薬草') - 1] = 1;
    const it = await get(a, `/items/${book}`);
    const why = JSON.stringify(it);
    assert.match(why, /あと\d+/);
  } finally {
    t.server.close();
  }
});
