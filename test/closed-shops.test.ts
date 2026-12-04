// 倒産・閉店した店を消さずに残す・次の店へ引き継ぐ・決算で募集を取り下げて払う・写しから戻す (2.0.2) の決まり
// This program is free software under the GNU GPL v2 or later. See LICENSE.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DEFAULT_CONFIG as BASE_CONFIG } from '../src/config.js';
import { BASE_ITEMS, CATALOG, itemNoByName, MAX_ITEM } from '../src/data/catalog.js';
import { openShop } from '../src/engine/actions.js';
import { Game, returnOrders, TAX_FREE_MONEYSTOCK } from '../src/engine/game.js';
import { MERCHANT_YEN_PER_POINT } from '../src/engine/merchant.js';
import { createOrder, orders } from '../src/engine/orders.js';
import { settleShop } from '../src/engine/period.js';
import { seededRng } from '../src/engine/rng.js';
import { newWorld } from '../src/engine/types.js';
import { peekData, periodEstimate } from '../src/engine/watch.js';
import { digestData, digestText } from '../src/api/views.js';
import { readShopFromArchive, readShopFromBackup, reviveShop } from '../src/revive.js';
import { SNAPSHOT_KEEP, Store } from '../src/store.js';
import { TownService } from '../src/town/town.js';
import { partyToken, startServer } from './helpers.js';

const DEFAULT_CONFIG = { ...BASE_CONFIG, couponTime: 0 };
const T0 = 1_800_000_000;
const LEATHER = itemNoByName('獣の革');
const STD = BASE_ITEMS[LEATHER].price;
const BOOK = itemNoByName('木工細工入門');

// ---------------------------------------------------------------------------
// 決算で足りないとき、自分の募集を緊急で取り下げて預かり金から払う

function orderTown() {
  const world = newWorld(T0, MAX_ITEM);
  const g = new Game(world, DEFAULT_CONFIG, seededRng(1), T0);
  const buyer = openShop(g, { name: 'ruri', shopname: '瑠璃のしおり堂' });
  buyer.time = T0 - 48 * 3600;
  buyer.money = 1_000_000;
  const o = createOrder(g, buyer, { itemno: LEATHER, price: STD, count: 100, hours: 24 });
  buyer.money = 0;
  buyer.moneystock = 0;
  return { world, g, buyer, o };
}

test('決算で資金と入金庫が足りなくても、募集の預かり金で足りるなら募集を取り下げて払い、倒産しない', () => {
  const { g, buyer, o } = orderTown();
  buyer.costtoday = Math.trunc(o.escrow / 2);
  // 前もって: 払える額に預かり金が入り、digest で取り下げになると知らせる
  const est = periodEstimate(g, buyer);
  assert.equal(est.order_escrow, o.escrow);
  assert.equal(est.short, 0);
  assert.match(digestText(digestData(g, buyer, { newMine: 0, newTown: 0, newChat: 0, newBbs: 0 })), /募集を自動で取り下げ/);
  const alerts = peekData(g, buyer).alerts;
  assert.ok(alerts.some((a) => a.type === 'order_cancel_risk'), 'peek でも知らせる (節約の既定で届く)');
  assert.ok(!alerts.some((a) => a.type === 'bankrupt_risk'), '倒産の恐れとは分ける');

  const at = g.nextPeriodTime();
  settleShop(g, buyer, at, 1);
  assert.equal(buyer.status, 1, '倒産しない');
  assert.ok(buyer.money >= 0 && buyer.moneystock >= 0, 'お金は負にならない');
  assert.equal(orders(g).filter((x) => x.shop === buyer.id).length, 0, '募集は取り下げた');
  assert.ok(g.newLogs.some((l) => l.to === 0 && l.from === buyer.id && /緊急で取り下げ/.test(l.msg)), '取り下げを店の出来事に残す');
  assert.equal(g.closedShops.length, 0);
});

test('資金と入金庫で足りるときは、決算で募集を取り下げない', () => {
  const { g, buyer, o } = orderTown();
  buyer.money = o.escrow;
  buyer.costtoday = Math.trunc(o.escrow / 2);
  settleShop(g, buyer, g.nextPeriodTime(), 1);
  assert.equal(orders(g).filter((x) => x.shop === buyer.id).length, 1);
});

test('預かり金を足しても払えなければ倒産し、閉じる直前の店を写して残す', () => {
  const { g, buyer, o } = orderTown();
  buyer.costtoday = o.escrow * 10;
  assert.ok(periodEstimate(g, buyer).short > 0);
  settleShop(g, buyer, g.nextPeriodTime(), 1);
  assert.equal(buyer.status, 0);
  assert.equal(g.closedShops.length, 1);
  assert.equal(g.closedShops[0].id, buyer.id);
  assert.equal(g.closedShops[0].closed?.reason, '資金不足倒産');
});

// ---------------------------------------------------------------------------
// 消さずに残す・次の店へ引き継ぐ・写しから戻す (サーバーを通して)

let nameNo = 0;
async function fileTown() {
  const dir = mkdtempSync(join(tmpdir(), 'soldout-closed-'));
  let now = T0;
  const store = new Store(join(dir, 'town.sqlite'));
  const s = await startServer({ store, clock: () => now });
  const register = async (token: string, shopname: string) => {
    const r = await fetch(s.base + '/api/v1/register?format=json', { method: 'POST', headers: { authorization: 'Bearer ' + token }, body: JSON.stringify({ name: 'u' + ++nameNo, shopname }) });
    assert.equal(r.status, 201, await r.clone().text());
    return ((await r.json()) as { shop_id: number }).shop_id;
  };
  return {
    ...s,
    dir,
    register,
    get now() { return now; },
    set now(t: number) { now = t; },
    done() { s.server.close(); store.close(); rmSync(dir, { recursive: true, force: true }); },
  };
}

/** 店に妖精・職レベル・熟練・在庫を持たせ、次の決算で払えない維持費を積む */
function loadUp(g: Game, id: number) {
  const dt = g.shopById(id)!;
  dt.merchantpt = 5000;
  dt.merchantYen = 3 * MERCHANT_YEN_PER_POINT;
  dt.joblvpt = { [BOOK]: 400_000 };
  dt.exp = { [BOOK]: 500 };
  dt.item[LEATHER - 1] = 10;
  return dt;
}

test('倒産した店は closed_shops に残り、同じ店主が建て直すと妖精さんと職のレベルだけ引き継ぐ', async (t) => {
  const town = await fileTown();
  t.after(() => town.done());
  const token = partyToken('akira');
  const id1 = await town.register(token, '倒れる商店');
  const g = town.app.viewerGame();
  const dt = loadUp(g, id1);
  dt.money = 0;
  dt.moneystock = 0;
  dt.costtoday = 10_000_000;
  const som = town.store.ownerByShop(id1)!.som;
  town.now = g.nextPeriodTime();
  assert.equal(town.app.viewerGame().shopById(id1), undefined, '倒産した');

  const kept = town.store.closedShop(id1);
  assert.ok(kept, '消さずに残す');
  assert.equal(kept.som, som);
  assert.equal(kept.shop.closed?.reason, '資金不足倒産');
  assert.equal(kept.shop.merchantpt, 5000);
  assert.deepEqual(kept.shop.joblvpt, { [BOOK]: 400_000 });

  // 比べる相手: 引き継ぎのない、ふつうの新しい店
  const fresh = town.app.viewerGame().shopById(await town.register(partyToken('hoka'), 'ふつうの新店'))!;
  const id2 = await town.register(token, '建て直した商店');
  assert.notEqual(id2, id1);
  const dt2 = town.app.viewerGame().shopById(id2)!;
  assert.equal(town.store.ownerByShop(id2)?.som, som, '同じ店主');
  assert.equal(dt2.merchantpt, 5000 + 3, '妖精さんのポイント (最後の期の分も)');
  assert.deepEqual(dt2.joblvpt, { [BOOK]: 400_000 }, '職レベルのポイント');
  assert.equal(dt2.carriedFrom?.shop, id1);
  assert.deepEqual(dt2.exp, fresh.exp, '熟練は引き継がない');
  assert.equal(dt2.money, fresh.money, 'お金は引き継がない');
  assert.deepEqual(dt2.item, fresh.item, '在庫は引き継がない');
  assert.equal(dt2.job, fresh.job, '職業は引き継がない');
  assert.equal(fresh.merchantpt, 0);
  const logs = town.store.readLogs(id2, { limit: 20, scope: 'me' });
  assert.ok(logs.some((l) => /引き継ぎました/.test(l.msg)));

  // 引き継いだ店は街の保存に入っている (読み直しても同じ)
  const reloaded = town.store.loadWorld(town.now).shops.find((s) => s.id === id2)!;
  assert.equal(reloaded.merchantpt, dt2.merchantpt);
});

test('店じまいした店も残り、次の店に引き継ぐ。初めて開く店は何も引き継がない', async (t) => {
  const town = await fileTown();
  t.after(() => town.done());
  const token = partyToken('kana');
  const id1 = await town.register(token, 'たたむ商店');
  assert.equal(town.app.viewerGame().shopById(id1)!.carriedFrom, undefined);
  loadUp(town.app.viewerGame(), id1);
  const r = await fetch(town.base + '/api/v1/actions?format=json', { method: 'POST', headers: { authorization: 'Bearer ' + token }, body: JSON.stringify({ type: 'close', confirm: 'closeshop' }) });
  assert.equal(r.status, 200);
  assert.equal(town.store.closedShop(id1)?.shop.closed?.reason, '自主閉店');
  const id2 = await town.register(token, '開き直す商店');
  assert.ok(town.app.viewerGame().shopById(id2)!.merchantpt! >= 5000);
});

test('倒産した店を、バックアップの写しから戻す。抜けた決算の分だけ払い、店主・Party のトークンにつながり直す', async (t) => {
  const town = await fileTown();
  t.after(() => town.done());
  const token = partyToken('nazo');
  const id = await town.register(token, '謎めいた商店');
  let g = town.app.viewerGame();
  const dt = loadUp(g, id);
  dt.money = 50_000;
  // 入金庫は非課税の枠を超える額にして、決算ごとに入金庫の税がかかるようにする
  dt.moneystock = TAX_FREE_MONEYSTOCK * 3;
  dt.costtoday = 1000;
  // 時間を進めて保存させ、募集を1件出してから、その DB をバックアップに写す
  town.now += 3600;
  g = town.app.viewerGame();
  const o = await fetch(town.base + '/api/v1/actions?format=json', { method: 'POST', headers: { authorization: 'Bearer ' + token }, body: JSON.stringify({ type: 'order', item: LEATHER, price: STD, count: 10, hours: 48 }) });
  assert.equal(((await o.json()) as { results: { ok: boolean }[] }).results[0].ok, true);
  g = town.app.viewerGame();
  const escrow = (g.world.orders ?? []).filter((x) => x.shop === id).reduce((a, x) => a + x.escrow, 0);
  assert.ok(escrow > 0);
  const backup = join(town.dir, 'backup.sqlite');
  town.store.db.exec(`VACUUM INTO '${backup}'`);
  const before = g.shopById(id)!;
  const beforeMoney = before.money + before.moneystock;
  const som = town.store.ownerByShop(id)!.som;

  // 倒産させる
  before.costtoday = 10_000_000;
  town.now = g.nextPeriodTime() + 3600;
  assert.equal(town.app.viewerGame().shopById(id), undefined);
  assert.equal(town.store.ownerBySom(som)?.shop_id, null);
  town.server.close();
  const taxesAtFall = town.store.ownerTaxTotals(som)!;
  assert.ok(taxesAtFall.deposit > 0n, '倒れた決算でも入金庫の税は店主の累計に入っている');

  const snap = readShopFromBackup(backup, id);
  assert.equal(snap.som, som);
  const svc = new TownService(town.store, DEFAULT_CONFIG.oneDayTime);
  const dry = reviveShop(town.store, svc, DEFAULT_CONFIG, snap, town.now, { dry: true });
  assert.equal(town.store.loadWorld(town.now).shops.some((s) => s.id === id), false, '見込みだけでは戻さない');
  // 改装中の写しは戻さない
  assert.throws(() => reviveShop(town.store, svc, DEFAULT_CONFIG, { ...snap, shop: { ...snap.shop, rest: { since: snap.at, until: snap.at + 86400 } as never } }, town.now, { dry: true }), /改装中/);
  const r = reviveShop(town.store, svc, DEFAULT_CONFIG, snap, town.now);
  assert.equal(r.periods, 1, '抜けた決算は1回');
  assert.deepEqual({ ...r, lines: [] }, { ...dry, lines: [] }, '見込みと同じ');
  assert.ok(r.paid > 0, '抜けた決算の支払いを差し引く');
  assert.ok(r.money >= 0 && r.moneystock >= 0);
  assert.equal(r.money + r.moneystock, beforeMoney + escrow - r.paid, 'お金は写し (募集の預かり金も戻す) から支払い分だけ減る');
  assert.deepEqual(town.store.ownerTaxTotals(som), taxesAtFall, '倒れた決算のやり直しの税は、店主の累計に二度足さない');

  // 新しく起動したサーバーで、同じ Party のトークンのまま遊べる
  const again = await startServer({ store: town.store, clock: () => town.now });
  t.after(() => again.server.close());
  const back = again.app.viewerGame().shopById(id)!;
  assert.ok(back, '営業中に戻った');
  assert.equal(town.store.ownerBySom(som)?.shop_id, id);
  assert.ok(back.merchantpt! >= 5000, '妖精さんも戻る');
  assert.deepEqual(back.exp, { [BOOK]: back.exp[BOOK] }, '熟練も戻る (決算の自然減りは受ける)');
  assert.equal(back.item[LEATHER - 1], 10, '在庫も戻る');
  const me = await fetch(again.base + '/api/v1/me?format=json', { headers: { authorization: 'Bearer ' + token } });
  assert.equal(me.status, 200);
  assert.ok(town.store.readLogs(id, { limit: 20, scope: 'me' }).some((l) => /救済/.test(l.msg)));

  // 店主がもう店を開いていれば、店ごとは戻せない
  assert.throws(() => reviveShop(town.store, svc, DEFAULT_CONFIG, snap, town.now, { dry: true }), /もう店id/);
});

test('2.0.2 以後に倒れた店は closed_shops の写しから戻せる。倒れた決算の維持費は二度払わない', async (t) => {
  const town = await fileTown();
  t.after(() => town.done());
  const token = partyToken('mio');
  const id = await town.register(token, '戻る商店');
  const g = town.app.viewerGame();
  const dt = loadUp(g, id);
  dt.money = 0;
  dt.moneystock = 0;
  dt.costtoday = 10_000_000;
  // しばらくアクセスが無く、決算を2回またいでから時間を進めた
  const fell = g.nextPeriodTime();
  town.now = fell + DEFAULT_CONFIG.oneDayTime + 60;
  town.app.viewerGame();
  town.server.close();
  const snap = readShopFromArchive(town.store, id);
  assert.ok(snap.shop.money < 0, '写しは払えなかったあと');
  assert.equal(snap.at, fell, '写しの時刻は倒れた決算の時刻 (あとの決算は戻すときに行う)');
  const r = reviveShop(town.store, new TownService(town.store, DEFAULT_CONFIG.oneDayTime), DEFAULT_CONFIG, { ...snap, shop: { ...snap.shop, money: snap.shop.money + 11_000_000 } }, town.now);
  assert.equal(r.periods, 1, '倒れたあとの決算は行う');
  assert.equal(snap.shop.merchantYen, 3 * MERCHANT_YEN_PER_POINT, '写しには倒れた期の妖精さんの円が残っている');
  const back = town.store.loadWorld(town.now).shops.find((s) => s.id === id)!;
  assert.equal(back.merchantpt, 5000 + 3, '倒れた期の妖精さんの分も締めて足す');
  assert.ok(r.paid < 10_000_000, '倒れた決算で引いた維持費を、もう一度は払わない');
});

test('店じまいで出したままの募集は写しに戻し、戻した店に募集は残らない (二重に戻さない)', async (t) => {
  const town = await fileTown();
  t.after(() => town.done());
  const token = partyToken('sora');
  const auth = { authorization: 'Bearer ' + token };
  const id = await town.register(token, 'たたむ前に募る店');
  const act = async (body: Record<string, unknown>) =>
    ((await (await fetch(town.base + '/api/v1/actions?format=json', { method: 'POST', headers: auth, body: JSON.stringify(body) })).json()) as { results: { ok: boolean }[] }).results[0].ok;
  assert.equal(await act({ type: 'order', item: LEATHER, price: STD, count: 10, hours: 48 }), true);
  const g = town.app.viewerGame();
  const left = g.shopById(id)!;
  const total = left.money + left.moneystock + (g.world.orders ?? []).filter((o) => o.shop === id).reduce((a, o) => a + o.escrow, 0);
  assert.equal(await act({ type: 'close', confirm: 'closeshop' }), true);
  town.server.close();
  const snap = readShopFromArchive(town.store, id);
  assert.equal(snap.shop.money + snap.shop.moneystock, total, '写しには預かり金も戻っている');
  reviveShop(town.store, new TownService(town.store, DEFAULT_CONFIG.oneDayTime), DEFAULT_CONFIG, snap, town.now);
  const w = town.store.loadWorld(town.now);
  assert.equal((w.orders ?? []).filter((o) => o.shop === id).length, 0);
  const back = w.shops.find((s) => s.id === id)!;
  assert.equal(back.money + back.moneystock, total);
});

test('決算を計算する直前の街を snapshots に写し、新しいほうから決まった数だけ残す。写しから倒れる前の店を読める', async (t) => {
  const town = await fileTown();
  t.after(() => town.done());
  const id = await town.register(partyToken('yuki'), '写される商店');
  const dir = join(town.dir, 'snapshots');
  const list = () => (existsSync(dir) ? readdirSync(dir).filter((f) => f.endsWith('.sqlite')).sort() : []);
  assert.equal(list().length, 0, '決算をまたがなければ写さない');
  let g = town.app.viewerGame();
  const first = g.nextPeriodTime();
  g.shopById(id)!.money = 123_456;
  town.now = first - 600;
  g = town.app.viewerGame(); // 決算の前に保存させる
  // 開店から決算の手前までの出来事 (補助金など) でも資金は動くので、保存した時点の資金と比べる
  const before = g.shopById(id)!.money;
  town.now = first + 60;
  town.app.viewerGame();
  assert.deepEqual(list(), [`period-${first}.sqlite`]);
  assert.equal(readShopFromBackup(join(dir, `period-${first}.sqlite`), id).shop.money, before, '決算の前の店');
  town.app.viewerGame();
  assert.equal(list().length, 1, '同じ決算では一度だけ');
  for (let i = 1; i <= SNAPSHOT_KEEP + 1; i++) {
    town.now = first + i * DEFAULT_CONFIG.oneDayTime + 60;
    town.app.viewerGame();
  }
  const files = list();
  assert.equal(files.length, SNAPSHOT_KEEP, '決まった数だけ残す');
  assert.ok(!files.includes(`period-${first}.sqlite`), '古いものから消す');
});

test('写しに募集の預かり金を戻すとき、資金の上限を超える分は入金庫へ入れる (お金は増えも減りもしない)', () => {
  const dt = { money: CATALOG.maxMoney - 10, moneystock: 0, item: Array(MAX_ITEM).fill(0) } as never as Parameters<typeof returnOrders>[0];
  const o = { shop: 1, item: 1, count: 1, left: 1, escrow: 100 } as never;
  returnOrders(dt, [o], BASE_ITEMS);
  assert.ok(dt.money <= CATALOG.maxMoney, '資金は上限を超えない');
  assert.equal(dt.money + dt.moneystock, CATALOG.maxMoney - 10 + 100, '戻した額は消えない');
});
