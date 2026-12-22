// 2.8.0 自動募集・自動買取 (陳列から回収)・自動納品・予備時間 のテスト。数字は AUTO_RULES・ORDER_RULES・品のデータから取り、決まりを確かめる
// This program is free software under the GNU GPL v2 or later. See LICENSE.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_CONFIG as BASE_CONFIG } from '../src/config.js';
import { BASE_ITEMS, itemNoByName, MAX_ITEM } from '../src/data/catalog.js';
import { enterShop, openShop } from '../src/engine/actions.js';
import { Game, GameError } from '../src/engine/game.js';
import { LIKE_RULES, likeData } from '../src/engine/likes.js';
import { AUTO_RULES, ORDER_RULES, autoSlots, cancelOrder, createOrder, deliver, orders, staleAt } from '../src/engine/orders.js';
import { addReserveAction, autoOrdersTick, autoSetting, createAutoOrder, editAutoDeliver, setOrder } from '../src/engine/autoorders.js';
import { startRest } from '../src/engine/rest.js';
import { turn } from '../src/engine/turn.js';
import { seededRng } from '../src/engine/rng.js';
import { newWorld, type Shop, type World } from '../src/engine/types.js';
import { digestData, digestText, ordersData, ordersText } from '../src/api/views.js';
import { V280 } from '../src/updates.js';
import { registerShop, startServer } from './helpers.js';

const CFG = { ...BASE_CONFIG, couponTime: 0 };
/** 00分ちょうど */
const T0 = Math.floor(1_800_000_000 / 3600) * 3600;
/** T0 に出た募集が自動買取・自動納品の相手になる時刻 (00分を決まりの回数またいだ時) */
const STALE = staleAt(T0);
const HOUR = 3600;
const LEATHER = itemNoByName('獣の革');
const STD = BASE_ITEMS[LEATHER].price;
const THANKS = itemNoByName('タイムシガレット（ハッカ味）');
/** 自動納品の1回の最低数 (標準価格の合計が決まりの額以上) */
const MIN_DELIVER = Math.ceil(ORDER_RULES.autoMinStd / STD);

function setup() {
  const world = newWorld(T0, MAX_ITEM);
  const g0 = new Game(world, CFG, seededRng(1), T0);
  const buyer = openShop(g0, { name: 'ruri', shopname: '瑠璃のしおり堂' });
  const seller = openShop(g0, { name: 'yama', shopname: '山師の店' });
  const other = openShop(g0, { name: 'kawa', shopname: '革屋' });
  for (const s of [buyer, seller, other]) {
    s.time = T0 - 48 * 3600;
    s.money = 1_000_000;
    s.showcasecount = 4;
  }
  return { world, buyer, seller, other };
}

function shop(world: World, id: number): Shop {
  return world.shops.find((s) => s.id === id)!;
}

/** 店 dt として 1 行動する */
function act<T>(world: World, dt: Shop, now: number, fn: (g: Game, me: Shop) => T, cfg = CFG): T {
  const g = new Game(world, cfg, seededRng(2), now);
  const me = g.shopById(dt.id)!;
  enterShop(g, me, true);
  return fn(g, me);
}

/** from から t までの時間の進み (自動募集の見直し・00分をまたげば自動買取と自動納品) */
function tick(world: World, t: number, from = t - 60, cfg = CFG): void {
  autoOrdersTick(new Game(world, cfg, seededRng(3), t), from, t);
}

function reserve(world: World, dt: Shop, mins: number | 'max' = 600, now = T0): string[] {
  return act(world, dt, now, (g, me) => addReserveAction(g, me, mins));
}

/** 棚に並べる (時間は気にしない) */
function putOnShelf(s: Shop, itemno: number, count: number, price: number, slot = 0): void {
  s.item[itemno - 1] = count;
  s.showcase[slot] = itemno;
  s.price[slot] = price;
}

function buyTimeOf(world: World, dt: Shop, now: number, price: number): number {
  const g = new Game(world, CFG, seededRng(1), now);
  enterShop(g, g.shopById(dt.id)!, false);
  return g.buyTime(LEATHER, price, false);
}

test('予備時間: 持ち時間から入れ、上限を超えては入れられず、引き出せない。初めて入れると自動買取・自動納品がオン', () => {
  const { world, buyer } = setup();
  const t0 = shop(world, buyer.id).time;
  assert.equal(shop(world, buyer.id).auto, undefined);
  reserve(world, buyer, 120);
  assert.equal(shop(world, buyer.id).reserve, 120 * 60);
  assert.equal(shop(world, buyer.id).time, t0 + 120 * 60, '入れた分だけ持ち時間が減る');
  assert.deepEqual({ ...shop(world, buyer.id).auto }, { buy: true, deliver: true });
  assert.throws(() => reserve(world, buyer, AUTO_RULES.reserveMax / 60), GameError, '上限を超えては入れられない');
  assert.throws(() => reserve(world, buyer, -30), GameError, '引き出せない');
  assert.equal(shop(world, buyer.id).reserve, 120 * 60);
  reserve(world, buyer, 'max');
  assert.ok(shop(world, buyer.id).reserve! <= AUTO_RULES.reserveMax, 'max でも上限まで');
  assert.ok(shop(world, buyer.id).time <= T0, '持ち時間は負にならない');
});

test('自動募集: 手持ちが下回った分だけ開き、届けば縮み、足りれば休み、使って減ればまた開く', () => {
  const { world, buyer, seller } = setup();
  const keep = 30;
  shop(world, buyer.id).item[LEATHER - 1] = keep - 10;
  shop(world, seller.id).item[LEATHER - 1] = 100;
  reserve(world, buyer);
  const { order } = act(world, buyer, T0, (g, me) => createAutoOrder(g, me, { itemno: LEATHER, price: STD, keep }));
  const o = () => world.orders!.find((x) => x.id === order.id)!;
  assert.equal(o().left, 10, '足りない分だけ開く');
  assert.equal(shop(world, buyer.id).autounread?.count, 0);
  assert.equal(shop(world, buyer.id).autounread?.time, o().time);
  assert.equal(shop(world, buyer.id).money, 1_000_000 - 10 * STD, '代金は開くときに預ける');
  assert.ok(shop(world, buyer.id).reserve! < 600 * 60, '開くときの取引時間は予備時間から');

  act(world, seller, T0 + 60, (g, me) => deliver(g, me, buyer.id, [{ order: order.id, count: 4 }]));
  assert.equal(shop(world, buyer.id).item[LEATHER - 1], keep - 6, '自動募集の品は届くたび倉庫へ');
  assert.equal(o().left, 6);
  assert.equal(o().count, o().left, '自動募集に預かり中は無い');

  shop(world, buyer.id).item[LEATHER - 1] = keep;
  tick(world, T0 + 120);
  assert.equal(o().left, 0);
  assert.equal(o().escrow, 0);
  assert.equal(shop(world, buyer.id).money, 1_000_000 - 4 * STD, '休むと預かり金は全部戻る (払ったのは届いた分だけ)');

  shop(world, buyer.id).item[LEATHER - 1] = keep - 3;
  tick(world, T0 + 180);
  assert.equal(o().left, 3);
  assert.equal(o().created, T0 + 180, '開いた時刻から新鮮さを数える');
});

test('自動募集の枠は手動とは別で、棚4までは最低数・棚5以上は棚の数', () => {
  const { world, buyer } = setup();
  const b = shop(world, buyer.id);
  b.showcasecount = 2;
  assert.equal(autoSlots(b), AUTO_RULES.minSlots);
  b.showcasecount = AUTO_RULES.minSlots + 2;
  assert.equal(autoSlots(b), AUTO_RULES.minSlots + 2);
  b.showcasecount = 1;
  act(world, buyer, T0, (g, me) => createOrder(g, me, { itemno: LEATHER, price: STD, count: 1, hours: 24 }));
  assert.throws(() => act(world, buyer, T0, (g, me) => createOrder(g, me, { itemno: LEATHER, price: STD, count: 1, hours: 24 })), GameError);
  const items = BASE_ITEMS.map((it, no) => (it && it.price && no !== LEATHER && !it.flag?.includes('nobuy') && !it.flag?.includes('nosend') ? no : 0)).filter((x) => x > 0);
  for (let i = 0; i < AUTO_RULES.minSlots; i++) act(world, buyer, T0, (g, me) => createAutoOrder(g, me, { itemno: items[i], price: BASE_ITEMS[items[i]].price, keep: 1 }));
  assert.throws(() => act(world, buyer, T0, (g, me) => createAutoOrder(g, me, { itemno: items[AUTO_RULES.minSlots], price: BASE_ITEMS[items[AUTO_RULES.minSlots]].price, keep: 1 })), /上限/);
  assert.equal(orders(new Game(world, CFG, seededRng(1), T0)).filter((o) => o.shop === buyer.id && !o.keep).length, 1, '手動の枠は自動募集で減らない');
});

test('予備時間・資金が足りなければ開かず、止まった印が付き、足りれば動き出す', () => {
  const { world, buyer } = setup();
  const { order } = act(world, buyer, T0, (g, me) => createAutoOrder(g, me, { itemno: LEATHER, price: STD, keep: 10 }));
  const o = () => world.orders!.find((x) => x.id === order.id)!;
  assert.equal(o().left, 0);
  assert.equal(o().stopped, 'reserve');
  reserve(world, buyer, 60);
  tick(world, T0 + 60);
  assert.equal(o().left, 10);
  assert.equal(o().stopped, undefined);

  const { world: w2, buyer: b2 } = setup();
  shop(w2, b2.id).money = STD - 1;
  reserve(w2, b2, 60);
  const r = act(w2, b2, T0, (g, me) => createAutoOrder(g, me, { itemno: LEATHER, price: STD, keep: 1 }));
  assert.equal(w2.orders!.find((x) => x.id === r.order.id)!.stopped, 'money');
  assert.equal(shop(w2, b2.id).money, STD - 1, '資金は負にならない');
});

test('自動買取: 00分を決まりの回数またぐまでは買わず、00分にだけ動き、単価以下の棚から棚の値段で買う。最後の1個・高い棚・自分の棚は残す', () => {
  const { world, buyer, seller, other } = setup();
  const price = Math.round(STD * 1.2);
  const cheap = STD;
  const dear = price + 1;
  putOnShelf(shop(world, seller.id), LEATHER, 5, cheap);
  putOnShelf(shop(world, other.id), LEATHER, 50, dear);
  putOnShelf(shop(world, buyer.id), LEATHER, 0, cheap, 1);
  reserve(world, buyer);
  const { order } = act(world, buyer, T0, (g, me) => createAutoOrder(g, me, { itemno: LEATHER, price, keep: 20 }));
  const o = () => world.orders!.find((x) => x.id === order.id)!;
  const sellerStock0 = shop(world, seller.id).moneystock;

  assert.ok(STALE > T0 + HOUR, '1回またいだだけでは新鮮');
  tick(world, T0 + HOUR);
  assert.equal(shop(world, seller.id).item[LEATHER - 1], 5, '新鮮なうちは買わない');
  tick(world, STALE - 60, STALE - 120);
  assert.equal(shop(world, seller.id).item[LEATHER - 1], 5, '00分をまたがない進みでは動かない');

  const money0 = shop(world, buyer.id).money;
  const escrow0 = o().escrow;
  const thanks0 = shop(world, seller.id).item[THANKS - 1];
  tick(world, STALE);
  assert.equal(shop(world, seller.id).item[LEATHER - 1], 1, '棚の最後の1個は残す');
  assert.equal(shop(world, other.id).item[LEATHER - 1], 50, '単価より高い棚からは買わない');
  assert.equal(shop(world, buyer.id).item[LEATHER - 1], 4, '買った分はすぐ倉庫へ');
  assert.equal(o().left, 16);
  assert.equal(escrow0 - o().escrow, 4 * price);
  assert.equal(shop(world, buyer.id).money - money0, 4 * (price - cheap), '差額は資金へ');
  const got = shop(world, seller.id).moneystock - sellerStock0;
  assert.ok(got > 0 && got <= 4 * cheap, '売り手には棚の値段 (税を引く)');
  assert.equal(shop(world, seller.id).saletoday, 4 * cheap, '売上に入る');
  const bought = shop(world, buyer.id).autounread!;
  const sold = shop(world, seller.id).autounread!;
  assert.equal(bought.count, 1);
  assert.equal(bought.bought[LEATHER], shop(world, buyer.id).item[LEATHER - 1]);
  assert.equal(bought.boughtYen, bought.bought[LEATHER] * cheap);
  assert.equal(sold.count, 1);
  assert.equal(sold.sold[LEATHER], bought.bought[LEATHER]);
  assert.equal(sold.soldYen, shop(world, seller.id).saletoday, '売上は税引前');
  assert.equal(shop(world, seller.id).item[THANKS - 1], thanks0, '自動買取ではお礼は出ない');

  shop(world, seller.id).item[LEATHER - 1] = 5;
  tick(world, STALE + 120, STALE);
  assert.equal(shop(world, seller.id).item[LEATHER - 1], 5, '同じ00分では2度動かない');
});

test('自動買取の時間: 未納品の募集が1回で埋まるときは先払いを充て、ほかは実際の購入時間を全額払う', () => {
  {
    const { world, buyer, seller } = setup();
    putOnShelf(shop(world, seller.id), LEATHER, 11, STD);
    reserve(world, buyer);
    const { order } = act(world, buyer, T0, (g, me) => createAutoOrder(g, me, { itemno: LEATHER, price: STD, keep: 10 }));
    const r0 = shop(world, buyer.id).reserve!;
    tick(world, STALE);
    assert.equal(world.orders!.find((x) => x.id === order.id)!.recv, 10);
    assert.equal(shop(world, buyer.id).reserve, r0, '募集のときに払った分で0分');
  }
  {
    const { world, buyer, seller } = setup();
    const count = MIN_DELIVER;
    const cheap = Math.ceil(STD * ORDER_RULES.minPercent / 100);
    putOnShelf(shop(world, seller.id), LEATHER, count + 1, cheap);
    reserve(world, buyer);
    const { order } = act(world, buyer, T0, (g, me) => createAutoOrder(g, me, { itemno: LEATHER, price: STD, keep: count }));
    const paid = order.time;
    const b = shop(world, buyer.id);
    const r0 = b.reserve!;
    const actual = buyTimeOf(world, buyer, STALE, cheap);
    assert.ok(actual > paid, '安い棚は購入時間が長い');
    tick(world, STALE);
    assert.equal(b.item[LEATHER - 1], count);
    assert.equal(r0 - b.reserve!, actual - paid, '安く買うときは先払いで足りない秒数を使う');
    assert.equal(b.autounread!.time, actual);
    assert.equal(b.autounread!.boughtYen, count * cheap, '払った金額は実際の購入単価');
  }
  {
    const { world, buyer, seller, other } = setup();
    const count = MIN_DELIVER;
    const cheap = Math.ceil(STD * ORDER_RULES.minPercent / 100);
    const cheapStock = count + 2;
    putOnShelf(shop(world, seller.id), LEATHER, cheapStock, cheap);
    putOnShelf(shop(world, other.id), LEATHER, count + 1, STD);
    reserve(world, buyer);
    const { order } = act(world, buyer, T0, (g, me) => createAutoOrder(g, me, { itemno: LEATHER, price: STD, keep: count }));
    const b = shop(world, buyer.id);
    b.reserve = 0;
    assert.ok(buyTimeOf(world, buyer, STALE, cheap) > order.time);
    tick(world, STALE);
    assert.equal(shop(world, seller.id).item[LEATHER - 1], cheapStock, '優先先に払う時間がなければ飛ばす');
    assert.equal(shop(world, other.id).item[LEATHER - 1], 1, '先払いだけで買える棚から買う');
    assert.equal(order.stopped, undefined);
  }
  {
    const { world, buyer, seller, other } = setup();
    putOnShelf(shop(world, seller.id), LEATHER, 3, STD);
    putOnShelf(shop(world, other.id), LEATHER, 3, STD);
    reserve(world, buyer);
    const { order } = act(world, buyer, T0, (g, me) => createAutoOrder(g, me, { itemno: LEATHER, price: STD, keep: 10 }));
    const r0 = shop(world, buyer.id).reserve!;
    tick(world, STALE);
    const byHand = buyTimeOf(world, buyer, STALE, STD);
    assert.ok(byHand > 0);
    assert.equal(r0 - shop(world, buyer.id).reserve!, 2 * byHand, '2店から = 手で棚から2回買うのと同じ');
    assert.equal(world.orders!.find((x) => x.id === order.id)!.left, 6);
  }
  {
    const { world, buyer, seller } = setup();
    putOnShelf(shop(world, seller.id), LEATHER, 3, STD);
    const g = new Game(world, CFG, seededRng(1), T0);
    enterShop(g, g.shopById(buyer.id)!, false);
    shop(world, buyer.id).reserve = g.timeDeal(10 * STD, LEATHER, 10, shop(world, buyer.id)); // 開くぶんだけ
    shop(world, buyer.id).auto = { buy: true, deliver: false };
    const { order } = act(world, buyer, T0, (gg, me) => createAutoOrder(gg, me, { itemno: LEATHER, price: STD, keep: 10 }));
    tick(world, STALE);
    const ox = world.orders!.find((x) => x.id === order.id)!;
    assert.equal(ox.left, 10, '払えないので買わない');
    assert.equal(ox.stopped, 'reserve');
    assert.equal(shop(world, seller.id).item[LEATHER - 1], 3);
    assert.ok((shop(world, buyer.id).reserve ?? 0) >= 0, '予備時間は負にならない');
  }
});

test('数量重視 (既定) は在庫の多い棚から、値段重視は安い棚から', () => {
  const run = (mode?: string) => {
    const { world, buyer, seller, other } = setup();
    putOnShelf(shop(world, seller.id), LEATHER, 3, Math.round(STD * 0.8));
    putOnShelf(shop(world, other.id), LEATHER, 20, STD);
    reserve(world, buyer);
    if (mode) act(world, buyer, T0, (g, me) => autoSetting(g, me, { mode }));
    act(world, buyer, T0, (g, me) => createAutoOrder(g, me, { itemno: LEATHER, price: STD, keep: 5 }));
    tick(world, STALE);
    return [shop(world, seller.id).item[LEATHER - 1], shop(world, other.id).item[LEATHER - 1]];
  };
  assert.deepEqual(run(), [3, 15], '数量重視: 多い棚だけで埋まる');
  assert.deepEqual(run('price'), [1, 17], '値段重視: 安い棚 (最後の1個を残す) から、足りない分を次へ');
  assert.throws(() => {
    const { world, buyer } = setup();
    act(world, buyer, T0, (g, me) => autoSetting(g, me, { mode: 'fast' }));
  }, GameError);
});

test('手動の募集も自動買取の相手になり、collect:false の募集と自動買取オフの店は買わない。届いた品は預かり中で締めると倉庫へ', () => {
  const manual = (prep: (world: World, buyer: Shop, id: number) => void) => {
    const { world, buyer, seller } = setup();
    putOnShelf(shop(world, seller.id), LEATHER, 10, STD);
    reserve(world, buyer);
    const o = act(world, buyer, T0, (g, me) => createOrder(g, me, { itemno: LEATHER, price: STD, count: 5, hours: 24 }));
    prep(world, buyer, o.id);
    tick(world, STALE);
    return { world, buyer, seller, id: o.id };
  };
  const a = manual(() => {});
  assert.equal(shop(a.world, a.seller.id).item[LEATHER - 1], 5);
  assert.equal(a.world.orders!.some((x) => x.id === a.id), false, '集め終わって締めた');
  assert.equal(shop(a.world, a.buyer.id).item[LEATHER - 1], 5);

  const b = manual((world, buyer, id) => act(world, buyer, T0, (g, me) => setOrder(g, me, id, { collect: false })));
  assert.equal(shop(b.world, b.seller.id).item[LEATHER - 1], 10, 'collect:false の募集は買わない');

  const c = manual((world, buyer) => act(world, buyer, T0, (g, me) => autoSetting(g, me, { buy: false })));
  assert.equal(shop(c.world, c.seller.id).item[LEATHER - 1], 10, '自動買取オフの店は買わない');
});

test('自動買取は最低納品数を守り、品とお金の合計を増やさない', () => {
  const { world, buyer, seller } = setup();
  putOnShelf(shop(world, seller.id), LEATHER, 4, STD);
  reserve(world, buyer);
  const total = () => world.shops.reduce((a, s) => a + s.money + s.moneystock, 0) + (world.orders ?? []).reduce((a, o) => a + o.escrow, 0);
  const items = () => world.shops.reduce((a, s) => a + s.item[LEATHER - 1], 0);
  const { order } = act(world, buyer, T0, (g, me) => createAutoOrder(g, me, { itemno: LEATHER, price: STD, keep: 20, min: 5 }));
  const m0 = total();
  tick(world, STALE);
  assert.equal(shop(world, seller.id).item[LEATHER - 1], 4, '最低数 (5) に届かない棚からは買わない');
  shop(world, seller.id).item[LEATHER - 1] = 10;
  const i1 = items();
  tick(world, STALE + HOUR);
  assert.equal(shop(world, seller.id).item[LEATHER - 1], 1);
  assert.equal(items(), i1, '品は店から店へ動くだけ');
  assert.ok(total() <= m0, 'お金の合計は増えない (税の分だけ減る)');
  assert.equal(world.orders!.find((x) => x.id === order.id)!.left, 11);
});

test('自動納品: 放出ラインを超えた分を、新鮮でない募集の単価の高い順に、最低単価以上へ。決まりの額に届かない数では納めない', () => {
  const { world, buyer, seller, other } = setup();
  const m = MIN_DELIVER;
  const hi = act(world, buyer, T0, (g, me) => createOrder(g, me, { itemno: LEATHER, price: Math.round(STD * 1.2), count: 2 * m, hours: 48 }));
  const mid = act(world, other, T0, (g, me) => createOrder(g, me, { itemno: LEATHER, price: Math.round(STD * 1.1), count: 2 * m, hours: 48 }));
  const low = act(world, other, T0, (g, me) => createOrder(g, me, { itemno: LEATHER, price: Math.ceil((STD * ORDER_RULES.minPercent) / 100), count: m, hours: 48 }));
  const s = shop(world, seller.id);
  s.item[LEATHER - 1] = 3 * m + 10;
  reserve(world, seller);
  act(world, seller, T0, (g, me) => editAutoDeliver(g, me, { item: LEATHER, keep: 10, minPrice: STD }));
  const r0 = s.reserve!;
  tick(world, T0 + HOUR);
  assert.equal(s.item[LEATHER - 1], 3 * m + 10, '新鮮なうちは納めない');

  tick(world, STALE);
  const left = (id: number) => world.orders!.find((x) => x.id === id)?.left ?? 0;
  assert.equal(left(hi.id), 0, '高い募集から埋める');
  assert.equal(left(mid.id), m);
  assert.equal(left(low.id), m, '最低単価より安い募集には納めない');
  assert.equal(s.item[LEATHER - 1], 10, '放出ラインは残す');
  assert.equal(s.autounread?.count, [hi, mid].length);
  assert.equal(s.autounread?.delivered[LEATHER], 3 * m);
  assert.equal(s.autounread?.deliveredYen, s.saletoday, '納品の売上は税引前');
  assert.equal(s.autounread?.time, r0 - s.reserve!);
  assert.ok(s.reserve! < r0, '納品の時間は予備時間から');
  const thanks = s.item[THANKS - 1];
  assert.equal(thanks, Math.min(Math.floor(3 * m * STD / LIKE_RULES.price), LIKE_RULES.perPeriod), '標準価格ぶんを交換 (1期の上限まで)');

  assert.equal(s.likes!.total, String(3 * m * STD));
  // 同じ店へ同じ期にもう一度 (1期1セットの制限なし)。お礼は上限で止まる
  s.item[LEATHER - 1] = 10 + m;
  tick(world, STALE + HOUR);
  assert.equal(left(mid.id), 0, '同じ店へ続けて納められる');
  assert.equal(s.item[THANKS - 1], thanks, 'お礼は1期の上限まで');

  // 決まりの額に届かない数では納めない
  s.item[LEATHER - 1] = 10 + m - 1;
  const more = act(world, buyer, STALE + HOUR, (g, me) => createOrder(g, me, { itemno: LEATHER, price: STD * 2, count: m, hours: 48 }));
  tick(world, staleAt(STALE + HOUR));
  assert.equal(left(more.id), m);
  assert.equal(s.likes!.total, String(4 * m * STD), '下限に届かない分には付かない');
});

test('決算をまたいで追いかけたときの自動納品のお礼は、納めた時刻の期で数える (今期の回数を使わない)', () => {
  const { world, buyer, seller } = setup();
  const m = MIN_DELIVER;
  act(world, buyer, T0, (g, me) => createOrder(g, me, { itemno: LEATHER, price: STD, count: 2 * m, hours: 48 }));
  act(world, buyer, T0, (g, me) => createOrder(g, me, { itemno: LEATHER, price: STD + 1, count: m, hours: 48 }));
  const s = shop(world, seller.id);
  s.item[LEATHER - 1] = 3 * m;
  reserve(world, seller);
  act(world, seller, T0, (g, me) => editAutoDeliver(g, me, { item: LEATHER, keep: 0, minPrice: 1 }));
  // 決算を1回またいだ後のアクセスで、前の期の STALE を追いかける
  const later = STALE + CFG.oneDayTime;
  autoOrdersTick(new Game(world, CFG, seededRng(3), later), STALE - 60, STALE);
  assert.ok(s.item[THANKS - 1] > 0, '前の期の分のお礼は出る');
  const now = new Game(world, CFG, seededRng(3), later);
  assert.equal(likeData(now, s).left, LIKE_RULES.perPeriod, '今期のお礼の回数は使っていない');
  assert.equal(likeData(now, s).period, '0');
  assert.equal(likeData(now, s).total, String(3 * m * STD));
});

test('自動納品は自分の棚に並べている品の最後の1個を残す (放出ライン0でも棚は空にしない)', () => {
  const { world, buyer, seller } = setup();
  const m = MIN_DELIVER;
  const o = act(world, buyer, T0, (g, me) => createOrder(g, me, { itemno: LEATHER, price: STD, count: 3 * m, hours: 48 }));
  const s = shop(world, seller.id);
  putOnShelf(s, LEATHER, m + 1, STD * 2);
  reserve(world, seller);
  act(world, seller, T0, (g, me) => editAutoDeliver(g, me, { item: LEATHER, keep: 0, minPrice: 1 }));
  tick(world, STALE);
  assert.equal(s.item[LEATHER - 1], 1);
  assert.equal(world.orders!.find((x) => x.id === o.id)!.left, 2 * m);
});

test('同じ品の補充ラインは放出ラインより上にできない (自分で買って自分で納める往復を防ぐ)', () => {
  const { world, buyer } = setup();
  act(world, buyer, T0, (g, me) => editAutoDeliver(g, me, { item: LEATHER, keep: 10, minPrice: 1 }));
  assert.throws(() => act(world, buyer, T0, (g, me) => createAutoOrder(g, me, { itemno: LEATHER, price: STD, keep: 11 })), GameError);
  const { order } = act(world, buyer, T0, (g, me) => createAutoOrder(g, me, { itemno: LEATHER, price: STD, keep: 10 }));
  assert.throws(() => act(world, buyer, T0, (g, me) => editAutoDeliver(g, me, { item: LEATHER, keep: 9, minPrice: 1 })), GameError);
  assert.throws(() => act(world, buyer, T0, (g, me) => setOrder(g, me, order.id, { keep: 11 })), GameError);
});

test('00分の自動買取・自動納品は、その後の期限切れより先に済ませる', () => {
  const minute = HOUR / 60;
  for (const kind of ['collect', 'deliver'] as const) {
    for (const offset of [0, minute]) {
      const { world, buyer, seller } = setup();
      const created = T0 + offset;
      const hour = staleAt(created);
      const count = MIN_DELIVER;
      const order = act(world, buyer, created, (g, me) => createOrder(g, me, {
        itemno: LEATHER, price: STD, count, hours: AUTO_RULES.staleHours,
      }));
      if (kind === 'collect') {
        reserve(world, buyer, 'max', created);
        putOnShelf(shop(world, seller.id), LEATHER, count + 1, STD);
      } else {
        reserve(world, seller, 'max', created);
        shop(world, seller.id).item[LEATHER - 1] = count;
        act(world, seller, created, (g, me) => editAutoDeliver(g, me, { item: LEATHER, keep: 0, minPrice: STD }));
      }

      assert.equal(order.expires, hour + offset);
      world.lasttime = hour - CFG.updateTime;
      const now = order.expires + minute;
      assert.equal(turn(new Game(world, CFG, seededRng(1), now)), true);
      assert.equal(shop(world, buyer.id).item[LEATHER - 1], offset ? count : 0, `${kind}: 00分にまだ有効な募集にだけ取引できる`);
      assert.ok(!world.orders!.includes(order), '区間末までに締まっている');
    }
  }
});

test('通常の更新間隔より短くても、00分のあとに締まる募集には自動買取の機会がある', () => {
  const { world, buyer, seller } = setup();
  const minute = HOUR / 60;
  const created = T0 + minute;
  const hour = staleAt(created);
  const count = MIN_DELIVER;
  reserve(world, buyer, 'max', created);
  putOnShelf(shop(world, seller.id), LEATHER, count + 1, STD);
  const order = act(world, buyer, created, (g, me) => createOrder(g, me, {
    itemno: LEATHER, price: STD, count, hours: AUTO_RULES.staleHours,
  }));
  world.lasttime = hour - minute;
  assert.ok(order.expires - world.lasttime < CFG.updateTime);
  assert.equal(turn(new Game(world, CFG, seededRng(1), order.expires)), true);
  assert.equal(shop(world, buyer.id).item[LEATHER - 1], count);
  assert.ok(!world.orders!.includes(order));
});

test('街全体で止めている (autoTrade: false) ときは、自動買取・自動納品をしない', () => {
  const off = { ...CFG, autoTrade: false };
  const { world, buyer, seller } = setup();
  putOnShelf(shop(world, seller.id), LEATHER, 10, STD);
  reserve(world, buyer);
  act(world, buyer, T0, (g, me) => createAutoOrder(g, me, { itemno: LEATHER, price: STD, keep: 5 }), off);
  tick(world, STALE, STALE - 60, off);
  assert.equal(shop(world, seller.id).item[LEATHER - 1], 10);
});

test('改装に入ると自動募集は取り下げずに休み、改装中は開かない。取り下げると開いた時間は予備時間へ戻る', () => {
  const { world, buyer, seller } = setup();
  putOnShelf(shop(world, seller.id), LEATHER, 10, STD);
  reserve(world, buyer);
  const { order } = act(world, buyer, T0, (g, me) => createAutoOrder(g, me, { itemno: LEATHER, price: STD, keep: 5 }));
  const o = () => world.orders!.find((x) => x.id === order.id);
  const reserveOpen = shop(world, buyer.id).reserve!;
  act(world, buyer, T0 + 60, (g, me) => startRest(g, me, 1, '', true));
  assert.ok(o(), '設定は残る');
  assert.equal(o()!.left, 0);
  assert.ok(shop(world, buyer.id).reserve! > reserveOpen, '1個も届かずに休んだので、開いた時間は予備時間へ戻る');
  assert.equal(shop(world, buyer.id).autounread?.refunded, shop(world, buyer.id).reserve! - reserveOpen);
  assert.equal(shop(world, buyer.id).autounread?.time, 0);
  const r1 = shop(world, buyer.id).reserve!;
  tick(world, STALE);
  assert.equal(o()!.left, 0, '改装中は開かない');
  assert.equal(shop(world, seller.id).item[LEATHER - 1], 10, '改装中は買わない');
  assert.equal(shop(world, buyer.id).reserve, r1);

  const { world: w2, buyer: b2 } = setup();
  reserve(w2, b2);
  const r = act(w2, b2, T0, (g, me) => createAutoOrder(g, me, { itemno: LEATHER, price: STD, keep: 5 }));
  const use = r.order.time;
  const b = shop(w2, b2.id);
  act(w2, b2, T0 + 60, (g, me) => autoSetting(g, me, { ack: true }));
  const room = Math.floor(use / 2);
  b.reserve = AUTO_RULES.reserveMax - room;
  act(w2, b2, T0 + 60, (g, me) => cancelOrder(g, me, r.order.id));
  assert.equal(b.reserve, AUTO_RULES.reserveMax, '1個も届かずに取り下げたら、上限まで予備時間へ');
  assert.equal(b.autounread?.refunded, room, '実際に戻った分を数える');
  assert.equal(b.autounread?.time, -room, 'すでに確認済みの消費は戻りだけが新しい報告に入る');
  assert.equal(shop(w2, b2.id).money, 1_000_000);
});

test('一覧・digest に枠・届いた数・予備時間・自動の設定が出て (今までの欄は残す)、止まった・両方オフは ⚠', () => {
  const { world, buyer, seller } = setup();
  reserve(world, buyer, 120);
  act(world, buyer, T0, (g, me) => editAutoDeliver(g, me, { item: LEATHER, keep: 50, minPrice: STD }));
  const { order } = act(world, buyer, T0, (g, me) => createAutoOrder(g, me, { itemno: LEATHER, price: STD, keep: 10 }));
  act(world, seller, T0, (g, me) => {
    me.item[LEATHER - 1] = 3;
    return deliver(g, me, buyer.id, [{ order: order.id, count: 3 }]);
  });
  const g = new Game(world, CFG, seededRng(1), T0 + 10);
  const b = g.shopById(buyer.id)!;
  const d = ordersData(g, b, { mine: true });
  const row = d.orders.find((x) => x.id === order.id)!;
  assert.equal(row.restock_below, 10);
  assert.equal(row.received, 3);
  assert.equal(row.total, 10);
  assert.equal(row.got, 0, '自動募集は預かり中なし (前からの欄)');
  assert.equal(row.collect_from, STALE);
  assert.equal(d.today!.auto, 1);
  assert.equal(d.today!.auto_max, autoSlots(b));
  assert.equal(d.today!.auto_buy, true);
  assert.deepEqual(d.today!.autodeliver.map((x) => [x.item, x.sell_above, x.min_price]), [[LEATHER, 50, STD]]);
  assert.match(ordersText(d), /自動\(手持ち10を下回ったら募集\)/);
  const news = { newMine: 0, newTown: 0, newChat: 0, newBbs: 0, newReplies: 0 };
  const dg = digestData(g, b, news);
  assert.equal(dg.orders_slots.auto, 1);
  const text = digestText(dg);
  assert.match(text, /募集 掲示中0\/\d+件\(今期0\/\d+回\) 自動1\/\d+件/);
  assert.match(text, /自動\(補充10\)/);
  assert.match(text, /3\/10届いた/);
  assert.match(text, /予備時間/);
  assert.ok(!dg.warnings.some((w) => w.includes('⚠') && w.includes('自動')), '動いている間は ⚠ なし');

  act(world, buyer, T0 + 10, (gg, me) => autoSetting(gg, me, { buy: false, deliver: false }));
  assert.ok(digestData(g, b, news).warnings.some((w) => w.includes('⚠')), '両方オフは ⚠');

  // 足りて休んだあと、予備時間が無いまま減ると開けずに止まる (伸びるだけなら時間はかからない)
  act(world, buyer, T0 + 10, (gg, me) => autoSetting(gg, me, { buy: true }));
  b.item[LEATHER - 1] = 10;
  tick(world, T0 + 20);
  b.reserve = 0;
  b.item[LEATHER - 1] = 0;
  tick(world, T0 + 30);
  assert.equal(world.orders!.find((x) => x.id === order.id)!.stopped, 'reserve');
  assert.ok(digestData(g, b, news).warnings.some((w) => w.includes('⚠') && w.includes('予備時間')), '予備時間切れは ⚠');
});

test('未確認の文字版は入・出それぞれ上位10品。納品と棚の売上は合算し、入と出は差し引かない', () => {
  const { world, buyer } = setup();
  const g = new Game(world, CFG, seededRng(1), T0);
  const dt = shop(world, buyer.id);
  const limit = 10;
  const items = Object.keys(BASE_ITEMS).map(Number).filter((no) => no > 0 && BASE_ITEMS[no]?.code).slice(0, limit + 2);
  const quantities = Object.fromEntries(items.map((item, i) => [item, i + 1]));
  const news = { newMine: 0, newTown: 0, newChat: 0, newBbs: 0 };
  const before = digestData(g, dt, news);
  assert.equal(before.auto_unread, null);
  const first = items.at(-1)!;
  const second = items.at(-2)!;
  const sold = quantities[first] + quantities[second];
  const boughtYen = quantities[first] * BASE_ITEMS[first].price;
  const deliveredYen = quantities[first] * BASE_ITEMS[first].price;
  const soldYen = sold * BASE_ITEMS[first].price;
  dt.autounread = {
    since: T0, last: T0, bought: quantities, boughtYen,
    delivered: quantities, deliveredYen, sold: { [first]: sold }, soldYen,
    time: 0, refunded: 0, count: items.length * 2 + 1,
  };
  const data = digestData(g, dt, news);
  assert.equal(data.auto_unread!.bought.length, items.length);
  assert.deepEqual(data.auto_unread!.bought[0], { item: first, name: g.items[first].name, count: quantities[first] });
  assert.equal(data.auto_unread!.delivered_yen, deliveredYen);
  assert.equal(data.auto_unread!.sold_yen, soldYen);
  const lines = digestText(data).split('\n');
  const line = lines.find((l) => l.startsWith('未確認の自動取引'))!;
  assert.ok(line.includes(`入 ${g.items[first].name}+${quantities[first]}・${g.items[second].name}+${quantities[second]}`));
  assert.ok(line.includes(`出 ${g.items[first].name}−${quantities[first] + sold}`));
  assert.ok(line.includes(`−￥${boughtYen.toLocaleString('ja-JP')}`));
  assert.ok(line.includes(`＋￥${(deliveredYen + soldYen).toLocaleString('ja-JP')}、税引前`));
  assert.equal(line.split(`ほか${items.length - limit}品`).length - 1, 2, '入・出ともに同じ上限');
  assert.equal(lines.filter((l) => l !== line).join('\n'), digestText(before));
});

test('未確認の自動取引は決算・ログ期限を越えて保存し、本人の未読ログと ack で確認できる', async () => {
  let now = T0;
  const { app, base, server, store } = await startServer({ clock: () => now, config: CFG });
  type Digest = ReturnType<typeof digestData>;
  type Log = { id: number; msg: string };
  try {
    const buyer = await registerShop(base, '募集の店', 'buyer');
    const seller = await registerShop(base, '仕入先の店', 'seller');
    const b = () => shop(app.world, buyer.shopId);
    const s = () => shop(app.world, seller.shopId);
    const keep = Math.min(MIN_DELIVER, BASE_ITEMS[LEATHER].limit - 1);
    const logKeep = CFG.logExpireTime * 2;
    async function request<T>(path: string, auth = buyer.auth, body?: object): Promise<T> {
      const response = await fetch(base + '/api/v1' + path + (path.includes('?') ? '&' : '?') + 'format=json', {
        method: body ? 'POST' : 'GET',
        headers: auth,
        body: body ? JSON.stringify(body) : undefined,
      });
      assert.equal(response.status, 200, await response.clone().text());
      return await response.json() as T;
    }
    function flushTick(at: number) {
      now = at;
      const g = new Game(app.world, CFG, seededRng(3), now);
      g.writeLog(0, buyer.shopId, 0, '同じ秒の直前の出来事');
      autoOrdersTick(g, now - HOUR, now);
      app.world.lasttime = now;
      store.saveWorld(app.world, g.newLogs, now, logKeep);
    }
    b().item[LEATHER - 1] = 0;
    b().reserve = AUTO_RULES.reserveMax;
    b().auto = { buy: true, deliver: false };
    putOnShelf(s(), LEATHER, keep + 1, STD);
    const create = await request<{ results: { ok: boolean }[] }>('/actions', buyer.auth, { type: 'order', item: LEATHER, price: STD, restock_below: keep });
    assert.equal(create.results[0].ok, true);
    const opened = (await request<Digest>('/digest')).auto_unread!;
    assert.equal(opened.count, 0, '予備時間だけ使ったら表示する');
    assert.equal(opened.time, AUTO_RULES.reserveMax - b().reserve!);
    await request('/log?scope=me');
    assert.equal((await request<Digest>('/digest')).auto_unread, null);

    flushTick(STALE);
    const first = (await request<Digest>('/digest')).auto_unread!;
    assert.equal(first.count, 1);
    assert.equal(s().likes, undefined, '棚からの自動買取は納品ではない');
    assert.equal(b().likes, undefined);
    assert.equal(first.since, STALE, '確認後の取引は新しく積む');
    assert.deepEqual(first.bought, [{ item: LEATHER, name: BASE_ITEMS[LEATHER].name, count: keep }]);
    assert.equal(first.bought_yen, keep * STD);
    const firstId = b().autounread!.lastLogId!;
    assert.equal(shop(store.loadWorld(now), buyer.shopId).autounread?.lastLogId, firstId);

    const { url } = await request<{ url: string }>('/view-link', buyer.auth, { fixed: true });
    const viewAuth = { authorization: 'Bearer ' + new URL(url).searchParams.get('key') };
    assert.ok((await request<Log[]>('/log?scope=me', viewAuth)).some((l) => l.id === firstId));
    await request('/log?scope=town');
    await request('/log?scope=me&all=1');
    await request('/log?scope=me&since=0');
    const early = await request<Log[]>('/log?scope=me&limit=1');
    assert.equal(early[0].msg, '同じ秒の直前の出来事');
    assert.deepEqual((await request<Digest>('/digest')).auto_unread, first, '合鍵や同じ秒の手前までの既読では消さない');

    now = STALE + CFG.oneDayTime;
    const afterPeriod = await request<Digest>('/digest');
    assert.equal(afterPeriod.auto_today, null);
    assert.deepEqual(afterPeriod.auto_unread, first);

    // 1回目を確認しないまま、時刻を進めて2回目を買う
    b().item[LEATHER - 1] = 0;
    putOnShelf(s(), LEATHER, keep + 1, STD);
    flushTick(now + HOUR);
    flushTick(staleAt(now));
    const second = (await request<Digest>('/digest')).auto_unread!;
    assert.equal(second.count, first.count + 1);
    assert.equal(second.bought[0].count, first.bought[0].count + keep);

    now = STALE + logKeep + 1;
    const expired = await request<Digest>('/digest');
    assert.deepEqual(expired.auto_unread, second);
    const live = await request<Log[]>('/log?scope=me&all=1');
    assert.ok(live.every((l) => l.id !== firstId), '1回目の出来事は期限切れ');
    assert.ok(live.some((l) => l.id === b().autounread!.lastLogId), '2回目の出来事はまだ読める');
    await request('/log');
    assert.equal((await request<Digest>('/digest')).auto_unread, null, '一部の出来事が期限切れでも、最後まで既読なら確認済み');

    b().item[LEATHER - 1] = 0;
    flushTick(now + HOUR);
    assert.equal((await request<Digest>('/digest')).auto_unread?.count, 0);
    now += logKeep + 1;
    const expiry = await request<Digest>('/digest');
    assert.ok(expiry.auto_unread && expiry.auto_unread.time > 0);
    const latestId = b().autounread!.lastLogId;
    assert.ok((await request<Log[]>('/log?scope=me&all=1')).every((l) => l.id !== latestId));
    type ActionResult = { results: { ok: boolean; cost: { time: number } }[]; digest: Digest };
    const noAck = await request<ActionResult>('/actions', buyer.auth, { type: 'auto', ack: false });
    assert.ok(noAck.digest.auto_unread);
    const ack = await request<ActionResult>('/actions', buyer.auth, { type: 'auto', ack: true });
    assert.equal(ack.results[0].cost.time, 0);
    assert.equal(ack.digest.auto_unread, null);
    assert.equal(shop(store.loadWorld(now), buyer.shopId).autounread, undefined);
  } finally {
    server.close();
  }
});

test('2.8.0 の更新告知に予備時間の注意があり、1000バイト以内に収まる', () => {
  assert.match(V280.notice, /予備時間は自動取引専用で、引き出せません。よく考えて入れてください/);
  assert.ok(Buffer.byteLength(V280.notice, 'utf8') <= 1000);
});

test('休んでいる自動募集 (残り0) は街の募集一覧に出さず、自分の募集には出す (2.8.1)', () => {
  const { world, buyer, seller } = setup();
  reserve(world, buyer);
  shop(world, buyer.id).item[LEATHER - 1] = 10;
  const { order } = act(world, buyer, T0, (g, me) => createAutoOrder(g, me, { itemno: LEATHER, price: STD, keep: 10 }));
  const g = new Game(world, CFG, seededRng(1), T0 + 10);
  assert.equal(world.orders!.find((x) => x.id === order.id)!.left, 0, '足りているので休む');
  assert.ok(!ordersData(g, g.shopById(seller.id), {}).orders.some((x) => x.id === order.id), '街の一覧には出ない');
  assert.ok(!ordersData(g, undefined, { items: new Set([LEATHER]) }).orders.some((x) => x.id === order.id), '品で絞っても出ない');
  assert.ok(ordersData(g, g.shopById(buyer.id), { mine: true }).orders.some((x) => x.id === order.id), '自分の募集には出る');
});
