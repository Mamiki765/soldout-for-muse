// SOLD OUT for Muse — 2.29.0 お年玉ポチ袋の決まり (リカさん 2026-12-31)。全店に1つ・二重に配らない・お金は非課税・入りきらないなら開けない。
// This program is free software under the GNU GPL v2 or later. See LICENSE.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { itemsData } from '../src/api/views.js';
import { DEFAULT_CONFIG } from '../src/config.js';
import { BASE_ITEMS, CATALOG, MAX_ITEM } from '../src/data/catalog.js';
import { openShop, trash } from '../src/engine/actions.js';
import { CIGARETTE, giveOtoshidama, OTOSHIDAMA, otoshidamaNotice } from '../src/engine/campaign.js';
import { Game, GameError } from '../src/engine/game.js';
import * as rest from '../src/engine/rest.js';
import { newWorld } from '../src/engine/types.js';
import { useItemAction } from '../src/engine/use.js';

const T0 = 1_800_000_000;
const def = BASE_ITEMS[OTOSHIDAMA];
const yen = Number(def.uses[0].params[0]);
const cocoa = def.uses[0].get.find((l) => l.item_no === CIGARETTE)!.count;

function town(n = 1) {
  const g = new Game(newWorld(T0, MAX_ITEM), DEFAULT_CONFIG, { next: () => 0.5 }, T0);
  const shops = Array.from({ length: n }, (_, i) => openShop(g, { name: 'n' + i, shopname: `お年玉の店${i}` }));
  return { g, shops };
}
const open = (g: Game, s: ReturnType<typeof town>['shops'][number]) => useItemAction(g, s, OTOSHIDAMA, 0, { count: 1, confirm: true });

test('開けると袋が1つ減り、お金とココア味が入る。時間・税・売上・仕入れ・点数の元は動かない', () => {
  const { g, shops: [s] } = town();
  giveOtoshidama(g);
  const before = structuredClone(s);
  open(g, s);
  assert.equal(s.item[OTOSHIDAMA - 1], 0);
  assert.equal(s.money, before.money + yen);
  assert.equal(s.item[CIGARETTE - 1], before.item[CIGARETTE - 1] + cocoa);
  for (const k of ['time', 'taxtoday', 'saletoday', 'paytoday', 'profitstock', 'moneystock', 'rank'] as const) assert.equal(s[k], before[k], k);
  assert.ok(g.newLogs.some((l) => l.from === s.id && l.msg.includes(`￥${yen}が資金に入りました (非課税)`)), '明細に残る');
  assert.throws(() => open(g, s), GameError);
  assert.equal(s.money, before.money + yen, '袋が無ければ増えない');
});

test('ココア味を全部は持てないときは、confirm を付けても開けず、何も変わらない。ちょうど入るなら開く', () => {
  const { g, shops: [s] } = town();
  giveOtoshidama(g);
  s.item[CIGARETTE - 1] = BASE_ITEMS[CIGARETTE].limit - cocoa + 1;
  const before = structuredClone(s);
  assert.throws(() => open(g, s), (e: unknown) => e instanceof GameError && /袋はそのまま/.test(e.message));
  assert.deepEqual(s, before);
  s.item[CIGARETTE - 1]--;
  open(g, s);
  assert.equal(s.item[CIGARETTE - 1], BASE_ITEMS[CIGARETTE].limit);
  assert.equal(s.item[OTOSHIDAMA - 1], 0);
});

test('資金の上限を超えた分は入金庫へ回り、減らない', () => {
  const { g, shops: [s] } = town();
  giveOtoshidama(g);
  s.money = CATALOG.maxMoney - 1;
  const total = s.money + s.moneystock;
  open(g, s);
  assert.equal(s.money, CATALOG.maxMoney);
  assert.equal(s.money + s.moneystock, total + yen);
});

test('配布: 改装中も含む全店に1つずつ。見るだけでは変えず、二度目は開けた店にも配らない', () => {
  const { g, shops } = town(3);
  rest.startRest(g, shops[2], rest.REST_MAX_DAYS, '', true);
  const ids = shops.map((s) => s.id).sort();
  const world = structuredClone(g.world);
  assert.deepEqual(giveOtoshidama(g, true)!.map((r) => r.shop).sort(), ids);
  assert.deepEqual(g.world, world);
  assert.deepEqual(giveOtoshidama(g)!.map((r) => r.shop).sort(), ids);
  assert.ok(shops.every((s) => s.item[OTOSHIDAMA - 1] === 1));
  for (const s of shops) assert.equal(g.newLogs.filter((l) => l.from === s.id && l.msg === otoshidamaNotice(g)).length, 1);
  open(g, shops[0]);
  assert.equal(giveOtoshidama(g), undefined);
  assert.equal(shops[0].item[OTOSHIDAMA - 1], 0);
});

test('売り買い・郵便・処分ができず、市場にも一覧にも出ず、維持費もかからない。説明の額は中身と同じ', () => {
  const { g, shops: [s] } = town();
  for (const f of ['noshowcase', 'nosend', 'nobuy', 'notrash'] as const) assert.ok(g.itemFlag(OTOSHIDAMA, f), f);
  giveOtoshidama(g);
  assert.throws(() => trash(g, s, OTOSHIDAMA, 1), GameError);
  assert.deepEqual([def.cost, def.price, def.plus], [0, 0, 0]);
  assert.ok(!itemsData(g).some((r) => r.item === OTOSHIDAMA));
  for (const text of [def.info, def.uses[0].info ?? '']) {
    assert.ok(text.includes(`${yen.toLocaleString('en-US')}円（非課税）`), text);
    assert.ok(text.includes(`${BASE_ITEMS[CIGARETTE].name}${cocoa}本`), text);
  }
});
