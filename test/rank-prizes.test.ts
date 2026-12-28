// SOLD OUT for Muse — 決算の賞品の決まり (2.27.0): 入賞は9位まで、お祝いグッズは1つの判定で、持っていない種類から優先。
// This program is free software under the GNU GPL v2 or later. See LICENSE.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DEFAULT_CONFIG as cfg } from '../src/config.js';
import { BASE_ITEMS, itemNoByName, MAX_ITEM } from '../src/data/catalog.js';
import { openShop } from '../src/engine/actions.js';
import { Game } from '../src/engine/game.js';
import { awardLikes, changeLikes, earnLikes, LIKE_PRIZES, LIKE_RULES } from '../src/engine/likes.js';
import { RANK_PRIZES, turnPeriod } from '../src/engine/period.js';
import { CELEBRATION_GOODS, giveCelebration, PRIZE_SUBSTITUTE } from '../src/engine/prize.js';
import { seededRng } from '../src/engine/rng.js';
import { newWorld, type Shop } from '../src/engine/types.js';
import { useItemAction } from '../src/engine/use.js';

const T0 = 1_800_000_000;
const KIT = itemNoByName('解体/梱包キット');
const SET = itemNoByName('お祝いセット');
const PACK = BASE_ITEMS[KIT].uses.findIndex((u) => u.get.some((x) => x.item_no === SET));

function town(n: number, seed = 1) {
  const g = new Game(newWorld(T0, MAX_ITEM), cfg, seededRng(seed), T0);
  const shops = Array.from({ length: n }, (_, i) => openShop(g, { name: 'n' + i, shopname: 'お店' + i }));
  return { g, shops };
}
const own = (g: Game, s: Shop) => g.newLogs.filter((l) => l.from === s.id).map((l) => l.msg);
const kinds = (s: Shop) => CELEBRATION_GOODS.filter((no) => s.item[no - 1] > 0).length;

test('1〜9位と10位・20位…に賞品が1回ずつ。間の順位と改装中の店には出ない', () => {
  const { g, shops } = town(25);
  const resting = shops[4];
  resting.rest = { since: T0, until: T0 + 86400 } as Shop['rest'];
  const order = g.shops.map((s) => s.id);
  turnPeriod(g, T0);
  const prized = (id: number) => g.newLogs.filter((l) => l.from === id && /賞品(として|は)/.test(l.msg)).length;
  order.forEach((id, i) => {
    const rank = i + 1;
    assert.equal(prized(id), rank <= 9 || rank % 10 === 0 ? 1 : 0, `${rank}位`);
  });
  assert.equal(prized(resting.id), 0);
});

test('店が9軒に満たない街でも、いる店だけに出る', () => {
  const { g, shops } = town(5);
  turnPeriod(g, T0);
  assert.equal(g.newLogs.filter((l) => /さんには.+が贈られました/.test(l.msg)).length, shops.length);
});

test('お祝いグッズの当たりやすさはどの順位も同じ (下の順位を狙うほうがそろいやすくならない)', () => {
  const rate = Object.values(RANK_PRIZES).map((l) => l.filter(([, item]) => item === 'celebration').length / l.length);
  assert.ok(rate[0] > 0);
  assert.equal(new Set(rate).size, 1);
});

test('4〜9位の賞品の値打ちは、平均で3位を超えない', () => {
  // おしごと福袋は標準価格が0なので、開け方のうち中身がいちばん高いもので見る
  const bag = itemNoByName('おしごと福袋');
  const yen = (no: number): number => no === bag
    ? Math.max(...BASE_ITEMS[bag].uses.map((u) => u.get.reduce((t, x) => t + BASE_ITEMS[x.item_no].price * x.count, 0)))
    : BASE_ITEMS[no].price;
  const average = (l: (typeof RANK_PRIZES)['third']) =>
    l.reduce((t, [, item]) => t + (item === 'celebration' ? 0 : yen(item[0]) * item[1]), 0) / l.length;
  assert.ok(average(RANK_PRIZES.runnerUp) <= average(RANK_PRIZES.third));
});

test('お祝いグッズは持っていない種類から届き、かぶらず3種そろう。そろったら知らせ、その次はハッカ味になる', () => {
  for (let seed = 1; seed <= 20; seed++) {
    const { g, shops: [s] } = town(1, seed);
    CELEBRATION_GOODS.forEach((_, i) => {
      assert.ok(!own(g, s).some((m) => m.includes('3種そろって')));
      giveCelebration(g, s, '');
      assert.equal(kinds(s), i + 1);
    });
    assert.ok(own(g, s).some((m) => m.includes('3種そろって')));
    const mint = s.item[PRIZE_SUBSTITUTE - 1];
    giveCelebration(g, s, '');
    assert.equal(s.item[PRIZE_SUBSTITUTE - 1], mint + 1);
    for (const no of CELEBRATION_GOODS) assert.ok(s.item[no - 1] <= g.items[no].limit);
  }
});

test('そろった3種は、知らせに書いた使い方でお祝いセットになる', () => {
  const { g, shops: [s] } = town(1);
  for (const _ of CELEBRATION_GOODS) giveCelebration(g, s, '');
  assert.ok(own(g, s).some((m) => m.includes(BASE_ITEMS[KIT].name) && m.includes(BASE_ITEMS[KIT].uses[PACK].name!) && m.includes(BASE_ITEMS[SET].name)));
  s.item[KIT - 1] = 1;
  s.time = T0 - cfg.maxStockTime;
  useItemAction(g, s, KIT, PACK, { count: 1 });
  assert.equal(s.item[SET - 1], 1);
  assert.equal(kinds(s), 0);
});

test('納品いいねの賞品でも、お祝いグッズは持っていない種類から届く', () => {
  assert.ok(LIKE_PRIZES[0].some((p) => p.pick.some(([no]) => CELEBRATION_GOODS.includes(no))));
  let hit = 0;
  for (let seed = 1; seed <= 40; seed++) {
    const { g, shops: [s] } = town(1, seed);
    changeLikes(g, s, false, undefined);
    earnLikes(g, s, BigInt(LIKE_RULES.price));
    for (const no of CELEBRATION_GOODS.slice(1)) s.item[no - 1] = 1;
    awardLikes(g, g.nextPeriodTime());
    if (!own(g, s).some((m) => CELEBRATION_GOODS.some((no) => m.includes(BASE_ITEMS[no].name)))) continue;
    hit++;
    assert.equal(kinds(s), CELEBRATION_GOODS.length);
  }
  assert.ok(hit > 0, 'お祝いグッズが当たった回も確かめている');
});
