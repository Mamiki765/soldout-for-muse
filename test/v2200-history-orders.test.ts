// 2.20.0: 自分の店の期ごとの記録・募集に届いた知らせ・締まった募集の理由・休んでいる自動募集への納品
// This program is free software under the GNU GPL v2 or later. See LICENSE.

import { test } from 'node:test';
import assert from 'node:assert/strict';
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

test('募集に届いた知らせ (order_arrived): どのプリセットにも出ず、on で足した店に募集ごとに1回', async () => {
  const { s, buyer, seller, act, get } = await twoShops();
  try {
    const free = () => ((s.app as any).world.orderStats.pairs = {}); // 同じ店へは1期1セットなので、続けて納められるように
    const deliver = async () => { free(); assert.match(await act(seller.auth, { type: 'deliver', order: 1, count: 1 }), /^OK/); };
    let seen = '';
    /** 新着の order_arrived の文 (番犬と同じく、前の印を渡して読む) */
    const poll = async (): Promise<string[]> => {
      const r = await get(buyer.auth, `/peek?format=json&full=1&seen=${seen}`);
      seen = r.headers.get('x-cursor') ?? '';
      return ((await r.json()) as any).new.filter((x: any) => x.type === 'order_arrived').map((x: any) => x.msg);
    };
    await act(buyer.auth, { type: 'order', item: LEATHER, price: STD, count: 10, hours: 24 });
    await deliver();
    for (const mode of ['save', 'normal', 'power']) {
      await act(buyer.auth, { type: 'alerts', mode });
      assert.deepEqual(await poll(), [], mode);
    }
    await act(buyer.auth, { type: 'alerts', mode: 'save', on: ['order_arrived'] });
    assert.match((await poll()).join(), /^募集#1に獣の革が届いています \(1\/10/);
    await deliver();
    assert.deepEqual(await poll(), [], '続けて届いても知らせない');
    free();
    assert.match(await act(seller.auth, { type: 'deliver', order: 1, count: 8 }), /^OK/);
    assert.deepEqual(await poll(), [], '知らせた募集が集め終わっても、もう一度は知らせない');

    // 1回の納品で集め終わると、募集は見回りの前に無くなっている。それでも1回は知らせる (Ultra の指摘)
    await act(buyer.auth, { type: 'order', item: LEATHER, price: STD, count: 1, hours: 24 });
    free();
    assert.match(await act(seller.auth, { type: 'deliver', order: 2, count: 1 }), /^OK/);
    assert.match((await poll()).join(), /^募集#2.*獣の革.*1\/1/);
    assert.deepEqual(await poll(), []);

    // 締まった知らせ (order_closed) も受け取る店には、同じことを2つ出さない
    await act(buyer.auth, { type: 'alerts', on: ['order_arrived', 'order_closed'] });
    await act(buyer.auth, { type: 'order', item: LEATHER, price: STD, count: 1, hours: 24 });
    free();
    await act(seller.auth, { type: 'deliver', order: 3, count: 1 });
    const d = (await (await get(buyer.auth, '/peek?format=json')).json()) as any;
    assert.deepEqual(d.alerts.filter((x: any) => x.msg.startsWith('募集#3')).map((x: any) => x.type), ['order_closed']);
  } finally {
    s.server.close();
  }
});

test('order_arrived: 再掲された募集は、番号が同じでも、次の回の1個目でまた知らせる', async () => {
  const { s, buyer, seller, act, get, tick } = await twoShops();
  try {
    const w = (s.app as any).world;
    const deliver = async () => { w.orderStats.pairs = {}; assert.match(await act(seller.auth, { type: 'deliver', order: 1, count: 1 }), /^OK/); };
    let seen = '';
    const poll = async (): Promise<string[]> => {
      const r = await get(buyer.auth, `/peek?format=json&full=1&seen=${seen}`);
      seen = r.headers.get('x-cursor') ?? '';
      return ((await r.json()) as any).new.filter((x: any) => x.type === 'order_arrived').map((x: any) => x.msg);
    };
    await act(buyer.auth, { type: 'alerts', on: ['order_arrived'] });
    await act(buyer.auth, { type: 'order', item: LEATHER, price: STD, count: 10, hours: 2, renew: 'forever' });
    await deliver();
    assert.equal((await poll()).length, 1);
    tick(2 * 3600 + 60);
    // 知らせたあと、見回りをはさまずに再掲され、次の回の1個目が届く (Ultra の指摘)
    await deliver();
    assert.equal(w.orders[0].count, 9, '再掲された');
    assert.equal((await poll()).length, 1, '番号が同じでも、次の回は別に知らせる');
    tick(2 * 3600 + 60);
    assert.deepEqual(await poll(), [], '期限が来てまだ街の計算が進んでいない間も、二重に知らせない');
    await get(seller.auth, '/digest');
    assert.equal(w.orders[0].id, 1);
    assert.equal(w.orders[0].count, 8, 'もう一度再掲された');
    assert.deepEqual(await poll(), [], '再掲しただけでは知らせない');
    await deliver();
    assert.equal((await poll()).length, 1, '再掲後の1個目');
    assert.deepEqual(await poll(), []);
    // 届いて、見回りの前に再掲された回も1度知らせる
    tick(2 * 3600 + 60);
    await deliver();
    tick(2 * 3600 + 60);
    await get(seller.auth, '/digest');
    assert.equal((await poll()).length, 1, '見回りの前に再掲された回');
  } finally {
    s.server.close();
  }
});

test('order_arrived: 再掲・満了・取り下げ・見回りの順番をどう混ぜても、届いた回ごとにちょうど1度知らせる', async () => {
  let reposted = 0; // 再掲をまたいで届いた募集 (混ざっていなければ、確かめたことにならない)
  for (const withClosed of [false, true]) {
    for (let run = 1; run <= 6; run++) {
      const rng = seededRng(run * 7919);
      const pick = (n: number) => Math.floor(rng.next() * n);
      const { s, buyer, seller, act, get, tick } = await twoShops();
      try {
        const world = () => (s.app as any).world; // 断られた行動のあとは作り直されるので、毎回取り直す
        const mine = () => world().orders.filter((o: any) => o.shop === buyer.shopId);
        const rounds = new Map<number, Set<number>>(); // 募集 → 1個でも届いた回
        const told = new Map<number, number>(); // 募集 → 知らせた回数
        let seen = '';
        const trail: string[] = [];
        const poll = async () => {
          const r = await get(buyer.auth, `/peek?format=json&full=1&seen=${seen}`);
          seen = r.headers.get('x-cursor') ?? '';
          const fresh = ((await r.json()) as any).new as { type: string; msg: string }[];
          const idOf = (x: { msg: string }) => Number(/^募集#(\d+)/.exec(x.msg)![1]);
          for (const x of fresh.filter((x) => x.type === 'order_arrived')) told.set(idOf(x), (told.get(idOf(x)) ?? 0) + 1);
          // 締まった知らせも受け取る店では、まだ知らせていない回が締まったら、そちらで1度と数える
          for (const x of fresh.filter((x) => x.type === 'order_closed' && /届いた[1-9]/.test(x.msg))) {
            if ((told.get(idOf(x)) ?? 0) < (rounds.get(idOf(x))?.size ?? 0)) told.set(idOf(x), (told.get(idOf(x)) ?? 0) + 1);
          }
          for (const [id, r] of rounds) assert.equal(told.get(id) ?? 0, r.size, `closed=${withClosed} run=${run} 募集#${id}: ${trail.join(' ')}`);
        };
        await act(buyer.auth, { type: 'alerts', mode: 'power', on: ['order_arrived'], off: withClosed ? [] : ['order_closed'] });
        for (let step = 0; step < 60; step++) {
          (s.app as any).buckets.clear(); // 1分あたりの回数の上限に当たらないように
          edit(s, (find) => {
            for (const x of [buyer, seller]) Object.assign(find(x.shopId), { money: 5_000_000, time: 0 });
            find(seller.shopId).item[LEATHER - 1] = 100;
            find(buyer.shopId).item[LEATHER - 1] = 0;
          });
          if (world().orderStats) Object.assign(world().orderStats, { pairs: {}, filled: {}, posted: {} });
          const k = pick(10);
          if (k < 2 || !mine().length) {
            const renew = [{}, { renew: 'extend' }, { renew: 'repost', repeat: 2 }, { renew: 'forever' }][pick(4)];
            trail.push('出す');
            await act(buyer.auth, { type: 'order', item: LEATHER, price: STD, count: 1 + pick(4), hours: 1 + pick(3), ...renew });
          } else if (k < 6) {
            await get(seller.auth, '/digest'); // 期限の処理を済ませてから、どの回に届くかを控える
            const o = mine()[pick(mine().length || 1)];
            if (!o) continue;
            const { id, created, left } = o;
            const r = await act(seller.auth, { type: 'deliver', order: id, count: 1 + pick(left) });
            trail.push(`納品#${id}`);
            assert.match(r, /^OK/);
            rounds.set(id, (rounds.get(id) ?? new Set()).add(created));
          } else if (k < 8) {
            const h = 1 + pick(4);
            trail.push(`${h}時間`);
            tick(h * 3600);
            if (pick(2)) await get(seller.auth, '/digest');
          } else if (k === 8) {
            // 自分の取り下げは返事で届いた数が分かるので知らせない。先に見回っておき、そのあと二重にならないことを見る
            await get(seller.auth, '/digest');
            await poll();
            const o = mine()[0];
            if (o) assert.match(await act(buyer.auth, { type: 'cancel_order', order: o.id }), /^OK/);
            trail.push('取り下げ');
          } else {
            // 決算の支払いが足りないときの緊急の取り下げ
            trail.push('緊急');
            await get(seller.auth, '/digest');
            const now = (await (await get(buyer.auth, '/peek?format=json')).json() as any).as_of;
            const g = new Game(world(), DEFAULT_CONFIG, rng, now);
            const dt = g.shopById(buyer.shopId)!;
            cancelOrdersToPay(g, dt, dt.money + dt.moneystock + 1);
          }
          if (pick(3) === 0) await poll();
        }
        await poll();
        reposted += [...rounds.values()].filter((r) => r.size > 1).length;
      } finally {
        s.server.close();
      }
    }
  }
  assert.ok(reposted > 0);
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
