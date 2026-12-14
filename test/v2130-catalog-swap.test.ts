// SOLD OUT for Muse — 2.13.0 家具カタログの並べ替えと、家具カタログ引換券への置き換えの決まりのテスト。
// 引換券は補填専用 (一覧に出ない・維持費0・売り買いに乗らない)、1枚で好きなカタログ1冊、置き換えは冊ごとに1冊まで・1店1回、
// カタログの数は減らずに券に替わるだけ、カタログの買取募集は締めて返金、持っている間は知らせる、家具を作るときは自動で使う。
// This program is free software under the GNU GPL v2 or later. See LICENSE.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import layout from '../src/home/layout.json' with { type: 'json' };
import { DEFAULT_CONFIG } from '../src/config.js';
import { BASE_ITEMS, MAX_ITEM } from '../src/data/catalog.js';
import { enterShop, openShop } from '../src/engine/actions.js';
import { Game } from '../src/engine/game.js';
import { createOrder, orders } from '../src/engine/orders.js';
import { newWorld } from '../src/engine/types.js';
import { useItemAction } from '../src/engine/use.js';
import { digestData, findItem, itemsData } from '../src/api/views.js';
import { CATALOG_SWAP_KEY, swapCatalogs } from '../src/home/catalog-swap.js';
import { CATALOG_ITEMS, CATALOG_TICKET } from '../src/home/furniture.js';
import { sha256, newToken } from '../src/store.js';
import { registerShop, startServer } from './helpers.js';

const T0 = 1_800_000_000;
const books = (dt: { item: number[] }) => CATALOG_ITEMS.reduce((a, no) => a + dt.item[no - 1], 0);

function town() {
  const g = new Game(newWorld(T0, MAX_ITEM), DEFAULT_CONFIG, { next: () => 0.2 }, T0);
  const open = (name: string) => {
    const dt = openShop(g, { name, shopname: name + '商店' });
    dt.time = T0 - 48 * 3600;
    enterShop(g, dt, true);
    dt.job = 'book';
    for (const no of CATALOG_ITEMS) dt.item[no - 1] = 0;
    dt.item[CATALOG_TICKET - 1] = 0;
    return dt;
  };
  return { g, open };
}

test('作れる家具はどれもちょうど1冊のカタログに載り、どのカタログにも家具がある', () => {
  for (const f of layout.furniture) {
    if ('gift' in f && f.gift) continue;
    assert.equal(CATALOG_ITEMS.filter((no) => no === f.catalog).length, 1, f.id);
  }
  for (const no of CATALOG_ITEMS) assert.ok(layout.furniture.some((f) => f.catalog === no), BASE_ITEMS[no].name);
});

test('引換券は補填専用: 維持費0・値段0・市場に入らず、棚・郵便・他店からの売り買いに乗らず、一覧に出ない (詳細は読める)', () => {
  const it = BASE_ITEMS[CATALOG_TICKET];
  assert.equal(it.cost, 0);
  assert.equal(it.price, 0);
  assert.ok(!(it.plus > 0), '市場に入らない');
  const { g } = town();
  for (const f of ['noshowcase', 'nosend', 'nobuy'] as const) assert.ok(g.itemFlag(CATALOG_TICKET, f), f);
  assert.ok(!itemsData(g).some((r) => r.item === CATALOG_TICKET), '一覧に出ない');
  assert.equal(findItem(String(CATALOG_TICKET)), CATALOG_TICKET, '品番の詳細は読める');
});

test('引換券1枚で、どのカタログとも1冊ずつ引き換えられ、時間はかからない', () => {
  const uses = BASE_ITEMS[CATALOG_TICKET].uses;
  assert.deepEqual(uses.map((u) => u.get.map((l) => [l.item_no, l.count])), CATALOG_ITEMS.map((no) => [[no, 1]]));
  for (const u of uses) {
    assert.deepEqual(u.use.map((l) => [l.item_no, l.count]), [[CATALOG_TICKET, 1]], u.name ?? undefined);
    assert.equal(u.time, 0, u.name ?? undefined);
  }
  const { g, open } = town();
  const dt = open('swap');
  dt.item[CATALOG_TICKET - 1] = 2;
  const before = g.stockTime(dt);
  useItemAction(g, dt, CATALOG_TICKET, uses[2].no, { count: 1 });
  assert.equal(dt.item[CATALOG_TICKET - 1], 1);
  assert.equal(dt.item[CATALOG_ITEMS[2] - 1], 1);
  assert.equal(g.stockTime(dt), before, '持ち時間は減らない');
});

test('置き換え: 冊ごとに1冊まで券に替え、2冊目以降は残る。カタログ+券の数は変わらず、予定だけなら何も変えず、1店1回', () => {
  const { g, open } = town();
  const many = open('many');
  many.item[CATALOG_ITEMS[0] - 1] = 2;
  many.item[CATALOG_ITEMS[3] - 1] = 4;
  const one = open('one');
  one.item[CATALOG_ITEMS[1] - 1] = 1;
  const none = open('none');
  const total = (dt: typeof many) => books(dt) + dt.item[CATALOG_TICKET - 1];
  const before = [total(many), total(one), total(none)];

  const plan = swapCatalogs(g, true);
  assert.deepEqual(plan.shops.map((r) => [r.shop, r.tickets]), [[many.id, 2], [one.id, 1]]);
  assert.equal(many.item[CATALOG_TICKET - 1], 0, '予定だけでは替えない');
  assert.ok(!many.user[CATALOG_SWAP_KEY]);

  const done = swapCatalogs(g);
  assert.deepEqual(done.shops.map((r) => [r.shop, r.tickets]), [[many.id, 2], [one.id, 1]]);
  assert.equal(many.item[CATALOG_TICKET - 1], 2);
  assert.equal(many.item[CATALOG_ITEMS[0] - 1], 1, '2冊目は残る');
  assert.equal(many.item[CATALOG_ITEMS[3] - 1], 3, '2冊目以降は残る');
  assert.equal(one.item[CATALOG_ITEMS[1] - 1], 0);
  assert.equal(one.item[CATALOG_TICKET - 1], 1);
  assert.equal(none.item[CATALOG_TICKET - 1], 0, '持っていない店には何も起きない');
  assert.deepEqual([total(many), total(one), total(none)], before, 'カタログ+券の数は変わらない');
  assert.ok(g.newLogs.some((l) => l.from === one.id && String(l.msg).includes(BASE_ITEMS[CATALOG_TICKET].name)), '店の記録で知らせる');

  assert.deepEqual(swapCatalogs(g).shops, [], '二度目は無い (残った2冊目も替えない)');
  assert.equal(many.item[CATALOG_TICKET - 1], 2);
});

test('置き換え: カタログの買取募集は締めて預かり金を返す (ほかの品の募集はそのまま)', () => {
  const { g, open } = town();
  const buyer = open('buyer');
  buyer.money = 1_000_000;
  buyer.showcasecount = 4;
  createOrder(g, buyer, { itemno: CATALOG_ITEMS[0], price: g.items[CATALOG_ITEMS[0]].price, count: 1, hours: 48 });
  createOrder(g, buyer, { itemno: 99, price: g.items[99].price, count: 5, hours: 48 });
  const money = buyer.money;
  const escrow = orders(g).find((o) => o.item === CATALOG_ITEMS[0])!.escrow;
  const plan = swapCatalogs(g, true);
  assert.equal(plan.orders.length, 1);
  assert.equal(orders(g).length, 2, '予定だけなら締めない');
  swapCatalogs(g);
  assert.deepEqual(orders(g).map((o) => o.item), [99]);
  assert.equal(buyer.money, money + escrow, '預かり金が戻る');
});

test('置き換え: 棚に並べている冊は、最後の1冊を替えない (棚を売り切れにしない)。2冊以上なら1冊だけ替えて棚に残る', () => {
  const { g, open } = town();
  const last = open('last');
  last.showcasecount = 2;
  last.showcase[0] = CATALOG_ITEMS[1];
  last.item[CATALOG_ITEMS[1] - 1] = 1;
  last.item[CATALOG_ITEMS[2] - 1] = 1;
  const spare = open('spare');
  spare.showcasecount = 1;
  spare.showcase[0] = CATALOG_ITEMS[0];
  spare.item[CATALOG_ITEMS[0] - 1] = 2;
  const soldOut = (dt: typeof last) => digestData(g, dt, { newMine: 0, newTown: 0, newChat: 0, newBbs: 0 }).warnings.some((w) => /売切/.test(w));
  assert.equal(soldOut(last) || soldOut(spare), false);
  const r = swapCatalogs(g);
  assert.deepEqual(r.shops.find((x) => x.shop === last.id)?.on_shelf, [CATALOG_ITEMS[1]]);
  assert.equal(last.item[CATALOG_ITEMS[1] - 1], 1, '棚の最後の1冊は残る');
  assert.equal(last.item[CATALOG_ITEMS[2] - 1], 0, '棚に無い冊は替える');
  assert.equal(last.item[CATALOG_TICKET - 1], 1);
  assert.equal(spare.item[CATALOG_ITEMS[0] - 1], 1, '2冊あれば1冊替えて棚に1冊残る');
  assert.equal(spare.item[CATALOG_TICKET - 1], 1);
  assert.equal(soldOut(last) || soldOut(spare), false, '置き換えで棚が売り切れにならない');
  const shelfOnly = open('shelfonly');
  shelfOnly.showcasecount = 1;
  shelfOnly.showcase[0] = CATALOG_ITEMS[4];
  shelfOnly.item[CATALOG_ITEMS[4] - 1] = 1;
  const r2 = swapCatalogs(g);
  assert.deepEqual(r2.shops.map((x) => [x.shop, x.tickets]), [[shelfOnly.id, 0]], '棚の1冊だけの店は券0枚で印だけ');
  assert.equal(shelfOnly.item[CATALOG_ITEMS[4] - 1], 1);
  assert.deepEqual(swapCatalogs(g).shops, []);
});

test('置き換えの予定 (dry_run) は、締める買取募集で届く冊も数え、実際に流したときと同じ相手・枚数になる', () => {
  const { g, open } = town();
  const buyer = open('pending');
  buyer.money = 1_000_000;
  buyer.showcasecount = 4;
  createOrder(g, buyer, { itemno: CATALOG_ITEMS[2], price: g.items[CATALOG_ITEMS[2]].price, count: 2, hours: 48 });
  const o = orders(g).find((x) => x.shop === buyer.id)!;
  o.left = 1; // 1冊届いて預かり中 (倉庫にはまだ無い)
  assert.equal(buyer.item[CATALOG_ITEMS[2] - 1], 0);
  const plan = swapCatalogs(g, true);
  const done = swapCatalogs(g);
  assert.deepEqual(plan.shops.map((r) => [r.shop, r.tickets]), [[buyer.id, 1]]);
  assert.deepEqual(done.shops.map((r) => [r.shop, r.tickets]), plan.shops.map((r) => [r.shop, r.tickets]));
  assert.equal(buyer.item[CATALOG_TICKET - 1], 1);
});

test('引換券を持っている間は digest の注意に出る (持っていなければ出ない)', () => {
  const { g, open } = town();
  const dt = open('note');
  const has = () => digestData(g, dt, { newMine: 0, newTown: 0, newChat: 0, newBbs: 0 }).warnings.some((w) => w.includes(BASE_ITEMS[CATALOG_TICKET].name));
  assert.equal(has(), false);
  dt.item[CATALOG_TICKET - 1] = 1;
  assert.equal(has(), true);
});

test('家具を作るとき、カタログが無く引換券があればその冊に替えて作れる。カタログがあれば券は使わない。管理の入口は dry_run で予定だけ', async () => {
  const clock = { now: T0 };
  const assetsDir = mkdtempSync(join(tmpdir(), 'soldout-swap-'));
  const admin = newToken('sa_');
  const s = await startServer({ assetsDir, clock: () => clock.now, ratePerMinute: 10_000, prepare: (st) => st.setSetting('admin_token_hash', sha256(admin)) });
  try {
    const a = await registerShop(s.base, '券の店', 'ticketA');
    const call = async (method: string, path: string, body?: unknown, auth: Record<string, string> = a.auth) => {
      const r = await fetch(s.base + path, { method, headers: { ...auth, accept: 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
      return { status: r.status, json: (await r.json()) as any };
    };
    const dt = s.app.world.shops.find((x) => x.id === a.shopId)!;
    for (const no of CATALOG_ITEMS) dt.item[no - 1] = 0;
    const home = (await call('GET', '/api/v1/home')).json;
    assert.equal(home.catalog_tickets, null, '持っていなければ null');
    const [first, second] = home.decor.catalog.filter((f: { catalog_item: number | null }) => f.catalog_item === CATALOG_ITEMS[2]);
    for (const f of [first, second]) for (const { item, count } of f.materials) dt.item[item - 1] += count;
    // 管理の入口: カタログを持っていない店は相手にならない
    const adm = { authorization: 'Bearer ' + admin };
    assert.deepEqual((await call('POST', '/api/v1/admin/catalog-swap', { dry_run: true }, adm)).json.shops, []);
    dt.item[CATALOG_ITEMS[2] - 1] = 1;
    const dry = (await call('POST', '/api/v1/admin/catalog-swap', { dry_run: true }, adm)).json;
    assert.deepEqual(dry.shops.map((r: { shop: number }) => r.shop), [a.shopId]);
    assert.equal(dt.item[CATALOG_TICKET - 1], 0, '予定だけ');
    assert.equal((await call('POST', '/api/v1/admin/catalog-swap', {}, adm)).json.tickets, 1);
    assert.equal(dt.item[CATALOG_TICKET - 1], 1);
    assert.equal(dt.item[CATALOG_ITEMS[2] - 1], 0);

    const withTicket = (await call('GET', '/api/v1/home')).json;
    assert.equal(withTicket.catalog_tickets.count, 1);
    const made = await call('POST', '/api/v1/home', { action: 'craft', id: first.id, if_rev: withTicket.rev });
    assert.equal(made.status, 200, '券をカタログに替えて作れる');
    assert.equal(dt.item[CATALOG_TICKET - 1], 0, '券を1枚使った');
    assert.equal(books(dt) <= 1, true, 'カタログ1冊になった (すり切れていれば0)');
    clock.now += first.seconds;
    dt.item[CATALOG_ITEMS[2] - 1] = 1;
    dt.item[CATALOG_TICKET - 1] = 1;
    const again = await call('POST', '/api/v1/home', { action: 'craft', id: second.id, if_rev: made.json.room.rev });
    assert.equal(again.status, 200);
    assert.equal(dt.item[CATALOG_TICKET - 1], 1, 'カタログがあれば券は使わない');
  } finally {
    s.server.close();
    rmSync(assetsDir, { recursive: true, force: true });
  }
});
