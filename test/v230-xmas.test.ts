// 聖夜の市 (2.3.0) の決まり。数字は品のデータ (tools/v230-xmas.json → items.json) と src/data/xmas.json にだけ置き、ここでは大小と仕組みを確かめる。
// This program is free software under the GNU GPL v2 or later. See LICENSE.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_CONFIG } from '../src/config.js';
import { BASE_ITEMS, EVENTS, MAX_ITEM } from '../src/data/catalog.js';
import { enterShop, openShop } from '../src/engine/actions.js';
import { Game } from '../src/engine/game.js';
import { turnProc } from '../src/engine/turn.js';
import { newWorld, type World } from '../src/engine/types.js';
import { loadUses, useItemAction } from '../src/engine/use.js';
import { editKeep } from '../src/engine/keep.js';
import {
  XMAS_DISPLAY_ITEMS, XMAS_EVE_GIFT, XMAS_EVENT, XMAS_GIFT, giveXmasEve, XMAS_ITEMS, XMAS_STAGES, deliverXmas, inXmasSeason, openXmasSeason, xmasData, xmasDisplayTurn, xmasOpen, xmasWindow,
} from '../src/engine/xmas.js';
import { giftDesigns } from '../src/home/furniture.js';
import { topFloorFiles, xmasProgress } from '../src/api/viewer.js';
import { readdirSync } from 'node:fs';
import { registerShop, startServer } from './helpers.js';

const JST = 9 * 3600;
/** 日本時間の y年m月d日 h時 */
const at = (y: number, m: number, d: number, h = 0, min = 0) => Date.UTC(y, m - 1, d, h, min) / 1000 - JST;
const IN = at(2026, 12, 15, 12);
const OUT = at(2026, 11, 25, 12);

function fixture(now = IN, world: World = newWorld(now, MAX_ITEM), shops = 1) {
  const g = new Game(world, { ...DEFAULT_CONFIG, couponTime: 0 }, { next: () => 0.2 }, now);
  const list = Array.from({ length: shops }, (_, i) => {
    const dt = openShop(g, { name: 'test' + i, shopname: '試験商店' + i });
    dt.time = now - 48 * 3600;
    enterShop(g, dt, true);
    dt.money = 1e8;
    return dt;
  });
  return { g, dt: list[0], shops: list };
}

/** 期間中の街: 聖夜の市を開いてから Game を作り直す (イベントの書き換えは Game を作るときに効く) */
function openFixture(shops = 1) {
  const f = fixture(IN, undefined, shops);
  openXmasSeason(f.g, IN);
  const g = new Game(f.g.world, f.g.config, { next: () => 0.2 }, IN);
  const dt = g.shopById(f.dt.id)!;
  enterShop(g, dt, true);
  return { g, shops: f.shops.map((s) => g.shopById(s.id)!), dt };
}

test('聖夜の市は毎年12/1 0時〜12/25 24時 (日本時間) だけ (リカさん 12/06)', () => {
  for (const y of [2026, 2027, 2030]) {
    assert.ok(!inXmasSeason(at(y, 11, 30, 23, 59)), `${y} 11/30`);
    assert.ok(inXmasSeason(at(y, 12, 1, 0, 0)), `${y} 12/1`);
    assert.ok(inXmasSeason(at(y, 12, 25, 23, 59)), `${y} 12/25`);
    assert.ok(!inXmasSeason(at(y, 12, 26, 0, 0)), `${y} 12/26`);
    assert.ok(!inXmasSeason(at(y, 7, 1)), `${y} 7/1`);
  }
  const w = xmasWindow(IN);
  assert.equal(w.end - w.start, 25 * 86400);
});

test('期間に入ると街の計算で日付で開き (くじではない)、期間の終わりで閉じる。期間外は開かない', () => {
  const ev = EVENTS.get(XMAS_EVENT)!;
  assert.ok(ev.startproba < 0, 'くじでは始まらない');
  // 期間の前日から、期間中へ時間を進める
  const before = at(2026, 11, 30, 23);
  const { g } = fixture(before);
  turnProc(g);
  assert.ok(!xmasOpen(g));
  const g2 = new Game(g.world, g.config, { next: () => 0.2 }, at(2026, 12, 1, 1));
  turnProc(g2);
  assert.ok(xmasOpen(g2));
  assert.equal(g2.world.events[XMAS_EVENT], xmasWindow(IN).end);
  // 終わったあと
  const g3 = new Game(g2.world, g2.config, { next: () => 0.2 }, at(2026, 12, 26, 1));
  turnProc(g3);
  assert.ok(!xmasOpen(g3));
});

test('季節の品は維持費0で、品番は連番の最後に並ぶ。季節の行き先・作り方は全部「期間中だけ」の前処理つき', () => {
  for (const no of XMAS_ITEMS) assert.equal(BASE_ITEMS[no].cost, 0, BASE_ITEMS[no].name);
  // 季節の品は続き番号で並ぶ (あとから足した品はその後ろに続く。2.8.2 の転職のススメ（無料版）など)
  assert.equal(Math.max(...XMAS_ITEMS) - Math.min(...XMAS_ITEMS) + 1, XMAS_ITEMS.length);
  assert.ok(Math.max(...XMAS_ITEMS) <= MAX_ITEM);
  let seasonal = 0;
  for (const it of BASE_ITEMS) {
    for (const u of it?.uses ?? []) {
      const makes = u.get.some((l) => XMAS_ITEMS.includes(l.item_no));
      if (makes) assert.equal(u.func_before, 'xmas_season', `${it.name} ${u.name}`);
      if (u.func_before === 'xmas_season') seasonal++;
    }
  }
  assert.ok(seasonal >= XMAS_ITEMS.length, '季節の品はどれも期間中の使い方で手に入る');
  // 季節の使い方は、新しい本・地図ではなく今ある本・地図に足した (熟練はいつもの本・地図に付く)
  for (const it of BASE_ITEMS) {
    if (!it || XMAS_ITEMS.includes(it.no)) continue;
    // 季節の品そのものに使い方は無い
  }
  for (const no of XMAS_ITEMS) assert.deepEqual(BASE_ITEMS[no].uses, [], BASE_ITEMS[no].name);
});

test('季節の行き先は期間外は断り、期間中は使える。期間中でも在庫・お金は負にならない', () => {
  const mapNo = 12; // 近くの山への地図
  const u = BASE_ITEMS[mapNo].uses.find((x) => x.func_before === 'xmas_season')!;
  const out = fixture(OUT);
  out.dt.item[mapNo - 1] = 1;
  assert.throws(() => useItemAction(out.g, out.dt, mapNo, u.no, { count: 1 }), /聖夜の市の期間/);
  const { g, dt } = openFixture();
  dt.item[mapNo - 1] = 1;
  useItemAction(g, dt, mapNo, u.no, { count: 1 });
  assert.ok(dt.item.every((n) => n >= 0));
  assert.ok(u.get.some((l) => dt.item[l.item_no - 1] > 0));
});

test('季節の作り方は職ボーナスで時間が短くなる (いつもの本と同じ)', () => {
  const book = 17; // 木工細工入門
  const u = loadUses(fixture().g, book).find((x) => x.def.func_before === 'xmas_season')!;
  const spent = (job: string) => {
    const { g, dt } = openFixture();
    dt.job = job;
    dt.item[book - 1] = 1;
    for (const l of u.use) dt.item[l.no - 1] = l.count;
    const before = dt.time;
    useItemAction(g, dt, book, u.no, { count: 1 });
    return dt.time - before;
  };
  assert.ok(spent('woodwork') < spent(''));
});

test('ツリーへの納品: 標準価格で代金、税はかかる。在庫・お金は負にならず、残りより多くは納めない', () => {
  const { g, dt } = openFixture();
  const stage = xmasData(g, dt).stage!;
  const first = stage.items[0];
  dt.item[first.item - 1] = first.target + 50;
  const money = dt.moneystock;
  const r = deliverXmas(g, dt, [{ item: first.item, count: first.target + 50 }]);
  assert.ok(r.msgs.length);
  assert.equal(dt.item[first.item - 1], 50, '残りの分だけ納める');
  const gross = first.target * first.price;
  assert.ok(dt.moneystock > money && dt.moneystock <= money + gross, '代金は標準価格まで (税を引く)');
  assert.ok(dt.item.every((n) => n >= 0));
  assert.equal(xmasData(g, dt).stage!.items[0].left, 0);
});

test('ツリーへの納品は1日に何回でもできる (2.6.1、リカさん 12/07 で1日1セットをやめた)。今の段にない品・★の品・期間外は断る', () => {
  const { g, dt } = openFixture();
  const stage = xmasData(g, dt).stage!;
  const [a, b] = stage.items;
  dt.item[a.item - 1] = 10;
  dt.item[b.item - 1] = 10;
  const notInStage = XMAS_ITEMS.find((no) => !stage.items.some((x) => x.item === no))!;
  dt.item[notInStage - 1] = 10;
  assert.throws(() => deliverXmas(g, dt, [{ item: notInStage, count: 1 }]), /集めていません/);
  editKeep(g, dt, b.item, false, true);
  assert.throws(() => deliverXmas(g, dt, [{ item: b.item, count: 1 }]), /★|大事/);
  const t0 = dt.time;
  deliverXmas(g, dt, [{ item: a.item, count: 1 }]);
  const once = dt.time - t0;
  assert.ok(once > 0, '1回ごとに運ぶ手間 (時間) はかかる');
  deliverXmas(g, dt, [{ item: a.item, count: 1 }]);
  assert.equal(dt.time - t0, once * 2, '同じ日の2回目も納められ、手間も同じだけかかる');
  assert.equal(dt.item[a.item - 1], 8);
  const out = fixture(OUT);
  out.dt.item[a.item - 1] = 1;
  assert.throws(() => deliverXmas(out.g, out.dt, [{ item: a.item, count: 1 }]), /期間/);
});

test('段の目標は営業中の店の数に比例する (店が多い街ほど多く、少ない街でも1以上)', () => {
  const small = openFixture(1);
  const big = openFixture(6);
  const s = xmasData(small.g, small.dt).stage!.items;
  const b = xmasData(big.g, big.dt).stage!.items;
  for (let i = 0; i < s.length; i++) {
    assert.ok(s[i].target >= 1);
    assert.ok(b[i].target >= s[i].target * 5, s[i].name);
  }
});

test('段がそろうと営業中の全店にタイムシガレット、次の段へ。全段そろうと記念の飾り家具を配る合図', () => {
  const { g, shops } = openFixture(2);
  const cig = 144;
  const before = shops.map((s) => s.item[cig - 1]);
  let gift = false;
  for (let stage = 0; stage < XMAS_STAGES.length; stage++) {
    const day = new Game(g.world, g.config, { next: () => 0.2 }, IN + stage * 86400);
    const dt = day.shopById(shops[0].id)!;
    const items = xmasData(day, dt).stage!.items;
    for (const x of items) dt.item[x.item - 1] = Math.max(dt.item[x.item - 1], x.left);
    const r = deliverXmas(day, dt, items.map((x) => ({ item: x.item, count: x.left })));
    assert.equal(xmasData(day, dt).done, stage + 1);
    gift = r.gift;
    assert.equal(gift, stage === XMAS_STAGES.length - 1);
  }
  assert.ok(gift);
  const after = g.world.shops.map((s) => s.item[cig - 1]);
  for (let i = 0; i < shops.length; i++) assert.ok(after[i] > before[i], '納めていない店にも届く');
  assert.ok(giftDesigns().some((f) => f.id === XMAS_GIFT), '記念の飾り家具がある');
});

test('納めたあとで改装中になった店にも段のお礼と記念家具が届き、納めていない改装中の店には届かない (2.7.2)', () => {
  const { g, shops } = openFixture(3);
  const cig = 144;
  const [helper, restAfter, restOnly] = shops;
  // restAfter は1段目に1つだけ納めてから休む。restOnly は納めずに休む
  {
    const items = xmasData(g, restAfter).stage!.items;
    restAfter.item[items[0].item - 1] = Math.max(restAfter.item[items[0].item - 1], 1);
    deliverXmas(g, restAfter, [{ item: items[0].item, count: 1 }]);
  }
  const far = IN + 60 * 86400;
  for (const s of [restAfter, restOnly]) s.rest = { since: IN, min: far, until: far };
  const before = shops.map((s) => s.item[cig - 1]);
  let giftShops: number[] = [];
  for (let stage = 0; stage < XMAS_STAGES.length; stage++) {
    const day = new Game(g.world, g.config, { next: () => 0.2 }, IN + stage * 86400);
    const dt = day.shopById(helper.id)!;
    const items = xmasData(day, dt).stage!.items;
    for (const x of items) dt.item[x.item - 1] = Math.max(dt.item[x.item - 1], x.left);
    const r = deliverXmas(day, dt, items.map((x) => ({ item: x.item, count: x.left })));
    if (r.gift) giftShops = r.giftShops;
  }
  const after = shops.map((s) => g.world.shops.find((x) => x.id === s.id)!.item[cig - 1]);
  assert.ok(after[0] > before[0], '営業中の店に届く');
  assert.ok(after[1] > before[1], '納めたあと改装中の店にも届く');
  assert.equal(after[2], before[2], '納めていない改装中の店には届かない');
  assert.ok(giftShops.includes(helper.id) && giftShops.includes(restAfter.id), '記念家具も届く');
  assert.ok(!giftShops.includes(restOnly.id), '納めていない改装中の店には記念家具も届かない');
});

test('季節の品を棚に並べると期間中だけ人気が上がり、何種類並べても1つ分', () => {
  const run = (kinds: number, open: boolean) => {
    const f = open ? openFixture() : fixture(OUT);
    const { g, dt } = f;
    dt.showcasecount = Math.max(dt.showcasecount, kinds);
    for (let i = 0; i < kinds; i++) {
      const no = XMAS_DISPLAY_ITEMS[i];
      dt.item[no - 1] = 5;
      dt.showcase[i] = no;
      dt.price[i] = g.items[no].price;
    }
    dt.rank = 3000;
    xmasDisplayTurn(g, 3600);
    return dt.rank - 3000;
  };
  assert.ok(run(1, true) > 0);
  assert.equal(run(3, true), run(1, true));
  assert.equal(run(1, false), 0);
  assert.equal(run(0, true), 0);
});

test('API: GET /api/v1/xmas と行動 xmas で納められる', async () => {
  let now = at(2026, 11, 30, 23);
  const s = await startServer({ clock: () => now });
  try {
    const { auth, shopId } = await registerShop(s.base, '聖夜商店');
    const off = await (await fetch(s.base + '/api/v1/xmas?format=json', { headers: auth })).json() as ReturnType<typeof xmasData>;
    assert.equal(off.open, false);
    // 期間に入ってから街の計算が回ると開く
    now = at(2026, 12, 1, 0, 30);
    await fetch(s.base + '/api/v1/digest', { headers: auth });
    const j = await (await fetch(s.base + '/api/v1/xmas?format=json', { headers: auth })).json() as ReturnType<typeof xmasData>;
    assert.equal(j.open, true);
    assert.ok(j.stage && j.stage.items.length > 0);
    assert.ok(shopId > 0);
    const first = j.stage!.items[0];
    // 手持ちが無ければ断る (在庫は負にならない)
    const r = await (await fetch(s.base + '/api/v1/actions?format=json', { method: 'POST', headers: auth, body: JSON.stringify({ type: 'xmas', items: [{ item: first.item, count: 1 }] }) })).json() as { results: { ok: boolean; msg: string[] }[] };
    assert.equal(r.results[0].ok, false);
    assert.match(r.results[0].msg.join(''), /在庫が足りません/);
  } finally {
    s.server.close();
  }
});

test('季節の完成品は期間中だけ値段が上がり客が増える。期間外は元の数字 (持ち越しで相場を壊さない)', () => {
  const out = fixture(OUT);
  const { g } = openFixture();
  for (const no of XMAS_DISPLAY_ITEMS) {
    assert.equal(out.g.items[no].price, BASE_ITEMS[no].price, BASE_ITEMS[no].name);
    assert.equal(out.g.items[no].popular, BASE_ITEMS[no].popular, BASE_ITEMS[no].name);
    assert.ok(g.items[no].price > BASE_ITEMS[no].price, BASE_ITEMS[no].name);
    assert.ok(g.items[no].popular < BASE_ITEMS[no].popular, BASE_ITEMS[no].name);
  }
});

test('イブ (12/24 日本時間0時) を過ぎると、その年1回だけ、いまある全店に記念の飾り家具を配る (2.4.0、リカさん 12/06)', () => {
  assert.ok(giftDesigns().some((f) => f.id === XMAS_EVE_GIFT), '配る飾り家具がある (作れない記念品)');
  const { g, shops: [operating, renovating, closed] } = openFixture(3);
  const eve = at(2026, 12, 24);
  renovating.rest = { since: eve - 3600, min: eve + 3600, until: eve + 7200 };
  g.closeShop(closed.id, '試験閉店', eve);
  giveXmasEve(g, at(2026, 12, 23, 23, 59));
  assert.equal(g.homeGifts.length, 0, '23日のうちは配らない');
  giveXmasEve(g, at(2026, 12, 24, 0, 1));
  assert.equal(g.homeGifts.length, 1);
  assert.equal(g.homeGifts[0].design, XMAS_EVE_GIFT);
  assert.deepEqual([...g.homeGifts[0].shops].sort(), [operating.id, renovating.id].sort(), '改装中にも配り、閉店済みの店は含めない');
  delete renovating.rest;
  giveXmasEve(g, at(2026, 12, 25, 12));
  assert.equal(g.homeGifts.length, 1, '同じ年に2回は配らない');
  // 期間外 (行事が閉じている) なら配らない
  const out = fixture(OUT);
  giveXmasEve(out.g, at(2026, 12, 26, 1));
  assert.equal(out.g.homeGifts.length, 0);
});

test('API: イブを過ぎて街の計算が回ると、店主の部屋にケーキが届く (二重には届かない)', async () => {
  let now = at(2026, 12, 23, 23);
  const s = await startServer({ clock: () => now });
  try {
    const { auth } = await registerShop(s.base, '聖夜商店');
    const owned = async () => ((await (await fetch(s.base + '/api/v1/home', { headers: { ...auth, accept: 'application/json' } })).json()) as { decor: { owned: { design: string }[] } }).decor.owned.filter((i) => i.design === XMAS_EVE_GIFT).length;
    await fetch(s.base + '/api/v1/digest', { headers: auth });
    assert.equal(await owned(), 0);
    now = at(2026, 12, 24, 1);
    await fetch(s.base + '/api/v1/digest', { headers: auth });
    assert.equal(await owned(), 1);
    now = at(2026, 12, 24, 5);
    await fetch(s.base + '/api/v1/digest', { headers: auth });
    assert.equal(await owned(), 1);
  } finally {
    s.server.close();
  }
});

test('観戦トップの酒場の絵は、聖夜の市の間だけクリスマス版。どちらも絵がある (2.4.0)', () => {
  const out = fixture(OUT).g;
  const { g } = openFixture();
  const normal = topFloorFiles(out);
  const xmas = topFloorFiles(g);
  assert.notDeepEqual(xmas, normal);
  // 何階まであるかは、用意した絵 (public/images の同じ版の …-1f.jpg・…-2f.jpg …) で決まる。用意した階は1つも漏らさず、下の階から順に出す
  const prepared = (list: string[]) => {
    const version = list[0].replace(/-1f\.jpg$/, '');
    const floors = readdirSync('public/images').filter((f) => f.startsWith(version + '-') && /^\d+f\.jpg$/.test(f.slice(version.length + 1)));
    const no = (f: string) => Number(/-(\d+)f\.jpg$/.exec(f)![1]);
    return floors.sort((a, b) => no(a) - no(b));
  };
  for (const list of [normal, xmas]) {
    assert.match(list[0], /-1f\.jpg$/, '1F から始まる');
    assert.deepEqual(list, prepared(list), '用意した階の絵が全部、順番どおり');
    list.forEach((f, i) => assert.match(f, new RegExp(`-${i + 1}f\\.jpg$`), '階が飛ばない'));
  }
  const floorOf = (f: string) => f.slice(f.lastIndexOf('-'));
  assert.deepEqual(xmas.map(floorOf), normal.map(floorOf), '通常版とクリスマス版で階がそろっている');
});

test('観戦トップのイベントタブとバナーは聖夜の市の間だけ表示する', async () => {
  let now = at(2026, 11, 30, 23);
  const s = await startServer({ clock: () => now, basePath: '/soldout' });
  try {
    const outside = await (await fetch(s.base + '/soldout/')).text();
    assert.match(outside, /id="fl1" checked/);
    assert.doesNotMatch(outside, /id="fl-event"|xmas-banner/);

    now = at(2026, 12, 1, 1);
    const inside = await (await fetch(s.base + '/soldout/')).text();
    assert.match(inside, /id="fl-event" checked/);
    assert.ok(inside.includes('<div class="tabs"><label for="fl-event">イベント</label>'), 'イベントの札がいちばん前');
    // どの階も、札・絵・その札を選んだときに絵を出す決まり (CSS) がそろっていて、階の順に並ぶ。通常版もクリスマス版も同じ
    for (const [html, files] of [[outside, topFloorFiles(fixture(OUT).g)], [inside, topFloorFiles(openFixture().g)]] as const) {
      const labels = [...html.matchAll(/<label for="fl(\d+)">(\d+)F<\/label>/g)].map((m) => [m[1], m[2]]);
      assert.deepEqual(labels, files.map((_, i) => [String(i + 1), String(i + 1)]));
      const shown = [...html.matchAll(/<img class="hero f(\d+)" src="\/soldout\/images\/([^"]+)"/g)].map((m) => [m[1], m[2]]);
      assert.deepEqual(shown, files.map((f, i) => [String(i + 1), f]));
      for (const [n] of shown) {
        assert.ok(html.includes(`id="fl${n}"`), `${n}F を選べる`);
        assert.ok(html.includes(`#fl${n}:checked~.f${n}`), `${n}F の札で絵が出る`);
      }
    }
    const imagePath = '/soldout/images/xmas-banner-2.4.0.png';
    assert.ok(inside.includes('src="' + imagePath + '"'));
    const image = await fetch(s.base + imagePath);
    assert.equal(image.status, 200);
    assert.equal(image.headers.get('content-type'), 'image/png');
    await image.arrayBuffer();
  } finally {
    s.server.close();
  }
});

test('観戦トップに、聖夜の市の間だけツリーの進み具合 (今の段・品ごとの納めた数/目標) が出る', () => {
  assert.equal(xmasProgress(fixture(OUT).g), '', '期間外は出さない');
  const { g } = openFixture(2);
  const html = xmasProgress(g);
  const d = xmasData(g);
  assert.ok(d.stage);
  assert.ok(html.includes(`${d.done}/${d.stages}段`));
  for (const x of d.stage!.items) {
    assert.ok(html.includes(x.name), x.name);
    assert.ok(html.includes(`${x.got}/${x.target}`), x.name);
    assert.equal(x.have, undefined, '観戦では手持ちを出さない');
  }
});

test('買い取り募集の一覧の一番上に、聖夜の市の間だけツリーの納品と、もらえるもの (代金・シガレット・家具) が出る', async () => {
  const { ordersData, ordersText } = await import('../src/api/views.js');
  assert.equal(ordersData(fixture(OUT).g, undefined, {}).xmas, undefined, '期間外は出さない');
  const { g, dt } = openFixture(2);
  const d = ordersData(g, dt, {});
  assert.ok(d.xmas?.stage);
  assert.match(d.xmas!.reward_text, /代金/);
  assert.ok(d.xmas!.reward_text.includes(g.items[144].name));
  const text = ordersText(d).split('\n');
  assert.ok(text[1].includes(d.xmas!.name), 'ルールの次、募集より上');
  assert.equal(ordersData(g, dt, { items: new Set([1]) }).xmas, undefined, '品で絞ったときは出さない');
});
