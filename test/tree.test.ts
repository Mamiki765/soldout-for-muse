// ミューズの樹 (2.2.0) とミュートハンマーの決まり。
// This program is free software under the GNU GPL v2 or later. See LICENSE.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_CONFIG } from '../src/config.js';
import { BASE_ITEMS, MAX_ITEM, itemNoByName } from '../src/data/catalog.js';
import { enterShop, openShop } from '../src/engine/actions.js';
import { Game } from '../src/engine/game.js';
import { settleShop, turnPeriod } from '../src/engine/period.js';
import {
  TREE_BUFFS, TREE_HISTORY_KEEP, TREE_STAGES, taxRanking, plantTree, settleTree, treeCapRatio, treeData, treeExpDownCut, treeFruit, treeLevel,
  treeRequired, treeStockBonus,
} from '../src/engine/tree.js';
import { newWorld, type World } from '../src/engine/types.js';
import { loadUses, useItemAction } from '../src/engine/use.js';
import { startRest } from '../src/engine/rest.js';
import { Store } from '../src/store.js';
import { registerShop, startServer } from './helpers.js';
import { pickTreeArt } from '../src/api/tree-view.js';

const T0 = 1_800_000_000;
const HAMMER = itemNoByName('ミュートハンマー');
const STOCK = TREE_BUFFS.find((b) => b.key === 'stock')!;
const EXPDOWN = TREE_BUFFS.find((b) => b.key === 'expdown')!;

function fixture(world: World = newWorld(T0, MAX_ITEM)) {
  const g = new Game(world, DEFAULT_CONFIG, { next: () => 0.2 }, T0);
  const dt = openShop(g, { name: 'test', shopname: '試験商店' });
  dt.time = T0 - 48 * 3600;
  enterShop(g, dt, true);
  dt.money = 1e9;
  return { g, dt };
}

/** レベル lv ちょうどに育った樹 */
function treeAt(lv: number, base = 1_000_000) {
  let exp = 0;
  for (let l = 0; l < lv; l++) exp += treeRequired(l, base);
  return { exp, base, lv, history: [], plantedAt: T0 };
}

test('ミューズの樹: 次のレベルまでの経験値は育つほど増え、経験値が増えてもレベルは下がらない', () => {
  const base = 1_000_000;
  for (let l = 0; l < 300; l++) assert.ok(treeRequired(l + 1, base) > treeRequired(l, base), `Lv${l}`);
  let prev = 0;
  for (let exp = 0; exp < treeRequired(0, base) * 2000; exp += 777_777) {
    const { lv, into, need } = treeLevel(exp, base);
    assert.ok(lv >= prev);
    assert.ok(into >= 0 && into < need);
    prev = lv;
  }
  assert.ok(prev > 20, '十分な経験値なら節目を越える');
});

test('ミューズの樹: 恵みはレベルとともに強くなるだけで、上限に近づくが届かない', () => {
  assert.equal(treeCapRatio(0), 0);
  let prev = 0;
  for (let n = 1; n <= 5000; n++) {
    const r = treeCapRatio(n);
    assert.ok(r >= prev && r < 1, `n=${n} ${r}`);
    prev = r;
  }
});

test('ミューズの樹: 節目より前の恵みは付かず、節目を越えると付く', () => {
  const w = newWorld(T0, MAX_ITEM);
  assert.equal(treeStockBonus(w), 0, '樹が無い街は恵みなし');
  assert.equal(treeExpDownCut(w), 0);
  w.tree = treeAt(EXPDOWN.from);
  assert.equal(treeExpDownCut(w), 0, '節目ちょうどではまだ0 (付いてから育つ)');
  w.tree = treeAt(EXPDOWN.from + 1);
  assert.ok(treeExpDownCut(w) > 0 && treeExpDownCut(w) < EXPDOWN.max);
  assert.ok(treeStockBonus(w) > 0 && treeStockBonus(w) < STOCK.max);
});

test('ミューズの樹: 持ち時間の上限が延び、樹が育つほど縮まない', () => {
  const plain = new Game(newWorld(T0, MAX_ITEM), DEFAULT_CONFIG, { next: () => 0.2 }, T0);
  let prev = plain.config.maxStockTime;
  assert.equal(prev, DEFAULT_CONFIG.maxStockTime);
  for (const lv of [1, 5, 10, 30, 100]) {
    const w = newWorld(T0, MAX_ITEM);
    w.tree = treeAt(lv);
    const g = new Game(w, DEFAULT_CONFIG, { next: () => 0.2 }, T0);
    assert.ok(g.config.maxStockTime > DEFAULT_CONFIG.maxStockTime && g.config.maxStockTime >= prev, `Lv${lv}`);
    assert.ok(g.config.maxStockTime < DEFAULT_CONFIG.maxStockTime + STOCK.max);
    prev = g.config.maxStockTime;
  }
  assert.equal(DEFAULT_CONFIG.maxStockTime, plain.config.maxStockTime, '設定そのものは書き換えない');
});

test('ミューズの樹: 熟練の減りは節目を越えると少なくなり、増えはしない', () => {
  const settle = (lv: number | null) => {
    const w = newWorld(T0, MAX_ITEM);
    if (lv !== null) w.tree = treeAt(lv);
    const { g, dt } = fixture(w);
    Object.assign(dt.exp, { 9: 800, 20: 600 });
    settleShop(g, dt, T0, 1);
    return dt.exp;
  };
  const none = settle(null);
  assert.deepEqual(settle(EXPDOWN.from - 1), none, '節目の前は樹が無いのと同じ');
  const grown = settle(EXPDOWN.from + 30);
  for (const [k, start] of [[9, 800], [20, 600]]) {
    assert.ok(grown[k] > none[k], `${k}: 樹の恵みで多く残る`);
    assert.ok(grown[k] < start, `${k}: 減らなくはならない`);
  }
});

test('ミューズの樹: 決算で、その決算に街が納めた税のぶん育つ。樹は下がらず、上がったら街の出来事に出る', () => {
  const { g, dt } = fixture();
  g.world.tree = plantTree(0, 0, T0);
  const base = g.world.tree.base;
  let exp = 0;
  let lv = 0;
  for (let i = 0; i < 40; i++) {
    const paid = base * (i % 3);
    g.recordSaleTax(dt, paid, paid * 3);
    g.newLogs.length = 0;
    settleTree(g, T0 + i);
    exp += paid;
    assert.equal(g.world.tree.exp, exp, '納めた税1円 = 経験値1');
    assert.ok(g.world.tree.lv >= lv, '下がらない');
    if (g.world.tree.lv > lv) assert.ok(g.newLogs.some((l) => l.msg.includes('ミューズの樹')), '育ったら出来事');
    lv = g.world.tree.lv;
    assert.ok(g.world.tree.history.length <= TREE_HISTORY_KEEP);
  }
  assert.ok(lv > 0);
});

test('ミューズの樹: 樹のお金は動かない (決算で引かれる額は樹があっても無くても同じ)', () => {
  const run = (withTree: boolean) => {
    const w = newWorld(T0, MAX_ITEM);
    if (withTree) w.tree = treeAt(30);
    const { g, dt } = fixture(w);
    dt.moneystock = 5_000_000;
    dt.saletoday = 300_000;
    turnPeriod(g, T0);
    return [dt.money, dt.moneystock];
  };
  assert.deepEqual(run(true), run(false));
});

test('ミューズの樹を植える: 過去の納税が多いほど高いレベルから始まり、B は前期の税収から (少なすぎる街は下限)', () => {
  const a = plantTree(0, 0, T0);
  const b = plantTree(50_000_000, 10_000_000, T0);
  const c = plantTree(500_000_000, 10_000_000, T0);
  assert.equal(a.lv, 0);
  assert.ok(c.lv >= b.lv && b.lv >= 0);
  assert.ok(b.base > a.base, '前期の税収が多い街ほど B が大きい');
  assert.equal(b.base, c.base, 'B は過去の累計に左右されない');
});

test('ミューズの樹の実: 0〜3。最近の税が多いほど少なくならない。記録が少ないうちは0', () => {
  assert.equal(treeFruit([]), 0);
  assert.equal(treeFruit([100]), 0);
  const past = Array(21).fill(100);
  let prev = -1;
  for (const recent of [10, 50, 80, 100, 120, 300]) {
    const f = treeFruit([...past, ...Array(7).fill(recent)]);
    assert.ok(f >= 0 && f <= 3);
    assert.ok(f >= prev, `直近${recent}`);
    prev = f;
  }
  assert.ok(prev > 0);
});

test('GET /api/v1/town に樹が出る', async () => {
  const store = new Store(':memory:');
  const { server, base, app } = await startServer({ store });
  try {
    const { auth } = await registerShop(base, '樹の下の店');
    const r = await fetch(base + '/api/v1/town?format=json', { headers: auth });
    const j = (await r.json()) as { tree: NonNullable<ReturnType<typeof treeData>> };
    assert.equal(j.tree.name, 'ミューズの樹');
    assert.ok(j.tree.lv >= 0);
    assert.equal(j.tree.buffs.length, TREE_BUFFS.length);
    assert.ok(app.world.tree);
    const t = await (await fetch(base + '/api/v1/town', { headers: auth })).text();
    assert.match(t, /ミューズの樹 Lv\d+/);
  } finally {
    server.close();
  }
});

test('ミュートハンマー: 選んだ熟練1つだけ0%にし、ほかの熟練と職業レベルは変えない。確認が無ければ何も変えない', () => {
  const { g, dt } = fixture();
  dt.item[HAMMER - 1] = 2;
  dt.exp[20] = 700;
  dt.exp[9] = 400;
  dt.joblvpt = { 20: 123456, 9: 999 };
  const u = loadUses(g, HAMMER).find((x) => Number(x.params[0]) === 20)!;
  assert.throws(() => useItemAction(g, dt, HAMMER, u.no, { count: 1 }), /確認: /);
  assert.equal(dt.exp[20], 700, '確認だけでは消えない');
  assert.equal(dt.item[HAMMER - 1], 2);
  useItemAction(g, dt, HAMMER, u.no, { count: 1, confirm: true });
  assert.equal(dt.exp[20] ?? 0, 0);
  assert.equal(dt.exp[9], 400, 'ほかの熟練はそのまま');
  assert.deepEqual(dt.joblvpt, { 20: 123456, 9: 999 }, '職業レベルは下がらない');
  assert.equal(dt.item[HAMMER - 1], 1, 'ハンマーを1つ使う');
  // もともと 0% なら何も使わない
  assert.throws(() => useItemAction(g, dt, HAMMER, u.no, { count: 1, confirm: true }), /もともと0%/);
  assert.equal(dt.item[HAMMER - 1], 1);
});

test('ミュートハンマー: 熟練を集める本・地図すべて (13職と職のない系統) に1つずつ使い方がある', () => {
  const keys = BASE_ITEMS[HAMMER].uses.map((u) => Number(u.params[0]));
  assert.equal(new Set(keys).size, keys.length, '重ならない');
  const port = BASE_ITEMS[itemNoByName('転職のススメ')].uses.map((u) => Number(u.params[0])).filter((n) => n > 0);
  for (const k of port) assert.ok(keys.includes(k), `職の本・地図 ${BASE_ITEMS[k].name}`);
  for (const name of ['修行キット', '解体/梱包キット', '広告パック', '禁断の書']) assert.ok(keys.includes(itemNoByName(name)), name);
});

test('ミューズの樹: 改装に入った店が先払いした売上税と入金庫の税は、次の決算で1回だけ樹に入る', () => {
  const { g, dt } = fixture();
  g.world.tree = plantTree(0, 0, T0);
  g.recordSaleTax(dt, 12_345, 100_000); // 今期の売上税
  dt.moneystock = 4_000_000;             // 入金庫の税がかかる額
  const [deposit] = g.taxToday(dt);
  assert.ok(deposit > 0);
  startRest(g, dt, 3, '', true);
  const paid = 12_345 + deposit;
  assert.equal(dt.taxyesterday, paid, '改装で2種類の税を納めた');
  const before = g.world.tree.exp;
  settleTree(g, T0 + 1);
  assert.equal(g.world.tree.exp - before, paid, '休業中の次の決算で樹に入る');
  settleTree(g, T0 + 2);
  assert.equal(g.world.tree.exp - before, paid, '2回目の決算では入らない');
});

test('ミューズの樹: 売上税を払ったあとに閉店した店の税も、次の決算で樹に入る', () => {
  const { g, dt } = fixture();
  g.world.tree = plantTree(0, 0, T0);
  g.recordSaleTax(dt, 12_345, 100_000);
  g.closeShop(dt.id, 'テスト');
  g.sortShops();
  assert.equal(g.shops.length, 0);
  settleTree(g, T0 + 1);
  assert.equal(g.world.tree.exp, 12_345);
});

test('ミュートハンマー: まとめて叩いても1つ・1回ぶんしか使わない', () => {
  const { g, dt } = fixture();
  dt.item[HAMMER - 1] = 3;
  dt.exp[20] = 700;
  const u = loadUses(g, HAMMER).find((x) => Number(x.params[0]) === 20)!;
  useItemAction(g, dt, HAMMER, u.no, { count: 3, confirm: true });
  assert.equal(dt.exp[20] ?? 0, 0);
  assert.equal(dt.item[HAMMER - 1], 2);
});

test('ミューズの樹: 決算で樹が育ったら、同じ Game のうちに持ち時間の上限が新しい値になる', () => {
  const { g } = fixture();
  g.world.tree = plantTree(0, 0, T0);
  const before = g.config.maxStockTime;
  g.world.treetax = treeRequired(0, g.world.tree.base) * 3;
  settleTree(g, T0 + 1);
  assert.ok(g.world.tree.lv > 0);
  assert.ok(g.config.maxStockTime > before);
});

test('高額納税者の順位: 多い順・同額は同じ順位・上位10まで・0円は入らない・自分の順位は10位の外でも出る', () => {
  const rows = Array.from({ length: 15 }, (_, i) => ({ shop_id: i + 1, shop: 's' + (i + 1), tax: (15 - i) * 1000 }));
  rows.push({ shop_id: 99, shop: 'zero', tax: 0 });
  rows[1].tax = rows[0].tax; // 1位が2店
  const r = taxRanking(rows, 14);
  assert.equal(r.top.length, 10);
  for (let i = 1; i < r.top.length; i++) assert.ok(r.top[i].tax <= r.top[i - 1].tax && r.top[i].rank >= r.top[i - 1].rank);
  assert.equal(r.top[0].rank, r.top[1].rank, '同額は同じ順位');
  assert.equal(r.count, 15, '0円の店は数えない');
  assert.ok(r.me && r.me.rank > 10 && r.me.shop_id === 14);
  assert.equal(taxRanking(rows, 99).me, null, 'まだ納めていなければ順位なし');
});

test('GET /api/v1/tree: 樹と、前期・累計の高額納税者 (金額つき) と自分の順位', async () => {
  const { server, base } = await startServer();
  try {
    const { auth } = await registerShop(base, '納税の店');
    const j = (await (await fetch(base + '/api/v1/tree?format=json', { headers: auth })).json()) as {
      tree: { name: string }; ranking: { period: ReturnType<typeof taxRanking>; total: ReturnType<typeof taxRanking> };
    };
    assert.equal(j.tree.name, 'ミューズの樹');
    for (const r of [j.ranking.period, j.ranking.total]) {
      assert.ok(Array.isArray(r.top) && r.top.length <= 10);
      assert.ok('me' in r);
    }
    const t = await (await fetch(base + '/api/v1/tree', { headers: auth })).text();
    assert.match(t, /前期の高額納税者/);
    assert.match(t, /累計の高額納税者/);
  } finally {
    server.close();
  }
});

test('樹の絵: 無い段は前の段の絵、実は段ごとの絵かどの段にも合う絵、実0や木の絵が無ければ null', () => {
  const lvs = TREE_STAGES.map((s) => s.lv);
  const [first, second, third] = lvs;
  assert.deepEqual(pickTreeArt([`fruit-3.webp`], third, 3), { tree: null, fruit: null }, '木の絵が無ければ実も重ねない');
  const have = [`lv${first}.webp`, `lv${third}.webp`, `fruit-2.webp`, `fruit-${second}-2.webp`];
  assert.equal(pickTreeArt(have, second, 0).tree, `lv${first}.webp`, '無い段は前の段');
  assert.equal(pickTreeArt(have, third, 0).tree, `lv${third}.webp`);
  assert.equal(pickTreeArt(have, first, 2).fruit, 'fruit-2.webp', '段ごとの実が無ければどの段にも合う絵');
  assert.equal(pickTreeArt(have, third, 2).fruit, `fruit-${second}-2.webp`, '段ごとの実の絵があればそちら');
  assert.equal(pickTreeArt(have, third, 1).fruit, null, '数の違う実の絵は使わない');
  assert.equal(pickTreeArt(have, third, 0).fruit, null, '実0なら重ねない');
  assert.equal(pickTreeArt([`lv${lvs.at(-1)}.webp`], lvs.at(-1)! * 10, 0).tree, `lv${lvs.at(-1)}.webp`, '一番上の段より上でも一番上の段');
});

test('樹の恵みの1行: 付いていれば効き目、節目の前は「LvN で」の予告', () => {
  const w = newWorld(T0, MAX_ITEM);
  w.tree = treeAt(EXPDOWN.from - 1);
  const before = treeData(w)!.buffs.find((b) => b.key === 'expdown')!;
  assert.equal(before.active, false);
  assert.ok(before.label.startsWith(`Lv${EXPDOWN.from} で`));
  w.tree = treeAt(EXPDOWN.from + 5);
  for (const b of treeData(w)!.buffs) {
    assert.equal(b.active, true);
    assert.ok(b.label.startsWith(b.name), b.label);
  }
});

test('観戦ページ /view/tree: 樹と表。見学用リンクで入ったときだけ「この店は」の順位', async () => {
  const { server, base } = await startServer();
  try {
    const { auth } = await registerShop(base, '納税の店');
    let html = await (await fetch(base + '/view/tree')).text();
    assert.match(html, /ミューズの樹/);
    assert.match(html, /樹をよく育てた店 \(前期\)/);
    assert.match(html, /樹をよく育てた店 \(累計\)/);
    assert.doesNotMatch(html, /この店は/, '観戦だけでは自分の店は無い');
    const link = (await (await fetch(base + '/api/v1/view-link?format=json', { method: 'POST', headers: auth })).json()) as { url: string };
    const r = await fetch(link.url.replace('https://so.example', base), { redirect: 'manual' });
    const cookie = (r.headers.get('set-cookie') ?? '').split(';')[0];
    html = await (await fetch(base + '/view/tree', { headers: { cookie } })).text();
    assert.match(html, /この店は/);
    // 絵: /tree の art は絵が無ければ null、置いてない名前は 404
    const j = (await (await fetch(base + '/api/v1/tree?format=json', { headers: auth })).json()) as { art: { tree: string | null; fruit: string | null } };
    assert.ok('tree' in j.art && 'fruit' in j.art);
    assert.equal((await fetch(base + '/view/tree/static/../../package.json')).status, 404);
    assert.equal((await fetch(base + '/view/tree/static/lv99999.webp')).status, 404);
  } finally {
    server.close();
  }
});

test('樹のAPI: 抽選直後の加算は前期・累計だけに出て、決算をまたぐと累計だけ残る', async () => {
  let now = T0;
  const { server, base, app, store } = await startServer({ clock: () => now });
  try {
    const { auth, shopId } = await registerShop(base, 'くじの店');
    const game = new Game(app.world, app.config, { next: () => 0.9 }, now);
    const period = game.nextPeriodTime();
    const owner = store.ownerByShop(shopId)!;
    const before = store.ownerTaxTotals(owner.som);
    const yen = BigInt(BASE_ITEMS[itemNoByName('宝くじ')].price);
    store.addLotteryRanks(new Map([[shopId, { period, recent: yen, total: yen }]]));
    store.addLotteryRanks(new Map([[shopId, { period, recent: yen, total: yen }]]));
    assert.deepEqual(store.ownerTaxTotals(owner.som), before);
    const ranking = async () => {
      const res = await fetch(base + '/api/v1/tree?format=json', { headers: auth });
      assert.equal(res.status, 200);
      return ((await res.json()) as { ranking: { period: ReturnType<typeof taxRanking>; total: ReturnType<typeof taxRanking> } }).ranking;
    };
    const immediate = await ranking();
    assert.equal(immediate.period.me?.tax, Number(2n * yen));
    assert.equal(immediate.total.me?.tax, Number(2n * yen));
    now = period + 1;
    const next = await ranking();
    assert.equal(next.period.me, null);
    assert.equal(next.total.me?.tax, Number(2n * yen));
  } finally {
    server.close();
  }
});
