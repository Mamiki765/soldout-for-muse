// 建て直しの決まり (2.20.1): 1期に1回まで・1回きりの贈り物は店主1人に1回・その期に使った枠は続きから。再掲の取引時間は手で出すのと同じ
// This program is free software under the GNU GPL v2 or later. See LICENSE.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_CONFIG as BASE_CONFIG } from '../src/config.js';
import { BASE_ITEMS, itemNoByName, MAX_ITEM } from '../src/data/catalog.js';
import { enterShop, openShop } from '../src/engine/actions.js';
import { FREE_JOB_ITEM } from '../src/engine/campaign.js';
import { Game } from '../src/engine/game.js';
import { addMerchantYen, MERCHANT_CAP_PER_PERIOD, MERCHANT_YEN_PER_POINT, settleMerchant } from '../src/engine/merchant.js';
import { createOrder, deliver, orders, sweepOrders } from '../src/engine/orders.js';
import { seededRng } from '../src/engine/rng.js';
import { newWorld } from '../src/engine/types.js';
import { partyToken, registerShop, startServer } from './helpers.js';

const T0 = 1_800_000_000;
const LEATHER = itemNoByName('獣の革');
const STD = BASE_ITEMS[LEATHER].price;

async function town() {
  let now = T0;
  const s = await startServer({ clock: () => now, ratePerMinute: 10_000, config: { couponTime: 0 } });
  const token = partyToken('rebuild');
  const auth = { authorization: 'Bearer ' + token };
  let n = 0;
  const post = async (path: string, body: unknown, headers = auth) => {
    const r = await fetch(`${s.base}/api/v1${path}?format=json`, { method: 'POST', headers, body: JSON.stringify(body) });
    return { status: r.status, text: await r.text() };
  };
  const register = () => post('/register', { name: `re${++n}`, shopname: `建て直す店${n}`, tavern: false });
  const act = async (body: Record<string, unknown>, headers = auth) => {
    const r = await post('/actions', { actions: [body] }, headers);
    return (JSON.parse(r.text) as { results: { ok: boolean; msg: string[] }[] }).results[0];
  };
  return {
    ...s, register, act,
    close: () => act({ type: 'close', confirm: 'closeshop' }),
    async open() {
      const r = await register();
      assert.equal(r.status, 201, r.text);
      return (JSON.parse(r.text) as { shop_id: number }).shop_id;
    },
    shop: (id: number) => s.app.viewerGame().shopById(id)!,
    nextPeriod() { now = s.app.viewerGame().nextPeriodTime() + 60; },
  };
}

const useFree = { type: 'use', item: FREE_JOB_ITEM, use: BASE_ITEMS[FREE_JOB_ITEM].uses.find((u) => u.params[3] === 'wood')!.no, confirm: true };

test('建て直しは1期に1回まで。2回目は 409 で何も変わらず、次の決算のあとに開ける', async (t) => {
  const s = await town();
  t.after(() => s.server.close());
  await s.open();
  assert.doesNotMatch((await s.close()).msg.join(), /建て直し/, 'はじめての店を閉じても、すぐ開き直せる');
  await s.open();
  assert.match((await s.act({ type: 'close' })).msg.join(), /今期はもう建て直しています/, '閉じる前に知らせる');
  assert.equal((await s.close()).ok, true);
  const shops = s.app.viewerGame().world.shops.length;
  const r = await s.register();
  assert.equal(r.status, 409);
  assert.match(r.text, /次の決算/);
  assert.equal(s.app.viewerGame().world.shops.length, shops);
  s.nextPeriod();
  await s.open();
});

test('転職のお祝いと無料版は店主1人に1回。使わずに閉じた無料版は次の店に届く', async (t) => {
  const s = await town();
  t.after(() => s.server.close());
  await s.open();
  await s.close();
  const id = await s.open();
  assert.equal(s.shop(id).item[FREE_JOB_ITEM - 1], 1, '使わずに閉じたぶん');
  const first = await s.act(useFree);
  assert.match(first.msg.join(), /お祝い/);
  await s.close();
  s.nextPeriod();
  const id2 = await s.open();
  const dt = s.shop(id2);
  assert.equal(dt.item[FREE_JOB_ITEM - 1], 0);
  dt.item[FREE_JOB_ITEM - 1] = 1; // 転職の手段があっても、お祝いはもう付かない
  dt.time = T0 - 48 * 3600;
  const again = await s.act(useFree);
  assert.equal(again.ok, true, again.msg.join());
  assert.doesNotMatch(again.msg.join(), /お祝い/);
});

test('建て直しても、同じ期の納品の枠は戻らない (売り手でも買い手でも)。次の期には戻る', async (t) => {
  const s = await town();
  t.after(() => s.server.close());
  const other = await registerShop(s.base, 'となりの商店', 'tonari');
  const rich = (id: number) => {
    const dt = s.shop(id);
    dt.money = 1_000_000;
    dt.time = T0 - 48 * 3600;
    dt.showcasecount = 4;
    dt.item[LEATHER - 1] = 50;
  };
  const trade = async (buyerId: number, buyer?: Record<string, string>, seller?: Record<string, string>) => {
    const posted = await s.act({ type: 'order', item: LEATHER, price: STD, count: 5, hours: 24 }, buyer as never);
    assert.equal(posted.ok, true, posted.msg.join());
    const o = orders(s.app.viewerGame()).filter((x) => x.shop === buyerId).at(-1)!;
    return s.act({ type: 'deliver', order: o.id, count: 5 }, seller as never);
  };
  const id = await s.open();
  rich(id);
  rich(other.shopId);
  assert.equal((await trade(other.shopId, other.auth)).ok, true);
  assert.equal((await trade(id, undefined, other.auth)).ok, true);
  const filled = s.app.viewerGame().world.orderStats!.filled[id];
  await s.close();
  const id2 = await s.open();
  rich(id2);
  assert.equal(s.app.viewerGame().world.orderStats!.filled[id2], filled, '応じた種類の数も続きから');
  assert.match((await trade(other.shopId, other.auth)).msg.join(), /同じ店へは1期1セット/);
  assert.match((await trade(id2, undefined, other.auth)).msg.join(), /同じ店へは1期1セット/);
  s.nextPeriod();
  rich(id2);
  rich(other.shopId);
  assert.equal((await trade(other.shopId, other.auth)).ok, true);
});

test('建て直しても、商人の1期の上限は1回ぶん。期をまたいで建て直したときは、前の期のぶんを取りこぼさない', async (t) => {
  const s = await town();
  t.after(() => s.server.close());
  const full = (id: number) => addMerchantYen(s.shop(id), MERCHANT_CAP_PER_PERIOD * MERCHANT_YEN_PER_POINT * 2);
  const id = await s.open();
  full(id);
  await s.close();
  const id2 = await s.open();
  full(id2);
  const settled = structuredClone(s.shop(id2));
  settleMerchant(settled, T0);
  assert.equal(settled.merchantpt, MERCHANT_CAP_PER_PERIOD);
  await s.close();
  s.nextPeriod();
  const dt = s.shop(await s.open());
  assert.equal(dt.merchantpt, MERCHANT_CAP_PER_PERIOD, '終わった期のぶんはポイントになる');
  assert.equal(dt.merchantYen ?? 0, 0, '新しい期の上限は使っていない');
});

test('届いたあとの再掲の取引時間は、同じ店が同じ数を手で出すときと同じ (行商人・目利きの真髄)', () => {
  const config = { ...BASE_CONFIG, couponTime: 0 };
  const run = (job: string, eye: number) => {
    const world = newWorld(T0, MAX_ITEM);
    const g = new Game(world, config, seededRng(1), T0);
    const [buyer, seller] = [openShop(g, { name: 'kau', shopname: '買い手の店' }), openShop(g, { name: 'uru', shopname: '売り手の店' })];
    for (const dt of [buyer, seller]) Object.assign(dt, { time: T0 - 40 * 3600, money: 5_000_000, showcasecount: 4 });
    buyer.job = job;
    buyer.item[itemNoByName('目利きの真髄') - 1] = eye;
    seller.item[LEATHER - 1] = 100;
    enterShop(g, buyer, true);
    const o = createOrder(g, buyer, { itemno: LEATHER, price: STD, count: 101, hours: 24, renew: 'forever' });
    const manual = createOrder(g, buyer, { itemno: LEATHER, price: STD, count: 100, hours: 48 });
    enterShop(g, seller, true);
    deliver(g, seller, buyer.id, [{ order: o.id, count: 1 }]);
    sweepOrders(new Game(world, config, seededRng(1), o.expires));
    assert.equal(o.renewed, 1);
    assert.equal(o.time, manual.time);
    return o.time;
  };
  const plain = run('', 0);
  assert.ok(run('peddle', 0) < plain);
  assert.ok(run('', 1) < plain);
  assert.ok(run('peddle', 1) < run('peddle', 0));
});

test('ベッドを持つ店主が建て直したとき、ベッドの開始時刻は開店と一緒に保存される (直後に再起動しても消えない)', async (t) => {
  const s = await town();
  t.after(() => s.server.close());
  const first = await s.open();
  const som = s.store.ownerByShop(first)!.som;
  s.store.putHomeFixed(som, 'bed', 1, 0, '{}');
  assert.equal((await s.close()).ok, true);
  const id = await s.open();
  const shop = s.shop(id);
  assert.equal(shop.housingRanks?.bed, 1, '前の店のベッドを引き継ぐ');
  assert.equal(Number(shop.user._housing_bed_since), shop.foundation, '閉じていた間のぶんは数えない');
  const saved = s.store.loadWorld(shop.foundation).shops.find((x) => x.id === id)!;
  assert.equal(saved.user._housing_bed_since, shop.user._housing_bed_since, '保存した街にも入っている');
});
