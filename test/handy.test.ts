// SOLD OUT for Muse — 2.0.0 14番目の職「なんでも屋」(handy) の決まりのテスト。
// 倍率などの数字はデータ (tools/v200-handy.json → items.json) の1か所だけに置き、ここでは大小関係と扱いを確かめる。
// This program is free software under the GNU GPL v2 or later. See LICENSE.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_CONFIG } from '../src/config.js';
import { BASE_ITEMS, CATALOG, MAX_ITEM, itemNoByName } from '../src/data/catalog.js';
import { enterShop, openShop } from '../src/engine/actions.js';
import { Game } from '../src/engine/game.js';
import { HANDY, HANDY_EXP_SUM_MAX, MERCHANT_JOB_MULTIPLIER } from '../src/engine/jobs.js';
import { settleShop } from '../src/engine/period.js';
import { jobView } from '../src/engine/tutorial.js';
import { newWorld } from '../src/engine/types.js';
import { checkUses, itemUseTime, loadUses, useItemAction } from '../src/engine/use.js';

const T0 = 1_800_000_000;
const BOOK = itemNoByName('転職のススメ');

function fixture(job = '') {
  const g = new Game(newWorld(T0, MAX_ITEM), DEFAULT_CONFIG, { next: () => 0.2 }, T0);
  const dt = openShop(g, { name: 'test', shopname: '試験商店' });
  dt.time = T0 - 48 * 3600;
  enterShop(g, dt, true);
  dt.job = job;
  return { g, dt };
}

/** 熟練 exp のときの1回の時間 (使えるかどうかは問わない) */
function useTime(job: string, no: number, useNo: number, exp: number): number {
  const { g, dt } = fixture(job);
  dt.exp[BASE_ITEMS[no].expitem ?? no] = exp;
  const u = checkUses(g, dt, loadUses(g, no)).find((x) => x.no === useNo)!;
  return itemUseTime(dt, u);
}

const handyUse = () => BASE_ITEMS[BOOK].uses.find((u) => u.params[3] === HANDY)!;

test('なんでも屋: 職ボーナスのある作業は、職なしより短く、その職の専門より長い (熟練0%でも100%でも)', () => {
  const specialists = BASE_ITEMS[BOOK].uses.filter((u) => Number(u.params[0]) > 0).map((u) => u.params[3]!);
  let checked = 0;
  for (const it of BASE_ITEMS) {
    if (!it) continue;
    for (const u of it.uses) {
      if (!u.jobs.length || !(u.time > 0)) continue;
      // その作業に職ボーナスが付く専門の職 (子の職は親のボーナスを受ける)
      const pro = specialists.find((code) => {
        const { g, dt } = fixture(code);
        const r = checkUses(g, dt, loadUses(g, it.no)).find((x) => x.no === u.no);
        return r && r.time < u.time;
      });
      if (!pro) continue;
      for (const exp of [0, 1000]) {
        const none = useTime('', it.no, u.no, exp);
        const handy = useTime(HANDY, it.no, u.no, exp);
        const special = useTime(pro, it.no, u.no, exp);
        assert.ok(handy <= none, `${it.name}/${u.name}: 職なし以下`);
        assert.ok(handy >= special, `${it.name}/${u.name}: 専門以上`);
        if (none >= 10) assert.ok(handy < none, `${it.name}/${u.name}: 職なしより速い`);
      }
      checked++;
    }
  }
  assert.ok(checked > 30, `確かめた作業 ${checked}`);
});

test('なんでも屋: 職ボーナスの無い作業 (修行キット・転職のススメなど) は職なしと同じ時間', () => {
  let checked = 0;
  for (const it of BASE_ITEMS) {
    if (!it) continue;
    for (const u of it.uses) {
      if (u.jobs.length || !(u.time > 0)) continue;
      assert.equal(useTime(HANDY, it.no, u.no, 0), useTime('', it.no, u.no, 0), `${it.name}/${u.name}`);
      checked++;
    }
  }
  assert.ok(checked > 5);
});

test('なんでも屋への転職: 熟練は1つも変わらず、確認には熟練の扱いが出て、お祝いは1店1回', () => {
  const { g, dt } = fixture('mine');
  dt.item[BOOK - 1] = 3;
  dt.exp[9] = 700;
  dt.exp[20] = 300;
  const before = { ...dt.exp };
  const u = handyUse();
  assert.throws(() => useItemAction(g, dt, BOOK, u.no, { count: 1 }), /確認: .*熟練はそのまま/);
  assert.equal(dt.job, 'mine', '確認だけでは転職しない');
  const r = useItemAction(g, dt, BOOK, u.no, { count: 1, confirm: true });
  assert.equal(dt.job, HANDY);
  assert.deepEqual(dt.exp, before, '熟練は消えも移りもしない');
  assert.match(r.result.function_return!, /お祝い/);
  // もう一度なんでも屋になっても、お祝いは無い
  const again = useItemAction(g, dt, BOOK, u.no, { count: 1, confirm: true });
  assert.doesNotMatch(again.result.function_return ?? '', /お祝い/);
  // なんでも屋から専門へ移るときは、ふつうの転職 (熟練が消える) で、そのことを確認に添える
  const toSword = BASE_ITEMS[BOOK].uses.find((x) => x.params[3] === 'sword')!;
  assert.throws(() => useItemAction(g, dt, BOOK, toSword.no, { count: 1 }), /なんでも屋に戻っても/);
});

test('職なしへの確認には、なんでも屋の案内が付く', () => {
  const { g, dt } = fixture('drug');
  dt.item[BOOK - 1] = 1;
  const none = BASE_ITEMS[BOOK].uses.find((u) => u.params[3] === '_default_')!;
  assert.throws(() => useItemAction(g, dt, BOOK, none.no, { count: 1 }), new RegExp(`確認: .*${CATALOG.jobTypes[HANDY]}`));
});

test('転職のススメの並び: 13職のあとになんでも屋、看板を下ろすは最後。番号は原作のまま', () => {
  const { g } = fixture();
  const shown = loadUses(g, BOOK).map((u) => u.params[3]);
  assert.equal(shown.at(-1), '_default_');
  assert.equal(shown.at(-2), HANDY);
  const orig = BASE_ITEMS[BOOK].uses.find((u) => u.params[3] === '_default_')!;
  assert.ok(handyUse().no > orig.no, 'なんでも屋の番号は後から足した続き');
});

test('なんでも屋の熟練の減り: 合計が線以下なら職なしより少なく、線を超えると職なしと同じ', () => {
  const settle = (job: string, exps: Record<number, number>) => {
    const { g, dt } = fixture(job);
    dt.money = 1e9;
    Object.assign(dt.exp, exps);
    settleShop(g, dt, T0, 1);
    return dt.exp;
  };
  const low = { 9: 800, 20: 600 };
  const a = settle('', low);
  const b = settle(HANDY, low);
  for (const k of Object.keys(low).map(Number)) {
    assert.ok(b[k] > a[k], `合計${800 + 600}: なんでも屋の方が残る`);
    assert.ok(b[k] <= low[k as 9 | 20], '増えはしない');
  }
  // 合計が線を超えると職なしと同じ
  const books = [9, 10, 12, 14, 15, 16];
  const high: Record<number, number> = {};
  for (const k of books) high[k] = 1000;
  assert.ok(books.length * 1000 > HANDY_EXP_SUM_MAX);
  assert.deepEqual(settle(HANDY, high), settle('', high));
});

test('職の分布: なんでも屋は13職の並びに入らず、特殊な職として別に数える', () => {
  const { g, dt } = fixture(HANDY);
  const other = openShop(g, { name: 'b', shopname: '別の店' });
  other.job = 'mine';
  void dt;
  const v = jobView(g);
  assert.ok(!v.jobs.some((x) => x.job === HANDY));
  assert.deepEqual(v.special.map((x) => [x.job, x.shops]), [[HANDY, 1]]);
  assert.ok(v.jobs.find((x) => x.job === 'mine')!.shops >= 1);
});

test('なんでも屋にも商人レベルの職補正がある', () => {
  assert.ok(Object.hasOwn(MERCHANT_JOB_MULTIPLIER, HANDY));
  assert.ok(MERCHANT_JOB_MULTIPLIER[HANDY] >= MERCHANT_JOB_MULTIPLIER['']);
});

test('なんでも屋のハウジング: 職ボーナスのある作業は全部本業で、暖炉は作業したレシピの職 (採る・作る) の率', async () => {
  const { harvestRecipe, isJobRecipe } = await import('../src/home/fixed.js');
  const { dt } = fixture(HANDY);
  const mine = BASE_ITEMS[9].uses.find((u) => u.jobs.length)!;
  const sword = BASE_ITEMS[20].uses.find((u) => u.jobs.length)!;
  assert.equal(isJobRecipe(dt, 9, mine.jobs), true);
  assert.equal(isJobRecipe(dt, 20, sword.jobs), true);
  assert.equal(isJobRecipe(dt, 20, []), false, '職ボーナスの無い作業は本業でない');
  assert.equal(harvestRecipe(dt, mine.jobs), true);
  assert.equal(harvestRecipe(dt, sword.jobs), false);
  assert.equal(harvestRecipe(fixture('mine').dt, sword.jobs), true, '専門職は今までどおり店の職で決まる');
});
