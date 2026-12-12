// SOLD OUT for Muse — 2.11.0 木こりの売上の底上げの決まり (tools/v2110-wood.json)
// This program is free software under the GNU GPL v2 or later. See LICENSE.
// 数字は品データにだけ置き、ここでは「干し草をやめた分で行き先が損をしない」「客を増やしても金属塊より売れやすくはしない」を確かめる。

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { BASE_ITEMS } from '../src/data/catalog.js';

const MOUNTAIN = 12;
const HAY = 115;
const MITHRIL_INGOT = 6;
const MEIBOKU = 151;
const byName = (name: string) => BASE_ITEMS.find((it) => it?.name === name)!.no;
const WOOD_UPPER = ['樹脂', '樹皮', '漆', '香木', '霊草', '丸太'].map(byName);

type Line = { item_no: number; count: number; proba: number };
type Use = { name: string; get: Line[] };
const value = (u: Use, price: (no: number) => number) =>
  u.get.reduce((s, l) => s + l.count * (Math.max(0, Math.min(1000, l.proba)) / 1000) * price(l.item_no), 0);

test('山の地図の行き先は、干し草をやめても 2.0.1 の頃 (干し草込み) より標準価格の期待額が下がらない', () => {
  const base = JSON.parse(readFileSync('tools/items-base-2.0.1.json', 'utf8'));
  const baseItems = new Map<number, { price: number; uses: Use[] }>(base.items.map((it: any) => [it.no, it]));
  const price = (no: number) => baseItems.get(no)!.price;
  let checked = 0;
  for (const old of baseItems.get(MOUNTAIN)!.uses) {
    if (!old.get.some((l) => l.item_no === HAY)) continue;
    const now = BASE_ITEMS[MOUNTAIN].uses.find((u) => u.name === old.name);
    if (!now) continue;
    if (now.get.some((l) => l.item_no === HAY)) continue; // 牧草地
    assert.ok(value(now as Use, price) >= value(old, price) - 1e-9, old.name);
    checked++;
  }
  assert.ok(checked > 0);
});

test('木こりの上の品は、客を増やしても金属塊・銘木より売れやすくはしない (popular÷標準価格が小さすぎない)', () => {
  const ratio = (no: number) => BASE_ITEMS[no].popular / BASE_ITEMS[no].price;
  const floor = Math.max(ratio(MITHRIL_INGOT), ratio(MEIBOKU));
  for (const no of WOOD_UPPER) {
    assert.ok(BASE_ITEMS[no].popular > 0, BASE_ITEMS[no].name);
    assert.ok(ratio(no) >= floor - 1e-9, BASE_ITEMS[no].name);
  }
});
