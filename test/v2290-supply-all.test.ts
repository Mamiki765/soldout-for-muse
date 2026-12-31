// 街の全品の需給一覧 (2.29.0、第3回アンケート)
// This program is free software under the GNU GPL v2 or later. See LICENSE.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { itemPricesData, marketData, supplyData, supplyText } from '../src/api/views.js';
import { BASE_ITEMS, itemNoByName } from '../src/data/catalog.js';
import { isPublicItem } from '../src/data/catalog.js';
import { openTown, registerShop, startServer } from './helpers.js';

const POTION = itemNoByName('ハイポーション');
const HERB = itemNoByName('薬草');

test('全品の需給は、市場・品ごとの表示と同じ数字で、住民が買う品を1回ずつ出す', () => {
  const { g, shops: [a, b] } = openTown({ now: 1_800_000_000, shops: [['a', '一号店'], ['b', '二号店']] });
  for (const s of [a, b]) {
    s.item[POTION - 1] = 5;
    s.showcase[0] = POTION;
    s.price[0] = 300;
  }
  a.itemyesterday = { [HERB]: 7 };
  const d = supplyData(g);
  const by = new Map(d.items.map((x) => [x.item, x]));
  assert.equal(by.size, d.items.length, '同じ品は1回だけ');
  assert.equal(by.get(POTION)!.shops, 2);
  assert.equal(by.get(HERB)!.sold_yesterday, 7);
  for (const x of d.items) assert.ok(isPublicItem(x.item) && BASE_ITEMS[x.item].popular > 0, x.name);
  // ほかの入口と食い違わない
  assert.equal(by.get(POTION)!.balance, itemPricesData(g, POTION).balance);
  for (const m of marketData(g).items) {
    const x = by.get(m.item);
    if (!x) continue;
    assert.deepEqual([x.balance, x.shops, x.solo_open], [m.balance, m.shops, m.solo_open], m.name);
  }
  // 文字版は、どの品もどこか1つの組に入る
  const text = supplyText(d);
  const listed = [...text.matchAll(/^## .* (\d+)品$/gm)].reduce((n, m) => n + Number(m[1]), 0);
  assert.equal(listed, d.items.length);
  assert.match(text, new RegExp(`${POTION} ハイポーション\\(2軒\\)`));
});

test('同じ店が2つの棚に並べても、在庫は倉庫の数だけ数える', () => {
  const { g, shops: [a, b] } = openTown({ now: 1_800_000_000, shops: [['a', '二棚の店'], ['b', '一棚の店']], each: { showcasecount: 2 } });
  for (const k of [0, 1]) {
    a.showcase[k] = POTION;
    a.price[k] = 300 + k;
  }
  a.item[POTION - 1] = 5;
  b.showcase[0] = POTION;
  b.price[0] = 300;
  b.item[POTION - 1] = 3;
  const x = supplyData(g).items.find((i) => i.item === POTION)!;
  assert.deepEqual([x.shops, x.stock], [2, 5 + 3]);
  assert.equal(x.balance, itemPricesData(g, POTION).balance, '需給は今までの計算のまま');
});

test('GET /market?view=all だけ形が変わり、付けない返事は今までどおり。知らない view は断る', async (t) => {
  const { base, server } = await startServer();
  t.after(() => server.close());
  const { auth } = await registerShop(base, '需給商店');
  const get = (q: string) => fetch(`${base}/api/v1/market${q}`, { headers: auth });
  assert.match(await (await get('?view=all')).text(), /^# 街の全品の需給/m);
  assert.match(await (await get('')).text(), /^# 市場 品番/m);
  const plain = (await (await get('?format=json')).json()) as object;
  assert.ok('bargains' in plain && 'resale_counts' in plain);
  assert.equal((await get('?view=xx')).status, 400);
});
