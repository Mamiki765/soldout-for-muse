// SOLD OUT for Muse — 2.8.2 転職のススメ（無料版）の決まりのテスト。
// 職に就いていない店へ1つ配る・新しい店に1つ入る・使い方は転職のススメと同じ・維持費0・一覧に出ない・二重に配らない。
// This program is free software under the GNU GPL v2 or later. See LICENSE.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_CONFIG } from '../src/config.js';
import { BASE_ITEMS, MAX_ITEM, itemNoByName } from '../src/data/catalog.js';
import { enterShop, openShop } from '../src/engine/actions.js';
import { FREE_JOB_ITEM, FREE_JOB_KEY, giveFreeJobChange } from '../src/engine/campaign.js';
import { Game } from '../src/engine/game.js';
import { HANDY } from '../src/engine/jobs.js';
import { newWorld } from '../src/engine/types.js';
import { useItemAction } from '../src/engine/use.js';
import { findItem, itemsData } from '../src/api/views.js';
import { sha256, newToken } from '../src/store.js';
import { registerShop, startServer } from './helpers.js';

const T0 = 1_800_000_000;
const BOOK = itemNoByName('転職のススメ');
const FREE = itemNoByName('転職のススメ（無料版）');

function town() {
  const g = new Game(newWorld(T0, MAX_ITEM), DEFAULT_CONFIG, { next: () => 0.2 }, T0);
  const open = (name: string, job = '') => {
    const dt = openShop(g, { name, shopname: name + '商店' });
    dt.time = T0 - 48 * 3600;
    enterShop(g, dt, true);
    dt.job = job;
    return dt;
  };
  return { g, open };
}

test('無料版は転職のススメと同じ行き先・時間で、「看板を下ろしたい」(職なし) だけが無い', () => {
  assert.equal(FREE, FREE_JOB_ITEM);
  const key = (u: (typeof BASE_ITEMS)[number]['uses'][number]) => JSON.stringify([u.name, u.params, u.time, u.exptime, u.okmsg]);
  const paid = BASE_ITEMS[BOOK].uses.filter((u) => u.params[3] !== '_default_').map(key);
  assert.deepEqual(BASE_ITEMS[FREE].uses.map(key), paid);
  assert.ok(BASE_ITEMS[FREE].uses.some((u) => u.params[3] === HANDY), 'なんでも屋も選べる');
  for (const u of BASE_ITEMS[FREE].uses) assert.deepEqual(u.use.map((l) => [l.item_no, l.count]), [[FREE, 1]], `${u.name}: 使うのは無料版1つ`);
});

test('無料版は維持費0で、市場に入らず、棚・郵便・他店からの売り買いに乗らず、アイテム一覧に出ない (詳細は読める)', () => {
  const it = BASE_ITEMS[FREE];
  assert.equal(it.cost, 0);
  assert.ok(!(it.plus > 0), '市場に入らない');
  const g = town().g;
  for (const f of ['noshowcase', 'nosend', 'nobuy'] as const) assert.ok(g.itemFlag(FREE, f), f);
  assert.ok(!itemsData(g).some((r) => r.item === FREE), '一覧に出ない');
  assert.ok(itemsData(g).some((r) => r.item === BOOK), '有料の転職のススメは一覧に出る');
  assert.equal(findItem(String(FREE)), FREE, '品番の詳細は読める');
});

test('新しく開いた店には無料版が1つ入り、店の記録で知らされ、あとの一斉配布では二重に配らない', () => {
  const { g, open } = town();
  const dt = open('newbie');
  assert.equal(dt.item[FREE - 1], 1);
  assert.ok(dt.user[FREE_JOB_KEY]);
  assert.ok(g.newLogs.some((l) => l.from === dt.id && String(l.msg).includes(BASE_ITEMS[FREE].name)));
  assert.deepEqual(giveFreeJobChange(g), []);
  assert.equal(dt.item[FREE - 1], 1);
});

test('一斉配布: 職のない店にだけ1つずつ、予定だけ見ても何も変えず、1店1回 (使ったり捨てたりしても二度目は無い)', () => {
  const { g, open } = town();
  const none = open('none');
  const mine = open('mine', 'mine');
  const handy = open('handy', HANDY);
  for (const dt of [none, mine, handy]) {
    dt.item[FREE - 1] = 0;
    delete dt.user[FREE_JOB_KEY];
  }
  const plan = giveFreeJobChange(g, true);
  assert.deepEqual(plan.map((r) => r.shop), [none.id]);
  assert.equal(none.item[FREE - 1], 0, '予定だけでは配らない');
  const rows = giveFreeJobChange(g);
  assert.deepEqual(rows.map((r) => r.shop), [none.id]);
  assert.equal(none.item[FREE - 1], 1);
  assert.equal(mine.item[FREE - 1], 0, '職のある店には配らない');
  assert.equal(handy.item[FREE - 1], 0, 'なんでも屋も職のうち');
  none.item[FREE - 1] = 0; // 捨てた
  assert.deepEqual(giveFreeJobChange(g), [], '二度目は無い');
});

test('無料版で職に就ける: 確認のあと confirm で転職し、無料版を1つ使い、転職のお祝いも同じように付く', () => {
  const { g, open } = town();
  const dt = open('job');
  const u = BASE_ITEMS[FREE].uses.find((x) => x.params[3] === 'wood')!;
  assert.throws(() => useItemAction(g, dt, FREE, u.no, { count: 1 }), /確認:/);
  assert.equal(dt.job, '', '確認だけでは就かない');
  const r = useItemAction(g, dt, FREE, u.no, { count: 1, confirm: true });
  assert.equal(dt.job, 'wood');
  assert.equal(dt.item[FREE - 1], 0);
  assert.match(r.result.function_return ?? '', /お祝い/);
});

test('管理の入口: dry_run で相手だけ返し、配ったあとは同じ相手に二度配らない。一覧に無く、詳細は読める', async () => {
  const admin = newToken('sa_');
  const s = await startServer({ ratePerMinute: 10_000, prepare: (st) => st.setSetting('admin_token_hash', sha256(admin)) });
  try {
    const shop = await registerShop(s.base, '無料版の店', 'freejob');
    const adm = { authorization: 'Bearer ' + admin, accept: 'application/json' };
    const call = async (body: object) => (await fetch(s.base + '/api/v1/admin/free-job-change', { method: 'POST', headers: adm, body: JSON.stringify(body) })).json() as Promise<{ shops: { shop: number }[] }>;
    // 開店のときに入っているので、一斉配布の相手にはならない
    assert.deepEqual((await call({ dry_run: true })).shops, []);
    assert.deepEqual((await call({})).shops, []);
    const list = await (await fetch(s.base + '/api/v1/items', { headers: { ...shop.auth, accept: 'application/json' } })).json() as { item: number }[] | { items: { item: number }[] };
    const rows = Array.isArray(list) ? list : list.items;
    assert.ok(rows.length > 0 && !rows.some((r) => r.item === FREE));
    assert.equal((await fetch(s.base + `/api/v1/items/${FREE}`, { headers: shop.auth })).status, 200);
  } finally {
    s.server.close();
  }
});
