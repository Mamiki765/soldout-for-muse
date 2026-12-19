// SOLD OUT for Muse — 2.9.0 市場の天井と仕事の道具の決まり
// This program is free software under the GNU GPL v2 or later. See LICENSE.
// 天井 (wslimit) の数字は品データにだけ置き、ここでは「店が仕事に使う1つは市場の邪魔をしない」「予備と道具でない品は今までどおり数える」を確かめる。

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_CONFIG } from '../src/config.js';
import { BASE_ITEMS, MAX_ITEM } from '../src/data/catalog.js';
import { enterShop, openShop, trash } from '../src/engine/actions.js';
import { Game } from '../src/engine/game.js';
import { checkWholeStore, heldInTown, wholeLimit, workToolFree, workTools } from '../src/engine/market.js';
import { seededRng } from '../src/engine/rng.js';
import { newWorld } from '../src/engine/types.js';

const NOW = Date.UTC(2027, 0, 13, 3, 0, 0) / 1000;
const SHOPS = 12;
const byName = (name: string) => BASE_ITEMS.findIndex((it) => it?.name === name);

function town() {
  const world = newWorld(NOW, MAX_ITEM);
  const g = new Game(world, DEFAULT_CONFIG, seededRng(5), NOW);
  const shops = Array.from({ length: SHOPS }, (_, i) => {
    const dt = openShop(g, { name: `s${i}`, shopname: `商店${i}` });
    enterShop(g, dt, true);
    return dt;
  });
  return { g, shops };
}

test('仕事の道具: 傷んで壊れる本・地図・牛・飼い葉桶・ツルハシ・オノ。材料や完成品は入らない', () => {
  const { g } = town();
  const tools = workTools(g);
  for (const name of ['剣の鍛え方', '薬調合入門', '調香の手引き', '近くの鉱山への地図', 'ミノタウロス♀', '飼い葉桶', '山師のツルハシ', '木こりのオノ']) {
    assert.ok(tools.has(byName(name)), `${name} は仕事の道具`);
  }
  for (const name of ['鉄塊', '薬草', '鉄の剣', 'ナユタの首飾り', '本執筆キット']) {
    assert.ok(!tools.has(byName(name)), `${name} は仕事の道具ではない`);
  }
});

test('各店が仕事の道具を1つずつ持っても、市場の空きは減らない。2つ目 (予備) からは数える', () => {
  const { g, shops } = town();
  const book = byName('剣の鍛え方');
  const ceiling = wholeLimit(g, book);
  assert.ok(ceiling > 0 && ceiling < SHOPS, '店が全部1冊ずつ持つと、前の数え方では天井を超える品で確かめる');
  for (const dt of shops) dt.item[book - 1] = 1;
  g.world.wholestore[book - 1] = ceiling;
  checkWholeStore(g);
  assert.equal(heldInTown(g, book), 0);
  assert.equal(g.world.wholestore[book - 1], ceiling, '使っている1冊は市場の邪魔をしない');

  shops[0].item[book - 1] = 2;
  checkWholeStore(g);
  assert.equal(heldInTown(g, book), 1);
  assert.equal(g.world.wholestore[book - 1], ceiling - 1, '予備の1冊は数える');
});

test('仕事の道具でない品は、1つ目から数える (今までどおり)', () => {
  const { g, shops } = town();
  const iron = byName('鉄塊');
  const ceiling = wholeLimit(g, iron);
  for (const dt of shops) dt.item[iron - 1] = 1;
  g.world.wholestore[iron - 1] = ceiling;
  checkWholeStore(g);
  assert.equal(heldInTown(g, iron), SHOPS);
  assert.equal(g.world.wholestore[iron - 1], ceiling - SHOPS);
});

test('処分で市場へ戻るときも、ターンの点検と同じ数え方で天井に収まる。在庫は負にならない', () => {
  const { g, shops } = town();
  const book = byName('剣の鍛え方');
  const ceiling = wholeLimit(g, book);
  for (const dt of shops) dt.item[book - 1] = 1;
  shops[0].item[book - 1] = 3;
  g.world.wholestore[book - 1] = ceiling;
  g.dt = shops[0];
  trash(g, shops[0], book, 1);
  const afterTrash = g.world.wholestore[book - 1];
  checkWholeStore(g);
  assert.equal(g.world.wholestore[book - 1], afterTrash, '処分のあとの点検で数が変わらない');
  assert.ok(afterTrash <= ceiling - heldInTown(g, book));
  assert.ok(g.world.wholestore.every((n) => n >= 0));
});

test('仕事の道具は、仕事用の1つのほかに予備を持てる上限がある', () => {
  const { g } = town();
  for (const no of workTools(g)) {
    assert.ok(BASE_ITEMS[no].limit >= 2, `${BASE_ITEMS[no].name} は予備を持てる`);
  }
});

// 2.16.1 レシピで道具として何頭も要る品 (ミノタウロス♀) は、その数までは天井に数えない
test('レシピで道具として要る数までは数えない。本・地図は1つ、ミノはチーズ・クリームに要る頭数', () => {
  const { g, shops } = town();
  const mino = byName('ミノタウロス♀');
  // 要る数はレシピから読む (ここに数字を書かない)
  let need = 1;
  for (const item of g.items) for (const u of item?.uses ?? []) for (const l of u.use ?? []) {
    if (l.item_no === mino && l.proba === 0) need = Math.max(need, l.count);
  }
  assert.ok(need > 1, 'ミノは道具として何頭も要るレシピがある');
  assert.equal(workToolFree(g, mino), need);
  assert.equal(workToolFree(g, byName('剣の鍛え方')), 1, '本は1冊');
  assert.equal(workToolFree(g, byName('鉄塊')), 0, '道具でない品は1つ目から数える');

  for (const dt of shops) dt.item[mino - 1] = need;
  assert.equal(heldInTown(g, mino), 0, '全店が要る頭数だけ持っても市場の空きは減らない');
  shops[0].item[mino - 1] = need + 3;
  assert.equal(heldInTown(g, mino), 3, '要る数を超えた分は数える');
  g.world.wholestore[mino - 1] = wholeLimit(g, mino);
  checkWholeStore(g);
  assert.equal(g.world.wholestore[mino - 1], wholeLimit(g, mino) - 3);
  assert.ok(g.world.wholestore[mino - 1] >= 0);
});
