// SOLD OUT for Muse — 2.16.4 目安箱#70: 2冊目の本 (入門の本で作る品を増やす本) は、材料の標準価格の合計より高い。
// 作るほど赤字の本を作らない決まり (装飾細工の図案集が材料より安かった)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { BASE_ITEMS, itemNoByName } from '../src/data/catalog.js';

const SECOND_BOOKS = ['装飾細工の図案集', '調香の手引き', '乳菓のレシピ'];

test('2冊目の本は、執筆の材料の標準価格の合計より標準価格が高い', () => {
  const kit = BASE_ITEMS[itemNoByName('本執筆キット')];
  for (const name of SECOND_BOOKS) {
    const no = itemNoByName(name);
    const recipe = kit.uses.find((u) => u.get.some((g) => g.item_no === no));
    assert.ok(recipe, `${name} の執筆がある`);
    const made = recipe.get.filter((g) => g.item_no === no).reduce((n, g) => n + (g.count * g.proba) / 1000, 0);
    const cost = recipe.use.reduce((y, u) => y + BASE_ITEMS[u.item_no].price * u.count * (u.proba / 1000), 0);
    assert.ok(BASE_ITEMS[no].price * made > cost, `${name}: ${BASE_ITEMS[no].price}×${made} > 材料 ${cost}`);
  }
});

test('家財の石材 (切り石・大理石・硝子板) は住民も買う (目安箱#71)', () => {
  for (const name of ['切り石', '大理石', '硝子板']) {
    const it = BASE_ITEMS[itemNoByName(name)];
    assert.ok(it.popular > 0, `${name} は住民が買う`);
    assert.ok(!it.info.includes('住民 (お客) は買わない'), `${name} の説明に買わないと書いていない`);
  }
});

test('図案集は、装飾細工入門の本 (入門書そのもの) より使うときに傷みにくい', () => {
  const intro = BASE_ITEMS[itemNoByName('装飾細工入門')];
  const book = itemNoByName('装飾細工の図案集');
  const uses = intro.uses.filter((u) => u.params?.[1] === String(book));
  assert.ok(uses.length > 0, '図案集を使う作り方がある');
  for (const u of uses) assert.ok(Number(u.params[2]) < Number(u.params[0]), `${u.name}: 図案集の傷み ${u.params[2]}‰ < 入門書 ${u.params[0]}‰`);
});
