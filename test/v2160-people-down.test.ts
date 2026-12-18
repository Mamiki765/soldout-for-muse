// SOLD OUT for Muse — 2.16.0 人口の自然減を街の大きさで止める
// This program is free software under the GNU GPL v2 or later. See LICENSE.
//
// 決まり: 店が増えるだけで街全体の人口の減りが増えない (基準の店数を超えたら一定)。
// 基準以下の店数なら原作どおり1軒ごと (寂れるときの動きは変えない)。1軒ぶんの減りが原作より大きくならない。

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CATALOG } from '../src/data/catalog.js';
import { peopleDownShare } from '../src/engine/population.js';
import { DEFAULT_CONFIG } from '../src/config.js';
import { MAX_ITEM } from '../src/data/catalog.js';
import { Game } from '../src/engine/game.js';
import { turn } from '../src/engine/turn.js';
import { newShop, newWorld, type World } from '../src/engine/types.js';
import type { Rng } from '../src/engine/rng.js';

const N0 = CATALOG.peopleDownShops;

test('人口の自然減を止める店数が品のデータにある', () => {
  assert.ok(N0 > 0);
});

test('基準以下の店数では1軒ごとの自然減は原作どおり', () => {
  for (const n of [0, 1, 50, N0 - 1, N0]) assert.equal(peopleDownShare(n), 1);
});

test('基準を超えると、街全体の自然減 (店数 × 1軒ぶん) は基準の店数ぶんで止まる', () => {
  for (const n of [N0 + 1, N0 * 2, N0 * 10]) {
    assert.ok(Math.abs(n * peopleDownShare(n) - N0) < 1e-9, `${n}店`);
  }
});

test('店が増えて街全体の自然減が減ることはない (増えないだけ)', () => {
  let prev = 0;
  for (let n = 1; n <= N0 * 3; n++) {
    const total = n * peopleDownShare(n);
    assert.ok(total >= prev - 1e-9, `${n}店`);
    prev = total;
  }
});

test('1軒ぶんの自然減は原作より大きくならない', () => {
  for (const n of [1, N0, N0 + 1, N0 * 4]) assert.ok(peopleDownShare(n) <= 1);
});

test('基準の店数が 0 なら原作どおり', () => {
  assert.equal(peopleDownShare(1000, 0), 1);
});

// ---- 実際のターン処理を通す (リカさん 12/17: 224・225・226・500店、休業混在、決算またぎ) ----
// 乱数は常に 0.5 (rand(n) = n/2) に固定し、棚を空にして NPC の売上 (人口が増える側) を 0 にする。
// すると人口の減りは「1軒ぶんの期待値 × 数えた店数」になり、旧式 (1軒ごと) との違いが数で比べられる。

const HALF: Rng = { next: () => 0.5 };
const P0 = 5_000_000;
const T0 = 1_800_000_000;

function town(open: number, rest = 0): World {
  const w = newWorld(T0, MAX_ITEM);
  w.people = P0;
  for (let i = 0; i < open + rest; i++) {
    const s = newShop(i + 1, MAX_ITEM);
    s.shopname = `店${i + 1}`;
    s.status = 1;
    s.foundation = T0 - 86400 * 30;
    s.lastlogin = T0;
    if (i >= open) s.rest = { since: T0 - 3600, min: T0 + 86400 * 10, until: T0 + 86400 * 10 };
    w.shops.push(s);
  }
  w.lasttime = T0;
  return w;
}

/** 経過 sec 秒のあいだに減った人口 */
function drop(open: number, sec: number, rest = 0): number {
  const w = town(open, rest);
  const g = new Game(w, DEFAULT_CONFIG, HALF, T0 + sec);
  turn(g);
  return P0 - w.people;
}

/** 旧式 (1軒ごと) の期待値。乱数 0.5 なので rand(x) = x/2 */
function oldDrop(shops: number, sec: number): number {
  return Math.trunc(shops * ((P0 / 10000) * sec) / 3600 / 2);
}

const H = 3600;

test('ターン処理: 基準以下 (224・225店) の人口の減りは旧式と同じ', () => {
  for (const n of [N0 - 1, N0]) assert.ok(Math.abs(drop(n, H) - oldDrop(n, H)) <= 1, `${n}店`);
});

test('ターン処理: 基準を超えると (226・500店) 減りは基準の店数ぶんで止まる', () => {
  const atLimit = drop(N0, H);
  for (const n of [N0 + 1, 500]) {
    const d = drop(n, H);
    assert.ok(Math.abs(d - atLimit) <= 1, `${n}店: ${d} (基準 ${atLimit})`);
    assert.ok(d < oldDrop(n, H), `${n}店は旧式より減らない`);
  }
  assert.ok(drop(N0 - 1, H) < atLimit, '基準より少なければ減りも少ない');
});

test('ターン処理: 休業中の店は自然減に数えない', () => {
  // 営業 220 + 休業 10 は、営業 220 だけの街と同じ。営業 226 + 休業 20 は、営業 226 (=基準で頭打ち) と同じ
  assert.ok(Math.abs(drop(N0 - 5, H, 10) - drop(N0 - 5, H)) <= 1);
  assert.ok(Math.abs(drop(N0 + 1, H, 20) - drop(N0 + 1, H)) <= 1);
});

test('ターン処理: 決算をまたいでも、基準以下は旧式どおり・超えたら基準で頭打ち', () => {
  const span = DEFAULT_CONFIG.oneDayTime + H; // 決算の境目を1回またぐ
  const border = new Game(town(1), DEFAULT_CONFIG, HALF, T0).nextPeriodTime();
  assert.ok(border > T0 && border < T0 + span);
  // 旧式: 境目までと境目からで、そのときの人口に対して1軒ごとに減る
  const oldSpans = (n: number): number => {
    let p = P0;
    for (const t of [border - T0, T0 + span - border]) p -= Math.trunc((n * ((p / 10000) * t)) / 3600 / 2);
    return P0 - p;
  };
  assert.ok(Math.abs(drop(N0, span) - oldSpans(N0)) <= 2);
  assert.ok(Math.abs(drop(N0 - 1, span) - oldSpans(N0 - 1)) <= 2);
  assert.ok(Math.abs(drop(500, span) - drop(N0, span)) <= 2);
  assert.ok(drop(500, span) < oldSpans(500));
});
