// SOLD OUT for Muse — 2.0.1 修行キットで作る品の値段の決まりのテスト。
// 値段はデータ (tools/v201.json → items.json) の1か所だけに置き、ここでは
// 「材料 (標準価格) と修行キットの代金を払って作っても損をしない」ことだけを確かめる。
// This program is free software under the GNU GPL v2 or later. See LICENSE.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { BASE_ITEMS, itemNoByName } from '../src/data/catalog.js';

const KIT = itemNoByName('修行キット');
const GIFT = itemNoByName('ギフト券');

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
