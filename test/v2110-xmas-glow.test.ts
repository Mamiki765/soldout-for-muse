// 聖夜の市のオーバーラン「聖夜の輝き」(2.11.0、リカさん 12/13) の決まり。
// 数字は src/data/xmas.json の glow と品のデータにだけ置き、ここでは大小と仕組みを確かめる。
// This program is free software under the GNU GPL v2 or later. See LICENSE.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_CONFIG } from '../src/config.js';
import { BASE_ITEMS, EVENTS, MAX_ITEM } from '../src/data/catalog.js';
import { enterShop, openShop } from '../src/engine/actions.js';
import { Game } from '../src/engine/game.js';
import { EVENT_NOW_FUNCS } from '../src/engine/scripts.js';
import { turnProc } from '../src/engine/turn.js';
import { newWorld } from '../src/engine/types.js';
import { XMAS_EVENT, XMAS_ITEMS, XMAS_STAGES, deliverXmas, openXmasSeason, startXmasGlow, xmasData, xmasText } from '../src/engine/xmas.js';
import { XMAS_GLOW, XMAS_GLOW_EVENT, XMAS_GLOW_ITEMS, glowStrength, type GlowState } from '../src/engine/xmas-glow.js';
import { xmasProgress } from '../src/api/viewer.js';

const JST = 9 * 3600;
const at = (y: number, m: number, d: number, h = 0) => Date.UTC(y, m - 1, d, h) / 1000 - JST;
const IN = at(2026, 12, 15, 12);

/** 聖夜の市を開いた街 (shops 店) */
function openTown(shops = 2, now = IN) {
  const g0 = new Game(newWorld(now, MAX_ITEM), { ...DEFAULT_CONFIG, couponTime: 0 }, { next: () => 0.2 }, now);
  for (let i = 0; i < shops; i++) {
    const dt = openShop(g0, { name: 'glow' + i, shopname: '輝き商店' + i });
    dt.time = now - 48 * 3600;
    enterShop(g0, dt, true);
    dt.money = 1e8;
  }
  openXmasSeason(g0, now);
  return g0.world;
}

function game(world: ReturnType<typeof openTown>, now = IN) {
  const g = new Game(world, { ...DEFAULT_CONFIG, couponTime: 0 }, { next: () => 0.2 }, now);
  for (const s of g.shops) {
    s.time = now - 48 * 3600;
    enterShop(g, s, true);
  }
  return g;
}

/** 全段をそろえる (1店がまとめて納める) */
function finishTree(world: ReturnType<typeof openTown>) {
  for (let stage = 0; stage < XMAS_STAGES.length; stage++) {
    const g = game(world);
    const dt = g.shops[0];
    const items = xmasData(g, dt).stage!.items;
    for (const x of items) dt.item[x.item - 1] = Math.max(dt.item[x.item - 1], x.left);
    deliverXmas(g, dt, items.map((x) => ({ item: x.item, count: x.left })));
  }
}

test('聖夜の輝きはくじでは始まらず、祝福の光と同じ組 (開いている間は祝福の光が始まらない)', () => {
  const glow = EVENTS.get(XMAS_GLOW_EVENT)!;
  const happy = EVENTS.get('happy')!;
  assert.ok(glow, 'イベントがある');
  assert.equal(glow.auto_start, false);
  assert.equal(glow.group, happy.group);
});

test('全段そろうと聖夜の輝きが開き、終わりは聖夜の市と同じ。そろう前は開かない', () => {
  const world = openTown();
  const g = game(world);
  assert.equal(startXmasGlow(g), false, 'そろう前は開かない');
  assert.ok(!(XMAS_GLOW_EVENT in world.events));
  finishTree(world);
  assert.ok(XMAS_GLOW_EVENT in world.events);
  assert.equal(world.events[XMAS_GLOW_EVENT], world.events[XMAS_EVENT]);
  // 聖夜の市が終わると一緒に消え、翌日の街の計算でも開き直さない
  const after = new Game(world, { ...DEFAULT_CONFIG, couponTime: 0 }, { next: () => 0.2 }, at(2026, 12, 26, 1));
  turnProc(after);
  assert.ok(!(XMAS_GLOW_EVENT in world.events));
  assert.ok(!(XMAS_EVENT in world.events));
});

test('版を入れたときもう全段そろっていたら、街の計算で聖夜の輝きが開く', () => {
  const world = openTown();
  finishTree(world);
  delete world.events[XMAS_GLOW_EVENT];
  delete world.xmas!.glowBase;
  const g = game(world, IN + 600);
  turnProc(g);
  assert.ok(XMAS_GLOW_EVENT in world.events);
  assert.ok(world.xmas!.glowBase! > 0);
});

test('強さは1から始まり、納めるほど弱くならず、上限には届かない', () => {
  const base = 100000;
  let prev = glowStrength({ glowBase: base, glow: {} });
  assert.equal(prev, 1);
  for (let yen = 1000; yen <= base * 40; yen *= 2) {
    const s = glowStrength({ glowBase: base, glow: { 160: yen / 2, 41: yen / 2 } });
    assert.ok(s >= prev, '弱くならない');
    assert.ok(s < XMAS_GLOW.max, '上限に届かない');
    prev = s;
  }
  assert.ok(prev > 1);
  assert.equal(glowStrength(undefined), 1, '始まっていなければ1');
});

test('同じ額なら、1品だけより何種類かに分けたほうが強い (1品で埋まらない)', () => {
  const base = 100000;
  const total = base * 2;
  const one: GlowState = { glowBase: base, glow: { 139: total } };
  const spread: GlowState = { glowBase: base, glow: Object.fromEntries(XMAS_GLOW_ITEMS.map((no) => [no, total / XMAS_GLOW_ITEMS.length])) };
  assert.ok(glowStrength(spread) > glowStrength(one));
});

test('納められるのは今年の段に出てきた品 (季節の品も、季節の品を作らない職の品も)。外す品 (交易船であふれる砂糖・香辛料) とそれ以外は断る', () => {
  for (const no of XMAS_ITEMS) assert.ok(XMAS_GLOW_ITEMS.includes(no), `季節の品${no}`);
  for (const s of XMAS_STAGES) for (const [no] of s.items) assert.equal(XMAS_GLOW_ITEMS.includes(no), !XMAS_GLOW.exclude.includes(no), `段の品${no}`);
  for (const no of XMAS_GLOW.exclude) assert.ok(!XMAS_GLOW_ITEMS.includes(no));
  const world = openTown();
  finishTree(world);
  const g = game(world);
  const dt = g.shops[1];
  const other = Array.from({ length: 50 }, (_, i) => i + 1).find((no) => !XMAS_GLOW_ITEMS.includes(no) && g.items[no]?.code)!;
  for (const no of [other, ...XMAS_GLOW.exclude]) {
    dt.item[no - 1] = 5;
    assert.throws(() => deliverXmas(g, dt, [{ item: no, count: 1 }]), /集めていません/);
  }
});

test('品ごとの目標・量の上限はなく、受け付けた品には全部代金を払う。納めると強さが上がる。在庫・お金は負にならない (12/13 ペリドット)', () => {
  const world = openTown();
  finishTree(world);
  const g = game(world);
  const dt = g.shops[1];
  const no = XMAS_GLOW_ITEMS[0];
  const price = g.items[no].price;
  const many = g.items[no].limit;
  const before = glowStrength(world.xmas);
  for (let round = 0; round < 3; round++) {
    dt.item[no - 1] = many;
    const m0 = dt.moneystock;
    deliverXmas(g, dt, [{ item: no, count: many }]);
    assert.equal(dt.item[no - 1], 0, '全部受け付ける (同じ日に何度でも)');
    assert.ok(dt.moneystock > m0 && dt.moneystock <= m0 + many * price, '全部に代金 (標準価格、税を引く)');
  }
  assert.ok(glowStrength(world.xmas) > before);
  dt.item[no - 1] = 1;
  assert.throws(() => deliverXmas(g, dt, [{ item: no, count: 2 }]), /在庫が足りません/);
  assert.ok(dt.item.every((n) => n >= 0));
  assert.ok(dt.moneystock >= 0 && dt.money >= 0);
});

test('輝きの人気UPは強さ1なら祝福の光と同じで、強いほど多く上がる。人気の上限は超えない', () => {
  const world = openTown(1);
  finishTree(world);
  const g = game(world);
  const dt = g.shops[0];
  const span = 3600;
  dt.rank = 1000;
  EVENT_NOW_FUNCS.happy(g, [], span);
  const happyUp = dt.rank - 1000;
  dt.rank = 1000;
  world.xmas!.glow = {};
  EVENT_NOW_FUNCS[XMAS_GLOW_EVENT](g, [], span);
  assert.equal(dt.rank - 1000, happyUp, '強さ1なら祝福の光と同じ');
  world.xmas!.glow = Object.fromEntries(XMAS_GLOW_ITEMS.map((no) => [no, world.xmas!.glowBase!]));
  dt.rank = 1000;
  EVENT_NOW_FUNCS[XMAS_GLOW_EVENT](g, [], span);
  assert.ok(dt.rank - 1000 > happyUp, '強いほど多く上がる');
  dt.rank = 9999;
  EVENT_NOW_FUNCS[XMAS_GLOW_EVENT](g, [], span);
  assert.ok(dt.rank <= 10000);
});

test('イベント欄・/xmas・観戦トップに街のポイントと輝きの強さが出る', () => {
  const world = openTown();
  finishTree(world);
  const g = game(world);
  assert.ok(g.eventMessages.some((m) => /聖夜の輝き.*街のポイント0pt.*強さ×1\.00/.test(m)), 'イベント欄にポイントと強さ');
  const d = xmasData(g, g.shops[0]);
  assert.ok(d.glow && d.glow.open);
  assert.equal(d.glow.items.length, XMAS_GLOW_ITEMS.length);
  assert.match(xmasText(d), /聖夜の輝き 街のポイント0pt .*強さ×/);
  assert.match(xmasProgress(g), /聖夜の輝き .*街のポイント0pt.*強さ×/);
});

test('納めた額はポイントとしてたまり、街全体と自分の店の分が見える。次の強さまでのポイントは納めると減る (12/13 リカさん)', () => {
  const world = openTown(3);
  finishTree(world);
  const g = game(world);
  const [a, b] = [g.shops[1], g.shops[2]];
  const no = XMAS_GLOW_ITEMS[0];
  const price = g.items[no].price;
  const d0 = xmasData(g, a).glow!;
  assert.equal(d0.points, 0);
  assert.equal(d0.my_points, 0);
  assert.ok(d0.next && d0.next.points_left > 0 && d0.next.strength > d0.strength);
  const n = Math.ceil((XMAS_GLOW.point_yen * 50) / price);
  a.item[no - 1] = n;
  b.item[no - 1] = n;
  deliverXmas(g, a, [{ item: no, count: n }]);
  const d1 = xmasData(g, a).glow!;
  assert.equal(d1.points, Math.floor((n * price) / XMAS_GLOW.point_yen), '街のポイント = 納めた額 ÷ 1ptの額');
  assert.equal(d1.my_points, d1.points);
  assert.ok(d1.next!.points_left < d0.next!.points_left || d1.next!.strength > d0.next!.strength, '次までが近づく');
  deliverXmas(g, b, [{ item: no, count: n }]);
  const fromA = xmasData(g, a).glow!;
  const fromB = xmasData(g, b).glow!;
  assert.ok(fromA.points > d1.points, 'ほかの店の分も街のポイントに入る');
  assert.equal(fromA.my_points, d1.my_points, '自分の店の分は自分が納めた分だけ');
  assert.equal(fromB.points, fromA.points);
  assert.equal(xmasData(g).glow!.my_points, undefined, '観戦では自分の店の分は出さない');
  assert.match(xmasText(xmasData(g, a)), /街のポイント[\d,]+pt \(自分の店[\d,]+pt\)/);
});
