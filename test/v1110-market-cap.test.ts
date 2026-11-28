// SOLD OUT for Muse — 1.11.0 市場の在庫だけの天井 (wsmarket) の決まり
// This program is free software under the GNU GPL v2 or later. See LICENSE.
// 天井の数字は品データ (tools/v1110.json → items.json の wsmarket) にだけ置き、ここでは「超えない」「付けた品だけに効く」を確かめる。

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_CONFIG } from '../src/config.js';
import { BASE_ITEMS, EVENTS, MAX_ITEM } from '../src/data/catalog.js';
import { enterShop, openShop, trash } from '../src/engine/actions.js';
import { Game } from '../src/engine/game.js';
import { checkWholeStore, getWholeStore, marketStockCap, seedWholeStore } from '../src/engine/market.js';
import { addResale, checkResale, resaleStock } from '../src/engine/resale.js';
import { seededRng } from '../src/engine/rng.js';
import { turnProc } from '../src/engine/turn.js';
import { newWorld } from '../src/engine/types.js';
import { itemDetailData, itemDetailText, itemsData } from '../src/api/views.js';

const NOW = Date.UTC(2027, 0, 13, 3, 0, 0) / 1000;
const HAY = 115;
const SHOPS = 12;

function town(now = NOW) {
  const world = newWorld(now, MAX_ITEM);
  const g = new Game(world, DEFAULT_CONFIG, seededRng(11), now);
  const shops = Array.from({ length: SHOPS }, (_, i) => {
    const dt = openShop(g, { name: `s${i}`, shopname: `商店${i}` });
    enterShop(g, dt, true);
    return dt;
  });
  return { world, g, shops };
}

const marketHas = (g: Game, no: number) => g.world.wholestore[no - 1] + resaleStock(g, no);
const wholesale = (g: Game, no: number) => getWholeStore(g).find((c) => c.itemno === no)?.price;

test('干し草には市場の在庫だけの天井があり、手持ち込みの天井より低い', () => {
  const { g } = town();
  assert.ok((BASE_ITEMS[HAY].wsmarket ?? 0) > 0);
  const cap = marketStockCap(g, HAY);
  assert.ok(Number.isFinite(cap) && cap > 0);
  assert.ok(cap < BASE_ITEMS[HAY].wslimit * SHOPS, '天井を付ける意味がある (手持ち込みの天井より低い)');
});

test('天井を付けていない品は今までどおり (鉱脈・交易船・不足のイベントで湧く量が変わる品には付けない)', () => {
  const { g } = town();
  const eventItems = new Set<number>();
  for (const e of EVENTS.values()) {
    for (const p of (e as { params?: { item_no: number; key: string }[] }).params ?? []) if (p.key === 'plus') eventItems.add(p.item_no);
  }
  assert.ok(eventItems.size > 0, 'イベントで湧く量が変わる品がある');
  for (const no of eventItems) assert.equal(marketStockCap(g, no), Infinity, `${BASE_ITEMS[no].name} には付けない`);
  // 付けていない品は、手持ち込みの天井いっぱいまで市場に入る
  const tetsu = BASE_ITEMS.findIndex((it) => it?.name === '鉄塊');
  const ceiling = Math.trunc(BASE_ITEMS[tetsu].wslimit * SHOPS + 0.99);
  g.world.wholestore[tetsu - 1] = ceiling;
  checkWholeStore(g);
  assert.equal(g.world.wholestore[tetsu - 1], ceiling);
});

test('自然に湧いても、干し草の市場在庫は天井を超えない。在庫は負にならない', () => {
  const { world, shops } = town(NOW - 5 * 86400);
  for (const dt of shops) dt.time = NOW - 5 * 86400;
  world.people = 3_000_000;
  const g = new Game(world, DEFAULT_CONFIG, seededRng(11), NOW);
  turnProc(g);
  const cap = marketStockCap(g, HAY);
  assert.ok(g.world.wholestore[HAY - 1] > 0, '湧いている');
  assert.ok(marketHas(g, HAY) <= cap, `${marketHas(g, HAY)} ≤ ${cap}`);
  assert.ok(g.world.wholestore.every((n) => n >= 0));
});

test('すでに天井を超えている在庫は、次の点検で天井まで減る (出したときの余り)', () => {
  const { g } = town();
  g.world.wholestore[HAY - 1] = marketStockCap(g, HAY) * 10;
  checkWholeStore(g);
  assert.equal(g.world.wholestore[HAY - 1], marketStockCap(g, HAY));
});

test('処分しても、新版の初期投入でも、干し草の市場在庫は天井を超えない', () => {
  const { g, shops } = town();
  const cap = marketStockCap(g, HAY);
  const dt = shops[0];
  dt.item[HAY - 1] = BASE_ITEMS[HAY].limit;
  trash(g, dt, HAY, BASE_ITEMS[HAY].limit);
  assert.ok(g.world.wholestore[HAY - 1] <= cap);
  g.world.wholestore[HAY - 1] = 0;
  seedWholeStore(g, [HAY], 24 * 365);
  assert.ok(g.world.wholestore[HAY - 1] <= cap);
});

test('掘り出し物も合わせて、市場の天井を超えない', () => {
  const { g } = town();
  const cap = marketStockCap(g, HAY);
  g.world.wholestore[HAY - 1] = cap - 1;
  addResale(g, HAY, 1_000_000);
  checkResale(g);
  assert.ok(marketHas(g, HAY) <= cap);
});

test('干し草の卸値は、市場が天井いっぱいでも標準の半分を割らない (値崩れしない)', () => {
  const { g } = town();
  g.world.wholestore[HAY - 1] = marketStockCap(g, HAY);
  const p = wholesale(g, HAY)!;
  assert.ok(p * 2 >= BASE_ITEMS[HAY].price, `${p} / 標準 ${BASE_ITEMS[HAY].price}`);
});

test('天井の数字は品の説明・一覧には出さない', () => {
  const { g } = town();
  const d = itemDetailData(g, HAY, undefined, []);
  assert.ok(!JSON.stringify(d).includes('wsmarket'));
  assert.ok(!itemDetailText(d).includes('wsmarket'));
  assert.ok(!JSON.stringify(itemsData(g, {})).includes('wsmarket'));
});
