// 2.5.0 研磨宝石・精鋼板、2.7.0 ミスリル線の決まり (リカさん 12/07・12/08)。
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
// maker: 2.4.0 までただ1つ作れた本。makers: 今作れる本 (精鋼板は 2.5.0 で盾の作り方・鎧の作り方に、ミスリル線は 2.7.0 で装飾細工入門に、研磨宝石は 2.30.0 で近くの鉱山への地図に足した。リカさん 12/07・12/08・12/31)
const MATERIALS = [
  { name: '研磨宝石', maker: '装飾細工入門', makers: ['装飾細工入門', '近くの鉱山への地図'] },
  { name: '精鋼板', maker: '剣の鍛え方', makers: ['剣の鍛え方', '盾の作り方', '鎧の作り方'] },
  { name: 'ミスリル線', maker: '剣の鍛え方', makers: ['剣の鍛え方', '装飾細工入門'] },
];

for (const m of MATERIALS) {
  const MAT = noOf(m.name);
  const MAKER = noOf(m.maker);
  const count = (lines: Line[] | null | undefined) => lines?.find((l) => l.item_no === MAT)?.count ?? 0;
  const MAKERS = m.makers.map(noOf);
  const yieldIn = (list: Item[], book: number) => count(byNo(list, book).uses!.find((u) => count(u.get) > 0)!.get);
  const yieldOf = (list: Item[]) => yieldIn(list, MAKER);
  const before = (owner: number, name: string) => {
    const u = byNo(base, owner)?.uses?.find((x) => x.name === name) ?? added[String(owner)]?.find((x) => x.name === name);
    return u ? count(u.use) : undefined;
  };

  test(`${m.name}を作れるのは決まった本だけで、本職の1回の出来高は前より少なくなく、後から足した本は本職を超えない`, () => {
    const makers = now.flatMap((it) => (it.uses ?? []).filter((u) => count(u.get) > 0).map(() => it.no));
    assert.deepEqual([...new Set(makers)].sort((a, b) => a - b), [...MAKERS].sort((a, b) => a - b));
    assert.ok(yieldOf(now) >= yieldOf(base), m.maker);
    // 本職のほうが上手い (精鋼板の盾・鎧は32<36、ミスリル線の装飾は20<24。リカさん 12/07「本業超えない程度」・12/08「20〜22で」)
    for (const book of MAKERS) if (book !== MAKER) assert.ok(yieldIn(now, book) < yieldOf(now), m.makers[MAKERS.indexOf(book)]);
  });

  test(`${m.maker}で${m.name}を使う品は、1つ作るのに要る${m.name}を作る回数が前と同じ`, () => {
    const uses = byNo(now, MAKER).uses!.filter((x) => count(x.use) > 0);
    assert.ok(uses.length > 0);
    for (const u of uses) {
      const old = before(MAKER, u.name);
      if (old === undefined) continue; // 2.5.0 より後に足した品は対象外
      assert.equal(count(u.use) / yieldOf(now), old / yieldOf(base), u.name);
    }
  });

  test(`${m.name}を作れる本では、${m.name}をそのまま売る稼ぎがその本の一番の品を超えない (本業を超えない)`, () => {
    // 熟練100%・標準価格・材料は標準価格で買う、1時間あたり
    const perHour = (u: Use & { exptime?: number; time?: number }) => {
      const price = (no: number) => byNo(now, no) as Item & { price: number; type: number };
      const out = (u.get ?? []).reduce((a, l) => a + l.count * ((l as Line & { proba: number }).proba / 1000) * price(l.item_no).price, 0);
      const mat = (u.use ?? []).filter((l) => price(l.item_no).type === 1).reduce((a, l) => a + l.count * price(l.item_no).price, 0);
      return (out - mat) / (u.exptime || u.time!);
    };
    for (const book of MAKERS) {
      const uses = byNo(now, book).uses! as (Use & { exptime?: number; time?: number })[];
      const mine = uses.find((u) => count(u.get) > 0)!;
      const best = Math.max(...uses.filter((u) => u !== mine).map(perHour));
      assert.ok(perHour(mine) < best, m.makers[MAKERS.indexOf(book)]);
    }
  });

  test(`ほかの本・道具の作り方は、${m.name}を前より多く求めない`, () => {
    for (const it of now) {
      if (MAKERS.includes(it.no)) continue;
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

test('2.5.0 の切り替えで、持っている研磨宝石・精鋼板は1回だけ出来高と同じ倍率で増え、所持上限は超えない', async () => {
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
  assert.equal(a.item[STEEL - 1], 4, '精鋼板は1.5倍 (端数は切り捨て)');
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

