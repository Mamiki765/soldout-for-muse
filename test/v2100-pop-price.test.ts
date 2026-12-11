// SOLD OUT for Muse — 2.10.0 人気の上がり方の値段補正の決まり
// This program is free software under the GNU GPL v2 or later. See LICENSE.
// 基準の値段・指数は品データ (define) にだけ置き、ここでは大小関係と「基準の値段の品は変わらない」を確かめる。

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { BASE_ITEMS, CATALOG } from '../src/data/catalog.js';
import { popPoint } from '../src/engine/popularity.js';
import { DEFAULT_CONFIG } from '../src/config.js';
import { MAX_ITEM } from '../src/data/catalog.js';
import { Game } from '../src/engine/game.js';
import { workTools } from '../src/engine/market.js';
import { seededRng } from '../src/engine/rng.js';
import { newWorld } from '../src/engine/types.js';

const priced = BASE_ITEMS.filter((it) => it && it.price > 0 && it.point > 0);

test('値段の補正は入っていて、平方根より強くない (安い品を大量に売る採る職が沈まないように)', () => {
  assert.ok(CATALOG.popPriceBase > 0);
  assert.ok(CATALOG.popPriceExp > 0 && CATALOG.popPriceExp <= 500);
});

test('基準の値段以下の品は今までの point のまま (どの品も今より上がりにくくならない)', () => {
  assert.ok(Math.abs(popPoint({ point: 1000, price: CATALOG.popPriceBase }) - 1000) < 1e-9);
  for (const it of BASE_ITEMS) {
    if (!it) continue;
    assert.ok(popPoint(it) >= it.point, it.name);
    if (it.price <= CATALOG.popPriceBase) assert.equal(popPoint(it), it.point, it.name);
  }
});

test('point が同じなら、高い品ほど1個売れたときの人気の上がり方が大きい (小さくならない)', () => {
  const sorted = [...priced].sort((a, b) => a.price - b.price);
  for (let i = 1; i < sorted.length; i++) {
    const a = sorted[i - 1];
    const b = sorted[i];
    assert.ok(popPoint({ point: 1000, price: b.price }) >= popPoint({ point: 1000, price: a.price }), `${a.name} → ${b.name}`);
  }
});

test('値段が10倍でも上がり方は10倍にならない (売上額で比べると安い品の店に有利のまま)', () => {
  for (const it of priced) {
    const ten = popPoint({ point: it.point, price: it.price * 10 });
    const one = popPoint(it);
    assert.ok(ten >= one && ten < one * 10, it.name);
  }
});

test('品ごとの point の差 (薬草・ポーションを抑える、杖を厚くする) は残る', () => {
  for (const it of priced) {
    const flat = popPoint({ point: 1000, price: it.price });
    assert.ok(Math.abs(popPoint(it) - (flat * it.point) / 1000) < 1e-6, it.name);
  }
});

test('値段が無い品・補正が負や0にならない', () => {
  for (const it of BASE_ITEMS) {
    if (!it) continue;
    const p = popPoint(it);
    assert.ok(Number.isFinite(p) && p >= 0, it.name);
  }
});

test('広告パックも、各店の1つ目は市場の天井に数えない (保険の1個で市場が詰まらないように)', () => {
  const NOW = Date.UTC(2027, 0, 13, 3, 0, 0) / 1000;
  const g = new Game(newWorld(NOW, MAX_ITEM), DEFAULT_CONFIG, seededRng(5), NOW);
  const no = BASE_ITEMS.findIndex((it) => it?.name === '広告パック');
  assert.ok(no > 0 && workTools(g).has(no));
});
