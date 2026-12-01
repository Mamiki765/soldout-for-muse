// SOLD OUT for Muse — 2.0.0-beta2 修行キットで作る品の値段と、目利きの真髄の効き目の決まりのテスト。
// 値段はデータ (tools/v200beta2.json → items.json) の1か所だけに置き、ここでは
// 「材料 (標準価格) と修行キットの代金を払って作っても損をしない」ことだけを確かめる。
// This program is free software under the GNU GPL v2 or later. See LICENSE.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_CONFIG } from '../src/config.js';
import { BASE_ITEMS, MAX_ITEM, itemNoByName } from '../src/data/catalog.js';
import { enterShop, openShop } from '../src/engine/actions.js';
import { Game } from '../src/engine/game.js';
import { newWorld } from '../src/engine/types.js';

const KIT = itemNoByName('修行キット');
const GIFT = itemNoByName('ギフト券');
const INSIGHT = itemNoByName('目利きの真髄');

test('修行キットで作る品は、材料と修行キット (ギフト券との交換分) の標準価格の合計より高い', () => {
  const exchange = BASE_ITEMS[GIFT].uses.find((u) => u.get.some((l) => l.item_no === KIT));
  assert.ok(exchange, 'ギフト券から修行キットに替えられる');
  const kitCost = exchange.use.reduce((s, l) => s + BASE_ITEMS[l.item_no].price * l.count, 0);
  const made = BASE_ITEMS[KIT].uses.filter((u) => u.get.length > 0);
  assert.ok(made.length >= 4);
  for (const u of made) {
    const materials = u.use
      .filter((l) => l.item_no !== KIT && l.proba > 0)
      .reduce((s, l) => s + BASE_ITEMS[l.item_no].price * l.count, 0);
    for (const g of u.get) {
      const it = BASE_ITEMS[g.item_no];
      assert.ok(it.price * g.count > materials + kitCost, `${it.name}: 標準${it.price} が 材料${materials}+キット${kitCost} 以下`);
    }
  }
});

test('目利きの真髄: 持つと取引時間が短くなり、複数持っても1個分しか短くならない', () => {
  const g = new Game(newWorld(1_800_000_000, MAX_ITEM), DEFAULT_CONFIG, { next: () => 0.5 }, 1_800_000_000);
  const dt = openShop(g, { name: 'a', shopname: '試験商店' });
  const LEATHER = itemNoByName('獣の革');
  const dealAt = (count: number) => {
    dt.item[INSIGHT - 1] = count;
    enterShop(g, dt, true);
    return g.buyTime(LEATHER, 100, false);
  };
  const none = dealAt(0);
  const one = dealAt(1);
  assert.ok(one < none, '1個で短くなる');
  const limit = BASE_ITEMS[INSIGHT].limit;
  assert.ok(limit > 1, '持ったままもう1個仕入れられる');
  for (let n = limit; n > 1; n--) assert.equal(dealAt(n), one, `${n}個でも1個と同じ`);
});
