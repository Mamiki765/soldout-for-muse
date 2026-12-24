// SOLD OUT for Muse — 2.21.1 の決まり: 宝くじのまとめ (目安箱#79・#80)、受け取れない賞品 (#78)、目録の説明、Party への確認の上限。
// This program is free software under the GNU GPL v2 or later. See LICENSE.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DEFAULT_CONFIG as cfg } from '../src/config.js';
import { BASE_ITEMS, itemNoByName, MAX_ITEM } from '../src/data/catalog.js';
import { itemDetailData, itemDetailText, meData, meText } from '../src/api/views.js';
import { openShop } from '../src/engine/actions.js';
import { Game } from '../src/engine/game.js';
import { awardLikes, changeLikes, earnLikes, LIKE_PRIZES, LIKE_RULES } from '../src/engine/likes.js';
import { turnPeriod } from '../src/engine/period.js';
import { givePrize, PRIZE_SUBSTITUTE } from '../src/engine/prize.js';
import { seededRng } from '../src/engine/rng.js';
import { EVENT_FUNCS } from '../src/engine/scripts.js';
import { newWorld } from '../src/engine/types.js';
import { App } from '../src/api/app.js';
import { Store } from '../src/store.js';
import { startServer } from './helpers.js';

const T0 = 1_800_000_000;
const PAPER = itemNoByName('宝くじ');
const LIKE = itemNoByName('宝くじ（いいね）');
const game = (seed = 1) => new Game(newWorld(T0, MAX_ITEM), cfg, seededRng(seed), T0);
const shop = (g: Game, n = 'a') => openShop(g, { name: n, shopname: 'お店' + n });
const own = (g: Game, id: number) => g.newLogs.filter((l) => l.from === id).map((l) => l.msg);

test('宝くじのまとめ: 枚数は両方のくじの合計、賞金の合計は実際に増えたお金と同じで、出来事には抽選ごとに1行', () => {
  let won = 0;
  for (let seed = 1; seed <= 10; seed++) {
    const g = game(seed);
    const [a, b] = [shop(g), shop(g, 'b')];
    a.item[PAPER - 1] = 60;
    a.item[LIKE - 1] = 40;
    const before = a.money + a.moneystock;
    EVENT_FUNCS['loto:start'](g, [], 0, T0 + 60);
    const r = a.lottery!;
    assert.equal(r.tickets, 100);
    assert.equal(r.yen, a.money + a.moneystock - before);
    assert.equal(r.at, T0 + 60);
    assert.ok(r.hits.reduce((x, y) => x + y, 0) <= r.tickets);
    if (r.yen) won++;
    const { last_result, last_draw_at, holding } = meData(g, a).lottery;
    assert.equal(last_draw_at, T0 + 60);
    assert.equal(holding, 0);
    assert.equal(last_result!.total_yen, r.yen);
    assert.equal(own(g, a.id).filter((m) => m.includes(last_result!.text)).length, 1);
    // 等級ごとの本数は、1本ずつの出来事と合う
    for (const p of last_result!.prizes.filter((x) => x.rank < 6)) assert.equal(own(g, a.id).filter((m) => m.includes(`で${p.rank}等￥`)).length, p.count);
    // 券のない店には残さず、街の前回の抽選だけ分かる
    assert.equal(b.lottery, undefined);
    assert.deepEqual([meData(g, b).lottery.last_result, meData(g, b).lottery.last_draw_at], [null, T0 + 60]);
    assert.doesNotMatch(meText(meData(g, b)), /宝くじ 所持/);
  }
  assert.ok(won > 0, '当たった抽選も確かめている');
});

test('全部外れても、抽選した枚数が残る。次に券なしで抽選があっても、自分の前回の結果は消えない', () => {
  const g = new Game(newWorld(T0, MAX_ITEM), cfg, { next: () => 0.999999 }, T0);
  const a = shop(g);
  a.item[PAPER - 1] = 3;
  assert.match(meText(meData(g, a)), /宝くじ 所持3枚 前回の抽選: まだ記録がありません/);
  EVENT_FUNCS['loto:start'](g, [], 0, T0);
  assert.ok(own(g, a.id).some((m) => /3枚を抽選: 当たりなし/.test(m)));
  EVENT_FUNCS['loto:start'](g, [], 0, T0 + 100);
  const l = meData(g, a).lottery;
  assert.deepEqual([l.last_draw_at, l.last_result!.at, l.last_result!.tickets, l.last_result!.total_yen], [T0 + 100, T0, 3, 0]);
  assert.match(meText(meData(g, a)), /3枚を抽選: 当たりなし/);
});

test('宝くじの記録は保存して読み直しても残る', () => {
  const g = game();
  const a = shop(g);
  a.item[PAPER - 1] = 50;
  EVENT_FUNCS['loto:start'](g, [], 0, T0);
  const store = new Store(':memory:');
  store.saveWorld(g.world, [], T0, 1000);
  const w = store.loadWorld(T0);
  assert.equal(w.lotteryAt, T0);
  assert.deepEqual(w.shops[0].lottery, a.lottery);
});

test('品の説明: 前回の抽選と「次回は決まっていない」は宝くじの品にだけ出る', () => {
  const g = game();
  EVENT_FUNCS['loto:start'](g, [], 0, T0);
  for (let no = 1; no <= MAX_ITEM; no++) {
    const d = itemDetailData(g, no);
    assert.equal(!!d.lottery, no === PAPER || no === LIKE, d.name);
    if (d.lottery) assert.match(itemDetailText(d), /前回の抽選: .*次回の抽選日は決まっていません/);
  }
});

test('受け取れない賞品は、入らなかった数によらず賞品1つにつき代わりを1本。入った分はそのまま受け取る', () => {
  const g = game();
  const s = shop(g);
  const gift = itemNoByName('ギフト券');
  const limit = g.items[gift].limit;
  for (const room of [0, 1, 3]) {
    s.item[gift - 1] = limit - room;
    s.item[PRIZE_SUBSTITUTE - 1] = 0;
    givePrize(g, s, '', gift, 3);
    assert.equal(s.item[gift - 1], limit);
    assert.equal(s.item[PRIZE_SUBSTITUTE - 1], room < 3 ? 1 : 0, `空き${room}`);
  }
  // 代わりの品も上限なら、上限を超えない
  s.item[PRIZE_SUBSTITUTE - 1] = g.items[PRIZE_SUBSTITUTE].limit;
  givePrize(g, s, '', gift, 1);
  assert.equal(s.item[PRIZE_SUBSTITUTE - 1], g.items[PRIZE_SUBSTITUTE].limit);
  assert.match(own(g, s.id).at(-1)!, /破棄/);
});

/** 代わりの品のほかは全部上限まで持たせる */
const fill = (g: Game, s: ReturnType<typeof shop>) => {
  for (let no = 1; no <= MAX_ITEM; no++) s.item[no - 1] = no === PRIZE_SUBSTITUTE ? 0 : g.items[no].limit;
};

test('納品いいねの賞品: 倉庫がいっぱいの1位も、代わりのハッカ味を受け取る', () => {
  const mintPrize = new Set(LIKE_PRIZES[0].flatMap((p) => p.pick).filter(([no]) => no === PRIZE_SUBSTITUTE).map(([, n]) => n));
  let substituted = 0;
  for (let seed = 1; seed <= 20; seed++) {
    const g = game(seed);
    const s = shop(g);
    changeLikes(g, s, false, undefined);
    earnLikes(g, s, BigInt(LIKE_RULES.price));
    fill(g, s);
    awardLikes(g, g.nextPeriodTime());
    const n = s.item[PRIZE_SUBSTITUTE - 1];
    if (own(g, s.id).some((m) => m.includes('代わりに'))) { assert.equal(n, 1); substituted++; }
    else assert.ok(mintPrize.has(n), 'ハッカ味そのものが賞品だった');
  }
  assert.ok(substituted > 0);
});

test('点数ランキングの賞品: 倉庫がいっぱいの優勝店も、代わりのハッカ味を1本受け取る', () => {
  for (let seed = 1; seed <= 20; seed++) {
    const g = game(seed);
    const s = shop(g);
    s.money = g.maxMoney;
    fill(g, s);
    turnPeriod(g, T0);
    assert.equal(s.item[PRIZE_SUBSTITUTE - 1], 1);
    assert.ok(own(g, s.id).some((m) => m.includes('今回優勝の賞品') && m.includes('代わりに')));
  }
});

test('目録: 見えている品は全部、説明が出る。使う品は使うとどうなるかも出る', async () => {
  const { base, server } = await startServer();
  try {
    const html = await (await fetch(base + '/view/items')).text();
    const esc = (t: string) => t.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
    const boxes = new Map([...html.matchAll(/<div class="ic" id="i(\d+)">([\s\S]*?)(?=<div class="ic" id="i|$)/g)].map((m) => [Number(m[1]), m[2]]));
    assert.ok(boxes.size > 0);
    for (const [no, box] of boxes) {
      const it = BASE_ITEMS[no];
      if (!it.info || !box.includes('作り方・入手')) continue;
      assert.ok(box.includes(esc(it.info)), it.name);
    }
    for (const name of ['タイムシガレット（ココア味）', 'おしゃれブーツ']) {
      const it = BASE_ITEMS[itemNoByName(name)];
      assert.ok(boxes.get(it.no)!.includes(esc(it.uses[0].info!)), name);
    }
    assert.match(boxes.get(PAPER)!, /前回の抽選/);
  } finally {
    server.close();
  }
});

test('Party への確認の枠は、再起動の直後の1分に街の全店 (300店ほど) が確かめ直しても足りる', () => {
  assert.ok(new App({ store: new Store(':memory:') }).partyChecksPerMinute >= 300);
});
