// 2.20.0: 自分の店の期ごとの記録・締まった募集の理由・キットの番犬 (shop-watch.mjs)
// This program is free software under the GNU GPL v2 or later. See LICENSE.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { BASE_ITEMS, itemNoByName, MAX_ITEM } from '../src/data/catalog.js';
import { DEFAULT_CONFIG } from '../src/config.js';
import { openShop } from '../src/engine/actions.js';
import { Game } from '../src/engine/game.js';
import { cancelOrdersToPay, createOrder, ORDER_END_WORDS, orderEndReason, sweepOrders } from '../src/engine/orders.js';
import { seededRng } from '../src/engine/rng.js';
import { newWorld } from '../src/engine/types.js';
import { registerShop, startServer, type Started } from './helpers.js';

const T0 = 1_800_000_000;
const LEATHER = itemNoByName('獣の革');
const STD = BASE_ITEMS[LEATHER].price;

/** 2店の街。時計は tick で進める */
async function twoShops() {
  let now = T0;
  const s = await startServer({ clock: () => now });
  const buyer = await registerShop(s.base, '募集の店', 'buyer');
  const seller = await registerShop(s.base, '納品の店', 'seller');
  edit(s, (find) => {
    for (const x of [buyer, seller]) Object.assign(find(x.shopId), { money: 5_000_000, time: now - 40 * 3600 });
    find(seller.shopId).item[LEATHER - 1] = 100;
  });
  const act = async (auth: Record<string, string>, a: unknown) =>
    (await fetch(s.base + '/api/v1/actions', { method: 'POST', headers: auth, body: JSON.stringify(a) })).text();
  const get = async (auth: Record<string, string>, path: string) => fetch(s.base + '/api/v1' + path, { headers: auth });
  return { s, buyer, seller, act, get, tick: (sec: number) => (now += sec) };
}
type ShopObj = ReturnType<typeof newWorld>['shops'][number];
function edit(s: Started, fn: (find: (id: number) => ShopObj) => void): void {
  const world = (s.app as unknown as { world: ReturnType<typeof newWorld> }).world;
  fn((id) => world.shops.find((x) => x.id === id)!);
}

test('/me/history: 決算を越えると、その期の棚の値段と売れた数が自分の店にだけ出る', async () => {
  const { s, buyer, seller, act, get, tick } = await twoShops();
  try {
    assert.match(await act(seller.auth, { type: 'shelf', slot: 1, item: LEATHER, price: STD }), /^OK/);
    edit(s, (find) => (find(seller.shopId).itemtoday[LEATHER] = 7));
    const now = (await (await get(seller.auth, '/me/history?format=json')).json()) as any;
    const cur = now.current.items.find((x: any) => x.item === LEATHER);
    assert.deepEqual(cur.prices, [STD]);
    assert.ok(cur.sold >= 7);
    assert.deepEqual(now.periods, []);

    tick(DEFAULT_CONFIG.oneDayTime);
    const d = (await (await get(seller.auth, '/me/history?format=json')).json()) as any;
    assert.equal(d.periods.length, 1);
    const row = d.periods[0].items.find((x: any) => x.item === LEATHER);
    assert.deepEqual(row.prices, [STD]);
    assert.ok(row.sold >= 7, '終わった期の数が残る');

    const only = (await (await get(seller.auth, `/me/history?format=json&item=${LEATHER}`)).json()) as any;
    assert.ok(only.periods[0].items.every((x: any) => x.item === LEATHER));
    assert.match(await (await get(seller.auth, '/me/history')).text(), new RegExp(`獣の革@${STD} ${row.sold}`));
    const other = await (await get(buyer.auth, '/me/history')).text();
    assert.ok(!other.includes('獣の革'), 'ほかの店の記録は出ない');
  } finally {
    s.server.close();
  }
});

test('キットの shop-watch.mjs: 募集に届いた・締まった・決算が近い、をそれぞれ1回だけ書く', async () => {
  const { s, buyer, seller, act, get, tick } = await twoShops();
  const dir = mkdtempSync(join(tmpdir(), 'soldout-watch-'));
  try {
    const key = (/vk_[\w-]+/.exec(await (await fetch(s.base + '/api/v1/view-link', { method: 'POST', headers: buyer.auth, body: '{"fixed":true}' })).text()))![0];
    const watch = async (...args: string[]) => {
      const env = { ...process.env, SOLDOUT_SERVER: s.base, SOLDOUT_KEY: key, SOLDOUT_WATCH_STATE: join(dir, 'state.json') };
      const r = await promisify(execFile)(process.execPath, [resolve('kit/shop-watch.mjs'), ...args], { env });
      assert.equal(r.stderr, '');
      return r.stdout.trim();
    };
    const free = () => ((s.app as any).world.orderStats.pairs = {}); // 同じ店へは1期1セットなので、続けて納められるように
    const orders = 'settle';
    await act(buyer.auth, { type: 'order', item: LEATHER, price: STD, count: 10, hours: 24 });
    assert.equal(await watch('--skip', orders), '');
    await act(seller.auth, { type: 'deliver', order: 1, count: 1 });
    assert.match(await watch('--skip', orders), /^募集#1の獣の革が届きました \(1\/10[^\n]*$/);
    free();
    await act(seller.auth, { type: 'deliver', order: 1, count: 1 });
    assert.equal(await watch('--skip', orders), '', '続けて届いても書かない');
    free();
    await act(seller.auth, { type: 'deliver', order: 1, count: 8 });
    assert.match(await watch('--skip', orders), /^募集#1 獣の革を集め終わりました[^\n]*$/);
    assert.equal(await watch('--skip', orders), '');

    // 見回りの合間に出して、すぐ集まった募集も漏らさない
    free();
    await act(buyer.auth, { type: 'order', item: LEATHER, price: STD, count: 1, hours: 24 });
    await act(seller.auth, { type: 'deliver', order: 2, count: 1 });
    assert.match(await watch('--skip', orders), /^募集#2 獣の革を集め終わりました[^\n]*$/);
    assert.equal(await watch('--skip', orders), '');

    // 自分で取り下げたものは書かない
    await act(buyer.auth, { type: 'order', item: LEATHER, price: STD, count: 1, hours: 24 });
    await watch('--skip', orders);
    await act(buyer.auth, { type: 'cancel_order', order: 3 });
    assert.equal(await watch('--skip', orders), '');

    // 決算: 近いときだけ、1期に1回。引き出す額は税のかからない額まで
    const next = async () => ((await (await get(buyer.auth, '/me?format=json')).json()) as any).next_period as number;
    const now = async () => ((await (await get(buyer.auth, '/peek?format=json&facts=1')).json()) as any).now as number;
    tick((await next()) - (await now()) - 7 * 3600);
    assert.equal(await watch(), '');
    tick(2 * 3600);
    const me = (await (await get(buyer.auth, '/me?format=json')).json()) as any;
    edit(s, (find) => (find(buyer.shopId).moneystock = me.tax.stock_tax_free + 500_000));
    assert.match(await watch(), /^決算まで[^\n]*入金庫から￥500,000引き出すと税が減ります/);
    assert.equal(await watch(), '');
  } finally {
    s.server.close();
    rmSync(dir, { recursive: true });
  }
});

test('締まった募集: 納品しようとした店には日時と理由だけ、自分の一覧には記録がそのまま出る', async () => {
  const { s, buyer, seller, act, tick } = await twoShops();
  try {
    const order = { type: 'order', item: LEATHER, price: STD, count: 5, hours: 1 };
    await act(buyer.auth, order);
    await act(buyer.auth, { type: 'cancel_order', order: 1 });
    const a = await act(seller.auth, { type: 'deliver', order: 1, count: 1 });
    assert.match(a, /^NG .*募集#1はもうありません: .*取り下げました/);
    assert.ok(!a.includes('返金'), '募集した店だけの数字は出さない');

    await act(buyer.auth, order);
    tick(2 * 3600);
    assert.match(await act(seller.auth, { type: 'deliver', to: buyer.shopId, items: [{ order: 2, count: 1 }] }), /^NG .*募集#2はもうありません: .*期限が来て/);
    assert.match(await act(seller.auth, { type: 'deliver', order: 99, count: 1 }), /^NG .*その募集はありません/);
  } finally {
    s.server.close();
  }
});

test('休んでいる自動募集への納品は、所持上限ではなく休みだと答える', async () => {
  const { s, buyer, seller, act } = await twoShops();
  try {
    edit(s, (find) => (find(buyer.shopId).item[LEATHER - 1] = 5));
    assert.match(await act(buyer.auth, { type: 'order', item: LEATHER, price: STD, restock_below: 5 }), /^OK/);
    assert.match(await act(seller.auth, { type: 'deliver', order: 1, count: 1 }), /^NG .*今は休んでいます/);
  } finally {
    s.server.close();
  }
});

function oneShop() {
  const world = newWorld(T0, MAX_ITEM);
  const g = new Game(world, DEFAULT_CONFIG, seededRng(1), T0);
  const dt = openShop(g, { name: 'a', shopname: '募集#5の店' });
  dt.money = 3_000_000;
  dt.time = T0 - 40 * 3600;
  g.dt = dt;
  return { world, g, dt };
}

test('締まった記録の文はどれも理由に直せて、資金が足りなかったことはほかの店に言わない', () => {
  const { world, g, dt } = oneShop();
  const req = { itemno: LEATHER, price: STD, count: 1, hours: 1 };
  createOrder(g, dt, req);
  sweepOrders(g, T0 + 3600);
  createOrder(g, dt, req);
  cancelOrdersToPay(g, dt, dt.money + dt.moneystock + 1);
  assert.equal(world.orders!.length, 0);
  const ends = g.newLogs.map((l) => l.msg).filter((m) => ORDER_END_WORDS.some((w) => m.includes(w)));
  assert.equal(ends.length, 2);
  for (const m of ends) {
    assert.ok(orderEndReason(m), m);
    assert.ok(!/決算|倒産|返金/.test(orderEndReason(m)!), m);
  }
  assert.ok(g.newLogs.filter((l) => !ends.includes(l.msg)).every((l) => orderEndReason(l.msg) === null), '募集を出した記録などは締まりではない');
});
