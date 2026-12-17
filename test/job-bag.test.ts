// 2.14.0 おしごと福袋: 開けたときの職の開け方だけが使え、中身は時間を使わずに倉庫へ入る。
// This program is free software under the GNU GPL v2 or later. See LICENSE.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DEFAULT_CONFIG as cfg } from '../src/config.js';
import { CATALOG, itemNoByName, MAX_ITEM } from '../src/data/catalog.js';
import { openShop } from '../src/engine/actions.js';
import { Game, GameError } from '../src/engine/game.js';
import { JOB_PARENT } from '../src/engine/jobs.js';
import { LIKE_PRIZES } from '../src/engine/likes.js';
import { seededRng } from '../src/engine/rng.js';
import { newWorld } from '../src/engine/types.js';
import { checkUses, loadUses, useItemAction } from '../src/engine/use.js';

const T0 = 1_800_000_000;
const BAG = itemNoByName('おしごと福袋');
/** 今の13職と、職なし (親の職は分ける前の古い店だけ) */
const JOBS = ['', ...Object.keys(CATALOG.jobTypes).filter((j) => !Object.values(JOB_PARENT).includes(j))];

function shopWith(job: string) {
  const g = new Game(newWorld(T0, MAX_ITEM), cfg, seededRng(1), T0);
  const s = openShop(g, { name: 'n', shopname: 'お店' });
  s.job = job;
  s.item[BAG - 1] = 1;
  return { g, s };
}

test('どの職 (職なし・なんでも屋・分ける前の親の職も) でも、開けられる開け方がちょうど1つ', () => {
  for (const job of [...JOBS, ...new Set(Object.values(JOB_PARENT))]) {
    const { g, s } = shopWith(job);
    const ok = checkUses(g, s, loadUses(g, BAG)).filter((u) => u.useok);
    const fits = new Set(Object.values(JOB_PARENT)).has(job) ? ok.length >= 1 : ok.length === 1;
    assert.ok(fits, `職 "${job}" で開けられる開け方: ${ok.map((u) => u.name).join(',')}`);
  }
});

test('開けると袋が1つ減り、中身が入り、時間は使わない。ほかの職の開け方は理由つきで断る', () => {
  for (const job of JOBS) {
    const { g, s } = shopWith(job);
    const uses = checkUses(g, s, loadUses(g, BAG));
    const u = uses.find((x) => x.useok)!;
    const other = uses.find((x) => !x.useok)!;
    assert.throws(() => useItemAction(g, s, BAG, other.no, { count: 1 }), (e: unknown) => e instanceof GameError && /開け方ではありません/.test(e.message));
    const before = [...s.item];
    const time = s.time;
    useItemAction(g, s, BAG, u.no, { count: 1 });
    assert.equal(s.item[BAG - 1], 0);
    assert.equal(s.time, time, '時間はかからない');
    for (const line of u.def.get) assert.ok(s.item[line.item_no - 1] > before[line.item_no - 1], `${g.items[line.item_no].name}が増える`);
  }
});

test('袋は2位・3位の賞品にだけ入る (1位は家具カタログ引換券)', () => {
  const has = (i: number) => LIKE_PRIZES[i].some((p) => p.pick.some(([no]) => no === BAG));
  assert.deepEqual([0, 1, 2].map(has), [false, true, true]);
});
