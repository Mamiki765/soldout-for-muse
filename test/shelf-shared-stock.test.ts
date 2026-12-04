// SOLD OUT for Muse — 同じ品を2つの棚に並べたとき・売切の棚に買い足したときの知らせ (目安箱 #42, 2.1.1)
// This program is free software under the GNU GPL v2 or later. See LICENSE.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_CONFIG } from '../src/config.js';
import { MAX_ITEM } from '../src/data/catalog.js';
import { buy, editShowcase, enterShop, openShop } from '../src/engine/actions.js';
import { Game } from '../src/engine/game.js';
import { getWholeStore } from '../src/engine/market.js';
import { seededRng } from '../src/engine/rng.js';
import { newWorld } from '../src/engine/types.js';

const NOW = Date.UTC(2027, 0, 13, 3, 0, 0) / 1000;

function setup() {
  const world = newWorld(NOW, MAX_ITEM);
  const g = new Game(world, DEFAULT_CONFIG, seededRng(1), NOW);
  const dt = openShop(g, { name: 'alice', shopname: 'アリス商店' });
  enterShop(g, dt, true);
  dt.money = 10_000_000;
  dt.showcasecount = Math.max(dt.showcasecount, 3);
  while (dt.showcase.length < dt.showcasecount) { dt.showcase.push(0); dt.price.push(0); }
  // 市場で買える品
  const item = 1;
  g.world.wholestore[item - 1] = 100;
  assert.ok(getWholeStore(g).some((c) => c.itemno === item), '市場で買える');
  return { g, dt, item, std: g.items[item].price };
}

test('同じ品を2つ目の棚に並べると、在庫は共有だと結果に出る。在庫は増えない', () => {
  const { g, dt, item, std } = setup();
  dt.item[item - 1] = 5;
  editShowcase(g, dt, { slot: 0, itemno: item, price: std });
  const ret = editShowcase(g, dt, { slot: 2, itemno: item, price: std + 1 });
  assert.match(ret, new RegExp(`棚1￥${std} にも同じ品`));
  assert.match(ret, /共有/);
  assert.match(ret, /在庫が増えるわけではありません/);
  assert.equal(dt.item[item - 1], 5, '並べても倉庫の数は変わらない');
  const ret2 = editShowcase(g, dt, { slot: 2, itemno: item, price: std + 2 });
  assert.match(ret2, /にも同じ品/, '値段を変えても、まだ棚1にあるので出る');
  editShowcase(g, dt, { slot: 0, itemno: 0 });
  const ret3 = editShowcase(g, dt, { slot: 2, itemno: item, price: std + 3 });
  assert.doesNotMatch(ret3, /にも同じ品/, 'ほかの棚に無ければ出ない');
});

test('売切のまま棚に残っていた品を買い足すと、その棚で並ぶと結果に出る', () => {
  const { g, dt, item, std } = setup();
  dt.item[item - 1] = 1;
  editShowcase(g, dt, { slot: 1, itemno: item, price: std });
  dt.item[item - 1] = 0; // 売り切れた (棚の割り当ては原作どおり残る)
  assert.equal(dt.showcase[1], item);
  const ret = buy(g, dt, { itemno: item, count: 1, from: 0 });
  assert.match(ret, new RegExp(`棚2￥${std} は`));
  assert.match(ret, /買った分がこの値段で並びます/);
  // 在庫があるところへ買い足すときは出さない
  const ret2 = buy(g, dt, { itemno: item, count: 1, from: 0 });
  assert.doesNotMatch(ret2, /買った分がこの値段で並びます/);
});

test('棚に無い品を買っても何も添えない', () => {
  const { g, dt, item } = setup();
  dt.item[item - 1] = 0;
  const ret = buy(g, dt, { itemno: item, count: 1, from: 0 });
  assert.doesNotMatch(ret, /並びます/);
});
