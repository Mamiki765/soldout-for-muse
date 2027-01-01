// SOLD OUT for Muse — 2.30.0 万引き・強盗・補助金・雑誌の紹介を店の数に合わせる決まり (リカさん 2027-01-01)。
// 決まり: 1位の当たりやすさは店数で変わらない・当たる軒数は店数に合わせて増える・同じ店に1回で2度は当たらない・1軒ごとの中身は変わらない
// This program is free software under the GNU GPL v2 or later. See LICENSE.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isNews } from '../src/api/tavern-news.js';
import { EVENTS, itemNoByName } from '../src/data/catalog.js';
import type { Game } from '../src/engine/game.js';
import { ROBBERS, SHOPLIFTERS } from '../src/engine/crime-texts.js';
import { EVENT_FUNCS, hitsPerEvent, SHOPS_PER_HIT } from '../src/engine/scripts.js';
import { seededRng } from '../src/engine/rng.js';
import { shownPeople, type Shop } from '../src/engine/types.js';
import { openTown } from './helpers.js';

type Code = keyof typeof SHOPS_PER_HIT;
const CODES = Object.keys(SHOPS_PER_HIT) as Code[];
const FROM_TOP: Code[] = ['manbiki', 'goutou'];
const LEATHER = itemNoByName('獣の革');
const ROBOT = itemNoByName('店番ロボット');

function town(n: number): Game {
  const { g } = openTown({
    now: 1_800_000_000,
    shops: Array.from({ length: n }, (_, i): [string, string] => [`o${i}`, `みせ第${i}号`]),
    each: { money: 1000 },
  });
  for (const s of g.shops) {
    s.rank = 5000;
    s.item[LEATHER - 1] = 100;
    s.showcase[0] = LEATHER;
    s.price[0] = 500;
  }
  g.newLogs.length = 0;
  return g;
}

const params = (code: Code) => (EVENTS.get(code)!.startfuncparam ?? '').split(',');
const fire = (g: Game, code: Code, at = g.now) => {
  g.newLogs.length = 0;
  return EVENT_FUNCS[`${code}:start`](g, params(code), 0, at);
};
const mine = (g: Game, s: Shop) => g.newLogs.filter((l) => l.from === s.id);
const townLines = (g: Game) => g.newLogs.filter((l) => l.from === 0);
const hits = (g: Game) => g.shops.filter((s) => mine(g, s).length);
/** そのイベントが回る順 */
const order = (g: Game, code: Code) => (FROM_TOP.includes(code) ? g.shops : [...g.shops].reverse());

test('小さい街では今までどおり1軒、大きい街では店数に合わせた軒数に、回る順の先から1度ずつ当たる', () => {
  for (const n of [3, 99, 320]) {
    for (const code of CODES) {
      const g = town(n);
      g.rand = () => 0; // 必ず当たる (端数の1軒も出る)
      const want = Math.ceil(hitsPerEvent(g, code));
      if (n <= SHOPS_PER_HIT[code]) assert.equal(want, 1);
      const first = order(g, code).slice(0, want).map((s) => s.id).sort();
      assert.deepEqual(fire(g, code), [0], 'その場で終わる (続くイベントにならない)');
      assert.deepEqual(hits(g).map((s) => s.id).sort(), first, `${code} ${n}店`);
      for (const s of hits(g)) assert.equal(mine(g, s).length, 1, `${code}: 同じ店に2度は当たらない`);
    }
  }
});

test('端数は、その割合の確率で1軒増える (平均が店数に比例する)', () => {
  const g = town(320);
  for (const code of CODES) {
    const mean = hitsPerEvent(g, code);
    const rng = seededRng(5);
    const seen = new Set<number>();
    let sum = 0;
    const N = 400;
    for (let i = 0; i < N; i++) {
      // 店の当たりは必ず (1000 の目だけ 0)、端数の目は本物の乱数
      for (const s of g.shops) s.item[LEATHER - 1] = 100;
      g.rand = (n = 1) => (n === 1 ? rng.next() : 0);
      fire(g, code);
      seen.add(hits(g).length);
      sum += hits(g).length;
    }
    assert.deepEqual([...seen].sort(), [Math.floor(mean), Math.ceil(mean)], code);
    assert.ok(Math.abs(sum / N - mean) < 0.1, `${code}: 平均 ${sum / N} (決まりは ${mean})`);
  }
});

test('補助金の額は街の人口 (画面に出る数) と同じ円で、同じ回の店はみな同じ額。人口が少なくても下限より下がらない', () => {
  const g = town(320);
  const least = Number(params('getmoney')[0]);
  g.rand = () => 0;
  for (const shown of [Math.trunc(least / 2), least * 3 + 7]) {
    g.world.people = shown * 10 + 9;
    assert.equal(shownPeople(g.world), shown);
    for (const s of g.shops) s.money = 1000;
    fire(g, 'getmoney');
    assert.ok(hits(g).length > 1);
    for (const s of hits(g)) assert.equal(s.money - 1000, Math.max(shown, least));
    assert.ok(townLines(g)[0].msg.includes(`それぞれ￥${Math.max(shown, least)}の補助金`), townLines(g)[0].msg);
  }
});

test('先頭の店が当たるかどうかは、店の数が増えても変わらない', () => {
  const small = town(20);
  const big = town(320);
  for (const code of CODES) {
    let hit = 0;
    for (let seed = 1; seed <= 60; seed++) {
      const got = [small, big].map((g) => {
        const rng = seededRng(seed);
        g.rand = (n = 1) => rng.next() * n;
        for (const s of g.shops) s.item[LEATHER - 1] = 100;
        fire(g, code);
        return mine(g, order(g, code)[0]).length;
      });
      assert.equal(got[1], got[0], `${code} 種${seed}`);
      hit += got[0];
    }
    assert.ok(hit > 0 && hit < 60, `${code}: 当たる回も外れる回もある`);
  }
});

test('1軒ごとの中身は、1軒だけ当たるときと同じ', () => {
  for (const code of CODES) {
    const state = (g: Game, s: Shop) => [s.item[LEATHER - 1], s.money, s.rank, mine(g, s).map((l) => l.msg)];
    const [one, many] = [town(20), town(320)];
    for (const g of [one, many]) {
      g.rand = () => 0;
      fire(g, code);
    }
    const want = state(one, hits(one)[0]);
    for (const s of hits(many)) assert.deepEqual(state(many, s), want, code);
  }
});

test('店番ロボットは店ごとに1体で守り、何も盗まれない', () => {
  for (const code of FROM_TOP) {
    const g = town(320);
    for (const s of g.shops) s.item[ROBOT - 1] = 1;
    g.rand = () => 0; // 当たって、ロボットが壊れる
    fire(g, code);
    assert.ok(hits(g).length > 1);
    for (const s of hits(g)) {
      assert.equal(s.item[ROBOT - 1], 0);
      assert.equal(s.item[LEATHER - 1], 100);
      assert.equal(s.rank, 5000);
    }
    assert.equal(townLines(g).length, 1);
  }
});

test('街の出来事は何軒に当たっても1行にまとまり、当たった店の名前が分かる', () => {
  for (const code of CODES) {
    const g = town(320);
    g.rand = () => 0;
    fire(g, code);
    assert.equal(townLines(g).length, 1, code);
    for (const s of hits(g)) assert.ok(townLines(g)[0].msg.includes(s.shopname), code);
    assert.ok(isNews(townLines(g)[0]), code + ': 酒場の噂に流れる');
  }
  const g = town(3);
  g.rand = () => 0;
  fire(g, 'getmoney');
  assert.match(townLines(g)[0].msg, /^みせ第\d+号へ￥\d+の補助金が支給されました$/);
});

test('強盗団は、被害・空振り・ロボットで防いだ店を1行にまとめ、店ごとの被害額が店の明細と合う', () => {
  const g = town(SHOPS_PER_HIT.goutou * 3);
  const [hurt, empty, guarded] = g.shops;
  empty.showcase[0] = 0;
  guarded.item[ROBOT - 1] = 1;
  g.rand = () => 0;
  fire(g, 'goutou');
  const yen = /計￥(\d+)/.exec(mine(g, hurt)[0].msg)![1];
  assert.equal(townLines(g).length, 1);
  const who = ROBBERS.find((c) => townLines(g)[0].msg.startsWith(c.intro + hurt.shopname))!;
  assert.deepEqual(townLines(g).map((l) => l.msg), [
    `${who.intro}${hurt.shopname}で￥${yen}の被害が出ました。${guarded.shopname}${who.broken}${empty.shopname}${who.empty}`,
  ]);
});

test('とても大きい街でも、街の出来事の1行は酒場の1回の文字数に収まる', () => {
  const g = town(1200);
  for (const s of g.shops) s.shopname = ('あ'.repeat(16) + s.id).slice(0, 20);
  g.rand = () => 0;
  for (const code of CODES) {
    fire(g, code);
    assert.ok(townLines(g)[0].msg.length < 1000, code);
    assert.match(townLines(g)[0].msg, /ほか\d+軒/, code);
  }
});

test('万引きで誰も被害に遭わなかった回 (防いだ・壊れた・空振り) は、どの犯人の文でも酒場の噂に流さない。文はその犯人のものでそろう', () => {
  const g = town(320);
  const seen = new Set<string>();
  for (let t = 0; t < 80; t++) {
    g.shops.forEach((s, i) => {
      s.item[ROBOT - 1] = i % 2;
      s.showcase[0] = 0;
    });
    // 店の当たりは必ず。ロボットの目だけ、防ぐ・壊れるを交互に (ロボットのいる店では 2回目の目)
    let k = 0;
    const robotRolls = [0, 1000]; // 壊れる・防ぐ
    g.rand = (n = 1) => (n === 1 ? 1 : k++ % 3 === 2 ? robotRolls[Math.trunc(k / 3) % 2] : 0);
    fire(g, 'manbiki', g.now + t * 300);
    assert.ok(townLines(g).length >= 1);
    for (const l of townLines(g)) assert.ok(!isNews(l), l.msg);
    const who = SHOPLIFTERS.find((c) => townLines(g)[0].msg.startsWith(c.came));
    seen.add(who?.came ?? 'ふだんの文');
    if (who) {
      assert.equal(townLines(g).length, 1);
      for (const part of [who.blocked, who.broken, who.empty]) assert.ok(townLines(g)[0].msg.includes(part), townLines(g)[0].msg);
    }
  }
  assert.equal(seen.size, SHOPLIFTERS.length + 1);
});

test('万引き・強盗の文はくじで変わり、どの文も全部出る。どれも店の名前と額が分かり、酒場に流れ、起きることは変わらない', () => {
  for (const n of [3, 320]) {
    for (const [code, intros] of [['manbiki', SHOPLIFTERS.map((c) => c.intro)], ['goutou', ROBBERS.slice(1).map((c) => c.intro)]] as const) {
      const seen = new Set<string>();
      let same: unknown;
      for (let t = 0; t < 80; t++) {
        const g = town(n);
        let rolls = 0;
        g.rand = () => (rolls++, 0);
        fire(g, code, g.now + t * 300);
        const [line, ...rest] = townLines(g);
        assert.equal(rest.length, 0);
        assert.ok(isNews(line), line.msg);
        for (const s of hits(g)) {
          const yen = /計￥(\d+)/.exec(mine(g, s)[0].msg)![1];
          assert.ok(line.msg.includes(s.shopname) && line.msg.includes('￥' + yen), line.msg);
        }
        seen.add(intros.find((i) => line.msg.startsWith(i)) ?? 'ふだんの文');
        // 文が違っても、ゲームの乱数を引く回数と、店に起きたことは同じ
        const state = [rolls, g.shops.map((s) => [s.item[LEATHER - 1], s.rank, mine(g, s).map((l) => l.msg)])];
        assert.deepEqual(state, (same ??= state));
      }
      assert.deepEqual([...seen].sort(), [...intros, 'ふだんの文'].sort(), `${code} ${n}店`);
    }
  }
});
