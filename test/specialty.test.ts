// 専門店の判定と表示 (2.0.0-alpha.1、目安箱 SOLD OUT #14)。
// This program is free software under the GNU GPL v2 or later. See LICENSE.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_CONFIG } from '../src/config.js';
import { BASE_ITEMS, CATALOG, itemNoByName, MAX_ITEM } from '../src/data/catalog.js';
import { editShowcase, openShop } from '../src/engine/actions.js';
import { Game } from '../src/engine/game.js';
import { seededRng } from '../src/engine/rng.js';
import { specialtyChange, specialtyLine, specialtyOf } from '../src/engine/specialty.js';
import { newWorld } from '../src/engine/types.js';
import { rankingData } from '../src/api/views.js';
import { registerShop, startServer } from './helpers.js';

const T0 = 1_800_000_000;
const DRUG_BOOK = itemNoByName('薬調合入門');
const MILK = itemNoByName('ミノ牛乳');
const POTION = itemNoByName('ポーション');
const HERB = itemNoByName('薬草');

/** その品の使い方で作れる品 (成果) の品番 */
const products = (no: number) => new Set(BASE_ITEMS[no].uses.filter((u) => u.jobs?.length).flatMap((u) => u.get.map((l) => l.item_no)));

test('決まり: 薬屋の薬調合入門で作る品は、途中の品も完成品も同じ分類 (薬屋が自分の品だけで専門店を作れる)', () => {
  const types = new Set([...products(DRUG_BOOK)].map((no) => BASE_ITEMS[no].type));
  assert.equal(types.size, 1, [...products(DRUG_BOOK)].map((no) => `${BASE_ITEMS[no].name}:${CATALOG.itemTypes[BASE_ITEMS[no].type]}`).join(' '));
});

test('決まり: ミノ牛乳から作る品 (クリーム・チーズなど) はミノ牛乳と同じ分類', () => {
  for (const no of products(MILK)) assert.equal(BASE_ITEMS[no].type, BASE_ITEMS[MILK].type, BASE_ITEMS[no].name);
});

function setup() {
  const g = new Game(newWorld(T0, MAX_ITEM), DEFAULT_CONFIG, seededRng(1), T0);
  const a = openShop(g, { name: 'chihiro', shopname: 'チヒロ商店' });
  a.time = T0 - 48 * 3600;
  a.showcasecount = 3;
  a.showcase = [0, 0, 0];
  a.price = [0, 0, 0];
  for (const no of [POTION, HERB]) a.item[no - 1] = 100;
  return { g, a };
}

test('専門店: 空の棚は数えない。分類の違う品を置くと外れ、どの棚かを知らせる', () => {
  const { g, a } = setup();
  assert.equal(specialtyOf(g, a).type, 0, '棚が空なら専門店でない');
  assert.equal(specialtyLine(g, a), '');
  let before = specialtyOf(g, a);
  editShowcase(g, a, { slot: 0, itemno: POTION, percent: 100 });
  const drug = BASE_ITEMS[POTION].type;
  assert.equal(specialtyOf(g, a).type, drug, '空の棚があっても、並んだ品が全部同じ分類なら専門店');
  assert.match(specialtyChange(g, a, before)!, /^薬専門店になりました/);
  assert.match(specialtyLine(g, a), /^薬専門店 .*ランキングの札は出ません/);
  assert.equal(rankingData(g)[0].specialty, '', 'ランキングの札は原作どおり空の棚があると出ない');

  editShowcase(g, a, { slot: 1, itemno: POTION, percent: 110 });
  before = specialtyOf(g, a);
  assert.equal(specialtyChange(g, a, before), null, '変わらなければ何も言わない');
  editShowcase(g, a, { slot: 2, itemno: HERB, percent: 100 });
  const sp = specialtyOf(g, a);
  assert.deepEqual([sp.type, sp.main, sp.off], [0, drug, [3]]);
  const msg = specialtyChange(g, a, before)!;
  assert.match(msg, /^薬専門店でなくなりました/);
  assert.ok(msg.includes(`棚3 ${BASE_ITEMS[HERB].name}`), msg);
  assert.ok(specialtyLine(g, a).startsWith('専門店でない') && specialtyLine(g, a).includes('棚3'));

  before = specialtyOf(g, a);
  editShowcase(g, a, { slot: 2, itemno: 0, percent: 100 });
  assert.match(specialtyChange(g, a, before)!, /^薬専門店になりました/, '外していた棚を空けると戻る');
});

test('API: 棚に並べた返事と GET /api/v1/me に専門店かどうかが出る', async () => {
  const { base, server, app } = await startServer();
  try {
    const { shopId, auth } = await registerShop(base, 'チヒロ商店', 'chihiro');
    const dt = app.world.shops.find((s) => s.id === shopId)!;
    dt.item[POTION - 1] = 50;
    dt.item[HERB - 1] = 50;
    dt.showcasecount = 3;
    const act = async (a: unknown) => (await fetch(base + '/api/v1/actions', { method: 'POST', headers: auth, body: JSON.stringify(a) })).text();
    assert.match(await act({ type: 'shelf', slot: 1, item: POTION, percent: 100 }), /薬専門店になりました/);
    const off = await act({ type: 'shelf', slot: 1, item: HERB, percent: 100 });
    assert.match(off, /原料専門店になりました/, '並んだ品が全部原料なら原料専門店');
    await act({ type: 'shelf', slot: 1, item: POTION, percent: 100 });
    assert.match(await act({ type: 'shelf', slot: 2, item: HERB, percent: 100 }), /薬専門店でなくなりました \(薬以外の棚: 棚2 /);
    assert.match(await (await fetch(base + '/api/v1/me', { headers: auth })).text(), /# 棚 .*\| 専門店でない \(薬以外の棚: 棚2 /);
    const me = (await (await fetch(base + '/api/v1/me?format=json', { headers: auth })).json()) as { specialty: { type: string; off: number[] } };
    assert.deepEqual(me.specialty.off, [2]);
    assert.equal(me.specialty.type, '');
  } finally {
    server.close();
  }
});
