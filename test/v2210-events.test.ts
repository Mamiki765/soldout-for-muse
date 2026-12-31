// SOLD OUT for Muse — 2.21.0 イベントの目録 (GET /events と観戦ページの目録) の決まり
// This program is free software under the GNU GPL v2 or later. See LICENSE.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_CONFIG } from '../src/config.js';
import { BASE_ITEMS, EVENTS, MAX_ITEM, overrideItemVisibility } from '../src/data/catalog.js';
import { LISTED_EVENTS, eventBook, eventName, eventsData, eventsNow, type EventEffect } from '../src/engine/events-view.js';
import { openShop } from '../src/engine/actions.js';
import { Game } from '../src/engine/game.js';
import { turnProc } from '../src/engine/turn.js';
import { XMAS_STAGES, openXmasSeason, startXmasGlow } from '../src/engine/xmas.js';
import { newWorld } from '../src/engine/types.js';
import { startServer } from './helpers.js';

const T0 = 1_800_000_000;
function game(...codes: string[]) {
  const w = newWorld(T0, MAX_ITEM);
  for (const c of codes) w.events[c] = T0 + 12345;
  return new Game(w, DEFAULT_CONFIG, { next: () => 0.2 }, T0);
}
const entry = (code: string) => eventBook().find((e) => e.code === code)!;
const effectIn = (code: string, no: number): EventEffect | null | undefined => entry(code).effects.find((x) => x.items.some((i) => i.item === no))?.effect;
const near = (a: number, b: number, msg: string) => assert.ok(Math.abs(a - b) <= 0.02, `${msg}: ${a} と ${b}`);

test('続く時間のあるイベントはどれも目録にあり、名前が付いている', () => {
  const lasting = [...EVENTS.values()].filter((e) => !e.auto_start || e.basetime + e.plustime > 0);
  assert.deepEqual(new Set(LISTED_EVENTS.map((e) => e.code)), new Set(lasting.map((e) => e.code)));
  const names = lasting.map((e) => eventName(e.code));
  assert.equal(new Set(names).size, names.length, '名前は重ならない');
  for (const e of lasting) assert.notEqual(eventName(e.code), e.info ?? e.code, `${e.code} に名前が無い`);
});

test('1つだけ開催中なら、今の変わり方は目録に書いた変わり方と同じ (どのイベントでも)', () => {
  for (const e of LISTED_EVENTS) {
    const now = eventsNow(game(e.code));
    assert.deepEqual(now.events.map((x) => x.code), [e.code]);
    assert.equal(now.items.length, new Set(e.params.map((p) => p.item_no)).size, e.code);
    for (const i of now.items) assert.deepEqual(i.effect, effectIn(e.code, i.item), `${e.code} ${i.name}`);
  }
});

test('違うイベントが同じ品に重なると、今の値は掛け算になり、両方の名前が出る', () => {
  for (const a of eventBook()) {
    for (const o of a.overlaps) {
      const now = eventsNow(game(a.code, o.code));
      for (const { item } of o.items) {
        const n = now.items.find((i) => i.item === item)!;
        const x = effectIn(a.code, item)!, y = effectIn(o.code, item)!;
        near(n.effect.price ?? 1, (x.price ?? 1) * (y.price ?? 1), `${a.name}+${o.name} ${n.name} 値段`);
        near(n.effect.customers ?? 1, (x.customers ?? 1) * (y.customers ?? 1), `${a.name}+${o.name} ${n.name} お客さん`);
        near(n.effect.popularity ?? 1, (x.popularity ?? 1) * (y.popularity ?? 1), `${a.name}+${o.name} ${n.name} 人気`);
        assert.deepEqual(new Set(n.events.map((e) => e.code)), new Set([a.code, o.code]));
      }
    }
  }
});

test('「同時に来ない」は、街の計算を動かしたとおり: 開いている間は始まらないものだけが、お互いに載る', () => {
  /** くじが必ず当たる街を1回計算して、開いているイベント。open は先に開けておくもの */
  const drawAll = (open?: string) => {
    const w = newWorld(T0, MAX_ITEM);
    openShop(new Game(w, DEFAULT_CONFIG, { next: () => 0 }, T0), { name: 't', shopname: '試験' });
    if (open) w.events[open] = T0 + 10 * 86400;
    turnProc(new Game(w, DEFAULT_CONFIG, { next: () => 0 }, T0 + 600));
    return new Set(Object.keys(w.events));
  };
  const usual = drawAll();
  assert.ok(usual.size > 1, 'くじが当たっている');
  for (const a of eventBook()) {
    const never = a.never_with.map((x) => x.code);
    for (const o of never) assert.ok(entry(o).never_with.some((x) => x.code === a.code), `${o} の側にも ${a.code}`);
    for (const o of a.overlaps) assert.ok(!never.includes(o.code));
    if (!EVENTS.get(a.code)!.auto_start) continue; // くじ以外 (日付・ツリー・噂) は次の test
    const now = drawAll(a.code);
    assert.ok(now.has(a.code));
    for (const o of never) assert.ok(!now.has(o), `${a.code} の間に ${o} が始まった`);
    for (const o of usual) if (o !== a.code && !now.has(o)) assert.ok(never.includes(o), `${a.code} の間は ${o} が始まらないのに、載っていない`);
  }
});

test('祝福の光の間にツリーがそろうと、聖夜の輝きも開いて両方続く。「同時に来ない」とは書かない', () => {
  const now = Date.UTC(2026, 11, 20) / 1000;
  const w = newWorld(now, MAX_ITEM);
  const g = new Game(w, DEFAULT_CONFIG, { next: () => 0.2 }, now);
  openXmasSeason(g, now);
  w.events.happy = now + 3600;
  w.xmas!.stage = XMAS_STAGES.length;
  assert.ok(startXmasGlow(g));
  assert.ok('happy' in w.events && 'xmas-glow' in w.events);
  assert.ok(!entry('happy').never_with.some((x) => x.code === 'xmas-glow'));
  assert.ok(!entry('xmas-glow').never_with.some((x) => x.code === 'happy'));
});

test('噂のイベントも、同じ品に効くものとの重なりに、お互いに載る', () => {
  const touches = (code: string) => new Set(EVENTS.get(code)!.params.map((p) => p.item_no));
  for (const a of LISTED_EVENTS.filter((e) => e.code.startsWith('kill-'))) {
    for (const b of LISTED_EVENTS) {
      if (a === b) continue;
      const shared = [...touches(a.code)].filter((no) => touches(b.code).has(no)).sort();
      const listed = (x: string, y: string) => (entry(x).overlaps.find((o) => o.code === y)?.items ?? []).map((i) => i.item).sort();
      assert.deepEqual(listed(a.code, b.code), shared, `${a.code} と ${b.code}`);
      assert.deepEqual(listed(b.code, a.code), shared, `${b.code} と ${a.code}`);
    }
  }
});

test('終わる時刻は日付で決まっている行事だけ。くじのイベントの終わり・起きやすさ・起きる条件は出さない', () => {
  for (const e of LISTED_EVENTS) {
    const now = eventsNow(game(e.code)).events[0];
    // 日付で決まっている行事 = くじでも噂 (kill-) でもないもの
    assert.equal('ends_at' in now, !e.auto_start && !e.code.startsWith('kill-'), e.code);
  }
  const g = game('ken-sale');
  const json = JSON.stringify(eventsData(g, { all: true }));
  assert.doesNotMatch(json, /startproba|basetime|plustime|startfunc/);
  assert.ok(!json.includes(String(T0 + 12345)));
});

test('隠した品は名前も効き目も出さない。品で絞れて、無い品は 404。目録は認証なしで読める', async () => {
  const no = LISTED_EVENTS.find((e) => e.code === 'ken-sale')!.params[0].item_no;
  const other = LISTED_EVENTS.find((e) => e.code === 'ken-sale')!.params[1].item_no;
  const { base, server, app } = await startServer({ clock: () => T0 });
  const get = async (p: string) => { const r = await fetch(base + p); return { status: r.status, text: await r.text() }; };
  try {
    await get('/api/v1/events');
    app.world.events['ken-sale'] = T0 + 3600;
    const d = JSON.parse((await get(`/api/v1/events?format=json&item=${no}`)).text);
    assert.deepEqual(d.now.items.map((i: { item: number }) => i.item), [no]);
    assert.ok(d.events.every((e: { effects: { items: { item: number }[] }[] }) => e.effects.some((x) => x.items.some((i) => i.item === no))));
    assert.equal(JSON.parse((await get('/api/v1/events?format=json')).text).events, undefined, '既定は開催中だけ');
    assert.equal((await get('/api/v1/events?item=99999')).status, 404);

    overrideItemVisibility(no, 'hidden');
    const name = BASE_ITEMS[no].name;
    for (const p of ['/api/v1/events', '/api/v1/events?all=1', '/api/v1/events?all=1&format=json', '/view/items?tab=events']) {
      const { status, text } = await get(p);
      assert.equal(status, 200, p);
      assert.ok(!text.includes(name), `${p} に隠した品の名前が出ている`);
    }
    assert.equal(effectIn('ken-sale', no), null);
    assert.ok(effectIn('ken-sale', other));
    assert.equal((await get(`/api/v1/events?item=${no}`)).status, 404);
  } finally {
    overrideItemVisibility(no);
    server.close();
  }
});

test('観戦の目録: 品とイベントのリンクは、どれも行き先がある', async () => {
  const { base, server, app } = await startServer({ clock: () => T0, basePath: '/soldout' });
  try {
    await fetch(base + '/soldout/view/items');
    app.world.events['ken-sale'] = T0 + 3600;
    const items = await (await fetch(base + '/soldout/view/items')).text();
    const events = await (await fetch(base + '/soldout/view/items?tab=events')).text();
    const ids = (html: string) => new Set([...html.matchAll(/ id="([^"]+)"/g)].map((m) => m[1]));
    const toEvents = [...items.matchAll(/href="\/soldout\/view\/items\?tab=events#([^"]+)"/g)].map((m) => m[1]);
    const toItems = [...events.matchAll(/href="\/soldout\/view\/items#([^"]+)"/g)].map((m) => m[1]);
    const inEvents = [...events.matchAll(/href="#([^"]+)"/g)].map((m) => m[1]);
    assert.ok(toEvents.length && toItems.length && inEvents.length);
    for (const id of [...toEvents, ...inEvents]) assert.ok(ids(events).has(id), id);
    for (const id of toItems) assert.ok(ids(items).has(id), id);
    assert.match(items, /<span class="evn">いま<\/span>/);
  } finally {
    server.close();
  }
});
