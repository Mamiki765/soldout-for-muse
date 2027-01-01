// SOLD OUT for Muse — 2.30.0 固定家具の「代わりに納められる品」の決まり (リカさん 2027-01-01)。
// 1個ぶんずつ置き換えられ、元の品と混ぜられる。半端な数は受け取らず、店は損をしない。
// This program is free software under the GNU GPL v2 or later. See LICENSE.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { BASE_ITEMS } from '../src/data/catalog.js';
import { findHomeData, findHomeText } from '../src/api/find.js';
import { fixedData, fixedInProgress, planUpgrade } from '../src/home/furniture.js';
import { RANK_ALTS, RANK_ITEMS } from '../src/home/fixed.js';
import { registerShop, startServer } from './helpers.js';

const T0 = 1_800_000_000;
const ALT = RANK_ALTS[0];
const LEVEL = RANK_ITEMS[ALT.design].findIndex((list) => list.some(([w]) => w === ALT.want));
const COUNT = RANK_ITEMS[ALT.design][LEVEL].find(([w]) => w === ALT.want)![1];

/** 代わりの品があるランクの手前まで上げた店。done = もう納めた元の品 */
async function room(done = 0) {
  const s = await startServer({ clock: () => T0 });
  const a = await registerShop(s.base, '鏡台の店', 'kagami');
  const { g } = s.app.game();
  const me = g.shops.find((x) => x.id === a.shopId)!;
  const som = s.store.ownerByShop(me.id)!.som;
  s.store.putHomeFixed(som, ALT.design, LEVEL, 0, JSON.stringify(done ? { [ALT.want]: done } : {}));
  me.item[ALT.want - 1] = 0;
  me.item[ALT.item - 1] = 0;
  const data = () => fixedData(s.store, som).find((f) => f.id === ALT.design)!;
  const need = () => data().needs.find((n) => n.item === ALT.want)!;
  const give = (item: number, count: number) => {
    const plan = planUpgrade(s.store, som, { action: 'contribute', id: ALT.design, item, count }, me, g);
    plan.pay();
    plan.write();
  };
  return { s, g, me, som, data, need, give, close: () => s.server.close() };
}

test('代わりの品は、置き換える品が納品リストにあり、他店から買える品で、同じランクのほかの行と重ならない', () => {
  for (const a of RANK_ALTS) {
    const lists = RANK_ITEMS[a.design].filter((list) => list.some(([w]) => w === a.want));
    assert.ok(lists.length, `${a.design} ${a.want}`);
    for (const list of lists) assert.ok(!list.some(([w]) => w === a.item), '同じ品が2つの行に当たらない');
    assert.ok(Number.isInteger(a.per) && a.per > 1 && a.per <= BASE_ITEMS[a.item].limit, '1個ぶんを一度に持てる');
    assert.ok(a.per * BASE_ITEMS[a.item].price >= BASE_ITEMS[a.want].price, '元の品より安い近道にしない');
  }
});

test('前に納めた元の品はそのまま数え、残りを代わりの品と混ぜて納めきれる', async () => {
  const r = await room(1);
  try {
    const { me } = r;
    assert.equal(r.need().left, COUNT - 1);
    me.item[ALT.want - 1] = 1;
    me.item[ALT.item - 1] = (COUNT - 2) * ALT.per + 1;
    r.give(ALT.item, ALT.per);
    assert.equal(r.need().left, COUNT - 2, '1個ぶん進む');
    assert.equal(r.need().alt!.left, (COUNT - 2) * ALT.per);
    assert.ok(r.g.newLogs.some((l) => l.from === me.id && l.msg.includes(BASE_ITEMS[ALT.item].name) && l.msg.includes(`${BASE_ITEMS[ALT.want].name}1個ぶん`)));
    r.give(ALT.want, 1);
    r.give(ALT.item, r.need().alt!.left);
    assert.equal(r.need().left, 0);
    assert.equal(me.item[ALT.item - 1], 1, '使ったのは納めた数だけ');
    assert.ok(!r.data().accepts.some((m) => m.item === ALT.item || m.item === ALT.want), '納めきったら受け取らない');
    for (const n of r.data().needs.filter((x) => x.left > 0)) {
      me.item[(n.item as number) - 1] = n.left;
      r.give(n.item as number, n.left);
    }
    const f = r.data();
    assert.equal(f.progress, f.target);
    assert.equal(r.s.store.homeFixed(r.som).find((x) => x.design === ALT.design)!.progress, f.target, '保存する額も目安と同じ');
    me.moneystock = f.fee;
    const plan = planUpgrade(r.s.store, r.som, { action: 'upgrade', id: ALT.design, rank: LEVEL + 1 }, me, r.g);
    plan.pay();
    plan.write();
    assert.equal(r.data().rank, LEVEL + 1);
  } finally { r.close(); }
});

test('半端な数・残りより多い数・手持ちより多い数は断り、品も納めた数も変わらない', async () => {
  const r = await room();
  try {
    const stock = COUNT * ALT.per + ALT.per;
    r.me.item[ALT.item - 1] = stock;
    for (const n of [1, ALT.per - 1, ALT.per + 1]) assert.throws(() => r.give(ALT.item, n), new RegExp(`${ALT.per}の倍数`));
    assert.throws(() => r.give(ALT.item, stock), /残りの数以下/);
    r.me.item[ALT.item - 1] = ALT.per - 1;
    assert.throws(() => r.give(ALT.item, ALT.per), /在庫が足りません/);
    assert.equal(r.me.item[ALT.item - 1], ALT.per - 1);
    assert.equal(r.need().delivered, 0);
  } finally { r.close(); }
});

test('代わりの品は、置き換える品の無いランクでは1個ずつのふつうの品のまま', async () => {
  const r = await room();
  try {
    const level = RANK_ITEMS[ALT.design].findIndex((list) => list.some(([w]) => w === ALT.item));
    assert.ok(level >= 0);
    r.s.store.putHomeFixed(r.som, ALT.design, level, 0, '{}');
    assert.equal(r.data().accepts.find((m) => m.item === ALT.item)!.per, undefined);
    r.me.item[ALT.item - 1] = 1;
    r.give(ALT.item, 1);
    assert.equal(r.data().needs.find((n) => n.item === ALT.item)!.delivered, 1);
  } finally { r.close(); }
});

test('足りない品の買い物と digest でも代わりの品が分かり、買い物の総計には入れない', async () => {
  const r = await room(1);
  try {
    r.me.item[ALT.item - 1] = 1;
    const d = findHomeData(r.g, r.me, [r.data()]);
    const row = d.housing[0].items.find((x) => x.item === ALT.want)!;
    assert.ok('alt' in row);
    assert.equal(row.alt.need, (COUNT - 1) * ALT.per);
    assert.equal(row.alt.want, row.alt.need - 1, '手持ちを引く');
    assert.equal(d.total.cost, d.housing[0].items.reduce((n, x) => n + x.cost, 0));
    assert.match(findHomeText(d), new RegExp(`代わりに ${ALT.item} `));
    r.me.item[ALT.want - 1] = COUNT;
    assert.ok(findHomeData(r.g, r.me, [r.data()]).housing[0].items.every((x) => !('alt' in x)), '元の品が足りていれば出さない');
    assert.equal(fixedInProgress(r.s.store, r.som)[0].left.find((x) => x.item === ALT.want)!.alt!.item, ALT.item);
  } finally { r.close(); }
});
