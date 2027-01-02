// SOLD OUT for Muse — スペース用キットの私室で、固定家具の見出しに合計ランクと基本税の割引を出す決まり。
// This program is free software under the GNU GPL v2 or later. See LICENSE.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';
import { NEWYEAR_TIMES } from '../src/engine/newyear-state.js';
import { FIXED, RANK_TOTAL_MAX, roomTaxData } from '../src/home/fixed.js';

const html = readFileSync('kit/space-sample.html', 'utf8');
const source = html.match(/^function fixedControls\([\s\S]*?^}/m)?.[0];
assert.ok(source, 'スペース見本に固定家具の欄がある');

/** now (UNIX秒) に見た、固定家具の欄 */
function view(room: unknown, now: number): string {
  return runInNewContext(`${source}; fixedControls([], false, room)`, {
    room, esc: String, yen: String, Date: { now: () => now * 1000, UTC: Date.UTC },
  });
}
const heading = (s: string) => s.match(/<h3>(.*?)<\/h3>/)![1];
const after = NEWYEAR_TIMES.taxEndCleared;

test('見出しの合計ランクと割引は、サーバーの room_tax と同じ数字', () => {
  const full = Object.fromEntries(FIXED.map((f) => [f.id, RANK_TOTAL_MAX / FIXED.length]));
  for (const ranks of [{}, { [FIXED[0].id]: 2 }, full]) {
    const d = roomTaxData(ranks);
    const s = view(d, after);
    assert.ok(heading(s).includes(`合計ランク ${d.rank_total}/${d.rank_max}`));
    assert.ok(heading(s).includes(`基本税 −${d.cut_percent}％`));
    assert.equal(s.includes('次のランクで'), d.next_cut_percent !== null);
  }
});

test('お年玉減税の間だけ、重ならないことを添える。終わりの時刻はサーバーと同じ', () => {
  const d = roomTaxData({});
  assert.match(view(d, after - 1), /お年玉減税と重ならず/);
  assert.doesNotMatch(view(d, after), /お年玉減税/);
});

test('room_tax を返さない前の版のサーバーでは、見出しは「固定家具」だけ', () => {
  assert.equal(heading(view(undefined, after)), '固定家具');
});
