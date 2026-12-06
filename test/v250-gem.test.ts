// 2.5.0 研磨宝石の決まり (リカさん 12/07)。
// 装飾細工屋が自分で磨いて使う品は、1つ作るのに要る「磨く回数」が変わらない (出来高と必要数を同じ割合で動かす)。
// ほかの職の作り方は研磨宝石を前より多く求めない。所持上限いっぱいに持っても1日の維持費は前より重くならない。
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
const decoAdded: Use[] = load('tools/v203-deco.json').add_uses['66'];

const GEM = now.find((x) => x.name === '研磨宝石')!.no;
const DECO = now.find((x) => x.name === '装飾細工入門')!.no;
const count = (lines: Line[] | null | undefined) => lines?.find((l) => l.item_no === GEM)?.count ?? 0;
const byNo = (list: Item[], no: number) => list.find((x) => x.no === no)!;
const polishYield = (list: Item[]) => count(byNo(list, DECO).uses!.find((u) => count(u.get) > 0)!.get);
const before = (owner: number, name: string) => {
  const u = byNo(base, owner)?.uses?.find((x) => x.name === name) ?? (owner === DECO ? decoAdded.find((x) => x.name === name) : undefined);
  return u ? count(u.use) : undefined;
};

test('研磨宝石を作れるのは装飾細工入門だけで、1回の出来高は前より少なくない', () => {
  const makers = now.flatMap((it) => (it.uses ?? []).filter((u) => count(u.get) > 0).map(() => it.no));
  assert.deepEqual([...new Set(makers)], [DECO]);
  assert.ok(polishYield(now) >= polishYield(base));
});

test('装飾細工入門で研磨宝石を使う品は、1つ作るのに要る磨く回数が前と同じ', () => {
  const uses = byNo(now, DECO).uses!.filter((u) => count(u.use) > 0);
  assert.ok(uses.length > 0);
  for (const u of uses) {
    const old = before(DECO, u.name);
    if (old === undefined) continue; // 2.5.0 より後に足した品は対象外
    assert.equal(count(u.use) / polishYield(now), old / polishYield(base), u.name);
  }
});

test('ほかの本・道具の作り方は、研磨宝石を前より多く求めない', () => {
  for (const it of now) {
    if (it.no === DECO) continue;
    for (const u of it.uses ?? []) {
      const old = before(it.no, u.name);
      if (old === undefined || !count(u.use)) continue;
      assert.ok(count(u.use) <= old, `${it.name} ${u.name}`);
    }
  }
});

test('研磨宝石を所持上限いっぱいに持っても、1日の維持費は前より重くならない', () => {
  const [a, b] = [byNo(now, GEM), byNo(base, GEM)];
  assert.ok(a.limit >= b.limit);
  assert.ok(a.limit * a.cost <= b.limit * b.cost);
});
