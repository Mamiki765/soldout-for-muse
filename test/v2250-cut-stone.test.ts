// SOLD OUT for Muse — 2.25.0 石切り場の取れ高 (目安箱#87)。
// This program is free software under the GNU GPL v2 or later. See LICENSE.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { BASE_ITEMS, itemNoByName } from '../src/data/catalog.js';

// 石切り場は家財・飾り家具の材料を採りに行く所。稼ぎで鉱石の行き先に並ぶと、鉱石を掘る理由がなくなる。
test('石切り場は熟練100%で、鉄鉱山・ミスリル鉱山より稼げない', () => {
  const uses = BASE_ITEMS[itemNoByName('近くの鉱山への地図')].uses;
  const perHour = (name: string) => {
    const u = uses.find((u) => u.name === name)!;
    return u.get.reduce((s, l) => s + l.count * l.proba / 1000 * BASE_ITEMS[l.item_no].price, 0) / u.exptime;
  };
  for (const name of ['鉄鉱山へ行く', 'ミスリル鉱山へ行く']) {
    assert.ok(perHour('石切り場で石材を採る') < perHour(name), name);
  }
});
