// 店ごとの歴代最高点 (2.11.1) の決まり
// - 決算で付いた点数のうち一番高いものと、その決算の時刻を残す (下がっても消えない)
// - 点数の式には触らない (最高点を持っていても今の点数は同じ)
// - 始める前の分は残っている決算記録から埋める。改装中に入るときの決算も数え、今の店の開店より前の行は数えない
// - ランキングの record は今いる店の最高点の一番高いもの
// This program is free software under the GNU GPL v2 or later. See LICENSE.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_CONFIG as BASE_CONFIG } from '../src/config.js';
import { MAX_ITEM } from '../src/data/catalog.js';
import { openShop } from '../src/engine/actions.js';
import { Game } from '../src/engine/game.js';
import { turnPeriod } from '../src/engine/period.js';
import { seededRng } from '../src/engine/rng.js';
import { shopPeriodRow } from '../src/engine/shop-history.js';
import { newWorld } from '../src/engine/types.js';
import { bestRecord, rankingData, rankingText } from '../src/api/views.js';
import { Store } from '../src/store.js';
import { registerShop, startServer } from './helpers.js';

const DEFAULT_CONFIG = { ...BASE_CONFIG, couponTime: 0 };
const T0 = 1_800_000_000;

function town() {
  const world = newWorld(T0, MAX_ITEM);
  const g = new Game(world, DEFAULT_CONFIG, seededRng(1), T0);
  const a = openShop(g, { name: 'a', shopname: 'A商店' });
  const b = openShop(g, { name: 'b', shopname: 'B商店' });
  for (const s of [a, b]) s.money = 10_000_000;
  return { world, g, a, b };
}

test('決算で付いた点数が歴代最高点より高いときだけ、点数と決算の時刻が残る (下がっても消えない)', () => {
  const { g, a } = town();
  const day = DEFAULT_CONFIG.oneDayTime;
  const best = () => ({ point: a.bestpoint, at: a.bestpointat });
  // 売上の大きい期のあと、売上の無い期が続く。決算ごとの点数の一番高いものが残る
  a.saletoday = 2_000_000;
  let top = { point: 0, at: 0 };
  for (let i = 1; i <= 8; i++) {
    g.sortShops();
    const at = T0 + i * day;
    turnPeriod(g, at);
    if (a.pointyesterday > top.point) top = { point: a.pointyesterday, at };
    assert.deepEqual(best(), top, `${i}回目の決算のあと`);
  }
  assert.ok(a.pointyesterday < top.point, '点数は下がったが、最高点はそのまま');

  // 前より高い点数が付けば、その決算で書き換わる
  a.saletoday = 50_000_000;
  g.sortShops();
  const later = T0 + 9 * day;
  turnPeriod(g, later);
  assert.ok(a.pointyesterday > top.point);
  assert.deepEqual(best(), { point: a.pointyesterday, at: later });
});

test('最高点を持っていても、今の点数の付け方は変わらない', () => {
  const { g, a } = town();
  a.saletoday = 1_000_000;
  const before = g.getPoint(a);
  a.bestpoint = 999_999_999;
  a.bestpointat = T0;
  assert.equal(g.getPoint(a), before);
});

test('始める前の分は決算記録から埋める (改装中に入るときの決算も数える、開店より前の行は数えない、もう持っている店は書き換えない)', () => {
  const { world, g, a, b } = town();
  const store = new Store(':memory:');
  store.saveWorld(world, [], T0, 3600);
  const row = (shopId: number, at: number, point: number, state: 'open' | 'rest' | 'closed') => {
    const shop = g.shopById(shopId)!;
    return { ...shopPeriodRow(shop, at, state), point };
  };
  const p1 = T0 + 1000;
  const p2 = T0 + 2000;
  const p3 = T0 + 3000;
  store.addShopRows(
    [
      row(a.id, p1, 300, 'open'),
      // 改装中に入るときに決算した点数 900 が、休んでいる間の行に続けて残る
      row(a.id, p2, 900, 'rest'),
      row(a.id, p3, 900, 'rest'),
      // 開店より前の行 (同じ id を前の店が使っていた) は数えない
      row(b.id, a.foundation - 10, 99_999, 'open'),
      row(b.id, p1, 200, 'open'),
    ],
    30,
  );
  const w = store.loadWorld(p3);
  const la = w.shops.find((s) => s.id === a.id)!;
  const lb = w.shops.find((s) => s.id === b.id)!;
  assert.deepEqual([la.bestpoint, la.bestpointat], [900, p2], '改装中に入るときの決算の点数も数え、時刻は一番早い行');
  assert.deepEqual([lb.bestpoint, lb.bestpointat], [200, p1], '開店より前の行は数えない');

  // 埋めた最高点は保存され、記録より高い最高点を持っている店は書き換えない
  la.bestpoint = 10_000;
  la.bestpointat = p3;
  store.saveWorld(w, [], p3, 3600);
  const w2 = store.loadWorld(p3);
  const a2 = w2.shops.find((s) => s.id === a.id)!;
  const b2 = w2.shops.find((s) => s.id === b.id)!;
  assert.deepEqual([a2.bestpoint, a2.bestpointat], [10_000, p3]);
  assert.deepEqual([b2.bestpoint, b2.bestpointat], [200, p1]);
});

test('ランキングの record は今いる店 (改装中を含む) の歴代最高点の一番高いもの。まだ決算していない店は null', () => {
  const { g, a, b } = town();
  assert.equal(bestRecord(g), null, 'まだ誰も決算していない');
  assert.equal(rankingData(g).find((r) => r.id === a.id)!.best_point, null);
  [a.bestpoint, a.bestpointat] = [100, T0 + 10];
  [b.bestpoint, b.bestpointat] = [300, T0 + 20];
  assert.deepEqual(bestRecord(g), { id: b.id, shop: b.shopname, point: 300, at: T0 + 20 });
  assert.match(rankingText(rankingData(g), [], bestRecord(g)), /# 街の歴代最高点 300点 B商店/);
  // 同点なら先に付けた店
  [a.bestpoint, a.bestpointat] = [300, T0 + 5];
  assert.equal(bestRecord(g)!.id, a.id);
  // 記録を持つ店が改装中でも、閉じていないので街の記録に数える。閉じたら数えない
  [b.bestpoint, b.bestpointat] = [500, T0 + 30];
  b.rest = { since: T0 + 40 } as unknown as NonNullable<typeof b.rest>;
  g.sortShops();
  assert.ok(!rankingData(g).some((r) => r.id === b.id), '改装中の店はランキングの行に出ない');
  assert.equal(bestRecord(g)!.id, b.id, '改装中でも街の記録に数える');
  g.closeShop(b.id, '自主閉店');
  assert.equal(bestRecord(g)!.id, a.id, '閉じた店は数えない');
});

test('API: 決算を越えると /me と /ranking の JSON に歴代最高点が出る', async () => {
  let now = T0;
  const { base, server } = await startServer({ clock: () => now });
  try {
    const { auth } = await registerShop(base, 'A商店');
    const me0 = (await (await fetch(base + '/api/v1/me?format=json', { headers: auth })).json()) as { best_point: unknown };
    assert.equal(me0.best_point, null, 'まだ決算していない');
    now += DEFAULT_CONFIG.oneDayTime + 60;
    const me = (await (await fetch(base + '/api/v1/me?format=json', { headers: auth })).json()) as { id: number; best_point: { point: number; at: number } | null };
    assert.ok(me.best_point && me.best_point.at > T0, '決算の時刻が付く');
    const rk = (await (await fetch(base + '/api/v1/ranking?format=json', { headers: auth })).json()) as {
      ranking: { id: number; best_point: number | null; best_at: number | null }[];
      record: { id: number; point: number } | null;
    };
    const mine = rk.ranking.find((r) => r.id === me.id)!;
    assert.equal(mine.best_point, me.best_point.point);
    assert.equal(mine.best_at, me.best_point.at);
    assert.ok(rk.record && rk.record.point >= me.best_point.point);
  } finally {
    server.close();
  }
});
