// SOLD OUT for Muse — 第2回店主アンケートで出た不具合の直し (2.2.4) の決まり。
// This program is free software under the GNU GPL v2 or later. See LICENSE.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { itemNoByName } from '../src/data/catalog.js';
import { startServer, registerShop } from './helpers.js';

const T0 = 1_800_000_000;
const LEATHER = itemNoByName('獣の革');

async function setup() {
  let now = T0;
  const t = await startServer({ clock: () => now, publicUrl: undefined, imagesDir: undefined, sourceDir: undefined });
  const seller = await registerShop(t.base, '売り手の店', 'seller');
  const buyer = await registerShop(t.base, '買い手の店', 'buyer');
  now += 301;
  t.app.viewerGame();
  const s = t.app.world.shops.find((x) => x.id === seller.shopId)!;
  s.item[LEATHER - 1] = 100;
  s.showcasecount = Math.max(s.showcasecount, 2);
  s.showcase[1] = LEATHER;
  s.price[1] = t.app.viewerGame().items[LEATHER].price;
  const act = async (body: object, accept = 'application/json') => {
    const r = await fetch(t.base + '/api/v1/actions', { method: 'POST', headers: { ...buyer.auth, accept }, body: JSON.stringify(body) });
    return { status: r.status, type: r.headers.get('content-type') ?? '', body: await r.text() };
  };
  const result = async (body: object) => (JSON.parse((await act(body)).body) as { results: { ok: boolean; msg: string[] }[] }).results[0];
  return { t, seller, buyer, s, act, result, som: t.store.ownerByShop(seller.shopId)!.som };
}

test('buy の仕入先は from のほか shop / shop_id、棚は slot のほか shelf でも同じに読む。店主ID (som) でもよい', async () => {
  const { t, seller, s, result, som } = await setup();
  try {
    const left = () => s.item[LEATHER - 1];
    for (const body of [
      { type: 'buy', item: LEATHER, count: 1, from: seller.shopId, slot: 2 },
      { type: 'buy', item: LEATHER, count: 1, shop: seller.shopId, shelf: 2 },
      { type: 'buy', item: LEATHER, count: 1, shop_id: seller.shopId },
      { type: 'buy', item: LEATHER, count: 1, shop: som },
    ]) {
      const before = left();
      const r = await result(body);
      assert.ok(r.ok, JSON.stringify(body) + ' ' + r.msg.join(' / '));
      assert.equal(left(), before - 1, '売り手の店の在庫から買う (市場ではない): ' + JSON.stringify(body));
      assert.match(r.msg.join(' '), /売り手の店より/);
    }
    // 違う店を2つの名前で書いたら、どちらのつもりか分からないので止める (何も買わない)
    const before = left();
    const r = await result({ type: 'buy', item: LEATHER, count: 1, from: seller.shopId, shop: seller.shopId + 99 });
    assert.equal(r.ok, false);
    assert.equal(left(), before);
    // 店として読めない値は、市場で買わずに止める
    const bad = await result({ type: 'buy', item: LEATHER, count: 1, shop: '売り手の店' });
    assert.equal(bad.ok, false);
    assert.equal(left(), before);
  } finally {
    t.server.close();
  }
});

test('Accept に application/json が含まれていれば (先頭でなくても) JSON で返す', async () => {
  const { t, act } = await setup();
  try {
    for (const accept of ['application/json', 'text/plain, application/json', '*/*;q=0.1, application/json;q=0.9', 'application/problem+json, application/json']) {
      const r = await act({ type: 'wish' }, accept);
      assert.match(r.type, /^application\/json/, accept);
      JSON.parse(r.body);
    }
    // JSON を頼まなければ今までどおり文字
    assert.match((await act({ type: 'wish' }, '*/*')).type, /^text\/plain/);
    assert.match((await act({ type: 'wish' }, 'application/json;q=0')).type, /^text\/plain/);
  } finally {
    t.server.close();
  }
});

test('他店の棚から slot を省いて買うと、同じ品の棚のうち安い方から買う (price を付けたらその単価の棚)', async () => {
  const { t, seller, s, result } = await setup();
  try {
    const std = t.app.viewerGame().items[LEATHER].price;
    s.showcasecount = Math.max(s.showcasecount, 3);
    s.showcase[0] = LEATHER; s.price[0] = std * 2;
    s.showcase[1] = LEATHER; s.price[1] = std;
    let r = await result({ type: 'buy', item: LEATHER, count: 1, from: seller.shopId });
    assert.ok(r.ok, r.msg.join(' / '));
    assert.match(r.msg.join(' '), new RegExp(`@￥${std}\\(`), '安い方の棚');
    r = await result({ type: 'buy', item: LEATHER, count: 1, from: seller.shopId, price: std * 2 });
    assert.ok(r.ok, r.msg.join(' / '));
    assert.match(r.msg.join(' '), new RegExp(`@￥${std * 2}\\(`), 'price を付けたらその単価の棚');
  } finally {
    t.server.close();
  }
});

test('在庫0でも、その棚に並べている品なら値段だけ変えられる。並べていない品は在庫0では並べられない', async () => {
  const { t, buyer, result } = await setup();
  try {
    const b = t.app.world.shops.find((x) => x.id === buyer.shopId)!;
    b.showcase[0] = LEATHER; b.price[0] = 100; b.item[LEATHER - 1] = 0;
    const r = await result({ type: 'shelf', slot: 1, item: LEATHER, price: 150 });
    assert.ok(r.ok, r.msg.join(' / '));
    assert.equal(b.price[0], 150);
    assert.equal(b.item[LEATHER - 1], 0, '在庫は増えない');
    const other = itemNoByName('薬草');
    b.item[other - 1] = 0;
    assert.equal((await result({ type: 'shelf', slot: 1, item: other, price: 50 })).ok, false);
    assert.equal(b.showcase[0], LEATHER);
  } finally {
    t.server.close();
  }
});

test('use を書かずに知らない欄 (行き先の書き間違い) を付けたら、使い方0を黙って行わずに止める', async () => {
  const { t, buyer, result } = await setup();
  try {
    const g = t.app.viewerGame();
    const { loadUses } = await import('../src/engine/use.js');
    const no = Object.keys(g.items).map(Number).find((k) => k > 0 && loadUses(g, k).length > 1)!;
    assert.ok(no, '使い方が2つ以上ある品がある');
    const dt = t.app.world.shops.find((x) => x.id === buyer.shopId)!;
    dt.item[no - 1] = 1;
    const snapshot = JSON.stringify(dt.item) + dt.money;
    const r = await result({ type: 'use', item: no, destination: loadUses(g, no)[1].name });
    assert.equal(r.ok, false, r.msg.join(' / '));
    assert.match(r.msg.join(' '), /destination/);
    assert.match(r.msg.join(' '), /use/);
    assert.equal(JSON.stringify(dt.item) + dt.money, snapshot, '何も起きていない');
  } finally {
    t.server.close();
  }
});

test('消費しない道具の本でも傷むものは、作り方の材料に1セットごとの耐久の減り (wear) を添える', async () => {
  const { t, buyer } = await setup();
  try {
    const g = t.app.viewerGame();
    const { loadUses } = await import('../src/engine/use.js');
    let found: { item: number; use: number; tool: number } | undefined;
    for (const k of Object.keys(g.items).map(Number)) {
      const u = loadUses(g, k).find((x) => x.result.function === 'lostbooktool' && Number(x.params[1]) > 0 && Number(x.params[2]) > 0);
      if (u) { found = { item: k, use: u.no, tool: Number(u.params[1]) }; break; }
    }
    assert.ok(found, '道具の本を使う作り方がある');
    const r = await fetch(`${t.base}/api/v1/items/${found.item}`, { headers: { ...buyer.auth, accept: 'application/json' } });
    const body = await r.json() as { uses: { use: number; needs: { item: number; consume: number; wear?: number }[] }[] };
    const need = body.uses.find((x) => x.use === found!.use)!.needs.find((x) => x.item === found!.tool)!;
    assert.equal(need.consume, 0, '道具の本は消費しない');
    assert.ok((need.wear ?? 0) > 0, '傷む割合が出る');
    const text = await (await fetch(`${t.base}/api/v1/items/${found.item}`, { headers: { ...buyer.auth, accept: 'text/plain' } })).text();
    assert.match(text, /消費しない・1セットごとに耐久[\d.]+%減る/);
  } finally {
    t.server.close();
  }
});
