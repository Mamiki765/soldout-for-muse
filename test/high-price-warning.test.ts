// SOLD OUT for Muse — 標準価格の何倍もの値段で並べたときの警告 (2.1.1)
// 決まり: 線 (HIGH_PRICE_WARN_RATE 倍) を超えたときだけ出す。出す税率は実際の売上税と同じ。
// 高くするほど「売れる数の割合」は小さくなる (大きくならない)。陳列そのものは今までどおりできる。
// This program is free software under the GNU GPL v2 or later. See LICENSE.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_CONFIG } from '../src/config.js';
import { MAX_ITEM } from '../src/data/catalog.js';
import { editShowcase, enterShop, HIGH_PRICE_WARN_RATE, highPriceWarning, openShop } from '../src/engine/actions.js';
import { Game } from '../src/engine/game.js';
import { seededRng } from '../src/engine/rng.js';
import { newWorld } from '../src/engine/types.js';

const NOW = Date.UTC(2027, 0, 13, 3, 0, 0) / 1000;

function setup() {
  const world = newWorld(NOW, MAX_ITEM);
  const g = new Game(world, DEFAULT_CONFIG, seededRng(1), NOW);
  const dt = openShop(g, { name: 'alice', shopname: 'アリス商店' });
  enterShop(g, dt, true);
  const item = g.items.findIndex((it, i) => i > 0 && it && it.price >= 1000 && !it.flag?.includes('s'));
  dt.item[item - 1] = 10;
  dt.showcasecount = 2;
  return { g, dt, item, std: g.items[item].price };
}

const shareOf = (msg: string) => Number(/およそ1\/([\d,]+)/.exec(msg)![1].replace(/,/g, ''));

test('線を超えたときだけ警告し、陳列はそのままできる', () => {
  const { g, dt, item, std } = setup();
  editShowcase(g, dt, { slot: 0, itemno: item, price: std * HIGH_PRICE_WARN_RATE });
  assert.equal(highPriceWarning(g, dt, 0), null, 'ちょうど線までは出さない');
  editShowcase(g, dt, { slot: 0, itemno: item, price: std * HIGH_PRICE_WARN_RATE + 1 });
  assert.equal(dt.price[0], std * HIGH_PRICE_WARN_RATE + 1, '並べられる');
  const w = highPriceWarning(g, dt, 0)!;
  assert.match(w, /^警告: /);
  const [rate, tax] = g.saleTax(item, 1, dt.price[0], g.userTaxRate(dt));
  assert.match(w, new RegExp(`売上税は${rate}%`));
  assert.match(w, new RegExp(`残るのは￥${dt.price[0] - tax}`));
});

test('高くするほど売れる数の見込みは小さくなる。1番棚はほかの棚より強く減る', () => {
  const { g, dt, item, std } = setup();
  let prev = 0;
  for (const mul of [HIGH_PRICE_WARN_RATE + 0.5, HIGH_PRICE_WARN_RATE + 2, HIGH_PRICE_WARN_RATE + 5]) {
    editShowcase(g, dt, { slot: 0, itemno: item, price: Math.round(std * mul) });
    const n = shareOf(highPriceWarning(g, dt, 0)!);
    assert.ok(n >= prev, `${mul}倍で 1/${n}`);
    prev = n;
  }
  editShowcase(g, dt, { slot: 1, itemno: item, price: dt.price[0] });
  assert.ok(shareOf(highPriceWarning(g, dt, 0)!) >= shareOf(highPriceWarning(g, dt, 1)!));
});
