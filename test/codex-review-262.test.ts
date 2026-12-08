// SOLD OUT for Muse — Codex 総点検 (2.6.2) で直したところの決まり。
// This program is free software under the GNU GPL v2 or later. See LICENSE.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { itemNoByName } from '../src/data/catalog.js';
import { startServer, registerShop } from './helpers.js';

const T0 = 1_800_000_000;
const LEATHER = itemNoByName('獣の革');

type Res = { ok: boolean; type: string; msg: string[] };

async function setup() {
  let now = T0;
  const t = await startServer({ clock: () => now, publicUrl: undefined, imagesDir: undefined, sourceDir: undefined });
  const me = await registerShop(t.base, '点検の店', 'review');
  now += 301;
  t.app.viewerGame();
  const dt = t.app.world.shops.find((x) => x.id === me.shopId)!;
  const send = async (body: object) => {
    const r = await fetch(t.base + '/api/v1/actions', { method: 'POST', headers: { ...me.auth, accept: 'application/json' }, body: JSON.stringify(body) });
    return { status: r.status, json: JSON.parse(await r.text()) as { results: Res[]; replayed?: number } };
  };
  const result = async (body: object) => (await send(body)).json.results[0];
  return { t, dt, send, result, tick: (s: number) => { now += s; } };
}

test('陳列で item を書き忘れても、今の棚は空にならない (棚を空にするのは item:0 だけ)', async () => {
  const { t, dt, result } = await setup();
  try {
    dt.item[LEATHER - 1] = 5;
    assert.ok((await result({ type: 'shelf', slot: 1, item: LEATHER, price: 100 })).ok);
    const r = await result({ type: 'shelf', slot: 1, price: 150 });
    assert.equal(r.ok, false, '品を書かない陳列は NG');
    // NG の行動のあとは街が巻き戻った写しに入れ替わるので、店を読み直す
    const shop = () => t.app.world.shops.find((x) => x.id === dt.id)!;
    assert.equal(shop().showcase[0], LEATHER, '棚の品はそのまま');
    assert.equal(shop().price[0], 100, '値段もそのまま');
    assert.ok((await result({ type: 'shelf', slot: 1, item: 0 })).ok);
    assert.equal(shop().showcase[0], 0, 'item:0 なら空になる');
  } finally {
    t.server.close();
  }
});

test('request_id は、あとから何回送っても24時間のうちは「済んだ」を覚えていて、二重に実行しない', async () => {
  const { t, dt, send, tick } = await setup();
  try {
    dt.item[LEATHER - 1] = 5;
    const first = { request_id: 'first', actions: [{ type: 'shelf', slot: 1, item: LEATHER, price: 100 }] };
    assert.ok((await send(first)).json.results[0].ok);
    // 間にたくさんの送信 (結果の控えを持つ数より多く)
    for (let i = 0; i < 30; i++) {
      tick(1);
      await send({ request_id: 'other-' + i, actions: [{ type: 'shelf', slot: 1, item: LEATHER, price: 100 + (i % 2) + 1 }] });
    }
    const priceBefore = dt.price[0];
    const timeBefore = dt.time;
    const again = await send(first);
    assert.equal(again.status, 200);
    assert.equal(again.json.replayed, 1, '済んだ行動として扱う');
    assert.equal(again.json.results.length, 1, '結果の数は送った行動の数のまま');
    assert.equal(again.json.results[0].ok, true, '成否は前のまま');
    assert.equal(dt.price[0], priceBefore, 'もう一度は実行しない (棚が戻らない)');
    assert.equal(dt.time, timeBefore, '時間も使わない');
  } finally {
    t.server.close();
  }
});

test('持ち時間だけで行動した週は、あとで週クーポンの上限が増えればその分も使える', async () => {
  const { t, dt, result } = await setup();
  try {
    dt.item[LEATHER - 1] = 5;
    const g0 = t.app.viewerGame();
    dt.time = g0.now - t.app.config.maxStockTime;
    const r = await result({ type: 'shelf', slot: 1, item: LEATHER, price: 100 });
    assert.ok(r.ok, r.msg.join(' / '));
    const g = t.app.viewerGame();
    const shop = g.shopById(dt.id)!;
    assert.equal(g.couponTime(shop), g.couponMax(shop), 'クーポンは使っていないので満タン');
    shop.housingRanks = { ...(shop.housingRanks ?? {}), larder: 1 };
    assert.ok(g.couponMax(shop) > t.app.config.couponTime, '食料棚で上限が増える');
    assert.equal(g.couponTime(shop), g.couponMax(shop), '増えた上限まで使える');
  } finally {
    t.server.close();
  }
});

test('行動の type や数の欄が変な形 (オブジェクト) でも、500 ではなくその行動だけ NG', async () => {
  const { t, send } = await setup();
  try {
    const r = await send({ actions: [{ type: { toString: 1 } }, { type: 'shelf', slot: { valueOf: 1 }, item: 0 }] });
    assert.equal(r.status, 200);
    assert.equal(r.json.results[0].ok, false);
    assert.equal(r.json.results[1].ok, false);
  } finally {
    t.server.close();
  }
});
