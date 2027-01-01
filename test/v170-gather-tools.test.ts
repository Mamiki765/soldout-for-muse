// SOLD OUT for Muse — 1.7.0 採る職の道具 (ツルハシ・木こりのオノ、2.23.0 から行商の背負い鞄) の決まり。数字はデータと GATHER_TOOLS から読む (AGENTS.md「テストの決まり」)
// This program is free software under the GNU GPL v2 or later. See LICENSE.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { DEFAULT_CONFIG } from '../src/config.js';
import { BASE_ITEMS, MAX_ITEM } from '../src/data/catalog.js';
import { enterShop, openShop } from '../src/engine/actions.js';
import { Game } from '../src/engine/game.js';
import { GATHER_TOOLS } from '../src/engine/gather-tools.js';
import { newWorld } from '../src/engine/types.js';
import { openXmasSeason } from '../src/engine/xmas.js';
import { useItemAction, useResultMessages } from '../src/engine/use.js';

const T0 = 1_800_000_000;
const MAP_MINE = 9;
const MAP_WOOD = 12;
const PICK = 142;
const AXE = 143;
const IRON = 5;
const MAP_TRADE = 14;
const LEATHER_BOOK = 16;

const PICK_TOOL = GATHER_TOOLS.find((t) => t.tool === PICK)!;
const AXE_TOOL = GATHER_TOOLS.find((t) => t.tool === AXE)!;
const useNo = (book: number, name: string) => BASE_ITEMS[book].uses.find((u) => u.name === name)!.no;
const ironLine = () => BASE_ITEMS[MAP_MINE].uses[useNo(MAP_MINE, '鉄鉱山へ行く')].get.find((l) => l.item_no === IRON)!;

// 乱数は、鉄鉱山の鉄塊の確率と「道具の倍率 (100+percent)% を掛けた確率」のちょうど間にする: 道具なしでは出ず、道具があれば出る (確率はデータから、職レベル0)
function fixture(job: string) {
  const p = Math.min(1000, ironLine().proba);
  const r = (p + (p * (100 + PICK_TOOL.percent)) / 100) / 2 / 1000;
  const g = new Game(newWorld(T0, MAX_ITEM), DEFAULT_CONFIG, { next: () => r }, T0);
  const dt = openShop(g, { name: 'test', shopname: '試験商店' });
  dt.job = job;
  dt.time = T0 - 48 * 3600;
  dt.money = 500_000;
  enterShop(g, dt, true);
  // 2.3.0: 聖夜の市の季節の使い方 (期間中だけ) も「どの使い方でも」に入るので、聖夜の市を開いた街で確かめる
  openXmasSeason(g, Date.UTC(2026, 11, 15) / 1000);
  dt.item[MAP_MINE - 1] = 1;
  dt.item[MAP_WOOD - 1] = 1;
  return { g, dt };
}

test('1.7.0 ツルハシ・木こりのオノ: エンジンの効き目は tools/v170-tool-jobs.json とそろい、ほかの職 (剣屋・木工細工屋) が作る', () => {
  const spec = JSON.parse(readFileSync('tools/v170-tool-jobs.json', 'utf8')).gather_tools;
  // 道具は版ごとの差分 (effect) に書く。エンジンの表は、その全部を合わせたものと同じ
  const diffs = readdirSync('tools').filter((f) => f.endsWith('.json')).map((f) => JSON.parse(readFileSync(`tools/${f}`, 'utf8')));
  // あとの版で足した「効かない使い方」は effect_skip に書く (2.30.0)
  const skips = diffs.flatMap((d) => (d.effect_skip ?? []) as { tool: number; skip: string[] }[]);
  const effects = diffs.flatMap((d) => (d.gather_tools?.effect ?? d.effect ?? []) as { tool: number; skip: string[] }[])
    .map((e) => ({ ...e, skip: [...e.skip, ...skips.filter((s) => s.tool === e.tool).flatMap((s) => s.skip)] }))
    .sort((a, b) => a.tool - b.tool);
  assert.deepEqual(GATHER_TOOLS.map((t) => ({ ...t, skip: [...t.skip] })), effects);
  for (const it of spec.items) assert.equal(BASE_ITEMS[it.no].name, it.name);
  const pick = BASE_ITEMS[20].uses.find((u) => u.get[0]?.item_no === PICK)!;
  assert.deepEqual(pick.jobs.map((j) => j.job), ['weapon']);
  const axe = BASE_ITEMS[17].uses.find((u) => u.get[0]?.item_no === AXE)!;
  assert.ok(axe.needexp && axe.needexp > 0, 'オノは木工細工入門の熟練で開く');
  for (const t of [PICK_TOOL, AXE_TOOL]) assert.ok(t.percent > 0 && t.wear > 0 && t.wear < 1);
});

test('1.7.0 ツルハシ: 持っていれば取れる確率が上がり (職レベルと足し算)、使った回数ぶん傷む。炭鉱にも効く', () => {
  const { g, dt } = fixture('mine');
  const iron = useNo(MAP_MINE, '鉄鉱山へ行く');
  useItemAction(g, dt, MAP_MINE, iron, { count: 1 });
  assert.equal(dt.item[IRON - 1], 0, '道具なしでは出ない乱数');
  dt.item[PICK - 1] = 1;
  const u = useItemAction(g, dt, MAP_MINE, iron, { count: 3 });
  assert.equal(dt.item[IRON - 1], ironLine().count * 3, '3往復とも出る');
  const msg = useResultMessages(g, dt, u);
  assert.ok(msg.includes(`山師のツルハシで+${PICK_TOOL.percent}% (3回)`), msg.join('\n'));
  assert.ok(msg.some((m) => /^山師のツルハシの耐久: \d+%$/.test(m)), msg.join('\n'));
  assert.ok(Math.abs(dt.bookwear![PICK][0] - PICK_TOOL.wear * 3) < 1e-9);
  const c = useItemAction(g, dt, MAP_MINE, useNo(MAP_MINE, '炭鉱に潜る'), { count: 1 });
  assert.ok(useResultMessages(g, dt, c).includes(`山師のツルハシで+${PICK_TOOL.percent}% (1回)`));
});

test('1.7.0 ツルハシ: 寿命に届いた回で壊れ、そのあとの回には効かない', () => {
  const { g, dt } = fixture('mine');
  dt.item[PICK - 1] = 1;
  dt.bookwear = { [PICK]: [1.21 - PICK_TOOL.wear / 2, 1.21] };
  const u = useItemAction(g, dt, MAP_MINE, useNo(MAP_MINE, '鉄鉱山へ行く'), { count: 3 });
  assert.equal(dt.item[PICK - 1], 0);
  assert.equal(dt.item[IRON - 1], ironLine().count, '壊れた1回目だけ効く');
  const msg = useResultMessages(g, dt, u);
  assert.ok(msg.includes('山師のツルハシが壊れました') && msg.includes(`山師のツルハシで+${PICK_TOOL.percent}% (1回)`), msg.join('\n'));
});

test('1.7.0 木こりのオノ: 近くの山への地図のどの行き先にも効く', () => {
  const { g, dt } = fixture('wood');
  dt.item[AXE - 1] = 2;
  dt.exp[MAP_WOOD] = 1000;
  for (const u of BASE_ITEMS[MAP_WOOD].uses.filter((x) => x.exp && x.get.length)) {
    const r = useItemAction(g, dt, MAP_WOOD, u.no, { count: 1 });
    if (!r.result.count) continue;
    assert.ok(useResultMessages(g, dt, r).includes(`木こりのオノで+${AXE_TOOL.percent}% (1回)`), u.name ?? '');
  }
});

const PACK_TOOL = GATHER_TOOLS.find((t) => t.book === MAP_TRADE)!;
const packName = BASE_ITEMS[PACK_TOOL.tool].name;

test('2.23.0 採る4職: 地図で採る・仕入れる職には、どの地図にも道具が1つずつある。作るのはその職ではない', () => {
  for (const map of [MAP_MINE, MAP_WOOD, MAP_TRADE]) {
    const mine = GATHER_TOOLS.filter((t) => t.book === map);
    assert.equal(mine.length, 1, BASE_ITEMS[map].name);
    const makers = BASE_ITEMS.flatMap((it) => (it.uses ?? []).filter((u) => u.get.some((l) => l.item_no === mine[0].tool)));
    assert.ok(makers.length > 0, '作り方がある');
    const own = new Set(BASE_ITEMS[map].uses.flatMap((u) => u.jobs.map((j) => j.job)));
    for (const u of makers) assert.ok(u.jobs.every((j) => !own.has(j.job)), BASE_ITEMS[mine[0].tool].name);
  }
});

test('2.23.0 行商の背負い鞄: 革細工入門の熟練で開き、剣市への地図のどの行き先にも効く。1回ごとに傷む', () => {
  const recipe = BASE_ITEMS[LEATHER_BOOK].uses.find((u) => u.get[0]?.item_no === PACK_TOOL.tool)!;
  assert.ok(recipe.needexp && recipe.needexp > 0);
  const { g, dt } = fixture('peddle');
  dt.money = 50_000_000;
  dt.item[PACK_TOOL.tool - 1] = 1;
  dt.item[MAP_TRADE - 1] = 1;
  dt.exp[MAP_TRADE] = 1000;
  let runs = 0;
  for (const def of BASE_ITEMS[MAP_TRADE].uses.filter((x) => x.exp && x.get.length)) {
    const r = useItemAction(g, dt, MAP_TRADE, def.no, { count: 1 });
    assert.equal(r.result.count, 1, def.name ?? '');
    runs++;
    assert.ok(useResultMessages(g, dt, r).includes(`${packName}で+${PACK_TOOL.percent}% (1回)`), def.name ?? '');
  }
  assert.ok(Math.abs(dt.bookwear![PACK_TOOL.tool][0] - PACK_TOOL.wear * runs) < 1e-9);
});

test('2.23.0 行商の背負い鞄: 持っていると、同じ乱数で仕入れられる量が減らず、合計は増える。ほかの地図には効かない', () => {
  const haul = (job: string, map: number, no: number, pack: boolean) => {
    const { g, dt } = fixture(job);
    let x = 1;
    g.rand = (n: number) => { x = (x * 48271) % 2147483647; return (x / 2147483647) * n; };
    dt.exp[map] = 1000;
    dt.money = 50_000_000;
    dt.item[map - 1] = 5;
    if (pack) dt.item[PACK_TOOL.tool - 1] = 1;
    const u = useItemAction(g, dt, map, no, { count: 1 });
    return { got: u.result.additem.reduce((n, l) => n + l.count, 0), wear: dt.bookwear?.[PACK_TOOL.tool]?.[0] ?? 0 };
  };
  const uses = BASE_ITEMS[MAP_TRADE].uses.filter((x) => x.exp && x.get.length);
  const total = (pack: boolean) => uses.reduce((n, u) => n + haul('peddle', MAP_TRADE, u.no, pack).got, 0);
  assert.ok(total(true) > total(false), `${total(true)} > ${total(false)}`);
  const iron = useNo(MAP_MINE, '鉄鉱山へ行く');
  assert.deepEqual(haul('mine', MAP_MINE, iron, true), haul('mine', MAP_MINE, iron, false), '鉱山では効かず、傷みもしない');
});
