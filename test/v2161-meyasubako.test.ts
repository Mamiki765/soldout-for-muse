// SOLD OUT for Muse — 2.16.1 目安箱の小さな改善: 住民が買わない品の印 (#54)・陳列の手取りの目安 (#55)・ネコチャンの幅 (#60)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import layout from '../src/home/layout.json' with { type: 'json' };
import { DEFAULT_CONFIG } from '../src/config.js';
import { BASE_ITEMS, MAX_ITEM } from '../src/data/catalog.js';
import { editShowcase, enterShop, HIGH_PRICE_WARN_RATE, highPriceWarning, openShop, salePriceNote } from '../src/engine/actions.js';
import { Game } from '../src/engine/game.js';
import { seededRng } from '../src/engine/rng.js';
import { newWorld } from '../src/engine/types.js';
import { itemDetailData, itemsData } from '../src/api/views.js';

const NOW = Date.UTC(2027, 0, 13, 3, 0, 0) / 1000;

function setup() {
  const world = newWorld(NOW, MAX_ITEM);
  const g = new Game(world, DEFAULT_CONFIG, seededRng(1), NOW);
  const dt = openShop(g, { name: 'alice', shopname: 'アリス商店' });
  enterShop(g, dt, true);
  const item = g.items.findIndex((it, i) => i > 0 && it && it.price >= 1000 && it.popular > 0 && !it.flag?.includes('s'));
  dt.item[item - 1] = 10;
  return { g, dt, item, std: g.items[item].price };
}

test('住民が買わない品 (陳列できるもの) にだけ「住民は買わない」が付く', () => {
  const { g } = setup();
  let marked = 0;
  for (const row of itemsData(g)) {
    if (!('flags' in row) || !row.flags) continue;
    const it = BASE_ITEMS[row.item];
    const want = !it.popular && !it.flag.includes('s');
    assert.equal(row.flags.includes('住民は買わない'), want, `${row.name}`);
    assert.deepEqual(itemDetailData(g, row.item).flags, row.flags, `${row.name} の詳細も同じ`);
    if (want) marked++;
  }
  assert.ok(marked > 0, '印の付く品がある');
});

test('陳列すると手取りの目安が出る。手取りは値段を超えない。警告が出る値段では出さない (同じ数字を二重に出さない)', () => {
  const { g, dt, item, std } = setup();
  editShowcase(g, dt, { slot: 0, itemno: item, price: std });
  const note = salePriceNote(g, dt, 0)!;
  const [rate, tax] = g.saleTax(item, 1, std, g.userTaxRate(dt));
  assert.match(note, new RegExp(`売上税は${rate}%`));
  assert.match(note, new RegExp(`残るのは￥${std - tax}`));
  assert.ok(std - tax <= std && std - tax >= 0);
  editShowcase(g, dt, { slot: 0, itemno: item, price: std * HIGH_PRICE_WARN_RATE + 1 });
  assert.ok(highPriceWarning(g, dt, 0));
  assert.equal(salePriceNote(g, dt, 0), null);
  editShowcase(g, dt, { slot: 0, itemno: 0 });
  assert.equal(salePriceNote(g, dt, 0), null, '空の棚には出さない');
});

test('ネコチャンは暖炉前・手前の広間のほかの床の枠にも置ける', () => {
  const floors = layout.slots.filter((s) => s.mount === 'floor');
  const cat = layout.furniture.find((f) => f.id === 'cat')!;
  const fits = floors.filter((s) => s.width >= cat.size[0]);
  assert.ok(fits.length > 2, `ネコチャンの置ける床の枠 ${fits.map((s) => s.name).join('・')}`);
});
