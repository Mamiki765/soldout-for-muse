// 2.5.0 研磨宝石・精鋼板の決まり (リカさん 12/07)。
// 作れる職が自分で作って使う品は、1つ作るのに要る「その素材を作る回数」が変わらない (出来高と必要数を同じ割合で動かす)。
// ほかの職の作り方はその素材を前より多く求めない。所持上限いっぱいに持っても1日の維持費は前より重くならない。
// This program is free software under the GNU GPL v2 or later. See LICENSE.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

type Line = { item_no: number; count: number };
type Use = { name: string; use?: Line[] | null; get?: Line[] | null };
type Item = { no: number; name: string; limit: number; cost: number; uses?: Use[] };
const load = (p: string) => JSON.parse(readFileSync(p, 'utf8'));
const now: Item[] = load('src/data/items.json').items;
const base: Item[] = load('tools/items-base-2.0.1.json').items;
// 2.1.0 で足した装飾上位 (髪飾り・ティアラ) は土台に無いので、足したときの差分から読む
const added: Record<string, Use[]> = load('tools/v203-deco.json').add_uses;

const noOf = (name: string) => now.find((x) => x.name === name)!.no;
const byNo = (list: Item[], no: number) => list.find((x) => x.no === no)!;
const MATERIALS = [
  { name: '研磨宝石', maker: '装飾細工入門' },
  { name: '精鋼板', maker: '剣の鍛え方' },
];

for (const m of MATERIALS) {
  const MAT = noOf(m.name);
  const MAKER = noOf(m.maker);
  const count = (lines: Line[] | null | undefined) => lines?.find((l) => l.item_no === MAT)?.count ?? 0;
  const yieldOf = (list: Item[]) => count(byNo(list, MAKER).uses!.find((u) => count(u.get) > 0)!.get);
  const before = (owner: number, name: string) => {
    const u = byNo(base, owner)?.uses?.find((x) => x.name === name) ?? added[String(owner)]?.find((x) => x.name === name);
    return u ? count(u.use) : undefined;
  };

  test(`${m.name}を作れるのは${m.maker}だけで、1回の出来高は前より少なくない`, () => {
    const makers = now.flatMap((it) => (it.uses ?? []).filter((u) => count(u.get) > 0).map(() => it.no));
    assert.deepEqual([...new Set(makers)], [MAKER]);
    assert.ok(yieldOf(now) >= yieldOf(base));
  });

  test(`${m.maker}で${m.name}を使う品は、1つ作るのに要る${m.name}を作る回数が前と同じ`, () => {
    const uses = byNo(now, MAKER).uses!.filter((u) => count(u.use) > 0);
    assert.ok(uses.length > 0);
    for (const u of uses) {
      const old = before(MAKER, u.name);
      if (old === undefined) continue; // 2.5.0 より後に足した品は対象外
      assert.equal(count(u.use) / yieldOf(now), old / yieldOf(base), u.name);
    }
  });

  test(`ほかの本・道具の作り方は、${m.name}を前より多く求めない`, () => {
    for (const it of now) {
      if (it.no === MAKER) continue;
      for (const u of it.uses ?? []) {
        const old = before(it.no, u.name);
        if (old === undefined || !count(u.use)) continue;
        assert.ok(count(u.use) <= old, `${it.name} ${u.name}`);
      }
    }
  });

  test(`${m.name}を所持上限いっぱいに持っても、1日の維持費は前より重くならない`, () => {
    const [a, b] = [byNo(now, MAT), byNo(base, MAT)];
    assert.ok(a.limit >= b.limit);
    assert.ok(a.limit * a.cost <= b.limit * b.cost);
  });
}

test('2.5.0 の切り替えで、持っている研磨宝石・精鋼板は1回だけ倍になり、所持上限は超えない', async () => {
  const { DEFAULT_CONFIG } = await import('../src/config.js');
  const { MAX_ITEM } = await import('../src/data/catalog.js');
  const { openShop } = await import('../src/engine/actions.js');
  const { Game } = await import('../src/engine/game.js');
  const { newWorld } = await import('../src/engine/types.js');
  const { doubleMaterials } = await import('../src/engine/material-double.js');
  const T0 = 1_800_000_000;
  const GEM = noOf('研磨宝石');
  const STEEL = noOf('精鋼板');
  const g = new Game(newWorld(T0, MAX_ITEM), DEFAULT_CONFIG, { next: () => 0.2 }, T0);
  const a = openShop(g, { name: 'a', shopname: '試験商店A' });
  const b = openShop(g, { name: 'b', shopname: '試験商店B' });
  const c = openShop(g, { name: 'c', shopname: '試験商店C' });
  const limit = byNo(now, GEM).limit;
  a.item[GEM - 1] = 7;
  a.item[STEEL - 1] = 3;
  b.item[GEM - 1] = limit - 1;
  const other = noOf('鉄塊');
  a.item[other - 1] = 5;
  const order = { id: 1, shop: a.id, item: GEM, price: 3000, count: 12, left: 4, min: 0, escrow: 12000, time: 0, created: T0, expires: T0 + 86400 };
  const unfilled = { ...order, id: 2, count: 5, left: 5, escrow: 15000 };
  g.world.orders = [order, unfilled];

  assert.ok(doubleMaterials(g) > 0);
  assert.equal(a.item[GEM - 1], 14);
  assert.equal(a.item[STEEL - 1], 6);
  assert.equal(b.item[GEM - 1], limit, '所持上限は超えない');
  assert.equal(c.item[GEM - 1], 0);
  assert.equal(a.item[other - 1], 5, 'ほかの品は変えない');
  assert.equal(order.count - order.left, 16, '募集に届いている分も倍');
  assert.equal(order.left, 4, 'まだ届いていない数は変えない');
  assert.equal(order.escrow, 12000, '預り金は変えない');
  assert.deepEqual([unfilled.count, unfilled.left], [5, 5]);

  assert.equal(doubleMaterials(g), -1, '2回目は何もしない');
  assert.equal(a.item[GEM - 1], 14);
});
