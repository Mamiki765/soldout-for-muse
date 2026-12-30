// 品番で1行だけ引いても、棚番号用の一覧から選んでも同じ相場になること。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { overrideItemVisibility } from '../src/data/catalog.js';
import { getWholeStore, wholeStoreCase } from '../src/engine/market.js';
import { getResaleStore, resaleStoreCase } from '../src/engine/resale.js';
import { openOneShop } from './helpers.js';

test('品番引きは通常・掘り出し物の各一覧と同じ。隠した品、在庫なし・現在の在庫を正しく区別する', () => {
  const { g, world } = openOneShop({ now: 1_800_000_000 });
  const nos = g.items.flatMap((it, no) => it?.code ? [no] : []);
  const [hide, moving] = nos;
  world.resale = { stock: {}, today: {}, yesterday: {} };
  for (const no of nos) {
    world.wholestore[no - 1] = no % 5 === 0 ? 0 : no * 3;
    world.resale.stock[no] = no % 7 === 0 ? 0 : no * 5;
  }
  overrideItemVisibility(hide, 'hidden');
  try {
    for (const n of [0, 13, 0]) {
      world.wholestore[moving - 1] = n;
      world.resale.stock[moving] = n;
      const all = getWholeStore(g);
      const resale = getResaleStore(g);
      for (const rows of [all, resale]) {
        assert.ok(rows.every((r) => r.itemno !== hide && r.stock > 0));
        assert.deepEqual(rows.map((r) => r.itemno), rows.map((r) => r.itemno).sort((a, b) => g.items[a].sort - g.items[b].sort || a - b));
        assert.equal(rows.find((r) => r.itemno === moving)?.stock ?? 0, n);
      }
      for (const no of nos) {
        assert.deepEqual(wholeStoreCase(g, no), all.find((r) => r.itemno === no));
        assert.deepEqual(resaleStoreCase(g, no), resale.find((r) => r.itemno === no));
      }
    }
  } finally {
    overrideItemVisibility(hide);
  }
});
