// SOLD OUT for Muse — 2.23.0 行商人の基本の売上税率の割引の決まり。割引の%は SALE_TAX_BASE_PERCENT から読む (AGENTS.md「テストの決まり」)
// This program is free software under the GNU GPL v2 or later. See LICENSE.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { meData } from '../src/api/views.js';
import { DEFAULT_CONFIG } from '../src/config.js';
import { BASE_ITEMS, CATALOG, MAX_ITEM } from '../src/data/catalog.js';
import { openShop } from '../src/engine/actions.js';
import { Game } from '../src/engine/game.js';
import { SALE_TAX_BASE_PERCENT } from '../src/engine/jobs.js';
import { newWorld } from '../src/engine/types.js';

const T0 = 1_800_000_000;
const GOODS = 4; // 丸太
const JOBS = Object.keys(CATALOG.jobTypes);

function shop(job: string, profit: number) {
  const g = new Game(newWorld(T0, MAX_ITEM), DEFAULT_CONFIG, { next: () => 0.5 }, T0);
  const dt = openShop(g, { name: 'test', shopname: '試験商店' });
  dt.job = job;
  dt.profitstock = profit;
  return { g, dt };
}
const rate = (job: string, profit: number) => { const { g, dt } = shop(job, profit); return g.userTaxRate(dt); };
const PROFITS = [-500_000, 0, 10_000, 20_000, 60_000, 200_000, 500_000, 990_000, 1_000_000, 3_000_000];

test('割引があるのは行商人だけ。ほかの職 (職なし・なんでも屋も) は、どの利益でも同じ率', () => {
  assert.deepEqual(Object.keys(SALE_TAX_BASE_PERCENT), ['peddle']);
  for (const p of PROFITS) for (const job of JOBS.filter((j) => j !== 'peddle')) assert.equal(rate(job, p), rate('', p), `${job} ${p}`);
});

test('行商人の率は、ほかの職より高くならず、利益が大きい店では低い。0より小さくならず、利益が増えても下がらない', () => {
  let last = 0;
  for (const p of PROFITS) {
    const r = rate('peddle', p);
    assert.ok(Number.isInteger(r) && r >= 0 && r <= rate('', p), `${p}: ${r}`);
    assert.ok(r >= last, `${p}: ${last} → ${r}`);
    last = r;
  }
  assert.ok(last > 0, '税がなくなるわけではない');
  assert.ok(last < rate('', PROFITS.at(-1)!));
});

test('行商人の率は、どの利益でも「ほかの職の率 × SALE_TAX_BASE_PERCENT」の小数を切り捨てた値と同じ', () => {
  const pct = SALE_TAX_BASE_PERCENT.peddle;
  assert.ok(pct > 0 && pct < 100);
  // 利益を2万円 (率1%ぶん) ごとに、上限を超えるところまで全部見る
  let cut = 0;
  for (let p = -20_000; p <= 1_200_000; p += 20_000) {
    const exact = (rate('', p) * pct) / 100;
    assert.equal(rate('peddle', p), Math.floor(exact), String(p));
    if (!Number.isInteger(exact)) cut++;
  }
  assert.ok(cut > 0, '切り捨ての起きる利益も通っている');
});

test('割引は基本の率だけ: 標準より高く並べて上がる分の税は、行商人もほかの職と同じだけ上がる', () => {
  const std = BASE_ITEMS[GOODS].price;
  const added = (job: string) => {
    const { g, dt } = shop(job, 1_000_000);
    const base = g.userTaxRate(dt);
    return g.saleTax(GOODS, 1, std * 2, base)[0] - g.saleTax(GOODS, 1, std, base)[0];
  };
  assert.ok(added('peddle') > 0);
  assert.equal(added('peddle'), added(''));
});

test('転職すると、そのあとの売上からその職の率になる (利益の記録は変わらない)', () => {
  const { g, dt } = shop('peddle', 1_000_000);
  const low = g.userTaxRate(dt);
  dt.job = 'mail';
  assert.ok(g.userTaxRate(dt) > low);
  assert.equal(dt.profitstock, 1_000_000);
});

test('/me の sale_rate は割引したあとの率で、説明の割引は行商人にだけ出る', () => {
  for (const job of ['peddle', 'mail', '']) {
    const { g, dt } = shop(job, 1_000_000);
    const tax = meData(g, dt).tax;
    assert.equal(tax.sale_rate, g.userTaxRate(dt));
    assert.equal(/%引き/.test(tax.sale_rate_note), job === 'peddle', job);
  }
});
