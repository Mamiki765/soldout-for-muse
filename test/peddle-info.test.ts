// SOLD OUT for Muse — 行商人の持ち味の説明が、実際の効き目と合っているかのテスト。
// This program is free software under the GNU GPL v2 or later. See LICENSE.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_CONFIG } from '../src/config.js';
import { BASE_ITEMS, MAX_ITEM, itemNoByName } from '../src/data/catalog.js';
import { enterShop, openShop } from '../src/engine/actions.js';
import { Game } from '../src/engine/game.js';
import { SALE_TAX_BASE_PERCENT } from '../src/engine/jobs.js';
import { newWorld } from '../src/engine/types.js';

const T0 = 1_800_000_000;

test('転職のススメ (無料版も) の行商人の行に書いたとおり、取引時間が短く、税の割引は実際の率と同じ', () => {
  const g = new Game(newWorld(T0, MAX_ITEM), DEFAULT_CONFIG, { next: () => 0.2 }, T0);
  const dt = openShop(g, { name: 'peddler', shopname: '行商店' });
  const base = (job: string) => {
    dt.job = job;
    enterShop(g, dt, false);
    return g.timeSendItem;
  };
  const texts = ['転職のススメ', '転職のススメ（無料版）'].map((name) => {
    const row = BASE_ITEMS[itemNoByName(name)].uses.find((u) => u.params[3] === 'peddle');
    assert.ok(row, name);
    return row.info ?? '';
  });
  assert.equal(texts[0], texts[1], '2つの本で同じ文');
  assert.match(texts[0], /仕入れの取引時間/);
  assert.ok(base('peddle') < base('sword'), '行商人は取引時間が短い');
  assert.ok(texts[0].includes(`基本の売上税率も${100 - SALE_TAX_BASE_PERCENT.peddle}%引き`));
});
