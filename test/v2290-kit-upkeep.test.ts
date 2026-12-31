// SOLD OUT for Muse — 2.29.0 使い切りのキットの維持費。
// 使い切れずに持っているだけで、もう1個買える額が消えない決まり (維持費は標準価格の1割まで)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { BASE_ITEMS, itemNoByName } from '../src/data/catalog.js';

test('使い切りのキットの1日の維持費は、標準価格の1割を超えない', () => {
  for (const name of ['本執筆キット', '修行キット', '解体/梱包キット']) {
    const it = BASE_ITEMS[itemNoByName(name)];
    assert.ok(it.cost > 0 && it.cost * 10 <= it.price, `${name}: 維持費 ${it.cost} / 標準価格 ${it.price}`);
  }
});
