// 2.4.0 一覧の並び順 (原作の sort 欄) の決まり。リカさん 12/06: 小さいほど上・同じなら品番順・表示しない。
// 0 = いつもの品、10001〜 = 店そのものに使う品、20001〜 = 行事の品 (行事ごとに +10000)。
// This program is free software under the GNU GPL v2 or later. See LICENSE.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_CONFIG } from '../src/config.js';
import { BASE_ITEMS, MAX_ITEM } from '../src/data/catalog.js';
import { enterShop, openShop } from '../src/engine/actions.js';
import { Game } from '../src/engine/game.js';
import { newWorld } from '../src/engine/types.js';
import { XMAS_ITEMS } from '../src/engine/xmas.js';
import { itemsData, meData } from '../src/api/views.js';

const T0 = 1_800_000_000;
const band = (no: number) => Math.floor(BASE_ITEMS[no].sort / 10000);
const ordered = (list: number[]) => {
  for (let i = 1; i < list.length; i++) {
    const [a, b] = [list[i - 1], list[i]];
    assert.ok(BASE_ITEMS[a].sort < BASE_ITEMS[b].sort || (BASE_ITEMS[a].sort === BASE_ITEMS[b].sort && a < b), `${BASE_ITEMS[a].name} → ${BASE_ITEMS[b].name}`);
  }
};

test('並び順の帯: 行事の品はいちばん下の帯、店そのものに使う品はいつもの品より下', () => {
  for (const no of XMAS_ITEMS) assert.ok(band(no) >= 2, BASE_ITEMS[no].name);
  for (const name of ['店用ペンキ', '転居許可証']) {
    const no = BASE_ITEMS.findIndex((x) => x?.name === name);
    assert.equal(band(no), 1, name);
  }
  assert.equal(band(1), 0, '薬草はいつもの品');
});

test('品の一覧 (GET /items) と倉庫 (/me) は sort の小さい順、同じなら品番順。sort は出さない', () => {
  const g = new Game(newWorld(T0, MAX_ITEM), DEFAULT_CONFIG, { next: () => 0.2 }, T0);
  const dt = openShop(g, { name: 'test', shopname: '試験商店' });
  enterShop(g, dt, true);
  const items = itemsData(g);
  ordered(items.map((x) => x.item));
  assert.ok(items.every((x) => !('sort' in x)));
  for (const no of [1, 133, 160, 163, 5]) dt.item[no - 1] = 1;
  const stock = meData(g, dt).stock;
  ordered(stock.map((x) => x.item));
  assert.ok(stock.every((x) => !('sort' in x)));
});
