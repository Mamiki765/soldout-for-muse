// 2.12.1 明細 (店の記録) に残らなかった操作を残す。決まり: 品・お金・時間が動いたら、動いた店の明細 (from が自分の店の行) に1行ある
// This program is free software under the GNU GPL v2 or later. See LICENSE.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_CONFIG } from '../src/config.js';
import { EVENTS, itemNoByName } from '../src/data/catalog.js';
import { buy, enterShop } from '../src/engine/actions.js';
import { addReserveAction } from '../src/engine/autoorders.js';
import { Game } from '../src/engine/game.js';
import { EVENT_FUNCS, USE_FUNCS } from '../src/engine/scripts.js';
import { shownPeople, type Shop } from '../src/engine/types.js';
import { loadUses, useItemAction } from '../src/engine/use.js';
import { openTown } from './helpers.js';

const CFG = { ...DEFAULT_CONFIG, couponTime: 0 };
const T0 = 1_800_000_000;

function setup() {
  const { g, shops: [a, b] } = openTown({
    now: T0,
    shops: [['a', 'あ商店'], ['b', 'い商店']],
    config: CFG,
    each: { money: 10_000_000, showcasecount: 4 },
  });
  g.newLogs.length = 0;
  return { g, a, b };
}

/** その店の明細 (from が自分) に出た行 */
const mine = (g: Game, dt: Shop) => g.newLogs.filter((l) => l.from === dt.id && (l.mode === 0 || l.mode === 1)).map((l) => l.msg);

test('棚から手で買われたら、売り手の明細にも品・数・額が残る (自動買取と同じく)', () => {
  const { g, a, b } = setup();
  const leather = itemNoByName('獣の革');
  b.item[leather - 1] = 10;
  b.showcase[0] = leather;
  b.price[0] = 500;
  enterShop(g, a, true);
  buy(g, a, { from: b.id, itemno: leather, count: 3 });
  const lines = mine(g, b);
  assert.equal(lines.length, 1, lines.join('\n'));
  assert.match(lines[0], new RegExp(`^${a.shopname}が棚の獣の革を3枚?.*@￥500\\(計￥1500、税￥\\d+\\)で買っていきました$`));
  assert.ok(mine(g, a).some((m) => m.includes('仕入')), '買い手の行は前からある');
});

test('予備時間に入れたら明細に残る (持ち時間が減って戻らない)', () => {
  const { g, a } = setup();
  enterShop(g, a, true);
  addReserveAction(g, a, 90);
  assert.ok(mine(g, a).some((m) => /^予備時間に.+入れました/.test(m)), mine(g, a).join('\n'));
});

test('use は実行した1回につき明細に1行 (入手・消費・時間)。実行できなかったときは残らない', () => {
  const { g, a } = setup();
  enterShop(g, a, true);
  // 材料を使って品を作る、ふつうの使い方を1つ選ぶ
  const kit = 10;
  const u0 = loadUses(g, kit).find((x) => x.use.length && x.result.create.length && !x.result.function)!;
  a.item[kit - 1] = 1;
  for (const l of u0.use) a.item[l.no - 1] = l.count * 2;
  const u = useItemAction(g, a, kit, u0.no, { count: 2, confirm: true });
  assert.ok(u.result.count > 0);
  const lines = mine(g, a);
  assert.equal(lines.length, 1, lines.join('\n'));
  assert.ok(lines[0].startsWith(`${g.items[kit].name}で「${u0.name}」×${u.result.count}`), lines[0]);
  assert.match(lines[0], /入手 /);
  assert.match(lines[0], /消費 /);
  assert.match(lines[0], /時間\d/);
  // 材料が無くて実行できない: 何も動かないので行も無い
  g.newLogs.length = 0;
  for (const l of u0.use) a.item[l.no - 1] = 0;
  assert.throws(() => useItemAction(g, a, kit, u0.no, { count: 1 }));
  assert.equal(mine(g, a).length, 0);
});

// 2.30.0 (リカさん 2027-01-01): 補助金の params は額そのものではなく下限になった (額は街の人口と同じ円)
test('街の行事の万引き・強盗・補助金・雑誌は、当たった店の明細にも残る (盗まれた品と数)', () => {
  const least = EVENTS.get('getmoney')!.startfuncparam!;
  const subsidy = Math.max(Number(least), shownPeople(setup().g.world));
  const cases: [string, string[], RegExp][] = [
    ['manbiki:start', ['1000', '0'], /^万引きに入られ、獣の革\d+.*を盗まれました \(計￥\d+\)$/],
    ['goutou:start', ['1000'], /^強盗に入られ、獣の革\d+.*を奪われ \(計￥\d+\)、人気が\d+%下がりました$/],
    ['getmoney:start', [least], new RegExp(`^補助金￥${subsidy}が資金に入りました$`)],
    ['getpop:start', ['1000'], /^雑誌で紹介され、人気が\d+%上がりました$/],
  ];
  for (const [fn, params, re] of cases) {
    const { g, a, b } = setup();
    const leather = itemNoByName('獣の革');
    for (const s of [a, b]) {
      s.item[leather - 1] = 40;
      s.showcase[0] = leather;
      s.price[0] = 500;
      s.money = 0;
    }
    g.rand = () => 0; // 必ず当たる
    EVENT_FUNCS[fn](g, params, 0);
    const hit = [a, b].find((s) => mine(g, s).length)!;
    assert.ok(hit, fn + ': どこかの店に当たる');
    assert.equal(mine(g, hit).length, 1, fn);
    assert.match(mine(g, hit)[0], re, fn);
  }
});

test('ほかの店からの万引き・悪い噂は、やられた店の明細にも残る (仕業の店の名は書かない)', () => {
  const { g, a, b } = setup();
  const leather = itemNoByName('獣の革');
  b.item[leather - 1] = 40;
  b.showcase[0] = leather;
  b.price[0] = 500;
  b.rank = 4000;
  g.rand = () => 0;
  const u = { arg: { message: '' }, params: [] } as unknown as Parameters<(typeof USE_FUNCS)[string]>[2];
  USE_FUNCS['badgossip:_local_2'](g, a, u, { dts: b, count: 1 });
  USE_FUNCS['badgossip:_local_1'](g, a, u, { dts: b, count: 1 });
  const lines = mine(g, b);
  assert.equal(lines.length, 2, lines.join('\n'));
  assert.match(lines[0], /^万引きに入られ、獣の革\d+.*を盗まれました \(計￥\d+\)$/);
  assert.match(lines[1], /^悪い噂が広まり、人気が\d+%下がりました$/);
  for (const m of lines) assert.ok(!m.includes(a.shopname), '仕業の店は書かない');
  assert.ok(mine(g, a).some((m) => /万引きは成功しました \(獣の革\d+.*を手に入れました\)/.test(m)), '盗んだ側の行に手に入れた品');
});
