// 住民 (NPC) の注文と、独占販売のいいね (2.27.0) の決まり。
// This program is free software under the GNU GPL v2 or later. See LICENSE.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { balanceWord, supplyShopsWord, supplyWord } from '../src/api/views.js';
import { DEFAULT_CONFIG as cfg } from '../src/config.js';
import { BASE_ITEMS, itemNoByName } from '../src/data/catalog.js';
import { carryOver } from '../src/engine/carry.js';
import { Game } from '../src/engine/game.js';
import { likeData, standardLikes } from '../src/engine/likes.js';
import { deliverNpc, NPC_GOODS, NPC_ORDER_RULES, npcCandidates, npcDeliverable, npcFilled, npcOrders, npcSlots, refillNpcOrders } from '../src/engine/npc-orders.js';
import { createOrder } from '../src/engine/orders.js';
import { startRest } from '../src/engine/rest.js';
import { seededRng } from '../src/engine/rng.js';
import { noteSoloSale, settleSolo, SOLO_ITEMS, SOLO_RULES, soloOpen } from '../src/engine/solo-likes.js';
import { turnProc } from '../src/engine/turn.js';
import type { Shop, World } from '../src/engine/types.js';
import { openTown, partyToken, startServer } from './helpers.js';

const T0 = 1_800_000_000;
const R = NPC_ORDER_RULES;
const names = (n: number) => Array.from({ length: n }, (_, i) => ['n' + i, 'お店' + i] as const);
const town = (n: number) => {
  const t = openTown({ now: T0, shops: names(n), each: { money: 10_000_000 }, config: { couponTime: 0 }, enter: true });
  refillNpcOrders(t.g);
  return t;
};
const later = (w: World, now: number) => new Game(w, cfg, seededRng(3), now);
/** 注文の品を、所持上限まで持たせる */
const stock = (g: Game, dt: Shop) => npcOrders(g).forEach((o) => { dt.item[o.item - 1] = g.items[o.item].limit; });

test('枠は店の数で決まり、いつも埋まっている。1件は所持上限以内、単価と期限は決めた幅の中', () => {
  for (const n of [1, R.shopsPerSlot, R.shopsPerSlot + 1]) {
    const { g } = town(n);
    assert.equal(npcOrders(g).length, npcSlots(g));
    assert.equal(npcSlots(g), Math.ceil(n / R.shopsPerSlot));
  }
  const { g } = town(R.shopsPerSlot * 5);
  for (const o of npcOrders(g)) {
    const std = g.items[o.item].price;
    assert.ok(o.count >= 1 && o.count <= g.items[o.item].limit);
    assert.ok(o.price >= Math.floor(std * R.minPercent / 100) && o.price <= Math.ceil(std * R.maxPercent / 100));
    assert.ok(o.expires - T0 >= cfg.oneDayTime * R.minPeriods && o.expires - T0 <= cfg.oneDayTime * R.maxPeriods);
    assert.match(o.name, /\(NPC\)$/);
  }
});

test('注文の品は、ほかの品の材料に使われない完成品だけ', () => {
  const used = new Set(BASE_ITEMS.flatMap((it) => (it?.uses ?? []).flatMap((u) => u.use.filter((l) => l.item_no !== it.no).map((l) => l.item_no))));
  const all = Object.values(NPC_GOODS).flat();
  assert.equal(new Set(all).size, all.length, '同じ品を2つの職に書かない');
  for (const no of all) {
    assert.ok(BASE_ITEMS[no].price > 0, BASE_ITEMS[no].name);
    assert.ok(!used.has(no), `${BASE_ITEMS[no].name} は材料に使われる`);
  }
});

test('プレイヤーがまとまった数を募集している品は出さない。少しだけなら出す', () => {
  const { g, shops: [buyer] } = town(2);
  const item = NPC_GOODS.leather[0];
  const has = () => npcCandidates(g).some((c) => c.item === item);
  assert.ok(has());
  createOrder(g, buyer, { itemno: item, count: 1, price: g.items[item].price, hours: 24 });
  const o = g.world.orders![0];
  o.left = Math.ceil(R.yieldStd / g.items[item].price) - 1;
  assert.ok(has());
  o.left++;
  assert.ok(!has());
  o.expires = g.now;
  assert.ok(has(), '期限の切れた募集は数えない');
});

test('出やすさは、職の店の数に比例し、同じ職の中では1件の額が高いほどまれ', () => {
  const { g, shops } = town(6);
  const sum = (job: string) => npcCandidates(g).filter((c) => NPC_GOODS[job].includes(c.item)).reduce((a, c) => a + c.weight, 0);
  const deco1 = (n: number) => { shops.forEach((s, i) => { s.job = i < n ? 'deco' : 'drug'; }); return sum('deco'); };
  assert.ok(Math.abs(deco1(4) / deco1(2) - 2) < 1e-9, '同じ職の店が2倍なら2倍');
  assert.ok(sum('sword') > 0, '店が無い職の品も出る');
  const deco = npcCandidates(g).filter((c) => NPC_GOODS.deco.includes(c.item)).sort((a, b) => g.items[a.item].price - g.items[b.item].price);
  assert.ok(deco[0].weight > deco[deco.length - 1].weight);
});

test('高い品しか無い職は、店の数が同じでも、安い品のある職より出にくい', () => {
  const { g, shops } = town(2);
  shops[0].job = 'book';
  shops[1].job = 'deco';
  const value = (no: number) => g.items[no].price * Math.max(1, Math.min(g.items[no].limit, Math.round(R.targetStd / g.items[no].price)));
  assert.ok(Math.min(...NPC_GOODS.book.map(value)) > R.targetStd * 2, '本はどれも高い');
  const sum = (job: string) => npcCandidates(g).filter((c) => NPC_GOODS[job].includes(c.item)).reduce((a, c) => a + c.weight, 0);
  assert.ok(sum('book') < sum('deco') / 2);
  assert.ok(sum('book') > 0);
});

test('納めると代金・税・いいねが入り、すぐ次の注文が入る', () => {
  const { g, shops: [dt] } = town(1);
  stock(g, dt);
  const [o] = npcOrders(g);
  const before = { stock: dt.item[o.item - 1], safe: dt.moneystock, sale: dt.saletoday, time: dt.time };
  assert.deepEqual(npcDeliverable(g, dt).map((x) => x.id), [o.id]);
  deliverNpc(g, dt, o.id);
  assert.equal(dt.item[o.item - 1], before.stock - o.count);
  assert.equal(dt.saletoday - before.sale, o.count * o.price);
  const got = dt.moneystock - before.safe;
  assert.ok(got > 0 && got <= o.count * o.price);
  assert.ok(dt.time > before.time, '時間がかかる');
  const likes = String(standardLikes(g.items[o.item].price, o.count));
  assert.equal(likeData(g, dt).total, likes);
  assert.equal(likeData(g, dt).period, likes, '今期の納品いいねに入る');
  assert.equal(npcOrders(g).length, npcSlots(g));
  assert.ok(!npcOrders(g).some((x) => x.id === o.id));
});

test('1店主1期の件数まで。店ごとに数え、決算で戻る。ほかの店は続けて納められる', () => {
  const { world, g, shops: [a, b] } = town(2);
  const one = (game: Game, dt: Shop) => { stock(game, dt); return deliverNpc(game, dt, npcOrders(game)[0].id); };
  for (let i = 0; i < R.perPeriod; i++) one(g, a);
  assert.equal(npcFilled(g, a), R.perPeriod);
  assert.throws(() => one(g, a), /上限/);
  assert.deepEqual(npcDeliverable(g, a), []);
  one(g, b);
  const next = later(world, g.nextPeriodTime() + 1);
  assert.equal(npcFilled(next, a), 0);
  refillNpcOrders(next);
  one(next, a);
});

test('納められないときは何も変わらない (在庫不足・一部だけ・大事なもの・期限切れ)', () => {
  const { world, g, shops: [dt] } = town(1);
  const [o] = npcOrders(g);
  const same = (game: Game, why: RegExp, count?: number) => {
    const before = JSON.stringify(world);
    assert.throws(() => deliverNpc(game, dt, o.id, count), why);
    assert.equal(JSON.stringify(world), before);
  };
  same(g, /在庫が足りません/);
  stock(g, dt);
  same(g, /全部/, o.count - 1);
  dt.keep = [o.item];
  same(g, /大事なもの|★/);
  dt.keep = [];
  assert.equal(npcOrders(later(world, o.expires)).length, 0);
});

test('期限が来ると次が入る。長く空いても枠の数だけで、読み直しても入れ替わらない', () => {
  const { world, g } = town(R.shopsPerSlot * 2);
  const ids = npcOrders(g).map((o) => o.id);
  const again = later(structuredClone(world), T0 + 1);
  refillNpcOrders(again);
  assert.deepEqual(npcOrders(again).map((o) => o.id), ids);
  const far = later(world, T0 + cfg.oneDayTime * 20);
  const seq = world.orderSeq!;
  refillNpcOrders(far);
  assert.equal(npcOrders(far).length, npcSlots(far));
  assert.equal(world.orderSeq! - seq, npcSlots(far), '過ぎた期のぶんは作らない');
  assert.ok(npcOrders(far).every((o) => !ids.includes(o.id) && o.created === far.now));
});

test('HTTP: 一覧に出て deliver で納められ、建て直しても件数は戻らない。店の募集とは混ぜられない', async (t) => {
  let now = T0;
  const s = await startServer({ clock: () => now, ratePerMinute: 10_000 });
  t.after(() => s.server.close());
  const auth = { authorization: 'Bearer ' + partyToken('npc') };
  let n = 0;
  const open = async () => {
    const r = await fetch(`${s.base}/api/v1/register?format=json`, { method: 'POST', headers: auth, body: JSON.stringify({ name: `np${++n}`, shopname: `注文の店${n}`, tavern: false }) });
    assert.equal(r.status, 201);
    return ((await r.json()) as { shop_id: number }).shop_id;
  };
  const list = async () => (await (await fetch(`${s.base}/api/v1/orders?format=json`, { headers: auth })).json()) as {
    npc_orders: { id: number; item: number; count: number; have: number }[]; today: { npc_filled: number; npc_max: number };
  };
  const act = async (body: unknown) => {
    const r = await fetch(`${s.base}/api/v1/actions?format=json`, { method: 'POST', headers: auth, body: JSON.stringify({ actions: [body] }) });
    return ((await r.json()) as { results: { ok: boolean; msg: string[] }[] }).results[0];
  };
  const id = await open();
  now += cfg.updateTime + 1;
  await fetch(`${s.base}/api/v1/digest`, { headers: auth });
  const give = (shop: number, item: number, count: number) => { s.app.world.shops.find((x) => x.id === shop)!.item[item - 1] = count; };
  const [o] = (await list()).npc_orders;
  assert.ok(o);
  give(id, o.item, o.count);
  assert.equal((await list()).npc_orders[0].have, o.count);
  assert.match(await (await fetch(`${s.base}/api/v1/digest`, { headers: auth })).text(), new RegExp(`住民の注文 今納められる.*#${o.id}`));
  assert.equal((await act({ type: 'deliver', items: [{ order: o.id }, { order: o.id + 1, count: 1 }] })).ok, false);
  assert.equal((await act({ type: 'deliver', order: o.id })).ok, true);
  assert.equal((await list()).today.npc_filled, 1);
  assert.equal((await act({ type: 'close', confirm: 'closeshop' })).ok, true);
  await open();
  assert.equal((await list()).today.npc_filled, 1, '建て直しても続きから');
  assert.match(await (await fetch(`${s.base}/api/v1/orders`, { headers: auth })).text(), /# 住民の注文/);
});

// ---- 独占販売のいいね ----

const SOLO = itemNoByName('短剣');

/** 店 i に品を並べて、時間を進める */
function sell(count: number, sellers: number[], hours = 6) {
  const { world, shops } = openTown({ now: T0, shops: names(count), each: { money: 10_000_000 } });
  for (const i of sellers) {
    const dt = shops[i];
    dt.item[SOLO - 1] = BASE_ITEMS[SOLO].limit;
    dt.showcase[0] = SOLO;
    dt.price[0] = BASE_ITEMS[SOLO].price;
  }
  const g = later(world, T0 + hours * 3600);
  turnProc(g);
  return { world, g, shops };
}

test('自分だけが並べている品が客に売れたぶんだけ数える。何番目の店でも同じで、2店が並べていれば付かない', () => {
  for (const i of [0, 2]) {
    const { shops } = sell(3, [i]);
    const sold = shops[i].itemtoday[SOLO] ?? 0;
    assert.ok(sold > 0, '客に売れている');
    assert.equal(shops[i].soloSales, sold * BASE_ITEMS[SOLO].price);
  }
  const { shops } = sell(3, [0, 2]);
  assert.ok(shops.some((s) => (s.itemtoday[SOLO] ?? 0) > 0));
  assert.ok(shops.every((s) => s.soloSales === undefined));
});

test('対象でない品は、独占でも付かない', () => {
  const { g, shops: [dt] } = openTown({ now: T0 });
  const no = itemNoByName('家具カタログ引換券');
  g.items[no].listshops = 1;
  noteSoloSale(g, dt, no, 1);
  assert.equal(dt.soloSales, undefined);
  for (const x of SOLO_ITEMS) assert.ok(BASE_ITEMS[x].price > 0 && BASE_ITEMS[x].popular > 0 && !(BASE_ITEMS[x].flag ?? '').includes('s'));
});

test('決算で1回だけ、上限まで。所持と累計に入り、今期の納品いいね (順位) には入らない', () => {
  const { g, shops: [a, b] } = openTown({ now: T0, shops: names(2) });
  a.soloSales = 1000;
  b.soloSales = Number.MAX_SAFE_INTEGER / 100;
  for (const s of [a, b]) settleSolo(g, s, T0);
  assert.equal(likeData(g, a).balance, String(Math.floor(1000 * SOLO_RULES.percent / 100)));
  assert.equal(likeData(g, b).total, String(SOLO_RULES.perPeriod));
  assert.equal(likeData(g, a).period, '0');
  assert.equal(likeData(g, a).month, '0');
  const before = likeData(g, a).balance;
  settleSolo(g, a, T0);
  assert.equal(likeData(g, a).balance, before);
});

test('上限は店主×期。改装で受け取って閉店し、同じ期に建て直しても続きから。次の期には戻る', () => {
  const { g, shops: [from, to] } = openTown({ now: T0, shops: names(2) });
  const much = (SOLO_RULES.perPeriod * 100 * 0.6) / SOLO_RULES.percent;
  from.soloSales = much;
  settleSolo(g, from, T0);
  const first = BigInt(likeData(g, from).total);
  assert.ok(first > 0n && first < BigInt(SOLO_RULES.perPeriod));
  carryOver(g, to, from);
  to.soloSales = much;
  const end = g.nextPeriodTime();
  settleSolo(g, to, end);
  assert.equal(first + BigInt(likeData(g, to).total), BigInt(SOLO_RULES.perPeriod));
  const before = BigInt(likeData(g, to).total);
  to.soloSales = much;
  settleSolo(g, to, end + cfg.oneDayTime);
  assert.equal(BigInt(likeData(g, to).total) - before, first);
});

test('決算を通るといいねになり、次の期に持ち越さない。改装に入るとその場で付く', () => {
  const { world, g, shops: [dt] } = sell(1, [0]);
  assert.ok(dt.soloSales! > 0);
  dt.item[SOLO - 1] = 0;
  const next = later(world, g.nextPeriodTime() + 1);
  turnProc(next);
  assert.equal(dt.soloSales, undefined);
  assert.ok(BigInt(likeData(next, dt).total) > 0n);

  const r = sell(1, [0]);
  startRest(r.g, r.shops[0], 1, '', true);
  assert.equal(r.shops[0].soloSales, undefined);
  assert.ok(BigInt(likeData(r.g, r.shops[0]).total) > 0n);
});

test('需給の言葉: 独占可は、どの店にも無い対象の品だけ。店の数は並んでいるときだけ添える', () => {
  const other = itemNoByName('家具カタログ引換券');
  assert.ok(soloOpen(SOLO, 0) && !soloOpen(SOLO, 1) && !soloOpen(other, 0));
  assert.equal(supplyWord(SOLO, 10, 0), '不足(独占可)');
  assert.equal(supplyWord(SOLO, 10, 1), balanceWord(10));
  assert.equal(supplyShopsWord(SOLO, 100, 8), '均衡(8軒陳列中)');
  assert.equal(supplyShopsWord(SOLO, 10, 0), '不足(独占可)');
});

test('需給の言葉: 住民が買わない品は、並んでいてもいなくても「住民には売れない」で、独占可は付かない', () => {
  const none = BASE_ITEMS.filter((it) => it && !it.popular).map((it) => it.no);
  assert.ok(none.includes(itemNoByName('禁断の書')));
  for (const no of none) {
    for (const per of [0, 10, 100, 1000]) {
      assert.equal(supplyWord(no, per, 0), '住民には売れない');
      assert.equal(supplyShopsWord(no, per, 2), '住民には売れない(2軒陳列中)');
    }
    assert.ok(!soloOpen(no, 0));
    assert.ok(!Object.values(NPC_GOODS).flat().includes(no), '住民の注文にも出ない');
  }
  assert.equal(supplyWord(SOLO, 0, 0), '不足(独占可)', '需給値0 (まだ並んでいない) は需要なしではない');
});
