// SOLD OUT for Muse — 2.21.0 イベントの目録 (GET /events と観戦ページの目録) の決まり
// This program is free software under the GNU GPL v2 or later. See LICENSE.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_CONFIG } from '../src/config.js';
import { BASE_ITEMS, EVENTS, MAX_ITEM, overrideItemVisibility } from '../src/data/catalog.js';
import { LISTED_EVENTS, eventBook, eventName, eventsData, eventsNow, type EventEffect } from '../src/engine/events-view.js';
import { Game } from '../src/engine/game.js';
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
        assert.deepEqual(new Set(n.events.map((e) => e.code)), new Set([a.code, o.code]));
      }
    }
  }
});

test('くじで始まる同じ組のイベントは「同時に来ない」に、お互いに載る。重なる方には載らない', () => {
  const auto = LISTED_EVENTS.filter((e) => e.auto_start);
  for (const a of auto) {
    const never = entry(a.code).never_with.map((x) => x.code).sort();
    assert.deepEqual(never, auto.filter((b) => b !== a && b.group === a.group).map((b) => b.code).sort(), a.code);
    for (const o of entry(a.code).overlaps) assert.ok(!never.includes(o.code));
  }
  // 祝福の光の間にツリーがそろうと、聖夜の輝きも開いて両方続く。「同時に来ない」とは書かない
  assert.deepEqual(entry('xmas-glow').never_with, []);
  assert.ok(!entry('happy').never_with.some((x) => x.code === 'xmas-glow'));
});

test('終わる時刻は日付で決まっている行事だけ。くじのイベントの終わり・起きやすさ・起きる条件は出さない', () => {
  for (const e of LISTED_EVENTS) {
    const now = eventsNow(game(e.code)).events[0];
    assert.equal('ends_at' in now, e.code === 'xmas' || e.code === 'xmas-glow', e.code);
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
