// 2.1.0 装飾細工の上位レシピと『装飾細工の図案集』 (tools/v203-deco.json) の決まり
// This program is free software under the GNU GPL v2 or later. See LICENSE.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { itemNoByName } from '../src/data/catalog.js';

type Line = { item_no: number; count: number; proba: number; fraction?: number };
type Use = { name: string; needexp: number | null; exptime: number; time: number; func: string | null; params: (string | null)[]; use: Line[]; get: Line[] };
type Item = { no: number; name: string; type: number; price: number; uses: Use[] };
const raw = JSON.parse(readFileSync('src/data/items.json', 'utf8')) as { items: Item[] };
const diff = JSON.parse(readFileSync('tools/v203-deco.json', 'utf8')) as { add_items: { no: number }[] };
const byNo = new Map(raw.items.map((x) => [x.no, x]));
const price = (no: number) => byNo.get(no)!.price;
const value = (ls: Line[]) => ls.reduce((s, l) => s + price(l.item_no) * (l.count + (l.fraction ?? 0) / 1000) * l.proba / 1000, 0);

const book = byNo.get(itemNoByName('装飾細工入門'))!;
const patterns = itemNoByName('装飾細工の図案集');
const added = new Set(diff.add_items.map((x) => x.no));
const upper = book.uses.filter((u) => u.get.some((l) => added.has(l.item_no))).sort((a, b) => (a.needexp ?? 0) - (b.needexp ?? 0));

test('足した品は品番の続きで、装飾細工入門の上位レシピか、その道具の本', () => {
  assert.ok(upper.length > 0);
  for (const no of added) assert.ok(byNo.has(no), `品番 ${no} がある`);
  for (const u of upper) for (const l of u.get) assert.ok(added.has(l.item_no));
  assert.ok(added.has(patterns));
});

test('上位レシピはどれも熟練が要り、装飾細工の図案集を道具 (減らない) として持つ', () => {
  for (const u of upper) {
    assert.ok((u.needexp ?? 0) > 0, `${u.name} は要熟練`);
    const tool = u.use.find((l) => l.item_no === patterns);
    assert.ok(tool && tool.proba === 0, `${u.name} は装飾細工の図案集を道具で使う`);
    assert.equal(u.func, 'lostbooktool', `${u.name} は入門と図案集の両方がすり切れる`);
    assert.equal(Number(u.params[1]), patterns);
    assert.ok(u.time >= u.exptime, `${u.name} は熟練が上がると短くなる`);
  }
});

test('上位レシピの品は、今の装飾品と同じ分類', () => {
  const brooch = byNo.get(itemNoByName('宝石のブローチ'))!;
  for (const u of upper) for (const l of u.get) assert.equal(byNo.get(l.item_no)!.type, brooch.type, byNo.get(l.item_no)!.name);
});

test('上位レシピは、棚に並ばない中間素材 (研磨宝石・硝子板) の使い道になる', () => {
  const gem = itemNoByName('研磨宝石');
  const glass = itemNoByName('硝子板');
  for (const u of upper) assert.ok(u.use.some((l) => l.item_no === gem || l.item_no === glass), `${u.name}`);
  assert.ok(upper.some((u) => u.use.some((l) => l.item_no === gem)));
  assert.ok(upper.some((u) => u.use.some((l) => l.item_no === glass)));
});

test('要熟練が高いレシピほど、熟練100%で材料を標準価格で買っても時給が下がらない', () => {
  const rate = (u: Use) => (value(u.get) - value(u.use)) / u.exptime;
  for (const u of upper) assert.ok(rate(u) > 0, `${u.name} は赤字にならない`);
  for (let i = 1; i < upper.length; i++) {
    assert.ok((upper[i].needexp ?? 0) > (upper[i - 1].needexp ?? 0), '要熟練は段になっている');
    assert.ok(rate(upper[i]) >= rate(upper[i - 1]), `${upper[i].name} は ${upper[i - 1].name} より時給が下がらない`);
  }
});

test('装飾細工の図案集は本屋が本執筆キットで書ける', () => {
  const kit = byNo.get(itemNoByName('本執筆キット'))!;
  assert.ok(kit.uses.some((u) => u.get.some((l) => l.item_no === patterns)));
});
