// 2.0.3 家財の数を減らしたときに、多く納めていた店を直す (src/home/recount.ts) の決まり
// This program is free software under the GNU GPL v2 or later. See LICENSE.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_CONFIG } from '../src/config.js';
import { MAX_ITEM } from '../src/data/catalog.js';
import { openShop } from '../src/engine/actions.js';
import { Game } from '../src/engine/game.js';
import { seededRng } from '../src/engine/rng.js';
import { newWorld, type Shop } from '../src/engine/types.js';
import { RANK_COST, RANK_ITEMS, type FixedId } from '../src/home/fixed.js';
import { recountFixed } from '../src/home/recount.js';

const T0 = 1_800_000_000;

function setup(stock: number) {
  const world = newWorld(T0, MAX_ITEM);
  const g = new Game(world, DEFAULT_CONFIG, seededRng(1), T0);
  const shop = openShop(g, { name: 'a', shopname: '家具の店' });
  shop.moneystock = stock;
  return { g, shop };
}

/** 次のランクの家財を、ある品だけ1個多くした「納め済み」を作る。その品が上のランクにもある家具を選ぶ */
function overDelivered(design: FixedId, level: number) {
  const list = RANK_ITEMS[design][level];
  const nextList = RANK_ITEMS[design][level + 1];
  const extra = list.find(([w]) => typeof w === 'number' && nextList.some(([n]) => n === w))![0] as number;
  const delivered: Record<string, number> = {};
  for (const [w, c] of list) delivered[String(w)] = c + (w === extra ? 1 : 0);
  return { list, nextList, extra, delivered };
}

const run = (g: Game, shop: Shop, design: FixedId, rank: number, delivered: Record<string, number>) =>
  recountFixed(g, [{ som: 's', design, rank, progress: 0, delivered: JSON.stringify(delivered) }], () => shop, T0);

test('家財が全部そろっていて工賃があればランクを上げ、余りは上のランクに同じ品があれば引き継ぐ。出来事に書く', () => {
  const { g, shop } = setup(10_000_000);
  const { extra, delivered } = overDelivered('sofa', 2);
  const before = shop.moneystock;
  const [fix] = run(g, shop, 'sofa', 2, delivered);
  assert.equal(fix.rank, 3);
  assert.equal(shop.moneystock, before - RANK_COST[2] / 5, '工賃はふだんどおり');
  assert.deepEqual(JSON.parse(fix.delivered), { [extra]: 1 }, '余りは次のランクへ');
  assert.equal(shop.item[extra - 1], 0, '引き継いだ分は倉庫に戻さない');
  assert.ok(g.newLogs.some((l) => l.from === shop.id && l.msg.includes('ランク3に上げました')));
});

test('工賃が足りなければランクはそのまま、今の数まで残して余りは倉庫へ返品', () => {
  const { g, shop } = setup(0);
  const { list, extra, delivered } = overDelivered('sofa', 2);
  const [fix] = run(g, shop, 'sofa', 2, delivered);
  assert.equal(fix.rank, 2);
  const left = JSON.parse(fix.delivered);
  for (const [w, c] of list) assert.equal(left[String(w)], c, '今の数ちょうど');
  assert.equal(shop.item[extra - 1], 1, '余りは返品');
  assert.ok(g.newLogs.some((l) => l.from === shop.id && l.msg.includes('納め終わりました')));
});

test('家財がそろっていなければランクは上げず、余りだけ返品。余りのない店は触らない', () => {
  const { g, shop } = setup(10_000_000);
  const list = RANK_ITEMS.vanity[2];
  const [w, c] = list[0] as [number, number];
  const [fix] = run(g, shop, 'vanity', 2, { [w]: c + 2 });
  assert.equal(fix.rank, 2);
  assert.equal(JSON.parse(fix.delivered)[w], c);
  assert.equal(shop.item[w - 1], 2);
  assert.equal(run(g, shop, 'vanity', 2, { [w]: c }).length, 0, '余りが無ければ直さない');
});

test('直した行をもう一度見ても何もしない (起動のたびに呼んでよい)。店が閉じている店主は飛ばして、建て直したときに直す', () => {
  const { g, shop } = setup(10_000_000);
  const { delivered } = overDelivered('sofa', 2);
  for (const money of [10_000_000, 0]) {
    shop.moneystock = money;
    const [fix] = run(g, shop, 'sofa', 2, delivered);
    const again = recountFixed(g, [{ som: 's', design: 'sofa', rank: fix.rank, progress: fix.progress, delivered: fix.delivered }], () => shop, T0);
    assert.equal(again.length, 0, `入金庫${money}: 2回目は直すものが無い`);
  }
  const closed = recountFixed(g, [{ som: 's', design: 'sofa', rank: 2, progress: 0, delivered: JSON.stringify(delivered) }], () => undefined, T0);
  assert.equal(closed.length, 0, '店が無ければ触らない (行はそのまま残る)');
});
