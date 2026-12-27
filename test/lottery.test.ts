// 宝くじの決まり (2.17.0): 当たりは税なしで資金へ、資金の上限を超えた分は入金庫へ (当たりを捨てない)。
// いいねショップの宝くじ（いいね）は宝くじと同じ抽選で同じ当たり方。当たりの額や確率はここに書かない。
// This program is free software under the GNU GPL v2 or later. See LICENSE.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DEFAULT_CONFIG as cfg } from '../src/config.js';
import { itemNoByName, MAX_ITEM } from '../src/data/catalog.js';
import { buy, openShop } from '../src/engine/actions.js';
import { Game } from '../src/engine/game.js';
import { buyLikeShop, changeLikes, likeShopData } from '../src/engine/likes.js';
import { EVENT_FUNCS, LOTTERY_SMALL_ODDS, lotteryRankYen } from '../src/engine/scripts.js';
import type { Rng } from '../src/engine/rng.js';
import { newWorld } from '../src/engine/types.js';
import { settleTree } from '../src/engine/tree.js';
import { openTown } from './helpers.js';

const T0 = 1_800_000_000;
const PAPER = itemNoByName('宝くじ');
const LIKE = itemNoByName('宝くじ（いいね）');

/** 毎回同じ値を返す乱数。r を変えると当たる等が変わる */
const fixedRng = (r: number): Rng => ({ next: () => r });

function town(r: number) {
  const { g, shops: [a, b] } = openTown({
    now: T0,
    shops: [['a', '紙の店'], ['b', 'いいねの店']],
    config: cfg,
    rand: fixedRng(r),
    fullTime: false,
  });
  return { g, a, b };
}
const draw = (g: Game) => EVENT_FUNCS['loto:start'](g, [], 0);

/** 当たる乱数を探す (等の境目をテストに書かないため、小さい値から順に試す) */
function winningRng(): number {
  for (const r of [0.02, 0.01, 0.001, 0.0001, 0.00001]) {
    const { g, a } = town(r);
    a.item[PAPER - 1] = 1;
    const before = a.money + a.moneystock;
    draw(g);
    if (a.money + a.moneystock > before) return r;
  }
  throw new Error('当たる乱数が見つからない');
}

test('当たりは資金に入り、入金庫は増えない。抽選で宝くじは全部なくなる', () => {
  const { g, a } = town(winningRng());
  a.item[PAPER - 1] = 3;
  const money = a.money;
  const stock = a.moneystock;
  draw(g);
  assert.ok(a.money > money, '資金が増える');
  assert.equal(a.moneystock, stock, '入金庫は増えない (税のかかる入金庫に入れない)');
  assert.equal(a.item[PAPER - 1], 0);
});

test('宝くじ（いいね）は宝くじと同じ当たり方で、同じ抽選でなくなる', () => {
  const r = winningRng();
  const { g, a, b } = town(r);
  a.item[PAPER - 1] = 4;
  b.item[LIKE - 1] = 4;
  const [ma, mb] = [a.money, b.money];
  draw(g);
  assert.ok(b.money > mb, 'いいねの宝くじも当たる');
  assert.equal(b.money - mb, a.money - ma, '同じ乱数なら同じ額');
  assert.equal(b.item[LIKE - 1], 0);
  // 当たらない抽選でもなくなる
  const miss = town(0.999999);
  miss.b.item[LIKE - 1] = 2;
  const before = miss.b.money;
  draw(miss.g);
  assert.equal(miss.b.item[LIKE - 1], 0);
  assert.equal(miss.b.money, before);
});

test('資金の上限を超える当たりは、超えた分を入金庫へ回し、当たりの合計は減らない', () => {
  const r = winningRng();
  const room = town(r);
  room.a.item[PAPER - 1] = 1;
  const total = room.a.money + room.a.moneystock;
  draw(room.g);
  const prize = room.a.money + room.a.moneystock - total;

  const full = town(r);
  full.a.money = full.g.maxMoney - 1;
  full.a.item[PAPER - 1] = 1;
  const stock = full.a.moneystock;
  draw(full.g);
  assert.equal(full.a.money, full.g.maxMoney, '資金は上限で止まる');
  assert.equal(full.a.moneystock - stock, prize - 1, '超えた分は入金庫へ');
});

test('宝くじ（いいね）はいいねショップでいつでも買え、所持上限を超えない', () => {
  const g = new Game(newWorld(T0, MAX_ITEM), cfg, fixedRng(0.5), T0);
  const s = openShop(g, { name: 'n', shopname: 'お店' });
  changeLikes(g, s, false, undefined);
  const line = likeShopData(g, s).items.find((x) => x.item === LIKE)!;
  assert.equal(line.left, null, '回数の縛りがない');
  const limit = g.items[LIKE].limit;
  s.likes = { ...s.likes!, balance: String(BigInt(line.likes) * BigInt(limit + 5)) };
  buyLikeShop(g, s, LIKE, limit + 5);
  assert.equal(s.item[LIKE - 1], limit);
  assert.equal(BigInt(s.likes!.balance), BigInt(line.likes) * 5n, '入らなかった分のいいねは減らない');
});

test('6等は宝くじの標準価格が戻り、どの宝くじでも同じ。当たる割合は決めた枚数に1枚', () => {
  // 1〜5等より外側の乱数で、6等だけが当たる値を探す
  let r = 0;
  for (const x of [0.05, 0.06, 0.08]) {
    const { g, a } = town(x);
    a.item[PAPER - 1] = 1;
    const before = a.money;
    draw(g);
    if (a.money > before) { r = x; break; }
  }
  assert.ok(r > 0, '6等の当たる乱数がある');
  const { g, a, b } = town(r);
  a.item[PAPER - 1] = 7;
  b.item[LIKE - 1] = 7;
  const [ma, mb] = [a.money, b.money];
  draw(g);
  const price = g.items[PAPER].price;
  assert.equal(a.money - ma, 7 * price, '1枚につき標準価格');
  assert.equal(b.money - mb, 7 * price);
  // 乱数を一様に並べたとき、何か当たる割合は 1/LOTTERY_SMALL_ODDS より少し多いだけ (6等が大半)
  let hits = 0;
  const n = 2000;
  for (let i = 0; i < n; i++) {
    const t = town((i + 0.5) / n);
    t.a.item[PAPER - 1] = 1;
    const m = t.a.money;
    draw(t.g);
    if (t.a.money > m) hits++;
  }
  assert.ok(hits / n > 1 / LOTTERY_SMALL_ODDS && hits / n < 1.5 / LOTTERY_SMALL_ODDS, String(hits / n));
});

test('通常くじの標準価格から全店の賞金を引いた黒字だけが、次の決算で一度だけ樹に入る', () => {
  const { g, a, b } = town(0.999999);
  a.item[PAPER - 1] = 2;
  b.item[PAPER - 1] = 1;
  b.item[LIKE - 1] = 2;
  const price = g.items[PAPER].price;
  settleTree(g, T0);
  const before = g.world.tree!.exp;
  draw(g);
  assert.equal(g.world.treeLotteryYen, 3 * price);
  assert.equal(g.world.tree!.exp, before, 'その場では加算しない');
  settleTree(g, T0 + 1);
  assert.equal(g.world.tree!.exp, before + 3 * price);
  assert.equal(g.world.tree!.history.at(-1), 0, '税収の計算には入れない');
  draw(g);
  settleTree(g, T0 + 2);
  assert.equal(g.world.tree!.exp, before + 3 * price, '次の決算で二重に足さない');
});

test('通常くじの末等は払い戻し分を引き、いいねくじの当たりは差引きに含めない', () => {
  const { g, a, b } = town(0.999999);
  a.item[PAPER - 1] = 2;
  b.item[LIKE - 1] = 1;
  const [miss, small, jackpot] = [0.999999, 0.08, 0];
  const rolls = [miss, small, jackpot];
  g.rand = (max = 1) => Math.floor(rolls.shift()! * max);
  draw(g);
  assert.equal(g.world.treeLotteryYen, g.items[PAPER].price);
});

test('別の店に通常くじの一等が出て抽選全体が赤字なら、樹の積立を減らさない', () => {
  const { g, a, b } = town(0.999999);
  a.item[PAPER - 1] = 1;
  draw(g);
  const pending = g.world.treeLotteryYen;
  assert.equal(pending, g.items[PAPER].price);
  a.item[PAPER - 1] = 1;
  b.item[PAPER - 1] = 1;
  const rolls = [0.999999, 0];
  g.rand = (max = 1) => Math.floor(rolls.shift()! * max);
  const before = b.money + b.moneystock;
  draw(g);
  assert.ok(b.money + b.moneystock - before > 2 * g.items[PAPER].price, '当たりが街全体の券代を超える');
  assert.equal(g.world.treeLotteryYen, pending);
});

test('樹の順位だけに、当たり外れを問わず通常くじの期待黒字を加算する', () => {
  const scores: bigint[] = [];
  for (const roll of [0, 0.999999]) {
    const { g, a, b } = town(roll);
    a.item[PAPER - 1] = 2;
    b.item[LIKE - 1] = 2;
    const oldTaxes = [a.taxtoday, a.taxyesterday, b.taxtoday, b.taxyesterday];
    const money = a.money + a.moneystock;
    draw(g);
    const price = g.items[PAPER].price;
    const rank = g.newLotteryRanks.get(a.id);
    assert.ok(rank && rank.total > 0n && rank.total < BigInt(price) * 2n);
    assert.equal(rank.total, 2n * BigInt(lotteryRankYen(price)));
    assert.equal(rank.recent, rank.total);
    assert.equal(g.newLotteryRanks.has(b.id), false, 'いいねくじは対象外');
    assert.deepEqual([a.taxtoday, a.taxyesterday, b.taxtoday, b.taxyesterday], oldTaxes);
    assert.equal(g.newTaxes.size, 0);
    if (roll > 0) assert.equal(a.money + a.moneystock, money, '外れても追加の引き落としなし');
    scores.push(rank.total);
  }
  assert.equal(scores[0], scores[1], '一等が出ても同じ期待黒字');
});

test('通常くじは市場の在庫が変わっても標準価格で買え、所持枠までまとめ買いできる', () => {
  const { g, a } = town(0.999999);
  const { limit, price } = g.items[PAPER];
  assert.ok(limit * price >= 1_500_000, '150万円ぶんを保持できる');
  a.money = (limit + 3) * price;
  a.time = T0 - 24 * 3600;
  g.world.wholestore[PAPER - 1] = limit + 2;
  buy(g, a, { from: 0, itemno: PAPER, count: limit - 1, expectPrice: price });
  buy(g, a, { from: 0, itemno: PAPER, count: 3, expectPrice: price });
  assert.equal(a.item[PAPER - 1], limit);
  assert.equal(a.money, 3 * price);
  assert.equal(g.world.wholestore[PAPER - 1], 2);
  assert.throws(() => buy(g, a, { from: 0, itemno: PAPER, count: 1 }), /所持上限/);
});

test('星になった券は、末等や当たりを除いて街全体で一度だけ数える', () => {
  const { g, a, b } = town(0.999999);
  a.item[PAPER - 1] = 2;
  b.item[LIKE - 1] = 2;
  const rolls = [0.999999, 0.08, 0, 0.999999];
  g.rand = (max = 1) => rolls.shift()! * max;
  draw(g);
  assert.equal(g.world.lotteryMisses, 2);
  draw(g);
  assert.equal(g.world.lotteryMisses, 2);
  a.item[PAPER - 1] = 1;
  g.rand = (max = 1) => 0.999999 * max;
  draw(g);
  assert.equal(g.world.lotteryMisses, 3);
});
