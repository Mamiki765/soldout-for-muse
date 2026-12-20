// 2.16.3 ツリーが全段そろったあとに来た店も、ツリー (聖夜の輝き) に納めれば記念の飾り家具をもらえる (12/20 リカさん「納品したら貰えるように」)。
// 決まり: 納めた店の店主だけに届く・1店主1つ (持っていれば届かない)・納めていない店には届かない・そろう前の段の納品では配らない (そろった瞬間にまとめて配る)。
// This program is free software under the GNU GPL v2 or later. See LICENSE.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_CONFIG } from '../src/config.js';
import { MAX_ITEM } from '../src/data/catalog.js';
import { enterShop, openShop } from '../src/engine/actions.js';
import { Game } from '../src/engine/game.js';
import { newWorld, type World } from '../src/engine/types.js';
import { XMAS_GIFT, XMAS_STAGES, deliverXmas, openXmasSeason, xmasData } from '../src/engine/xmas.js';
import { XMAS_GLOW_ITEMS } from '../src/engine/xmas-glow.js';
import { registerShop, startServer } from './helpers.js';

const JST = 9 * 3600;
const at = (y: number, m: number, d: number, h = 0) => Date.UTC(y, m - 1, d, h) / 1000 - JST;
const IN = at(2026, 12, 15, 12);

function game(world: World, now = IN) {
  const g = new Game(world, { ...DEFAULT_CONFIG, couponTime: 0 }, { next: () => 0.2 }, now);
  for (const s of g.shops) {
    s.time = now - 48 * 3600;
    enterShop(g, s, true);
  }
  return g;
}

/** 全段をそろえる (営業中の1店がまとめて納める) */
function finishTree(world: World, now = IN) {
  for (let stage = 0; stage < XMAS_STAGES.length; stage++) {
    const g = game(world, now);
    const dt = g.shops[0];
    const items = xmasData(g, dt).stage!.items;
    for (const x of items) dt.item[x.item - 1] = Math.max(dt.item[x.item - 1], x.left);
    deliverXmas(g, dt, items.map((x) => ({ item: x.item, count: x.left })));
  }
}

test('そろう前の段の納品では飾り家具を配らない (そろった瞬間にまとめて配る)', () => {
  const g0 = new Game(newWorld(IN, MAX_ITEM), { ...DEFAULT_CONFIG, couponTime: 0 }, { next: () => 0.2 }, IN);
  const dt0 = openShop(g0, { name: 'a', shopname: '早い店' });
  dt0.time = IN - 48 * 3600;
  enterShop(g0, dt0, true);
  openXmasSeason(g0, IN);
  const g = game(g0.world);
  const dt = g.shops[0];
  const first = xmasData(g, dt).stage!.items[0];
  dt.item[first.item - 1] = Math.max(dt.item[first.item - 1], 1);
  const r = deliverXmas(g, dt, [{ item: first.item, count: 1 }]);
  assert.equal(r.gift, false);
  assert.deepEqual(r.giftShops, []);
});

test('そろったあとに開いた店も、聖夜の輝きに納めると飾り家具を届ける先になる (納めた店だけ)', () => {
  const g0 = new Game(newWorld(IN, MAX_ITEM), { ...DEFAULT_CONFIG, couponTime: 0 }, { next: () => 0.2 }, IN);
  const first = openShop(g0, { name: 'a', shopname: '早い店' });
  first.time = IN - 48 * 3600;
  enterShop(g0, first, true);
  openXmasSeason(g0, IN);
  finishTree(g0.world);
  // そろったあとに2店開く。片方だけ納める
  const g = game(g0.world);
  const late = openShop(g, { name: 'b', shopname: '遅い店' });
  const idle = openShop(g, { name: 'c', shopname: '納めない店' });
  for (const s of [late, idle]) {
    s.time = IN - 48 * 3600;
    enterShop(g, s, true);
  }
  const no = XMAS_GLOW_ITEMS[0];
  late.item[no - 1] = Math.max(late.item[no - 1], 1);
  const r = deliverXmas(g, late, [{ item: no, count: 1 }]);
  assert.equal(r.gift, false, 'この納品でそろったわけではない');
  assert.deepEqual(r.giftShops, [late.id], '納めた店だけに届ける');
  assert.ok(!r.giftShops.includes(idle.id), '納めていない店には届けない');
});

test('API: そろったあとに来た店が納めると店主の家に飾り家具が1つだけ届き、2回目は増えない', async () => {
  const now = IN;
  const s = await startServer({ clock: () => now });
  try {
    const early = await registerShop(s.base, '早い店', 'early');
    const w = s.app.world;
    if (!xmasData(game(w, now), w.shops[0]).open) openXmasSeason(game(w, now), now);
    // 先に来た店がツリーをそろえる (エンジンで直接。この店の飾り家具は別の話なので見ない)
    finishTree(s.app.world, now);
    const late = await registerShop(s.base, '遅い店', 'late');
    const som = s.store.ownerByShop(late.shopId)!.som;
    const count = () => s.store.homeItems(som).filter((i) => i.design === XMAS_GIFT).length;
    assert.equal(count(), 0, '開いたばかりの店は持っていない');
    const dt = s.app.world.shops.find((x) => x.id === late.shopId)!;
    const no = XMAS_GLOW_ITEMS[0];
    dt.item[no - 1] = Math.max(dt.item[no - 1], 2);
    const deliver = async () => (await (await fetch(s.base + '/api/v1/actions?format=json', {
      method: 'POST', headers: late.auth, body: JSON.stringify({ type: 'xmas', items: [{ item: no, count: 1 }] }),
    })).json()) as { results: { ok: boolean; msg: string[] }[] };
    const r1 = await deliver();
    assert.equal(r1.results[0].ok, true, r1.results[0].msg.join(''));
    assert.equal(count(), 1, '納めると届く');
    assert.match(r1.results[0].msg.join(''), /聖夜のツリー飾り/, '届いたことを知らせる');
    const r2 = await deliver();
    assert.equal(r2.results[0].ok, true, r2.results[0].msg.join(''));
    assert.equal(count(), 1, '持っていれば増えない (1店主1つ)');
    assert.doesNotMatch(r2.results[0].msg.join(''), /聖夜のツリー飾り/, '持っている店には届いたと言わない');
  } finally {
    s.server.close();
  }
});

test('API: 1回の送信で2回納めても、飾り家具は1つで「届けた」も1回だけ', async () => {
  const now = IN;
  const s = await startServer({ clock: () => now });
  try {
    await registerShop(s.base, '早い店', 'early');
    const w = s.app.world;
    if (!xmasData(game(w, now), w.shops[0]).open) openXmasSeason(game(w, now), now);
    finishTree(w, now);
    const late = await registerShop(s.base, '遅い店', 'late');
    const som = s.store.ownerByShop(late.shopId)!.som;
    const dt = w.shops.find((x) => x.id === late.shopId)!;
    const no = XMAS_GLOW_ITEMS[0];
    dt.item[no - 1] = Math.max(dt.item[no - 1], 2);
    const one = { type: 'xmas', items: [{ item: no, count: 1 }] };
    const r = (await (await fetch(s.base + '/api/v1/actions?format=json', {
      method: 'POST', headers: late.auth, body: JSON.stringify({ actions: [one, one] }),
    })).json()) as { results: { ok: boolean; msg: string[] }[] };
    assert.ok(r.results.every((x) => x.ok), JSON.stringify(r.results));
    const told = r.results.filter((x) => /聖夜のツリー飾り/.test(x.msg.join(''))).length;
    assert.equal(told, 1, '届けたと言うのは1回');
    assert.equal(s.store.homeItems(som).filter((i) => i.design === XMAS_GIFT).length, 1);
  } finally {
    s.server.close();
  }
});
