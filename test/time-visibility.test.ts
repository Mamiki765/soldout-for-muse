// SOLD OUT for Muse — 持ち時間を使う前・使った後に見えるようにする (2.1.1)
// 決まり: 結果の cost と left は実際に動いた持ち時間・クーポン・資金と合う。時間のかからない行動は 0。
// 引き出しの時間の目安は deposit が実際に使う時間と同じ。買い取り募集は棚で買うのと同じ時間 (ソファも効く)。
// 時間の長い取引を少なめに買ったときだけ「まとめて買えた」を添える。
// This program is free software under the GNU GPL v2 or later. See LICENSE.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_CONFIG } from '../src/config.js';
import { MAX_ITEM } from '../src/data/catalog.js';
import { BUY_MORE_HINT_SECONDS, buy, deposit, editShowcase, enterShop, openShop } from '../src/engine/actions.js';
import { Game } from '../src/engine/game.js';
import { seededRng } from '../src/engine/rng.js';
import { newWorld } from '../src/engine/types.js';
import { digestData, digestText } from '../src/api/views.js';
import { startServer, registerShop } from './helpers.js';

const NOW = Date.UTC(2027, 0, 13, 3, 0, 0) / 1000; // 水曜

function setup() {
  const world = newWorld(NOW, MAX_ITEM);
  const g = new Game(world, DEFAULT_CONFIG, seededRng(1), NOW);
  const seller = openShop(g, { name: 'bob', shopname: 'ボブ商店' });
  const me = openShop(g, { name: 'alice', shopname: 'アリス商店' });
  const item = g.items.findIndex((it, i) => i > 0 && it && it.price >= 1200 && it.limit >= 10 && !it.flag?.includes('b'));
  enterShop(g, me, true);
  me.money = 10_000_000;
  return { world, g, seller, me, item };
}

test('買い取り募集の時間は、同じ単価で棚から1回買う時間と同じ (ソファの有無にかかわらず)', () => {
  const { g, me, item } = setup();
  const std = g.items[item].price;
  for (const sofa of [0, 3, 5]) {
    me.housingRanks = { ...(me.housingRanks ?? {}), sofa };
    for (const unit of [Math.floor(std / 4), std, std * 2]) {
      for (const num of [1, 30]) assert.equal(g.timeDeal(unit * num, item, num, me), g.buyTime(item, unit, false), `ソファ${sofa} 単価${unit} ${num}個`);
    }
  }
  me.housingRanks = { ...(me.housingRanks ?? {}), sofa: 0 };
  const without = g.timeDeal(std, item, 1, me);
  me.housingRanks = { ...(me.housingRanks ?? {}), sofa: 5 };
  assert.ok(g.timeDeal(std, item, 1, me) < without, 'ソファがあると短くなる');
});

test('引き出しの時間の目安は、実際に引き出したときに使う時間と同じ。額が多いほど長い', () => {
  const { g, me } = setup();
  me.money = 0;
  me.moneystock = 0;
  assert.deepEqual({ all: g.depositTime(me).all, amount: g.depositTime(me).all_amount }, { all: 0, amount: 0 }, '入金庫が空なら0');
  const d0 = digestData(g, me, { newMine: 0, newTown: 0, newChat: 0, newBbs: 0 });
  assert.equal(d0.moneystock_time, 0);
  assert.doesNotMatch(digestText(d0), /全額引出/, '空のときは digest に出さない');

  me.moneystock = 300_000;
  const small = g.depositTime(me);
  me.moneystock = 900_000;
  const big = g.depositTime(me);
  assert.ok(big.all > small.all, '額が多いほど長い');
  assert.ok(small.fixed > 0 && small.per_50000 > 0);
  const d = digestData(g, me, { newMine: 0, newTown: 0, newChat: 0, newBbs: 0 });
  assert.equal(d.moneystock_time, big.all);
  assert.match(digestText(d), /入金庫900000\(全額引出[0-9hm]+\)/);

  // 実際に全額引き出すと、目安どおりの時間を使う
  const before = g.usableTime(me);
  deposit(g, me, big.all_amount);
  assert.equal(before - g.usableTime(me), big.all);
});

test('時間の長い取引を少なめに買ったときだけ「あと何個まとめて買えた」と出る', () => {
  const { g, seller, me, item } = setup();
  const std = g.items[item].price;
  enterShop(g, seller, true);
  seller.item[item - 1] = 50;
  // 標準の1/4で並べると1回の取引が長くなる
  editShowcase(g, seller, { slot: 0, itemno: item, price: Math.floor(std / 4) });
  enterShop(g, me, true);
  const t = g.buyTime(item, seller.price[0], false);
  assert.ok(t >= BUY_MORE_HINT_SECONDS, `長い取引 (${t}秒)`);
  const one = buy(g, me, { from: seller.id, itemno: item, count: 1 });
  const room = Math.min(seller.item[item - 1], g.items[item].limit - me.item[item - 1]);
  assert.match(one, new RegExp(`あと${room}`), '同じ時間であと何個買えたか');
  // 残りを全部買えば添えない
  const all = buy(g, me, { from: seller.id, itemno: item, count: 9999 });
  assert.doesNotMatch(all, /一緒に買えました/);

  // 短い取引 (標準価格の2倍) では添えない
  enterShop(g, seller, true);
  seller.item[item - 1] = 50;
  editShowcase(g, seller, { slot: 0, itemno: item, price: std * 2 });
  enterShop(g, me, true);
  me.item[item - 1] = 0;
  assert.ok(g.buyTime(item, std * 2, false) < BUY_MORE_HINT_SECONDS);
  assert.doesNotMatch(buy(g, me, { from: seller.id, itemno: item, count: 1 }), /一緒に買えました/);
});

test('行動の結果の cost / left は、実際に動いた持ち時間・クーポン・資金と合う', async () => {
  let now = 1_800_000_000;
  const { base, server, app } = await startServer({ clock: () => now });
  try {
    const { shopId, auth } = await registerShop(base, '値札商店');
    now += 30 * 3600;
    const dt = () => app.world.shops.find((s) => s.id === shopId)!;
    dt().moneystock = 200_000;
    dt().item[1 - 1] = 10;
    const res = await fetch(base + '/api/v1/actions?format=json', {
      method: 'POST', headers: auth,
      body: JSON.stringify({ actions: [{ type: 'withdraw', amount: 100000 }, { type: 'shelf', slot: 1, item: 1, percent: 100 }, { type: 'wish', item: 2 }, { type: 'buy', item: 'ないもの', count: 1 }] }),
    });
    type R = { ok: boolean; cost?: { time: number; coupon: number; money: number }; left?: { time: number; coupon: number } };
    const j = (await res.json()) as { results: R[]; digest: { time: number; coupon: number } };
    const [w, sh, wish, ng] = j.results;
    assert.ok(w.ok && sh.ok && wish.ok && !ng.ok);
    assert.equal(w.cost!.money, 100000, '引き出した分だけ資金が増える');
    assert.ok(w.cost!.time > 0 && sh.cost!.time > 0, '引き出し・陳列は時間を使う');
    assert.equal(wish.cost!.time, 0, 'ほしい物リストは時間を使わない');
    assert.equal(ng.cost, undefined, '失敗した行動には付かない');
    // 前の行動のあとの残り - 次の行動の時間 = 次の行動のあとの残り
    assert.equal(w.left!.time + w.left!.coupon - sh.cost!.time, sh.left!.time + sh.left!.coupon);
    assert.equal(wish.left!.time, j.digest.time, '最後の残りは digest と同じ');

    // テキストは時間が動いた行だけ末尾に値札が付く (行の頭は今までどおり)
    dt().item[1 - 1] = 10;
    const text = await (await fetch(base + '/api/v1/actions', {
      method: 'POST', headers: auth, body: JSON.stringify({ actions: [{ type: 'shelf', slot: 1, item: 0 }, { type: 'wish', item: 3 }] }),
    })).text();
    const lines = text.split('\n');
    assert.match(lines[0], /^OK shelf: .*\[時間\d+m・残り[0-9dhm]+(\+券[0-9dhm]+)?\]$/);
    assert.doesNotMatch(lines[1], /\[時間/);
  } finally {
    server.close();
  }
});
