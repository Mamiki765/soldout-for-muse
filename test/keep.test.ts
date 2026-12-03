// SOLD OUT for Muse — 大事なもの印の決まり。
// This program is free software under the GNU GPL v2 or later. See LICENSE.

import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import type { digestData, meData } from '../src/api/views.js';
import { DEFAULT_CONFIG } from '../src/config.js';
import { BASE_ITEMS, MAX_ITEM, itemNoByName } from '../src/data/catalog.js';
import { openShop } from '../src/engine/actions.js';
import { Game } from '../src/engine/game.js';
import { seededRng } from '../src/engine/rng.js';
import { newWorld } from '../src/engine/types.js';
import { wishedFor } from '../src/engine/wish.js';
import { startServer } from './helpers.js';

const NOW = 1_800_000_000;
const HERB = itemNoByName('薬草');
const LEATHER = itemNoByName('獣の革');
const INSIGHT = itemNoByName('目利きの真髄');
const MINT = itemNoByName('タイムシガレット（ハッカ味）');
const sellerAuth = { authorization: 'Bearer mct_keep_seller' };
const buyerAuth = { authorization: 'Bearer mct_keep_buyer' };

async function setup(t: TestContext) {
  const world = newWorld(NOW, MAX_ITEM);
  const g = new Game(world, DEFAULT_CONFIG, seededRng(1), NOW);
  const seller = openShop(g, { name: 'seller', shopname: '試験商店' });
  const buyer = openShop(g, { name: 'buyer', shopname: '試験買店' });
  seller.showcasecount = buyer.showcasecount = 2;
  seller.item[HERB - 1] = 1;
  seller.item[LEATHER - 1] = 1;
  seller.item[MINT - 1] = 1;
  const { base, server, store } = await startServer({
    clock: () => NOW,
    prepare: (s) => {
      s.saveWorld(world, [], NOW, DEFAULT_CONFIG.logExpireTime);
      s.linkPartyOwner('o-keep_seller', seller.id, NOW);
      s.linkPartyOwner('o-keep_buyer', buyer.id, NOW);
    },
  });
  t.after(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    store.close();
  });

  const act = async (action: Record<string, unknown>, auth = sellerAuth) => {
    const r = await fetch(base + '/api/v1/actions?format=json', { method: 'POST', headers: auth, body: JSON.stringify(action) });
    assert.equal(r.status, 200);
    const { results } = await r.json() as { results: { ok: boolean; msg: string[]; confirm_with?: Record<string, unknown> }[] };
    return results[0];
  };
  const read = (path: string) => fetch(base + '/api/v1/' + path, { headers: sellerAuth });
  const storedShop = () => store.loadWorld(NOW).shops.find((s) => s.id === seller.id)!;
  return { act, read, storedShop, base, store, buyer };
}

test('大事なもの印は確認してからすべての該当棚を空にし、古い保存データでも倉庫と digest に表示される', async (t) => {
  const { act, read, storedShop, base } = await setup(t);
  assert.equal(storedShop().keep, undefined);
  assert.match((await act({ type: 'keep' })).msg.join(' '), /大事なものはありません/);
  assert.doesNotMatch(await (await read('digest')).text(), /大事なもの/);
  for (const slot of [1, 2]) {
    assert.equal((await act({ type: 'shelf', slot, item: HERB })).ok, true);
  }

  const before = storedShop();
  const action = { type: 'keep', item: '薬草' };
  const pending = await act(action);
  assert.equal(pending.ok, false);
  assert.match(pending.msg.join(' '), /^確認: 薬草が棚1・2に並んでいます。棚から下ろして★を付けますか？/);
  assert.deepEqual(storedShop(), before, '確認を返した時点では印も棚も変わらない');
  assert.deepEqual(pending.confirm_with, { ...action, confirm: true });

  const marked = await act(pending.confirm_with!);
  assert.equal(marked.ok, true);
  assert.match(marked.msg.join(' '), /棚1・2から薬草を下ろしました/);
  assert.equal((await act({ type: 'keep', item: INSIGHT })).ok, true, '未所持の品にも付けられる');
  assert.equal((await act({ type: 'keep', item: HERB })).ok, true, '同じ品をもう一度付けられる');
  const after = storedShop();
  assert.deepEqual(after.keep, [HERB, INSIGHT]);
  assert.deepEqual(after.showcase.slice(0, after.showcasecount), [0, 0]);
  assert.deepEqual(after.price.slice(0, after.showcasecount), [0, 0]);
  assert.deepEqual(after.item, before.item);
  assert.equal(after.money, before.money);
  assert.equal(after.moneystock, before.moneystock);
  assert.equal(after.time, before.time);
  assert.deepEqual(after.user, before.user);

  const me = await (await read('me?format=json')).json() as ReturnType<typeof meData>;
  const herb = me.stock.find((s) => s.item === HERB);
  assert.equal(herb?.name, '薬草');
  assert.equal(herb?.keep, true);
  assert.equal(me.stock.find((s) => s.item === LEATHER)?.keep, undefined);
  assert.match(await (await read('me')).text(), /★薬草/);
  const digest = await (await read('digest?format=json')).json() as ReturnType<typeof digestData>;
  assert.deepEqual(digest.keep.map((x) => x.item), [HERB, INSIGHT]);
  assert.match(await (await read('digest')).text(), /^大事なもの ★薬草 \/ ★目利きの真髄$/m);
  const link = await fetch(base + '/api/v1/view-link?format=json', { method: 'POST', headers: sellerAuth });
  assert.equal(link.status, 200);
  const { url } = await link.json() as { url: string };
  assert.match(await (await fetch(url.replace('https://so.example', base))).text(), /★薬草/);

  for (const type of ['shelf', 'showcase', 'trash']) {
    const result = await act({ type, slot: 1, item: HERB, count: 'all' });
    assert.equal(result.ok, false);
    assert.ok(result.msg.join(' ').includes(JSON.stringify({ type: 'unkeep', item: HERB })));
  }
  assert.equal((await act({ type: 'shelf', slot: 1, item: 0 })).ok, true, '空にする行動は使える');
  const copied = await act({ type: 'unkeep', item: '★薬草' });
  assert.equal(copied.ok, true, '倉庫の表示から★ごと写した名前でも品を指せる');
  assert.equal((await act({ type: 'keep', item: HERB })).ok, true);
  const unmarked = await act({ type: 'unkeep', item: HERB });
  assert.equal(unmarked.ok, true);
  const removed = storedShop();
  assert.deepEqual(removed.keep, [INSIGHT]);
  assert.equal(removed.time, before.time);
  assert.equal(removed.money, before.money);
  assert.equal(removed.moneystock, before.moneystock);
  assert.deepEqual(removed.item, before.item);
  assert.equal(removed.showcase[0], 0, '自動で棚には戻らない');
  assert.equal((await act({ type: 'shelf', slot: 1, item: HERB })).ok, true);
  assert.equal((await act({ type: 'trash', item: HERB, count: 'all' })).ok, true);
});

test('大事なものは納品と納品の案内から外れ、印を外すと納品できる', async (t) => {
  const { act, read, storedShop, store, buyer } = await setup(t);
  assert.equal((await act({ type: 'keep', item: HERB }, buyerAuth)).ok, true);
  for (const item of [HERB, LEATHER]) {
    assert.equal((await act({ type: 'order', item, price: BASE_ITEMS[item].price, count: 1 }, buyerAuth)).ok, true);
  }
  assert.equal((await act({ type: 'wish', item: HERB }, buyerAuth)).ok, true);
  const orders = store.loadWorld(NOW).orders!;
  const herbOrder = orders.find((o) => o.item === HERB)!;
  const leatherOrder = orders.find((o) => o.item === LEATHER)!;
  const getWanted = async () => (await (await read('digest?format=json')).json() as ReturnType<typeof digestData>).wanted.map((o) => o.item);
  const getWished = () => {
    const g = new Game(store.loadWorld(NOW), DEFAULT_CONFIG, seededRng(1), NOW);
    return wishedFor(g, g.shopById(storedShop().id)!, [HERB, LEATHER]).map((o) => o.item);
  };
  assert.deepEqual(await getWanted(), [HERB, LEATHER]);
  assert.deepEqual(getWished(), [HERB, LEATHER]);
  assert.equal((await act({ type: 'keep', item: HERB })).ok, true);
  assert.deepEqual(await getWanted(), [LEATHER]);
  assert.deepEqual(getWished(), [LEATHER]);

  const before = storedShop();
  const delivery = { type: 'deliver', to: buyer.id, items: [{ order: leatherOrder.id, count: 1 }, { order: herbOrder.id, count: 1 }] };
  const refused = await act(delivery);
  assert.equal(refused.ok, false);
  assert.ok(refused.msg.join(' ').includes(JSON.stringify({ type: 'unkeep', item: HERB })));
  assert.deepEqual(storedShop().item, before.item, 'まとめて納品するときは途中まで渡さない');
  assert.equal(storedShop().moneystock, before.moneystock);
  assert.equal(storedShop().time, before.time);
  assert.deepEqual(store.loadWorld(NOW).orders, orders);

  assert.equal((await act({ type: 'unkeep', item: HERB })).ok, true);
  assert.equal((await act(delivery)).ok, true);
  assert.equal(storedShop().item[HERB - 1], 0);
  const received = store.loadWorld(NOW).shops.find((s) => s.id === buyer.id)!;
  assert.equal(received.item[HERB - 1], 1);
  assert.deepEqual(received.keep, [HERB], '受け取った品にも印が付く');
});

test('大事なもの印を付けた品も自分で使え、使い切っても印が残る', async (t) => {
  const { act, storedShop } = await setup(t);
  assert.equal((await act({ type: 'keep', item: MINT })).ok, true);
  const result = await act({ type: 'use', item: MINT });
  assert.equal(result.ok, true, result.msg.join(' '));
  assert.equal(storedShop().item[MINT - 1], 0);
  assert.deepEqual(storedShop().keep, [MINT]);
});
