// SOLD OUT for Muse — 2.16.0 人口の自然減を街の大きさで止める
// This program is free software under the GNU GPL v2 or later. See LICENSE.
//
// 決まり: 店が増えるだけで街全体の人口の減りが増えない (基準の店数を超えたら一定)。
// 基準以下の店数なら原作どおり1軒ごと (寂れるときの動きは変えない)。1軒ぶんの減りが原作より大きくならない。

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CATALOG } from '../src/data/catalog.js';
import { peopleDownShare } from '../src/engine/population.js';

const N0 = CATALOG.peopleDownShops;

test('人口の自然減を止める店数が品のデータにある', () => {
  assert.ok(N0 > 0);
});

test('基準以下の店数では1軒ごとの自然減は原作どおり', () => {
  for (const n of [0, 1, 50, N0 - 1, N0]) assert.equal(peopleDownShare(n), 1);
});

test('基準を超えると、街全体の自然減 (店数 × 1軒ぶん) は基準の店数ぶんで止まる', () => {
  for (const n of [N0 + 1, N0 * 2, N0 * 10]) {
    assert.ok(Math.abs(n * peopleDownShare(n) - N0) < 1e-9, `${n}店`);
  }
});

test('店が増えて街全体の自然減が減ることはない (増えないだけ)', () => {
  let prev = 0;
  for (let n = 1; n <= N0 * 3; n++) {
    const total = n * peopleDownShare(n);
    assert.ok(total >= prev - 1e-9, `${n}店`);
    prev = total;
  }
});

test('1軒ぶんの自然減は原作より大きくならない', () => {
  for (const n of [1, N0, N0 + 1, N0 * 4]) assert.ok(peopleDownShare(n) <= 1);
});

test('基準の店数が 0 なら原作どおり', () => {
  assert.equal(peopleDownShare(1000, 0), 1);
});
