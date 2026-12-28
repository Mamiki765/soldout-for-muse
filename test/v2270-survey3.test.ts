// 第3回アンケートの小さな直し (2.27.0): digest を添えない行動・熟練の合計と減り・募集一覧の絞り込み
// This program is free software under the GNU GPL v2 or later. See LICENSE.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { meData, meText, ordersData } from '../src/api/views.js';
import { itemNoByName } from '../src/data/catalog.js';
import { createOrder } from '../src/engine/orders.js';
import { settleShop } from '../src/engine/period.js';
import type { Shop } from '../src/engine/types.js';
import { openTown, registerShop, startServer } from './helpers.js';

const T0 = 1_800_000_000;
const HERB = itemNoByName('薬草');
const LEATHER = itemNoByName('獣の革');

test('行動に "digest":false を付けると結果だけが返り、付けなければ digest も返る', async (t) => {
  const { base, server, app } = await startServer();
  t.after(() => server.close());
  const { auth, shopId } = await registerShop(base, '短いお店');
  const send = (body: unknown, json = true) =>
    fetch(`${base}/api/v1/actions${json ? '?format=json' : ''}`, { method: 'POST', headers: auth, body: JSON.stringify(body) });
  const comment = () => app.world.shops.find((s) => s.id === shopId)!.comment;
  type Reply = { results: { ok: boolean }[]; digest?: unknown; replayed?: number; ignored?: { keys: string[]; note: string } };

  const full = (await (await send({ actions: [{ type: 'comment', text: 'いち' }] })).json()) as Reply;
  assert.ok(full.digest, '付けなければ今までどおり');
  const short = (await (await send({ actions: [{ type: 'comment', text: 'に' }], digest: false })).json()) as Reply;
  assert.equal(short.results[0].ok, true);
  assert.equal('digest' in short, false);
  assert.equal(short.ignored, undefined, '読まなかった欄には数えない');
  assert.equal(comment(), 'に', '行動は行う');

  // 1件だけの形・文字版: 行動の結果の行だけ
  const text = await (await send({ type: 'comment', text: 'さん', digest: false }, false)).text();
  assert.match(text, /^OK comment: [^\n]*\n$/);

  // digest は返事の形の指定なので、送り直しで変えても同じ送信として扱う
  const body = { request_id: 'r1', actions: [{ type: 'comment', text: 'よん' }] };
  await send({ ...body, digest: false });
  const again = (await (await send(body)).json()) as Reply;
  assert.equal(again.replayed, 1);
  assert.ok(again.digest);

  // 行動の中に書いたら効かないので、書く場所を知らせる
  const wrong = (await (await send({ actions: [{ type: 'comment', text: 'ご', digest: false }] })).json()) as Reply;
  assert.ok(wrong.digest);
  assert.deepEqual(wrong.ignored?.keys, ['digest']);
  assert.match(wrong.ignored!.note, /actions の外/);
});

test('熟練の合計は /me の文字版にも出て、決算の出来事には減る前と後の合計が出る', () => {
  const { g, shops: [dt, fresh] } = openTown({ now: T0, shops: [['a', '熟練の店'], ['b', '始めたての店']], each: { money: 1_000_000 } });
  const total = (s: Shop) => Object.values(s.exp).reduce((a, b) => a + b, 0);
  dt.exp = { [HERB]: 905, [LEATHER]: 640 };
  fresh.exp = {};
  const d = meData(g, dt);
  assert.match(meText(d), new RegExp(`^熟練の合計${d.exp_total}% `, 'm'));
  assert.doesNotMatch(meText(meData(g, fresh)), /熟練の合計/, '熟練が無ければ出さない');

  const before = total(dt);
  settleShop(g, dt, T0, 1);
  settleShop(g, fresh, T0, 2);
  assert.ok(total(dt) < before, '決算で熟練は減る');
  const line = (s: Shop) => g.newLogs.filter((l) => l.from === s.id && l.msg.startsWith('決算:')).map((l) => l.msg);
  assert.equal(line(dt).length, 1, '出来事の行は増やさない');
  const m = /熟練は合計([\d.]+)%から([\d.]+)%に下がりました/.exec(line(dt)[0])!;
  assert.deepEqual([m[1], m[2]].map((x) => Math.round(Number(x) * 10)), [before, total(dt)]);
  assert.doesNotMatch(line(fresh)[0], /熟練/);
});

test('募集の一覧は、ほかの店の分だけ・自分の倉庫にある品だけに絞れる', () => {
  const { g, shops: [me, other] } = openTown({ now: T0, shops: [['a', '見る店'], ['b', '募集の店']], each: { money: 10_000_000, showcasecount: 4 } });
  const post = (dt: Shop, itemno: number) => createOrder(g, dt, { itemno, price: g.items[itemno].price, count: 5, hours: 24 }).id;
  const mine = post(me, HERB);
  const herb = post(other, HERB);
  const leather = post(other, LEATHER);
  me.item[HERB - 1] = 3;
  me.item[LEATHER - 1] = 0;
  const ids = (opt: Parameters<typeof ordersData>[2]) => ordersData(g, me, opt).orders.map((o) => o.id).sort((a, b) => a - b);
  assert.deepEqual(ids({}), [mine, herb, leather]);
  assert.deepEqual(ids({ others: true }), [herb, leather]);
  assert.deepEqual(ids({ have: true }), [herb], '自分の募集は、品を持っていても出さない');
  assert.deepEqual(ids({ have: true, items: new Set([LEATHER]) }), []);
});

test('/orders の have と others は URL で指定でき、mine とは一緒に使えない', async (t) => {
  const { base, server, app } = await startServer();
  t.after(() => server.close());
  const me = await registerShop(base, '見る店', 'a');
  const other = await registerShop(base, '募集の店', 'b');
  const { g } = app['game']();
  const buyer = g.shopById(other.shopId)!;
  buyer.money = 10_000_000;
  createOrder(g, buyer, { itemno: LEATHER, price: g.items[LEATHER].price, count: 5, hours: 24 });
  const get = (q: string) => fetch(`${base}/api/v1/orders?format=json&${q}`, { headers: me.auth });
  const count = async (q: string) => ((await (await get(q)).json()) as { orders: unknown[] }).orders.length;
  g.shopById(me.shopId)!.item[LEATHER - 1] = 0;
  assert.equal(await count('others=1'), 1);
  assert.equal(await count('have=1'), 0);
  g.shopById(me.shopId)!.item[LEATHER - 1] = 1;
  assert.equal(await count('have=1'), 1);
  assert.equal((await get('mine=1&have=1')).status, 400);
});
