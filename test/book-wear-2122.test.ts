// SOLD OUT for Muse — 2.12.2 本の傷み方の説明の決まり。
// 作業に使う本・地図は何セットまとめても1回分、材料欄にある道具の本 (lostbooktool の params[1]) はセット数に応じて傷む。
// 品・数字はデータ (items.json) から探し、ここには書かない。
// This program is free software under the GNU GPL v2 or later. See LICENSE.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_CONFIG } from '../src/config.js';
import { BASE_ITEMS, MAX_ITEM } from '../src/data/catalog.js';
import { enterShop, openShop } from '../src/engine/actions.js';
import { Game } from '../src/engine/game.js';
import { seededRng } from '../src/engine/rng.js';
import { BATCH_WEAR_TIP, TOOL_WEAR_TIP } from '../src/engine/scripts.js';
import { newWorld } from '../src/engine/types.js';
import { useItemAction, useResultMessages } from '../src/engine/use.js';
import { TIPS } from '../src/tips.js';

const T0 = 1_800_000_000;

/** 材料欄の道具の本を使う作り方 (lostbooktool) を全部 */
function toolBookUses() {
  const out: { book: number; tool: number; use: number }[] = [];
  for (const it of BASE_ITEMS) {
    for (const u of it?.uses ?? []) {
      if (u.func === 'lostbooktool' && Number(u.params[1]) > 0) out.push({ book: it.no, tool: Number(u.params[1]), use: u.no });
    }
  }
  return out;
}

test('材料欄の道具の本は、本の説明に「セット数に応じて傷む」と書いてある', () => {
  const uses = toolBookUses();
  assert.ok(uses.length > 0);
  for (const no of new Set(uses.map((x) => x.tool))) {
    assert.match(BASE_ITEMS[no].info, /セット数に応じて傷む/, BASE_ITEMS[no].name);
  }
});

test('コツ集は「作業に使う本・地図は1回分」と「材料欄の道具の本はセット数に応じて」を分けて書く', () => {
  assert.match(TIPS, /作業に使う本・地図[^。]*1回分/);
  assert.match(TIPS, /材料欄にある道具の本[^。]*セット数に応じて傷み/);
});

test('道具の本の耐久の行には、まとめてもセット数に応じて傷むと毎回添える。作業に使う本の「1回分」は1セットのときだけ', () => {
  const { book, tool, use } = toolBookUses()[0];
  const u = BASE_ITEMS[book].uses.find((x) => x.no === use)!;
  const run = (count: number) => {
    const world = newWorld(T0, MAX_ITEM);
    const g = new Game(world, DEFAULT_CONFIG, seededRng(1), T0);
    const a = openShop(g, { name: 'a', shopname: '試験商店A' });
    a.item[book - 1] = 2;
    a.item[tool - 1] = 2;
    a.exp[book] = Math.max(1000, u.needexp ?? 0);
    for (const l of u.use) if (l.item_no !== book && l.item_no !== tool) a.item[l.item_no - 1] = Math.min(BASE_ITEMS[l.item_no].limit, l.count * count);
    a.money = 1e9;
    a.time = g.now - 48 * 3600;
    enterShop(g, a, true);
    const r = useItemAction(g, a, book, u.no, { count });
    const msgs = useResultMessages(g, a, r);
    const toolLine = msgs.find((m) => m.startsWith(`${BASE_ITEMS[tool].name}の耐久`));
    assert.ok(toolLine, msgs.join('\n'));
    return { toolLine, bookLine: msgs.find((m) => m.startsWith(`${BASE_ITEMS[book].name}の耐久`)) };
  };
  for (const count of [1, 2]) {
    const { toolLine, bookLine } = run(count);
    assert.ok(toolLine.includes(TOOL_WEAR_TIP), toolLine);
    assert.ok(!toolLine.includes(BATCH_WEAR_TIP), '道具の本に「まとめても1回分」は添えない');
    if (bookLine) assert.equal(bookLine.includes(BATCH_WEAR_TIP), count === 1);
  }
});
