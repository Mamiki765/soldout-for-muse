// SOLD OUT for Muse — 第2回店主アンケートの追加分 (85件時点) の直し (2.3.1) の決まり。
// This program is free software under the GNU GPL v2 or later. See LICENSE.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_CONFIG } from '../src/config.js';
import { itemNoByName, MAX_ITEM } from '../src/data/catalog.js';
import { openShop } from '../src/engine/actions.js';
import { Game } from '../src/engine/game.js';
import { createOrder, deliver } from '../src/engine/orders.js';
import { seededRng } from '../src/engine/rng.js';
import { newWorld } from '../src/engine/types.js';
import { BATCH_WEAR_TIP } from '../src/engine/scripts.js';
import { startServer, registerShop } from './helpers.js';

const T0 = 1_800_000_000;
const LEATHER = itemNoByName('獣の革');
const HERB = itemNoByName('薬草');

test('行動の一覧を actions 以外の欄に入れたら、何もせず actions に入れるよう案内する', async () => {
  let now = T0;
  const t = await startServer({ clock: () => now });
  try {
    const s = await registerShop(t.base, '並べ間違いの店', 'listy');
    now += 301;
    const dt = t.app.world.shops.find((x) => x.id === s.shopId)!;
    const before = JSON.stringify(dt.item) + dt.money;
    const r = await fetch(t.base + '/api/v1/actions', { method: 'POST', headers: { ...s.auth, accept: 'application/json' }, body: JSON.stringify({ list: [{ type: 'deposit', amount: 1 }, { type: 'deposit', amount: 1 }] }) });
    assert.equal(r.status, 400);
    const body = await r.text();
    assert.match(body, /actions/);
    assert.match(body, /list/);
    assert.equal(JSON.stringify(dt.item) + dt.money, before, '何も起きていない');
  } finally {
    t.server.close();
  }
});

test('所持上限で買えないときは、理由 (すでに持っている数と上限) を先に書く', async () => {
  let now = T0;
  const t = await startServer({ clock: () => now });
  try {
    const s = await registerShop(t.base, '持ちすぎの店', 'fully');
    now += 301;
    const g = t.app.viewerGame();
    const dt = t.app.world.shops.find((x) => x.id === s.shopId)!;
    dt.item[HERB - 1] = g.items[HERB].limit;
    dt.money = 10_000_000;
    t.app.world.wholestore[HERB - 1] = 100;
    const r = await fetch(t.base + '/api/v1/actions', { method: 'POST', headers: { ...s.auth, accept: 'application/json' }, body: JSON.stringify({ type: 'buy', item: HERB, count: 1 }) });
    const res = (await r.json() as { results: { ok: boolean; msg: string[] }[] }).results[0];
    assert.equal(res.ok, false);
    assert.match(res.msg[0], /^買えません: すでに\d+.*持っていて、所持上限/);
  } finally {
    t.server.close();
  }
});

test('ほかの店の募集を1セットに混ぜたら、同じ店の募集だけまとめられると案内する (行動ごと止まる。巻き戻しは actions の側)', () => {
  const world = newWorld(T0, MAX_ITEM);
  const g = new Game(world, DEFAULT_CONFIG, seededRng(1), T0);
  const a = openShop(g, { name: 'aaa', shopname: '募集の店その一' });
  const b = openShop(g, { name: 'bbb', shopname: '募集の店その二' });
  const c = openShop(g, { name: 'ccc', shopname: '納品する店です' });
  for (const s of [a, b, c]) s.money = 10_000_000;
  c.item[LEATHER - 1] = 100;
  const oa = createOrder(g, a, { itemno: LEATHER, price: 100, count: 10, hours: 48 });
  const ob = createOrder(g, b, { itemno: LEATHER, price: 100, count: 10, hours: 48 });
  assert.throws(() => deliver(g, c, a.id, [{ order: oa.id, count: 5 }, { order: ob.id, count: 5 }]), /同じ店.*だけ/);
});

test('1回分だけ使ったときの耐久の一言は、count でまとめた場合の話だと分かる文にする', () => {
  assert.match(BATCH_WEAR_TIP, /count/);
  assert.match(BATCH_WEAR_TIP, /1回ずつ.*毎回/);
});

test('作り方の成果の確率は1個ずつの判定なので「各N%」と書く', async () => {
  const t = await startServer();
  try {
    const text = await (await fetch(t.base + '/api/v1/items/' + encodeURIComponent('薬調合入門'))).text();
    assert.match(text, /x\d+\(各\d+%\)/);
    assert.doesNotMatch(text, /x\d+\(\d+%\)/);
  } finally {
    t.server.close();
  }
});
