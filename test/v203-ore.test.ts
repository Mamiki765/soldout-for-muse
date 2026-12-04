// SOLD OUT for Muse — 2.1.0 鉱石の行き先と樹脂板の決まり。
// 出る量・材料の数はデータ (tools/v203.json → items.json) にだけ置き、ここでは行き先・作り方どうしの大小を確かめる。
// This program is free software under the GNU GPL v2 or later. See LICENSE.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { BASE_ITEMS, itemNoByName } from '../src/data/catalog.js';

type Use = (typeof BASE_ITEMS)[number]['uses'][number];
const useOf = (item: string, name: string): Use => {
  const u = BASE_ITEMS[itemNoByName(item)].uses.find((x) => x.name === name);
  assert.ok(u, `${item} / ${name}`);
  return u;
};
/** 熟練100%で、成果を標準価格で売り、材料を標準価格で買ったときの1時間あたりの差額 (職ボーナスは行き先・作り方どうしで同じなので掛けない) */
const perHour = (u: Use) => {
  const out = u.get.reduce((s, l) => s + (l.count * l.proba / 1000) * BASE_ITEMS[l.item_no].price, 0);
  const cost = u.use.reduce((s, l) => s + (l.count * l.proba / 1000) * BASE_ITEMS[l.item_no].price, 0);
  return (out - cost - u.money) / (u.exptime / 3600);
};

const MINE = '近くの鉱山への地図';
const ORE_TRIPS = ['砂鉄の河床を探る', '青晶洞を探索する', '深層の鉱脈を掘る'];

// 中間素材 (精鋼板・研磨宝石) の材料が出回らなかったのは、鉱石の行き先が炭鉱より稼げず誰も行かなかったため (2026-12-03)。
// 炭鉱はわざといちばん弱い行き先 (1.5.0)。鉱石の行き先はそれより稼げ、いちばん稼げるミスリル鉱山は超えない。
test('鉱石の行き先は炭鉱より稼げ、ミスリル鉱山は超えない', () => {
  const coal = perHour(useOf(MINE, '炭鉱に潜る'));
  const top = perHour(useOf(MINE, 'ミスリル鉱山へ行く'));
  for (const name of ORE_TRIPS) {
    const v = perHour(useOf(MINE, name));
    assert.ok(v > coal, `${name} は炭鉱より稼げる`);
    assert.ok(v <= top, `${name} はミスリル鉱山を超えない`);
  }
});

test('精鋼板・研磨宝石の材料の鉱石は、鉱石の行き先で採れる', () => {
  const got = new Set(ORE_TRIPS.flatMap((n) => useOf(MINE, n).get.map((l) => l.item_no)));
  for (const name of ['鉄鉱石', '砂鉄', '宝石原石']) assert.ok(got.has(itemNoByName(name)), name);
});

// 二次加工 (樹脂板) は、材料の一次加工 (製材板) より稼げる (目標: 収入は 3次＞2次＞1次)。
test('樹脂板は標準価格で作って黒字で、材料の製材板を作るより稼げる', () => {
  const resin = perHour(useOf('木工細工入門', '樹脂板を作成する'));
  assert.ok(resin > 0, '黒字');
  assert.ok(resin > perHour(useOf('木工細工入門', '製材板を作成する')), '製材板より稼げる');
});
