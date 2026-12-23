// 2.20.0: 自分の店の期ごとの記録・休んでいる自動募集への納品
// This program is free software under the GNU GPL v2 or later. See LICENSE.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { BASE_ITEMS, itemNoByName } from '../src/data/catalog.js';
import { DEFAULT_CONFIG } from '../src/config.js';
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
    const price = (x: any) => x.shelf.filter((i: any) => i.item === LEATHER).map((i: any) => i.price);
    const sold = (x: any) => x.sold.find((i: any) => i.item === LEATHER)?.count;
    assert.deepEqual(price(now.current), [STD]);
    assert.ok(sold(now.current) >= 7);
    assert.deepEqual(now.periods, []);

    tick(DEFAULT_CONFIG.oneDayTime);
    const d = (await (await get(seller.auth, '/me/history?format=json')).json()) as any;
    assert.equal(d.periods.length, 1);
    assert.deepEqual(price(d.periods[0]), [STD]);
    const n = sold(d.periods[0]);
    assert.ok(n >= 7, '終わった期の数が残る');

    const only = (await (await get(seller.auth, `/me/history?format=json&item=${LEATHER}`)).json()) as any;
    assert.ok([...only.periods[0].shelf, ...only.periods[0].sold].every((x: any) => x.item === LEATHER));
    // 値段と売れた数は別々に書く (その値段で売れた数とは限らないため)
    assert.match(await (await get(seller.auth, '/me/history')).text(), new RegExp(`棚 [^|]*獣の革@${STD}[^|]* \\| 売れた数 [^|]*獣の革 ${n}`));
    const other = await (await get(buyer.auth, '/me/history')).text();
    assert.ok(!other.includes('獣の革'), 'ほかの店の記録は出ない');

    // 同じ店 id を前に使っていた店の記録 (今の店の開店より前) は出さない
    edit(s, (find) => (find(seller.shopId).foundation = d.periods[0].at + 1));
    assert.deepEqual(((await (await get(seller.auth, '/me/history?format=json')).json()) as any).periods, []);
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
