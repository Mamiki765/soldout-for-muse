// 2.1.0 3次以上の完成品の値上げ (tools/v203-finished.json) の決まり
// This program is free software under the GNU GPL v2 or later. See LICENSE.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { BASE_ITEMS } from '../src/data/catalog.js';

type Line = { item_no?: number; count?: number; proba?: number; fraction?: number };
type Use = { use?: Line[]; get?: Line[] };
const raw = JSON.parse(readFileSync('src/data/items.json', 'utf8')) as { items: { no: number; price: number; uses: Use[] }[] };
const base = JSON.parse(readFileSync('tools/items-base-2.0.1.json', 'utf8')) as { items: { no: number; price: number }[] };
const diff = JSON.parse(readFileSync('tools/v203-finished.json', 'utf8')) as { items: Record<string, { price: number }> };
const raised = Object.keys(diff.items).map(Number);
const price = new Map(raw.items.map((x) => [x.no, x.price]));
const basePrice = new Map(base.items.map((x) => [x.no, x.price]));

test('値上げした品は items.json に入っていて、元の値段より上・1.5倍まで', () => {
  assert.ok(raised.length > 0);
  for (const no of raised) {
    const now = price.get(no)!;
    const was = basePrice.get(no)!;
    assert.equal(now, diff.items[no].price, `${BASE_ITEMS[no].name} は差分の値`);
    assert.ok(now > was, `${BASE_ITEMS[no].name} は下がらない`);
    assert.ok(now <= was * 1.5, `${BASE_ITEMS[no].name} の上げ幅は1.5倍まで`);
  }
});

test('値上げしたのは完成品だけ (ほかのレシピの材料にならない品)', () => {
  const asMaterial = new Set<number>();
  for (const it of raw.items) for (const u of it.uses ?? []) for (const l of u.use ?? []) if (l.item_no && (l.count ?? 0) > 0) asMaterial.add(l.item_no);
  for (const no of raised) assert.ok(!asMaterial.has(no), `${BASE_ITEMS[no].name} はほかのレシピの材料にならない`);
});

test('値上げした品はどれも、材料を標準価格で買って作っても赤字にならない', () => {
  for (const no of raised) {
    const recipes = raw.items.flatMap((it) => it.uses ?? []).filter((u) => (u.get ?? []).some((l) => l.item_no === no));
    assert.ok(recipes.length > 0, `${BASE_ITEMS[no].name} は作り方がある`);
    for (const u of recipes) {
      const value = (ls: Line[] | undefined) => (ls ?? []).reduce((s, l) => s + (l.item_no ? price.get(l.item_no)! * ((l.count ?? 0) + (l.fraction ?? 0) / 1000) * (l.proba ?? 1000) / 1000 : 0), 0);
      // 道具 (使っても減らない品) は count 0 なので材料の額に入らない
      assert.ok(value(u.get) > value(u.use), `${BASE_ITEMS[no].name}: 産出 ${value(u.get)} > 材料 ${value(u.use)}`);
    }
  }
});
