// SOLD OUT for Muse — 売り切れの棚の値段直し・陳列やめは時間を使わない (2.6.1、目安箱 #43) の決まり。
// This program is free software under the GNU GPL v2 or later. See LICENSE.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { itemNoByName } from '../src/data/catalog.js';
import { startServer, registerShop } from './helpers.js';

const T0 = 1_800_000_000;
const LEATHER = itemNoByName('獣の革');
const HERB = itemNoByName('薬草');

async function setup() {
  let now = T0;
  const t = await startServer({ clock: () => now, publicUrl: undefined, imagesDir: undefined, sourceDir: undefined });
  const me = await registerShop(t.base, '棚の店', 'shelf');
  now += 301;
  t.app.viewerGame();
  const dt = t.app.world.shops.find((x) => x.id === me.shopId)!;
  dt.showcasecount = Math.max(dt.showcasecount, 2);
  const result = async (body: object) => {
    const r = await fetch(t.base + '/api/v1/actions', { method: 'POST', headers: { ...me.auth, accept: 'application/json' }, body: JSON.stringify(body) });
    return (JSON.parse(await r.text()) as { results: { ok: boolean; msg: string[] }[] }).results[0];
  };
  return { t, dt, result };
}

test('売り切れの棚は、同じ品の値段直しと陳列やめに時間を使わない', async () => {
  const { t, dt, result } = await setup();
  try {
    dt.showcase[0] = LEATHER; dt.price[0] = 100; dt.item[LEATHER - 1] = 0;
    let before = dt.time;
    const r = await result({ type: 'shelf', slot: 1, item: LEATHER, price: 150 });
    assert.ok(r.ok, r.msg.join(' / '));
    assert.equal(dt.price[0], 150);
    assert.equal(dt.time, before, '値段直しで持ち時間は減らない');
    before = dt.time;
    const off = await result({ type: 'shelf', slot: 1, item: 0 });
    assert.ok(off.ok, off.msg.join(' / '));
    assert.equal(dt.showcase[0], 0);
    assert.equal(dt.time, before, '陳列やめで持ち時間は減らない');
  } finally {
    t.server.close();
  }
});

test('在庫がある棚の値段直しと、売り切れの棚をほかの品に差し替えるのは、これまでどおり時間を使う', async () => {
  const { t, dt, result } = await setup();
  try {
    dt.showcase[0] = LEATHER; dt.price[0] = 100; dt.item[LEATHER - 1] = 5;
    let before = dt.time;
    assert.ok((await result({ type: 'shelf', slot: 1, item: LEATHER, price: 150 })).ok);
    assert.ok(dt.time > before, '在庫がある棚の値段直しは時間を使う');
    dt.item[LEATHER - 1] = 0; dt.item[HERB - 1] = 5;
    before = dt.time;
    assert.ok((await result({ type: 'shelf', slot: 1, item: HERB, price: 30 })).ok);
    assert.equal(dt.showcase[0], HERB);
    assert.ok(dt.time > before, 'ほかの品への差し替えは時間を使う');
  } finally {
    t.server.close();
  }
});
