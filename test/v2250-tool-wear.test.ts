// SOLD OUT for Muse — 2.25.0 採る職の道具の傷み方と説明 (目安箱#88)。
// This program is free software under the GNU GPL v2 or later. See LICENSE.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DEFAULT_CONFIG } from '../src/config.js';
import { BASE_ITEMS, MAX_ITEM } from '../src/data/catalog.js';
import { enterShop, openShop } from '../src/engine/actions.js';
import { Game } from '../src/engine/game.js';
import { GATHER_TOOLS } from '../src/engine/gather-tools.js';
import { newWorld } from '../src/engine/types.js';
import { useItemAction, useResultMessages } from '../src/engine/use.js';

const T0 = 1_800_000_000;
const TRIPS = 3;

/** 地図で TRIPS 往復する。batch ならまとめて1回、でなければ1往復ずつ */
function go(book: number, tool: number, batch: boolean) {
  const g = new Game(newWorld(T0, MAX_ITEM), DEFAULT_CONFIG, { next: () => 0.5 }, T0);
  const dt = openShop(g, { name: 'test', shopname: '試験商店' });
  enterShop(g, dt, true);
  dt.money = 1_000_000;
  dt.item[book - 1] = 1;
  dt.item[tool - 1] = 1;
  let messages: string[] = [];
  for (const count of batch ? [TRIPS] : Array<number>(TRIPS).fill(1)) {
    dt.time = T0 - 48 * 3600;
    const u = useItemAction(g, dt, book, 0, { count });
    assert.equal(u.result.count, count);
    messages = useResultMessages(g, dt, u);
  }
  return { map: dt.bookwear![book][0], tool: dt.bookwear![tool][0], messages };
}

test('採る職の道具は、まとめても1往復ずつでも同じだけ傷む。地図はまとめたほうが傷まない。説明と結果にもそう書く', () => {
  for (const t of GATHER_TOOLS) {
    const { name, info } = BASE_ITEMS[t.tool];
    const one = go(t.book, t.tool, false);
    const all = go(t.book, t.tool, true);
    assert.ok(Math.abs(one.tool - all.tool) < 1e-9, `${name}: まとめても同じ傷み`);
    assert.ok(all.map < one.map, `${BASE_ITEMS[t.book].name}: まとめると傷みが少ない`);
    assert.match(info, /まとめて実行しても、1往復ごとに/, name);
    for (const r of [one, all]) assert.ok(r.messages.includes(`${name}は、まとめても1往復ごとに傷みます`), r.messages.join('\n'));
  }
});
