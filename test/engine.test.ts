// SOLD OUT for Muse — ゲーム本体のテスト
// This program is free software under the GNU GPL v2 or later. See LICENSE.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_CONFIG } from '../src/config.js';
import { BASE_ITEMS, CATALOG, itemNoByName, MAX_ITEM } from '../src/data/catalog.js';
import { buy, editShowcase, enterShop, openShop, deposit } from '../src/engine/actions.js';
import { Game, GameError } from '../src/engine/game.js';
import { getWholeStore } from '../src/engine/market.js';
import { seededRng } from '../src/engine/rng.js';
import { turn } from '../src/engine/turn.js';
import { newWorld, type World } from '../src/engine/types.js';
import { formatHms, useItemAction } from '../src/engine/use.js';

const T0 = 1_800_000_000;

function step(world: World, now: number, seed: number): Game {
  const g = new Game(world, DEFAULT_CONFIG, seededRng(seed), now);
  turn(g);
  return g;
}

function assertSane(world: World): void {
  for (const s of world.shops) {
    for (const [k, v] of Object.entries(s)) {
      if (typeof v === 'number') assert.ok(Number.isFinite(v), `${s.shopname}.${k} = ${v}`);
    }
    for (const v of s.item) assert.ok(Number.isFinite(v) && v >= 0, `item ${v}`);
    assert.ok(s.rank >= 0 && s.rank <= 10000);
  }
  for (const v of world.wholestore) assert.ok(Number.isFinite(v) && v >= 0);
  assert.ok(Number.isFinite(world.people));
}

test('原作の商品と追加商品を連続した品番で読み込める', () => {
  // 追加商品は後ろに連番で足す (途中に挟まない)
  assert.equal(itemNoByName('ミノバター') + 1, itemNoByName('ミュートハンマー'));
  assert.ok(itemNoByName('ミュートハンマー') <= MAX_ITEM);
  assert.equal(itemNoByName('大理石'), 147);
  assert.equal(BASE_ITEMS.slice(1).filter(Boolean).length, MAX_ITEM);
  assert.equal(BASE_ITEMS[133].name, '店用ペンキ');
  assert.equal(BASE_ITEMS[134].name, '転居許可証');
  assert.equal(BASE_ITEMS[131].name, '飼い葉桶');
  assert.equal(BASE_ITEMS[116].name, '短剣');
  assert.equal(BASE_ITEMS[115].name, '干し草');
  assert.equal(BASE_ITEMS[112].name, '調香の手引き');
  assert.equal(BASE_ITEMS[113].name, '乳菓のレシピ');
  assert.equal(itemNoByName('調香の手引き'), 112);
  assert.equal(itemNoByName('乳菓のレシピ'), 113);
  assert.equal(BASE_ITEMS[1].name, '薬草');
  assert.equal(BASE_ITEMS[70].name, 'ナユタの首飾り');
});

test('開店して、市場から仕入れて、並べて、時間がたつと売れる', () => {
  const world = newWorld(T0, MAX_ITEM);
  let g = new Game(world, DEFAULT_CONFIG, seededRng(1), T0);
  const a = openShop(g, { name: 'alice', shopname: 'アリス商店' });
  openShop(g, { name: 'bob', shopname: 'ボブの店' });
  assert.equal(world.shops.length, 2);
  assert.equal(a.money, 100000);
  assert.equal(a.showcasecount, 1);
  assert.equal(a.item[itemNoByName('陳列棚増築取壊キット') - 1], 1);

  // 市場に商品が入るまで時間を進める
  let now = T0;
  for (let i = 0; i < 12; i++) {
    now += 600;
    g = step(world, now, 100 + i);
  }
  assertSane(world);
  const cases = getWholeStore(g);
  assert.ok(cases.length > 0, '市場に商品が入荷している');

  // 薬草 (1) を仕入れて並べる
  const yakusou = itemNoByName('薬草');
  g = new Game(world, DEFAULT_CONFIG, seededRng(7), now);
  const shopA = world.shops.find((s) => s.name === 'alice')!;
  enterShop(g, shopA, true);
  const msg = buy(g, shopA, { from: 0, itemno: yakusou, count: 30 });
  assert.match(msg, /市場より薬草を/);
  assert.ok(shopA.item[yakusou - 1] > 0);
  editShowcase(g, shopA, { slot: 0, itemno: yakusou, percent: 100 });
  assert.equal(shopA.showcase[0], yakusou);

  const before = shopA.item[yakusou - 1];
  for (let i = 0; i < 36; i++) {
    now += 600;
    g = step(world, now, 1000 + i);
    assertSane(world);
  }
  const after = world.shops.find((s) => s.name === 'alice')!;
  assert.ok(after.item[yakusou - 1] < before, `売れている ${before} -> ${after.item[yakusou - 1]}`);
  assert.ok(after.moneystock > 0);

  g = new Game(world, DEFAULT_CONFIG, seededRng(9), now);
  enterShop(g, after, true);
  deposit(g, after, after.moneystock);
  assert.equal(after.moneystock, 0);
});

test('3日間 (決算を2回またぐ) 動かしても値が壊れない', () => {
  const world = newWorld(T0, MAX_ITEM);
  let g = new Game(world, DEFAULT_CONFIG, seededRng(2), T0);
  for (let i = 0; i < 8; i++) openShop(g, { name: 'm' + i, shopname: 'ミューズ' + i + '号店' });
  // 資金0のままだと、乱数しだいで2回目の決算までに全店が倒産して「決算が行われた」を確かめられない (イベントの数が変わると乱数の流れも変わる)
  for (const s of world.shops) s.money = 1_000_000;
  let now = T0;
  for (let i = 0; i < 6 * 24 * 3; i++) {
    now += 600;
    g = step(world, now, 5000 + i);
    if (i % 12 === 0) {
      // 各店がときどき仕入れて並べる
      for (const s of [...world.shops]) {
        const cases = getWholeStore(g).filter((c) => BASE_ITEMS[c.itemno].type !== 2); // 高い本は買えず並ばないので除く
        if (!cases.length) break;
        const c = cases[i % cases.length];
        enterShop(g, s, true);
        try {
          buy(g, s, { from: 0, itemno: c.itemno, count: 5 });
          editShowcase(g, s, { slot: 0, itemno: c.itemno, percent: 110 });
        } catch (e) {
          if (!(e instanceof GameError)) throw e;
        }
      }
    }
    assertSane(world);
  }
  assert.ok(world.shops.some((s) => s.rankingyesterday > 0), '決算が行われた');
  assert.ok(world.periodLog.length > 0);
});

test('商品を使う: 資金調達の方法 (ティッシュ配り)', () => {
  const world = newWorld(T0, MAX_ITEM);
  const g = new Game(world, DEFAULT_CONFIG, seededRng(3), T0);
  const s = openShop(g, { name: 'carol', shopname: 'キャロル堂' });
  const no = itemNoByName('資金調達の方法');
  s.item[no - 1] = 1;
  enterShop(g, s, true);
  const before = s.money;
  const u = useItemAction(g, s, no, 0, { count: 2 });
  assert.ok(u.result.count > 0);
  assert.equal(s.money, before + 3000 * u.result.count);
});

test('陳列棚増築取壊キット: 同じ数なら何も使わずキャンセル、変えたら増減と維持費を数字で返す', () => {
  const world = newWorld(T0, MAX_ITEM);
  const now = T0 + 24 * 3600;
  const g = new Game(world, DEFAULT_CONFIG, seededRng(3), now);
  const a = openShop(g, { name: 'alice', shopname: 'アリス商店' });
  a.time = now - 48 * 3600;
  enterShop(g, a, true);
  const kit = itemNoByName('陳列棚増築取壊キット');
  const before = { money: a.money, time: a.time };
  // 棚3つの維持費と増築費用はデータから (数字はここに書かない)
  const fee3 = `￥${CATALOG.showcaseCost[2]}`;
  const build3 = BASE_ITEMS[kit].uses[2];

  // use:0 は「棚を1つにする」。今も1つなのでキャンセル
  assert.throws(() => useItemAction(g, a, kit, 0, { count: 1 }), (e: unknown) => e instanceof GameError && /変更なし/.test(e.message));
  assert.equal(a.item[kit - 1], 1);
  assert.deepEqual({ money: a.money, time: a.time }, before);

  // use:2 は「棚を3つにする」(増築)
  // 増やすときも、confirm が無ければ見込みだけ
  assert.throws(
    () => useItemAction(g, a, kit, 2, { count: 1 }),
    (e: unknown) => e instanceof GameError && e.message.startsWith(`確認: 棚 1→3: 陳列枠+2、棚の維持費(決算ごと) ￥0→${fee3}、増築費用￥${build3.money} 時間`) && /confirm/.test(e.message),
  );
  assert.deepEqual([a.showcasecount, a.item[kit - 1], a.money, a.time], [1, 1, before.money, before.time]);
  const u = useItemAction(g, a, kit, 2, { count: 1, confirm: true });
  assert.equal(a.showcasecount, 3);
  assert.equal(u.result.function_return, `棚 1→3: 陳列枠+2、棚の維持費(決算ごと) ￥0→${fee3}`);
  assert.equal(a.item[kit - 1], 0);

  // 取り壊し: confirm が無ければ見込みだけ返して何も変えない
  a.item[kit - 1] = 1;
  a.showcase[1] = itemNoByName('薬草');
  const money = a.money;
  assert.throws(
    () => useItemAction(g, a, kit, 0, { count: 1 }),
    (e: unknown) => e instanceof GameError && e.message.startsWith(`確認: 棚 3→1: 陳列枠-2、棚の維持費(決算ごと) ${fee3}→￥0 (外れる: 棚2:薬草。在庫は倉庫に残ります)`) && /confirm/.test(e.message),
  );
  assert.deepEqual([a.showcasecount, a.item[kit - 1], a.money], [3, 1, money]);
  const d = useItemAction(g, a, kit, 0, { count: 1, confirm: true });
  assert.equal(a.showcasecount, 1);
  assert.equal(d.result.function_return, `棚 3→1: 陳列枠-2、棚の維持費(決算ごと) ${fee3}→￥0`);
});

test('棚を減らす見込みに出る費用・時間は、実行したときに掛かる分と同じ (目安箱#90)', () => {
  const now = T0 + 24 * 3600;
  const g = new Game(newWorld(T0, MAX_ITEM), DEFAULT_CONFIG, seededRng(3), now);
  const a = openShop(g, { name: 'alice', shopname: 'アリス商店' });
  enterShop(g, a, true);
  const kit = itemNoByName('陳列棚増築取壊キット');
  const uses = BASE_ITEMS[kit].uses;
  for (let to = 1; to < uses.length; to++) {
    const use = uses[to - 1];
    a.showcasecount = to + 1;
    a.showcase = Array(to + 1).fill(0);
    a.price = Array(to + 1).fill(0);
    a.item[kit - 1] = 1;
    a.time = now - 48 * 3600;
    a.money = use.money;
    assert.throws(
      () => useItemAction(g, a, kit, to - 1, { count: 1 }),
      (e: unknown) => e instanceof GameError && e.message.includes(`、取り壊し費用￥${use.money} 時間${formatHms(use.time)}。取り壊すなら`),
    );
    // 資金が足りなければ、何も減らない
    if (use.money > 0) {
      a.money = use.money - 1;
      const time = a.time;
      const r = useItemAction(g, a, kit, to - 1, { count: 1, confirm: true });
      assert.match(r.result.failReason ?? '', /資金が足りません/);
      assert.deepEqual([a.showcasecount, a.item[kit - 1], a.money, a.time], [to + 1, 1, use.money - 1, time]);
      a.money = use.money;
    }
    const time = a.time;
    useItemAction(g, a, kit, to - 1, { count: 1, confirm: true });
    assert.deepEqual([a.showcasecount, a.item[kit - 1], a.money, a.time - time], [to, 0, 0, use.time]);
  }
});

test('ランキングに職業と「○専門店」を出す (原作 inc-html-ranking.cgi)', async () => {
  const { rankingData, rankingText } = await import('../src/api/views.js');
  const world = newWorld(T0, MAX_ITEM);
  const g = new Game(world, DEFAULT_CONFIG, seededRng(5), T0);
  const a = openShop(g, { name: 'alice', shopname: 'アリス商店' });
  let r = rankingData(g)[0];
  assert.deepEqual([r.job, r.specialty], ['', '']);
  a.job = 'weapon';
  const yakusou = itemNoByName('薬草');
  a.showcasecount = 2;
  a.showcase = [yakusou, 0];
  r = rankingData(g)[0];
  assert.deepEqual([r.job, r.specialty], ['武器屋', ''], '空の棚があれば専門店にしない');
  a.showcase = [yakusou, yakusou];
  r = rankingData(g)[0];
  assert.equal(r.specialty, '原料');
  assert.match(rankingText(rankingData(g), []), /専門店:【武器屋】アリス商店/);
  // 1.3.0 から13職それぞれが職コード。名前をそのまま出す (熟練が並んで分けられなかった店だけ親の名前)
  a.job = 'material';
  assert.equal(rankingData(g)[0].job, '山師');
  for (const [code, name] of [['mine', '探鉱夫'], ['wood', '木こり'], ['leather', '革細工屋'], ['woodwork', '木工細工屋'], ['deco', '装飾細工屋'], ['sword', '剣屋'], ['staff', '杖屋'], ['shield', '盾屋'], ['mail', '鎧屋']]) {
    a.job = code;
    assert.equal(rankingData(g)[0].job, name);
  }
  a.job = 'drug';
  assert.equal(rankingData(g)[0].job, '薬屋');
});

test('v0.3.0: 革細工入門・木工細工入門の原作レシピは道具屋にも職業ボーナス (元のボーナスも残す)', () => {
  const want: [string, number, string][] = [
    ['革細工入門', 0, 'armor'], ['革細工入門', 1, 'armor'],
    ['木工細工入門', 0, 'weapon'], ['木工細工入門', 1, 'weapon'],
    ['木工細工入門', 2, 'armor'], ['木工細工入門', 3, 'armor'],
  ];
  for (const [book, use, old] of want) {
    const jobs = BASE_ITEMS[itemNoByName(book)].uses[use].jobs.map((j) => j.job).sort();
    assert.deepEqual(jobs, [old, 'tool'].sort(), `${book} ${use}`);
  }
});

test('開店数に上限なし・市場の入荷式は50店までは50、それを超えたら店数そのもの (1.0.4)', () => {
  const world = newWorld(T0, MAX_ITEM);
  const g = new Game(world, DEFAULT_CONFIG, seededRng(9), T0);
  for (let i = 0; i < 35; i++) openShop(g, { name: 's' + i, shopname: '店舗' + i + '号店' });
  assert.equal(g.marketUsers(), 50, '50店までは原作既定の50');
  for (let i = 35; i < 51; i++) openShop(g, { name: 's' + i, shopname: '店舗' + i + '号店' });
  assert.equal(g.marketUsers(), 51, '51店なら51 (50の倍数に切り上げない)');
  for (let i = 51; i < 151; i++) openShop(g, { name: 's' + i, shopname: '店舗' + i + '号店' });
  assert.equal(world.shops.length, 151, '100店を超えても開店できる');
  assert.equal(g.marketUsers(), 151, '150→151店で段差がない');
});

test('人口は内部の1/10 (原作 int($DTpeople/10)) で表示する', async () => {
  const { shownPeople } = await import('../src/engine/types.js');
  assert.equal(shownPeople({ people: 100009 }), 10000);
});
