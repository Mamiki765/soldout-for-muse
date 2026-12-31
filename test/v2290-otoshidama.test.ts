// SOLD OUT for Muse — 2.29.0 お年玉ポチ袋の決まり (リカさん 2026-12-31)。元日0時に全店へ1つ・二重に配らない・お金は非課税・入りきらないなら開けない。
// This program is free software under the GNU GPL v2 or later. See LICENSE.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { itemsData } from '../src/api/views.js';
import { BASE_ITEMS, CATALOG } from '../src/data/catalog.js';
import { trash } from '../src/engine/actions.js';
import { CIGARETTE, giveOtoshidama, OTOSHIDAMA, OTOSHIDAMA_GREETING, otoshidamaNotice } from '../src/engine/campaign.js';
import { type Game, GameError } from '../src/engine/game.js';
import { NEWYEAR_TIMES } from '../src/engine/newyear-state.js';
import * as rest from '../src/engine/rest.js';
import { useItemAction } from '../src/engine/use.js';
import { openTown, registerShop, startServer } from './helpers.js';

const T0 = 1_800_000_000;
const def = BASE_ITEMS[OTOSHIDAMA];
const yen = Number(def.uses[0].params[0]);
const cocoa = def.uses[0].get.find((l) => l.item_no === CIGARETTE)!.count;

const town = (n = 1) => openTown({ now: T0, rand: 0.5, shops: Array.from({ length: n }, (_, i): [string, string] => ['n' + i, `お年玉の店${i}`]) });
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

const START = NEWYEAR_TIMES.start;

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
  assert.equal(g.newLogs.filter((l) => l.from === 0 && l.msg === OTOSHIDAMA_GREETING).length, 1, '街の一言は1回');
  open(g, shops[0]);
  assert.equal(giveOtoshidama(g), undefined);
  assert.equal(shops[0].item[OTOSHIDAMA - 1], 0);
});

/** 元日の少し前に2店を開いた、動いているサーバー */
async function running(now: number) {
  const time = { now };
  const s = await startServer({ clock: () => time.now });
  const ids = [(await registerShop(s.base, '朝のお店', 'asa')).shopId, (await registerShop(s.base, '夜のお店', 'yoru')).shopId];
  const bags = (world = s.store.loadWorld(time.now)) => ids.map((id) => world.shops.find((x) => x.id === id)!.item[OTOSHIDAMA - 1]);
  return { ...s, get app() { return s.app; }, time, bags };
}

test('サーバー: 元日0時の前は配らず、0時に配って保存する。街の時間・売上・乱数は進めず、起動し直しても二度は配らない', async () => {
  const s = await running(START - 60);
  try {
    assert.equal(s.app.sendOtoshidama(), START);
    assert.deepEqual(s.bags(), [0, 0]);
    s.time.now = START;
    const before = structuredClone(s.app.world);
    const { next } = s.app.rng;
    s.app.rng.next = () => { throw new Error('乱数を引いた'); };
    try {
      assert.equal(s.app.sendOtoshidama(), undefined);
    } finally {
      s.app.rng.next = next;
    }
    assert.deepEqual(s.bags(), [1, 1], '保存されている');
    const after = structuredClone(s.app.world);
    for (const x of after.shops) x.item[OTOSHIDAMA - 1] = 0;
    delete after.gifted;
    assert.deepEqual(after, before, '袋と印のほかは何も変わらない');
    s.restartApp();
    s.app.sendOtoshidama();
    assert.deepEqual(s.bags(), [1, 1]);
    assert.equal(s.store.readLogs(0, { limit: 500, scope: 'town' }).filter((l) => l.msg === OTOSHIDAMA_GREETING).length, 1);
  } finally {
    s.server.close();
  }
});

test('サーバー: 保存に失敗したら配る前に戻り、やり直せば配れる。止まっていて0時を過ぎても配る。三が日を過ぎたら配らない', async () => {
  const s = await running(START - 60);
  try {
    s.time.now = START + 3600;
    const save = s.store.saveWorld;
    s.store.saveWorld = () => { throw new Error('書けない'); };
    try {
      assert.throws(() => s.app.sendOtoshidama(), /書けない/);
      s.app.scheduleOtoshidama(20); // 失敗しても投げず、あとでやり直す
      assert.deepEqual(s.bags(s.app.world), [0, 0]);
      assert.equal(s.app.world.gifted, undefined);
    } finally {
      s.store.saveWorld = save;
    }
    for (let i = 0; i < 100 && !s.app.world.gifted; i++) await new Promise((r) => setTimeout(r, 20));
    assert.deepEqual(s.bags(), [1, 1]);
  } finally {
    s.server.close();
  }
  const late = await running(NEWYEAR_TIMES.end);
  try {
    assert.equal(late.app.sendOtoshidama(), undefined);
    assert.deepEqual(late.bags(), [0, 0]);
  } finally {
    late.server.close();
  }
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
