// SOLD OUT for Muse — 2.11.2 季節行事を行事の種類によらない同じ形 (seasons) で出す決まり
// This program is free software under the GNU GPL v2 or later. See LICENSE.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DEFAULT_CONFIG } from '../src/config.js';
import { MAX_ITEM } from '../src/data/catalog.js';
import { enterShop, openShop } from '../src/engine/actions.js';
import { Game } from '../src/engine/game.js';
import { seasonsData } from '../src/engine/seasons.js';
import { newWorld } from '../src/engine/types.js';
import { peekData } from '../src/engine/watch.js';
import { XMAS_EVENT, XMAS_STAGES, deliverXmas, openXmasSeason, xmasData } from '../src/engine/xmas.js';
import { XMAS_GLOW_EVENT } from '../src/engine/xmas-glow.js';
import { ordersData } from '../src/api/views.js';

const JST = 9 * 3600;
const at = (y: number, m: number, d: number, h = 0) => Date.UTC(y, m - 1, d, h) / 1000 - JST;
const IN = at(2026, 12, 15, 12);
const OUT = at(2026, 11, 15, 12);

function town(now: number, open: boolean) {
  const g0 = new Game(newWorld(now, MAX_ITEM), { ...DEFAULT_CONFIG, couponTime: 0 }, { next: () => 0.2 }, now);
  for (let i = 0; i < 2; i++) {
    const dt = openShop(g0, { name: 'season' + i, shopname: '季節商店' + i });
    dt.time = now - 48 * 3600;
    enterShop(g0, dt, true);
    dt.money = 1e8;
  }
  if (open) openXmasSeason(g0, now);
  return g0.world;
}

function game(world: ReturnType<typeof town>, now: number) {
  const g = new Game(world, { ...DEFAULT_CONFIG, couponTime: 0 }, { next: () => 0.2 }, now);
  for (const s of g.shops) {
    s.time = now - 48 * 3600;
    enterShop(g, s, true);
  }
  return g;
}

test('行事が開いていない間は seasons は空 (募集の一覧も)', () => {
  const g = game(town(OUT, false), OUT);
  assert.deepEqual(seasonsData(g, g.shops[0]), []);
  assert.deepEqual(ordersData(g, g.shops[0], {}).seasons, []);
});

test('聖夜の市の間は、名前・終わる時刻・今の段・参加のしかたが同じ形で入る (募集の一覧にも、絞ったときは出さない)', () => {
  const g = game(town(IN, true), IN);
  const dt = g.shops[0];
  const s = seasonsData(g, dt);
  assert.equal(s.length, 1);
  const x = s[0];
  assert.equal(x.code, XMAS_EVENT, '印はイベントの code と同じ');
  assert.equal(x.ends_at, g.world.events[XMAS_EVENT], '終わりは行事の終わり');
  assert.ok(x.lines.length > 0);
  const stage = xmasData(g, dt).stage!;
  assert.ok(x.lines.some((l) => l.includes(stage.name)), '今の段の名前が見える');
  assert.ok(x.how?.includes('"type":"xmas"'), '参加のしかた (送る行動の形) がある');
  assert.ok(x.reward, 'もらえるものの一言がある');
  assert.ok(x.api.includes('/api/v1/'));
  assert.deepEqual(ordersData(g, dt, {}).seasons, s);
  assert.deepEqual(ordersData(g, dt, { mine: true }).seasons, []);
});

test('全段そろったあとも、聖夜の輝きの間は参加のしかたが出て、peek の説明はトップ・digest のイベント欄と同じ文', () => {
  const world = town(IN, true);
  for (let i = 0; i < XMAS_STAGES.length; i++) {
    const g = game(world, IN);
    const dt = g.shops[0];
    const items = xmasData(g, dt).stage!.items;
    for (const it of items) dt.item[it.item - 1] = Math.max(dt.item[it.item - 1], it.left);
    deliverXmas(g, dt, items.map((it) => ({ item: it.item, count: it.left })));
  }
  const g = game(world, IN);
  assert.ok(XMAS_GLOW_EVENT in world.events);
  const x = seasonsData(g, g.shops[0])[0];
  assert.ok(x.how, '輝きの間も納められる');
  const info = peekData(g, g.shops[0]).facts.events.find((e) => e.code === XMAS_GLOW_EVENT)!.info;
  assert.ok(g.eventMessages.includes(info), 'トップ・digest の events と同じ文');
});

test('キットの見本は seasons を店長室と買い取り募集で読む (行事ごとの欄に頼らない)', () => {
  const html = readFileSync('kit/space-sample.html', 'utf8');
  assert.ok(html.includes('seasonPanels(dg.seasons)'));
  assert.ok(html.includes('seasonPanels(o.seasons)'));
  assert.ok(!/dg\.xmas|o\.xmas/.test(html));
});
