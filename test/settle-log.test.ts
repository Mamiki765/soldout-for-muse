// 決算で引いた額を自分の出来事に残す (2.1.0、目安箱 #34) のテスト
// This program is free software under the GNU GPL v2 or later. See LICENSE.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_CONFIG as BASE_CONFIG } from '../src/config.js';
import { itemNoByName, MAX_ITEM } from '../src/data/catalog.js';
import { openShop } from '../src/engine/actions.js';
import { Game } from '../src/engine/game.js';
import { seededRng } from '../src/engine/rng.js';
import { turnProc } from '../src/engine/turn.js';
import { newWorld, type World } from '../src/engine/types.js';

const DEFAULT_CONFIG = { ...BASE_CONFIG, couponTime: 0 };
const T0 = 1_800_000_000;
const HERB = itemNoByName('薬草');
const D = DEFAULT_CONFIG.oneDayTime;
const OFF = DEFAULT_CONFIG.tzOffset - DEFAULT_CONFIG.dateReviseTime;
/** T0 の後の最初の決算の時刻 */
const P1 = (Math.floor((T0 + OFF) / D) + 1) * D - OFF;

function runTo(world: World, now: number): Game {
  const g = new Game(world, DEFAULT_CONFIG, seededRng(3), now);
  turnProc(g);
  return g;
}

/** 出来事の文から ￥の数を順に取り出す */
const yen = (msg: string) => [...msg.matchAll(/￥(-?\d+)/g)].map((m) => Number(m[1]));

test('決算のたびに、引いた維持費・入金庫の税・残りの資金と入金庫・売上を自分の出来事に1行出す。数は決算の明細と同じ', () => {
  const world = newWorld(T0, MAX_ITEM);
  const g0 = new Game(world, DEFAULT_CONFIG, seededRng(1), T0);
  const a = openShop(g0, { name: 'ruri', shopname: '瑠璃のしおり堂' });
  a.time = T0 - 48 * 3600;
  a.money = 500_000;
  a.moneystock = 3_000_000; // 税の掛からない上限を超える
  a.item[HERB - 1] = 300;
  a.showcase[0] = HERB;
  a.price[0] = 30;
  runTo(world, T0 + 600);
  const g = runTo(world, P1 + 600);
  const dt = world.shops.find((s) => s.id === a.id)!;
  const lines = g.newLogs.filter((l) => l.from === a.id && l.msg.startsWith('決算:'));
  assert.equal(lines.length, 1, '1回の決算で1行');
  const r = dt.costreports![0];
  const [cost, shelf, items, depositTax, money, stock, sale] = yen(lines[0].msg);
  assert.equal(cost, dt.costyesterday, '維持費は決算で引いた額');
  assert.equal(cost, r.total);
  assert.equal(shelf + items, cost, '棚と品物で維持費の合計');
  assert.equal(depositTax, r.tax, '入金庫の税は明細と同じ');
  assert.ok(depositTax > 0, '上限を超えた入金庫には税が掛かる');
  assert.equal(sale, dt.saleyesterday, '売上は前期の売上');
  assert.ok(money >= 0 && stock >= 0, '残りは負にならない');
  assert.ok(lines[0].msg.includes('/api/v1/costs'), '内訳の見方を添える');
  assert.ok(!world.periodLog.some((l) => l.msg.startsWith('決算:')), '街みんなが読む前回の決算 (periodLog) には載せない');
});

test('決算で倒産した店には「決算:」の行を出さない (倒産の出来事だけ)', () => {
  const world = newWorld(T0, MAX_ITEM);
  const g0 = new Game(world, DEFAULT_CONFIG, seededRng(1), T0);
  const a = openShop(g0, { name: 'kuro', shopname: '金欠堂' });
  openShop(g0, { name: 'other', shopname: 'となり' });
  a.time = T0 - 48 * 3600;
  a.money = 0;
  a.moneystock = 0;
  a.item[HERB - 1] = 4000;
  runTo(world, T0 + 600);
  const g = runTo(world, P1 + 600);
  assert.ok(!world.shops.some((s) => s.id === a.id), '払えない店は閉じる');
  assert.ok(!g.newLogs.some((l) => l.from === a.id && l.msg.startsWith('決算:')));
});
