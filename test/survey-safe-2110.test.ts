// SOLD OUT for Muse — 第2回アンケートから拾った、遊び方を変えない足し (2.11.0) の決まり。
// 所持上限で捨てる前の確認・digest の棚 (共有の棚と販売数)・wanted の条件・材料の探し方・市場への自然入荷・固定家具の納め途中。
// 数字はデータの1か所だけに置き、ここでは「既定は変わらない」「実行前に何も変えない」「二重に数えない」などを確かめる。
// This program is free software under the GNU GPL v2 or later. See LICENSE.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DEFAULT_CONFIG } from '../src/config.js';
import { BASE_ITEMS, MAX_ITEM, isPublicItem } from '../src/data/catalog.js';
import { enterShop, openShop } from '../src/engine/actions.js';
import { Game, GameError } from '../src/engine/game.js';
import { seededRng } from '../src/engine/rng.js';
import { newWorld, type Shop } from '../src/engine/types.js';
import { checkUses, loadUses, useItemAction, type RtUse } from '../src/engine/use.js';
import { digestData, digestText, itemDetailData, itemDetailText } from '../src/api/views.js';
import { ALERT_SETTING, WATCH_RULES, peekData } from '../src/engine/watch.js';
import { registerShop, startServer } from './helpers.js';

const T0 = 1_800_000_000;
type J = Record<string, any>;

function fixture(seed = 1) {
  const world = newWorld(T0, MAX_ITEM);
  const g = new Game(world, DEFAULT_CONFIG, seededRng(seed), T0);
  const a = openShop(g, { name: 'a', shopname: '試験商店A' });
  a.time = g.now - g.config.maxStockTime;
  a.money = 10_000_000;
  enterShop(g, a, true);
  return { g, a };
}

const isConfirm = (e: unknown) => e instanceof GameError && e.message.startsWith('確認:');
const snapshot = (dt: Shop) => JSON.stringify({ item: dt.item, exp: dt.exp, time: dt.time, money: dt.money });

/** 成果が確率だけ (確実にできる分が0) の作り方。干し草刈りのような採取 */
function chanceRecipe(g: Game, dt: Shop): RtUse {
  for (let no = 1; no <= MAX_ITEM; no++) {
    for (const u of loadUses(g, no)) {
      if (u.result.function || u.needexp > 0 || u.money > 0 || u.result.create.length !== 1) continue;
      const line = u.result.create[0];
      if (!(line.proba > 0 && line.proba < 1000) || line.no === no || u.use.some((l) => l.no === line.no)) continue;
      dt.item[no - 1] = Math.max(1, dt.item[no - 1]);
      for (const l of u.use) dt.item[l.no - 1] = Math.max(dt.item[l.no - 1], l.count * 3);
      const ok = checkUses(g, dt, loadUses(g, no)).find((x) => x.no === u.no);
      if (ok?.useok) return ok;
    }
  }
  throw new Error('確率で品ができる作り方が見つかりません');
}

/** 使い切る公開の材料がある作り方 (材料をそろえて使える状態で返す) */
function materialRecipe(g: Game, dt: Shop): RtUse {
  for (let no = 1; no <= MAX_ITEM; no++) {
    for (const u of loadUses(g, no)) {
      if (u.result.function || u.needexp > 0 || u.money > 0) continue;
      if (!u.use.some((l) => l.proba > 0 && l.no !== no && isPublicItem(l.no))) continue;
      dt.item[no - 1] = Math.max(1, dt.item[no - 1]);
      for (const l of u.use) dt.item[l.no - 1] = Math.max(dt.item[l.no - 1], l.count * 3);
      const ok = checkUses(g, dt, loadUses(g, no)).find((x) => x.no === u.no);
      if (ok?.useok) return ok;
    }
  }
  throw new Error('材料を使う作り方が見つかりません');
}

test('2.11.0: 確率でできる品も、所持上限で全部捨てる見込みなら confirm が無ければ何も変えない', () => {
  const { g, a } = fixture();
  const u = chanceRecipe(g, a);
  const product = u.result.create[0].no;
  a.item[product - 1] = g.items[product].limit; // もう上限
  const before = snapshot(a);
  assert.throws(() => useItemAction(g, a, u.itemno, u.no, { count: 1 }), isConfirm);
  assert.equal(snapshot(a), before, '材料も時間も使わない');
  const r = useItemAction(g, a, u.itemno, u.no, { count: 1, confirm: true });
  assert.ok(r.result.count > 0);
  assert.ok(a.item[product - 1] <= g.items[product].limit, '上限は超えない');
});

test('2.11.0: 1回の見込みが1個に満たない品でも、上限に達していれば確かめる (丸める前の見込みで比べる)', () => {
  const { g, a } = fixture();
  let found: { u: RtUse; no: number } | undefined;
  for (let no = 1; no <= MAX_ITEM && !found; no++) {
    for (const u of loadUses(g, no)) {
      if (u.result.function && !['lostbook', 'lostbooktool'].includes(u.result.function)) continue; // 傷みだけの使い方 (地図など) は確かめる対象
      const line = u.result.create.find((l) => l.proba > 0 && l.proba * l.count < 1000 && l.no !== no && !u.use.some((m) => m.no === l.no));
      if (!line) continue;
      a.exp[u.expno] = Math.max(a.exp[u.expno] ?? 0, u.needexp);
      a.item[no - 1] = Math.max(1, a.item[no - 1]);
      for (const l of u.use) a.item[l.no - 1] = Math.max(a.item[l.no - 1], l.count * 3);
      const ok = checkUses(g, a, loadUses(g, no)).find((x) => x.no === u.no);
      if (ok?.useok) { found = { u: ok, no: line.no }; break; }
    }
  }
  assert.ok(found, '1回の見込みが1個に満たない成果のある作り方');
  for (const l of found.u.result.create) if (l.no !== found.u.itemno && !found.u.use.some((m) => m.no === l.no)) a.item[l.no - 1] = 0;
  a.item[found.no - 1] = g.items[found.no].limit;
  const before = snapshot(a);
  assert.throws(() => useItemAction(g, a, found!.u.itemno, found!.u.no, { count: 1 }), isConfirm);
  assert.equal(snapshot(a), before);
});

test('2.11.0: 上限まで余裕があれば、確率でできる品は確認なしで作れる', () => {
  const { g, a } = fixture();
  const u = chanceRecipe(g, a);
  a.item[u.result.create[0].no - 1] = 0;
  assert.ok(useItemAction(g, a, u.itemno, u.no, { count: 1 }).result.count > 0);
});

test('2.11.0: 確認で止められても出来高のくじは引き直しにならない (止めてから confirm と、はじめから confirm で同じ結果)', () => {
  const run = (askFirst: boolean) => {
    const { g, a } = fixture(42);
    const u = chanceRecipe(g, a);
    const product = u.result.create[0].no;
    a.item[product - 1] = g.items[product].limit - 1;
    if (askFirst) assert.throws(() => useItemAction(g, a, u.itemno, u.no, { count: 3 }), isConfirm);
    useItemAction(g, a, u.itemno, u.no, { count: 3, confirm: true });
    return { items: JSON.stringify(a.item), next: g.rand(1_000_000) };
  };
  assert.deepEqual(run(true), run(false));
});

test('2.11.0: digest の棚は、同じ品のほかの棚を shared_with で指し、販売数は品ごとの数を足さずにそのまま出す', () => {
  const { g, a } = fixture();
  const item = 1;
  a.showcasecount = Math.max(a.showcasecount, 3);
  while (a.showcase.length < a.showcasecount) { a.showcase.push(0); a.price.push(0); }
  a.item[item - 1] = 10;
  a.showcase[0] = item; a.price[0] = g.items[item].price;
  a.showcase[1] = item; a.price[1] = g.items[item].price * 2;
  a.showcase[2] = 0; a.price[2] = 0;
  a.itemtoday[item] = 4;
  a.itemyesterday[item] = 7;
  const d = digestData(g, a, { newMine: 0, newTown: 0, newChat: 0, newBbs: 0 });
  const [s1, s2, s3] = d.shelves as J[];
  assert.deepEqual(s1.shared_with, [2]);
  assert.deepEqual(s2.shared_with, [1]);
  assert.equal(s1.stock, s2.stock, '在庫は倉庫の1つを両方が指す');
  assert.equal(s1.sold_today, a.itemtoday[item]);
  assert.equal(s2.sold_today, a.itemtoday[item], '棚ごとに割ったり足したりしない');
  assert.equal(s1.sold_yesterday, a.itemyesterday[item]);
  assert.ok(!('shared_with' in s3) && !('sold_today' in s3), '空の棚には付けない');
  assert.match(digestText(d), /棚2と共有/);
  // 1つの棚だけなら shared_with は付かない
  a.showcase[1] = 0; a.price[1] = 0;
  const d2 = digestData(g, a, { newMine: 0, newTown: 0, newChat: 0, newBbs: 0 });
  assert.ok(!('shared_with' in (d2.shelves as J[])[0]));
});

function wantedFixture() {
  const { g, a } = fixture();
  const b = openShop(g, { name: 'b', shopname: '試験商店B' });
  enterShop(g, b, true);
  const item = Array.from({ length: MAX_ITEM }, (_, i) => i + 1).find((no) => isPublicItem(no) && BASE_ITEMS[no].price >= 100 && !g.itemFlag(no, 'nobuy'))!;
  a.item[item - 1] = 5;
  const std = g.items[item].price;
  const price = Math.ceil((std * (WATCH_RULES.wantedPercent + 10)) / 100); // 既定のしきい値を少し超える
  g.world.orders ??= [];
  const id = Math.max(0, ...g.world.orders.map((o) => o.id)) + 1;
  g.world.orders.push({ id, shop: b.id, item, price, count: 10, left: 10, min: 0, escrow: price * 10, time: 0, created: g.now, expires: g.now + 48 * 3600 });
  a.user[ALERT_SETTING] = JSON.stringify({ mode: 'off', on: ['wanted'], off: [] });
  const wanted = () => peekData(g, a).alerts.filter((x) => x.type === 'wanted');
  return { g, a, b, id, std, price, wanted };
}

test('2.11.0: wanted は設定が無ければ今までどおり標準価格の既定の%以上で出る', () => {
  const { wanted, id } = wantedFixture();
  const w = wanted();
  assert.equal(w.length, 1);
  assert.equal(w[0].key, `wanted:${id}`, 'key は今までと同じ (設定を足しても二重に知らせない)');
});

test('2.11.0: wanted の単価の下限と締切で絞れて、key は変わらない', () => {
  const { a, wanted, id, std, price } = wantedFixture();
  const set = (x: object) => { a.user[ALERT_SETTING] = JSON.stringify({ mode: 'off', on: ['wanted'], off: [], ...x }); };
  set({ wanted_percent: Math.floor((price * 100) / std) + 1 });
  assert.equal(wanted().length, 0, '下限より安い募集は出さない');
  set({ wanted_percent: 1 });
  assert.equal(wanted()[0]?.key, `wanted:${id}`);
  set({ wanted_hours: 24 });
  assert.equal(wanted().length, 0, '締切まで48時間の募集は、24時間以内に絞ると出ない');
  set({ wanted_hours: 48 });
  assert.equal(wanted()[0]?.key, `wanted:${id}`);
  set({ wanted_percent: 'abc', wanted_hours: -1 });
  assert.equal(wanted().length, 1, '壊れた値は読まず既定で動く');
});

test('2.11.0: alerts の wanted_percent・wanted_hours は送ったものだけ変わり、mode だけ変えても残り、null で既定に戻る', async () => {
  let now = T0;
  const t = await startServer({ clock: () => now });
  try {
    const s = await registerShop(t.base, '見張りの店', 'mihari');
    const act = async (body: unknown): Promise<J> => {
      const j = (await (await fetch(t.base + '/api/v1/actions?format=json', { method: 'POST', headers: s.auth, body: JSON.stringify(body) })).json()) as J;
      return j.results ? j.results[0] : j;
    };
    const setting = () => JSON.parse(t.app.world.shops.find((x) => x.id === s.shopId)!.user[ALERT_SETTING] ?? '{}');
    now += 301;
    assert.equal((await act({ type: 'alerts', mode: 'power' })).ok, true);
    assert.ok(!('wanted_percent' in setting()) && !('wanted_hours' in setting()), '送らなければ足さない');
    assert.equal((await act({ type: 'alerts', wanted_percent: 150, wanted_hours: 12 })).ok, true);
    assert.equal(setting().mode, 'power', 'mode は前のまま');
    assert.equal(setting().wanted_percent, 150);
    assert.equal(setting().wanted_hours, 12);
    assert.equal((await act({ type: 'alerts', mode: 'normal' })).ok, true);
    assert.equal(setting().wanted_percent, 150, 'mode だけ変えても残る');
    assert.equal((await act({ type: 'alerts', wanted_hours: null })).ok, true);
    assert.ok(!('wanted_hours' in setting()));
    assert.equal(setting().wanted_percent, 150);
    assert.equal((await act({ type: 'alerts', wanted_percent: 0 })).ok, true);
    assert.ok(!('wanted_percent' in setting()), '0 で既定に戻る');
    const ng = await act({ type: 'alerts', wanted_percent: 1.5 });
    assert.equal(ng.ok, false, '整数でなければ断る');
  } finally {
    t.server.close();
  }
});

test('2.11.0: 材料が足りないときの理由に、公開の情報だけの探し方が付く', () => {
  const { g, a } = fixture();
  const u = materialRecipe(g, a);
  const mat = u.use.find((l) => l.proba > 0 && l.no !== u.itemno && isPublicItem(l.no))!;
  a.item[mat.no - 1] = 0;
  g.world.wholestore[mat.no - 1] = 0;
  const msg = (() => { try { useItemAction(g, a, u.itemno, u.no, { count: 1 }); return ''; } catch (e) { return (e as Error).message; } })();
  assert.match(msg, /足りない/);
  assert.match(msg, new RegExp(`GET /api/v1/items/${mat.no}`));
  assert.doesNotMatch(msg, /市場にあり/, '市場に無ければ「ある」とは言わない');
  g.world.wholestore[mat.no - 1] = 5;
  const msg2 = (() => { try { useItemAction(g, a, u.itemno, u.no, { count: 1 }); return ''; } catch (e) { return (e as Error).message; } })();
  assert.match(msg2, /市場にあり/);
});

test('2.11.0: 品の詳細の「入手」は、市場に自然に入る品とそうでない品を書き分ける', () => {
  const { g } = fixture();
  const natural = Array.from({ length: MAX_ITEM }, (_, i) => i + 1).find((no) => isPublicItem(no) && BASE_ITEMS[no].plus > 0)!;
  const notNatural = Array.from({ length: MAX_ITEM }, (_, i) => i + 1).find((no) => isPublicItem(no) && !(BASE_ITEMS[no].plus > 0))!;
  assert.match(itemDetailText(itemDetailData(g, natural)), /入手: 市場に入ってくる/);
  const t = itemDetailText(itemDetailData(g, notNatural));
  assert.match(t, /入手: 市場への自然入荷なし/);
  assert.match(t, /掘り出し物/, 'お客に売れた品が戻る道もあると書く');
});

test('2.11.0: digest の固定家具は、納め途中のものだけ出し、上げたら消える', async () => {
  const now = 1_800_000_000;
  const assetsDir = mkdtempSync(join(tmpdir(), 'soldout-2111-'));
  const t = await startServer({ assetsDir, clock: () => now, ratePerMinute: 10_000 });
  try {
    const s = await registerShop(t.base, '家具の店', 'kagu');
    const call = async (method: string, path: string, body?: unknown) => {
      const r = await fetch(t.base + path, { method, headers: { ...s.auth, accept: 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
      return { status: r.status, json: (await r.json()) as any };
    };
    const digest = async () => (await call('GET', '/api/v1/digest')).json;
    assert.deepEqual((await digest()).housing, [], '何も納めていなければ出さない');
    const home = (await call('GET', '/api/v1/home')).json;
    const coffer = home.fixed.find((f: J) => f.needs.length >= 2);
    const dt = t.app.world.shops.find((x) => x.id === s.shopId)!;
    for (const n of coffer.needs) dt.item[n.item - 1] = n.count;
    dt.moneystock = coffer.fee;
    const [first, ...rest] = coffer.needs;
    let room = (await call('POST', '/api/v1/home', { action: 'contribute', id: coffer.id, item: first.item, count: 1, if_rev: home.rev })).json.room;
    let h = (await digest()).housing;
    assert.equal(h.length, 1, 'ほかの固定家具は出さない');
    assert.equal(h[0].id, coffer.id);
    assert.equal(h[0].next_rank, coffer.rank + 1);
    const left = Object.fromEntries(h[0].left.map((x: J) => [x.item, x.left]));
    assert.equal(left[first.item], first.count - 1);
    for (const n of rest) assert.equal(left[n.item], n.count);
    room = (await call('POST', '/api/v1/home', { action: 'contribute', id: coffer.id, item: first.item, count: first.count - 1, if_rev: room.rev })).json.room;
    for (const n of rest) room = (await call('POST', '/api/v1/home', { action: 'contribute', id: coffer.id, item: n.item, count: n.count, if_rev: room.rev })).json.room;
    h = (await digest()).housing;
    assert.deepEqual(h[0].left, [], '納め終わりは left が空');
    assert.equal((await call('POST', '/api/v1/home', { action: 'upgrade', id: coffer.id, rank: coffer.rank + 1, if_rev: room.rev })).status, 200);
    assert.deepEqual((await digest()).housing, [], '上げたら消える');
  } finally {
    t.server.close();
    rmSync(assetsDir, { recursive: true, force: true });
  }
});
