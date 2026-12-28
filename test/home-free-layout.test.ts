// SOLD OUT for Muse — 部屋の自由配置 (2.19.0) の決まり。
// This program is free software under the GNU GPL v2 or later. See LICENSE.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import layout from '../src/home/layout.json' with { type: 'json' };
import footprints from '../src/home/footprints.json' with { type: 'json' };
import { FRONT_FILES, geometry, shapeOf, type FreeDesign, type Places } from '../src/home/free-layout.js';
import { homeStatic } from '../src/home/home.js';
import { registerShop, startServer, type StartOptions } from './helpers.js';

type Design = { id: string; mount: string; size: number[]; feet: number[]; name: string; across?: string };
const all = layout.furniture as Design[];

async function setup(o: StartOptions = {}) {
  const clock = { now: 1_800_000_000 };
  const s = await startServer({ clock: () => clock.now, ratePerMinute: 100_000, ...o });
  const a = await registerShop(s.base, '自由な部屋', 'freeA');
  const b = await registerShop(s.base, '隣の部屋', 'freeB');
  const call = async (method: string, path: string, body?: unknown, auth: Record<string, string> = a.auth) => {
    const r = await fetch(s.base + '/api/v1' + path, { method, headers: { ...auth, accept: 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: r.status, json: (await r.json()) as any };
  };
  const som = s.app.owners.ownerOf(a.shopId).som;
  const own = (id: string, slot: number | null = null, direction: 'along' | 'across' = 'along', readyAt = 0) => s.store.putHomeItem(som, id, slot, readyAt, direction);
  const rev = async () => (await call('GET', '/home')).json.rev as number;
  const post = async (body: Record<string, unknown>) => call('POST', '/home', { if_rev: await rev(), ...body });
  return { ...s, clock, a, b, som, call, own, rev, post, done: () => s.server.close() };
}
const place = (h: any, id: string) => h.layout.items.find((i: any) => i.id === id)?.place;

test('床・天板の家具には接地の範囲があり、固定家具の id と飾り家具・立ち絵の id は重ならない', () => {
  for (const f of all) {
    if (f.mount === 'wall') continue;
    const foot = (footprints as any)[f.id]?.along;
    assert.ok(foot, `${f.id} (足したら python3 tools/housing/free-layout-assets.py)`);
    assert.ok(foot[2] > 0 && foot[3] > 0, f.id);
    if (f.across) assert.ok((footprints as any)[f.id].across, f.id + ' の横向き');
  }
  for (const id of [...Object.keys(geometry.FIXED), 'chara', 'partner']) assert.ok(!all.some((f) => f.id === id), id);
});

test('虹の魔王像の吹き出しは飾った部屋だけ。収納中・一覧・配置の編集画面には出ない', async () => {
  const t = await setup();
  try {
    const id = 'mute-statue-rainbow';
    const room = '/view/home/' + t.som;
    const canTalk = async (path = room) => (await (await fetch(t.base + path)).text()).includes('うみみゃあ！');
    t.own(id);
    assert.equal(await canTalk(), false);
    const home = (await t.call('GET', '/home')).json;
    const slot = home.decor.catalog.find((c: Design) => c.id === id).fits[0];
    assert.equal((await t.post({ action: 'place', id, slot })).status, 200);
    assert.equal(await canTalk(), true);
    assert.equal(await canTalk('/view/rooms'), false);
    assert.equal(await canTalk(room + '?mode=layout'), false);
    const move = (place: unknown) => t.post({ action: 'layout_update', changes: [{ id, place }] });
    assert.equal((await move({ on: 'floor', x: 440, y: 280 })).status, 200);
    assert.equal(await canTalk(), true);
    assert.equal((await move(null)).status, 200);
    assert.equal(await canTalk(), false);
  } finally { t.done(); }
});

test('標準のどの枠のどの家具も、同じ見た位置のまま自由配置に写せる', async () => {
  const t = await setup();
  try {
    const owner = t.app.owners.ownerOf(t.a.shopId);
    const spots = (id: string) => (t.app.home.data(owner).decor.catalog.find((c) => c.id === id)!.fits);
    const check = (id: string, slot: number) => {
      const h = t.app.home.data(owner);
      const designs = Object.fromEntries(h.decor.owned.map((o) => { const c = h.decor.catalog.find((x) => x.id === o.design)!; return [c.id, { ...c, ...shapeOf(c.id) } as unknown as FreeDesign]; }));
      const places = Object.fromEntries(h.layout!.items.map((i) => [i.id, i.place])) as Places;
      assert.equal(geometry.problem(designs, places, id), null, `${id} 枠${slot}`);
      const layer = geometry.compose(designs, places).find((l) => l.id === id)!;
      const before = h.decor.layers.find((l) => l.id === id)!;
      assert.deepEqual([layer.x, layer.y], [before.x, before.y], `${id} 枠${slot} の位置`);
    };
    for (const f of all) {
      t.own(f.id); // 限定の家具は、持っている店にだけ置ける枠が出る
      if (f.id !== 'coffee-table' && f.id !== 'side-table') {
        t.own('coffee-table', 1, 'across');
        t.own('side-table', 2);
      }
      for (const slot of f.id === 'coffee-table' || f.id === 'side-table' ? [4] : spots(f.id)) {
        if (slot === 1 || slot === 2) continue;
        t.own(f.id, slot);
        check(f.id, slot);
      }
      t.own(f.id, null);
    }
  } finally { t.done(); }
});

test('自由配置と標準の配置は別に残り、行き来しても配置も所持品も変わらない', async () => {
  const t = await setup();
  try {
    t.own('coffee-table', 1);
    t.own('table-lamp', 1 + layout.supportedSlotOffset);
    t.own('nordic-cabinet');
    const first = (await t.call('GET', '/home')).json;
    assert.equal(first.layout.mode, 'slots');
    assert.equal(first.layout.saved, false);
    const r = await t.post({ action: 'layout_update', changes: [{ id: 'nordic-cabinet', place: { on: 'floor', x: 420, y: 330 } }] });
    assert.equal(r.status, 200);
    assert.equal(r.json.room.layout.mode, 'free', '置いたら自由配置で表示する');
    assert.equal(place(r.json.room, 'table-lamp').parent, 'coffee-table', '始めは標準の写し');
    assert.deepEqual(r.json.room.decor.owned, first.decor.owned, '標準の枠と所持はそのまま');
    assert.deepEqual(r.json.room.fixed, first.fixed);
    const back = await t.post({ action: 'layout_mode', mode: 'slots' });
    assert.deepEqual(back.json.room.decor.layers, first.decor.layers, '標準の見た目に戻る');
    assert.equal(back.json.room.chara.depth, undefined);
    const again = await t.post({ action: 'layout_mode', mode: 'free' });
    assert.deepEqual(again.json.room.decor.layers, r.json.room.decor.layers, '自由配置も残っている');
    const copied = await t.post({ action: 'layout_mode', mode: 'free', copy: true });
    assert.equal(place(copied.json.room, 'nordic-cabinet'), null, 'copy で標準を写し直す');
  } finally { t.done(); }
});

test('同じ枠を取り合っていた大きな家具を同時に置け、天板に小物をいくつも置ける', async () => {
  const t = await setup();
  try {
    for (const id of ['nordic-cabinet', 'alchemy-table', 'extra-bed', 'coffee-table', 'table-lamp', 'glass-bottles']) t.own(id);
    const r = await t.post({ action: 'layout_update', changes: [
      { id: 'nordic-cabinet', place: { on: 'floor', x: 230, y: 270 } },
      { id: 'alchemy-table', place: { on: 'floor', x: 330, y: 320 } },
      { id: 'extra-bed', place: { on: 'floor', x: 540, y: 310 } },
      { id: 'coffee-table', place: { on: 'floor', x: 440, y: 260 } },
      { id: 'table-lamp', place: { on: 'top', parent: 'coffee-table', dx: -14, dy: -4 } },
      { id: 'glass-bottles', place: { on: 'top', parent: 'coffee-table', dx: 12, dy: 4 } },
    ] });
    assert.equal(r.status, 200, JSON.stringify(r.json.error));
    const layers = r.json.room.decor.layers;
    for (const id of ['nordic-cabinet', 'alchemy-table', 'extra-bed', 'table-lamp', 'glass-bottles']) assert.ok(layers.some((l: any) => l.id === id), id);
    // 台を動かすと小物も同じだけ動く
    const lamp = layers.find((l: any) => l.id === 'table-lamp');
    const moved = await t.post({ action: 'layout_update', changes: [{ id: 'coffee-table', place: { on: 'floor', x: 450, y: 270 } }] });
    const after = moved.json.room.decor.layers.find((l: any) => l.id === 'table-lamp');
    assert.deepEqual([after.x, after.y], [lamp.x + 10, lamp.y + 10]);
    // 台をしまうと小物も一緒にしまい、何をしまったか分かる
    const stored = await t.post({ action: 'layout_update', changes: [{ id: 'coffee-table', place: null }] });
    assert.deepEqual(stored.json.stored.sort(), ['glass-bottles', 'table-lamp']);
    assert.equal(place(stored.json.room, 'table-lamp'), null);
    assert.equal(stored.json.room.decor.owned.length, 6, '家具は無くならない');
  } finally { t.done(); }
});

test('台の向きを変えると小物も天板に合わせて移り、戻せば元に戻る。置き場所を書いた小物は書いたとおり', async () => {
  const t = await setup();
  try {
    t.own('table-lamp');
    t.own('glass-bottles');
    for (const f of all.filter((x) => x.across && shapeOf(x.id).top)) {
      t.own(f.id);
      const top = shapeOf(f.id).top!;
      const turn = (direction: string, more: unknown[] = []) => t.post({ action: 'layout_update', changes: [{ id: f.id, place: { on: 'floor', x: 420, y: 300, direction } }, ...more] });
      // 天板の4つの角のどこに置いてあっても、台だけを回せる
      for (const [su, sv] of [[1, 1], [1, -1], [-1, 1], [-1, -1]]) {
        const u = su * top[2] / 2, v = sv * top[3] / 2;
        const at = { on: 'top', parent: f.id, dx: Math.round(1.5 * (u - v)), dy: Math.round((u + v) / 2) };
        const start = await turn('along', [{ id: 'table-lamp', place: at }, { id: 'glass-bottles', place: { ...at, dx: 0, dy: 0 } }]);
        assert.equal(start.status, 200, start.json.error);
        const turned = await turn('across');
        assert.equal(turned.status, 200, turned.json.error);
        // 編集画面が台を回したときの計算と同じ
        const kit = { 'table-lamp': at } as unknown as Places;
        geometry.turnTop(kit, f.id);
        assert.deepEqual(place(turned.json.room, 'table-lamp'), kit['table-lamp'], f.id);
        assert.deepEqual(place((await turn('along')).json.room, 'table-lamp'), at, '戻すと元の位置');
      }
      const own = { on: 'top', parent: f.id, dx: 3, dy: 1 };
      assert.deepEqual(place((await turn('across', [{ id: 'table-lamp', place: own }])).json.room, 'table-lamp'), own);
      assert.deepEqual(place((await t.post({ action: 'layout_update', changes: [{ id: f.id, place: { on: 'floor', x: 430, y: 300 } }] })).json.room, 'table-lamp'), own, '向きが同じなら動かない');
    }
  } finally { t.done(); }
});

test('編集中に部屋が変わったら、動かした物だけを今の部屋に重ね、両方で動かした物は選ばせる', () => {
  const at = (x: number) => ({ on: 'floor', x, y: 300 });
  const base = { a: at(300), b: at(320), c: at(340), d: at(360), e: null };
  const mine = { ...base, a: at(301), c: at(341), d: at(361) };
  const theirs = { ...base, b: at(322), c: at(342), d: at(361), e: at(380), 'new': null };
  const m = geometry.merge(base, mine, theirs);
  assert.deepEqual(m.places, { a: at(301), b: at(322), c: at(341), d: at(361), e: at(380), 'new': null });
  assert.deepEqual(m.clash, ['c'], '同じ所へ動かした物は競合ではない');
});

test('天板用の小物は、どれも床にも台の上にも置ける', async () => {
  const t = await setup();
  try {
    t.own('coffee-table');
    const small = all.filter((f) => f.mount === 'tabletop' || f.mount === 'surface');
    for (const f of small) t.own(f.id);
    const table = { id: 'coffee-table', place: { on: 'floor', x: 450, y: 270 } };
    for (const at of [{ on: 'floor', x: 420, y: 330 }, { on: 'top', parent: 'coffee-table', dx: 0, dy: 0 }]) {
      const r = await t.post({ action: 'layout_update', changes: [table, ...small.map((f) => ({ id: f.id, place: at }))] });
      assert.equal(r.status, 200, r.json.error);
      for (const f of small) assert.deepEqual(place(r.json.room, f.id), at, f.id);
    }
  } finally { t.done(); }
});

test('台のふちに寄せてはみ出しても、床と同じく知らせるだけで保存できる', async () => {
  const t = await setup();
  try {
    t.own('coffee-table');
    t.own('celestial-globe');
    const [, , u, v] = shapeOf('coffee-table').top!;
    // 天板の奥の角。足もとの点 (絵の手前の端) はふちの上で、台座はその奥へはみ出す
    const corner = { on: 'top', parent: 'coffee-table', dx: Math.round(-0.75 * (u - v)), dy: Math.ceil(-(u + v) / 4) };
    const r = await t.post({ action: 'layout_update', changes: [{ id: 'coffee-table', place: { on: 'floor', x: 440, y: 270 } }, { id: 'celestial-globe', place: corner }] });
    assert.equal(r.status, 200, r.json.error);
    assert.ok(r.json.warnings.some((w: any) => w.id === 'celestial-globe' && w.kind === 'edge'));
    assert.deepEqual(place(r.json.room, 'celestial-globe'), corner);
    // 足もとの点まで天板の外なら断る (宙に浮く)
    const out = await t.post({ action: 'layout_update', changes: [{ id: 'celestial-globe', place: { ...corner, dy: -(u + v) } }] });
    assert.equal(out.status, 409);
  } finally { t.done(); }
});

test('決まりに合わない置き方は断り、まとめて送った分も含めて何も変えない', async () => {
  const t = await setup();
  try {
    for (const id of ['plant', 'table-lamp', 'wall-shelf', 'coffee-table', 'side-table']) t.own(id);
    t.own('cat', null, 'along', t.clock.now + 600);
    const before = (await t.call('GET', '/home')).json;
    const good = { id: 'plant', place: { on: 'floor', x: 400, y: 300 } };
    const bad: [string, unknown][] = [
      ['床の外', { id: 'coffee-table', place: { on: 'floor', x: 20, y: 20 } }],
      ['小数', { id: 'coffee-table', place: { on: 'floor', x: 400.5, y: 300 } }],
      ['座標なし', { id: 'coffee-table', place: { on: 'floor' } }],
      ['床の家具を台の上へ', { id: 'side-table', place: { on: 'top', parent: 'desk', dx: 0, dy: 0 } }],
      ['壁の家具を床へ', { id: 'wall-shelf', place: { on: 'floor', x: 400, y: 300 } }],
      ['床の家具を壁へ', { id: 'coffee-table', place: { on: 'wall', x: 570, y: 172 } }],
      ['壁の外', { id: 'wall-shelf', place: { on: 'wall', x: 570, y: 20 } }],
      ['左の壁', { id: 'wall-shelf', place: { on: 'wall', x: 200, y: 120 } }],
      ['床に無い台', { id: 'table-lamp', place: { on: 'top', parent: 'side-table', dx: 0, dy: 0 } }],
      ['自分の上', { id: 'table-lamp', place: { on: 'top', parent: 'table-lamp', dx: 0, dy: 0 } }],
      ['天板の無い固定家具', { id: 'table-lamp', place: { on: 'top', parent: 'bed', dx: 0, dy: 0 } }],
      ['オブジェクトの組み込みの名前', { id: 'table-lamp', place: { on: 'top', parent: 'constructor', dx: 0, dy: 0 } }],
      ['組み込みの名前の家具', { id: '__proto__', place: { on: 'floor', x: 400, y: 300 } }],
      ['天板の外', { id: 'table-lamp', place: { on: 'top', parent: 'desk', dx: 80, dy: 0 } }],
      ['無い向き', { id: 'side-table', place: { on: 'floor', x: 400, y: 300, direction: 'across' } }],
      ['製作中', { id: 'cat', place: { on: 'floor', x: 400, y: 300 } }],
      ['持っていない', { id: 'telescope', place: { on: 'floor', x: 400, y: 300 } }],
      ['同じ id が2回', good],
      ['店主が床の外', { id: 'chara', place: { x: 1, y: 1 } }],
      ['place なし', { id: 'coffee-table' }],
    ];
    for (const [why, c] of bad) {
      const r = await t.post({ action: 'layout_update', changes: [good, c] });
      assert.equal(r.status, 409, why);
      assert.ok(r.json.error, why);
    }
    assert.deepEqual((await t.call('GET', '/home')).json, before);
  } finally { t.done(); }
});

test('rev が違えば409で変えず、合鍵では書けず、試すだけなら保存しない', async () => {
  const t = await setup();
  try {
    t.own('plant');
    const changes = [{ id: 'plant', place: { on: 'floor', x: 400, y: 300 } }];
    assert.equal((await t.post({ action: 'layout_update', changes, if_rev: undefined })).status, 409, 'if_rev は要る');
    const old = await t.call('POST', '/home', { action: 'layout_update', changes, if_rev: (await t.rev()) + 1 });
    assert.equal(old.status, 409);
    assert.equal(old.json.room.layout.mode, 'slots');
    assert.match(old.json.hint, /上書き/, 'rev だけ替えて送り直させない');
    const link = await t.call('POST', '/view-link', { fixed: true });
    const vk = /vk_[\w-]+/.exec(JSON.stringify(link.json))![0];
    assert.equal((await t.call('POST', '/home', { action: 'layout_update', changes, if_rev: await t.rev() }, { authorization: 'Bearer ' + vk })).status, 403);
    const rev = await t.rev();
    const dry = await t.post({ action: 'layout_update', dry_run: true, changes: [{ id: 'plant', place: { on: 'floor', x: 330, y: 262 } }] });
    assert.equal(dry.status, 200);
    assert.ok(dry.json.warnings.some((w: any) => w.with === 'sofa'), 'ソファと重なると知らせる');
    assert.equal(await t.rev(), rev);
    assert.equal(dry.json.room.layout.mode, 'slots');
    const saved = await t.post({ action: 'layout_update', changes: [{ id: 'plant', place: { on: 'floor', x: 330, y: 262 } }] });
    assert.equal(saved.status, 200, '重なりは知らせるだけで、保存はできる');
    assert.ok(saved.json.warnings.length);
    // ほかの店の部屋には影響しない
    assert.equal((await t.call('GET', '/home', undefined, t.b.auth)).json.layout.saved, false);
  } finally { t.done(); }
});

test('固定家具の後ろの家具は隠れ、前の家具は手前に出る', async () => {
  const t = await setup();
  try {
    for (const id of ['water-clock', 'plant', 'book-stack', 'table-lamp', 'wall-shelf']) t.own(id);
    const r = await t.post({ action: 'layout_update', changes: [
      { id: 'water-clock', place: { on: 'floor', x: 508, y: 220 } }, // 暖炉と鎧立ての奥
      { id: 'plant', place: { on: 'floor', x: 550, y: 268 } }, // 寝台の手前の長い辺の脇 (足もとの y は寝台のいちばん手前より小さい)
      { id: 'book-stack', place: { on: 'floor', x: 160, y: 225 } }, // 帳簿机の手前
      { id: 'table-lamp', place: { on: 'top', parent: 'desk', dx: -20, dy: 6 } },
      { id: 'wall-shelf', place: { on: 'wall', x: 470, y: 118 } }, // 暖炉の煙突のうしろの壁
      { id: 'chara', place: { x: 420, y: 330 } },
    ] });
    assert.equal(r.status, 200, r.json.error);
    const h = r.json.room;
    const depth = (id: string) => h.decor.layers.find((l: any) => l.id === id).depth;
    assert.ok(depth('water-clock') < depth('fixed-armor'));
    assert.ok(depth('water-clock') < depth('fixed-hearth'));
    assert.ok(depth('plant') > depth('fixed-bed'));
    assert.ok(depth('book-stack') > depth('fixed-desk'));
    assert.ok(depth('table-lamp') > depth('fixed-desk'), '小物は台の手前');
    assert.ok(depth('wall-shelf') < depth('fixed-hearth'));
    assert.deepEqual([h.chara.x, h.chara.y, h.chara.spot], [420, 330, null]);
    assert.ok(h.chara.depth > depth('sofa-front'));
    const depths = [...h.decor.layers.map((l: any) => l.depth), h.chara.depth];
    assert.equal(new Set(depths).size, depths.length, '重ねる順は一意');
    // 重ねる絵はどれも配っている
    for (const l of h.decor.layers) assert.ok(await homeStatic(l.url.split('/view/home/static/')[1]), l.url);
    for (const f of FRONT_FILES) assert.ok(await homeStatic(f), f);
    assert.ok(await homeStatic('home-editor.js'));
  } finally { t.done(); }
});

test('自由配置のあいだに前からの操作を送ると、見た目に出ないことを知らせる', async () => {
  const t = await setup();
  try {
    t.own('plant');
    assert.equal((await t.post({ action: 'place', id: 'plant', slot: 2 })).json.note, undefined);
    await t.post({ action: 'layout_mode', mode: 'free' });
    const r = await t.post({ action: 'place', id: 'plant', slot: 5 });
    assert.equal(r.status, 200);
    assert.match(r.json.note, /自由配置/);
    assert.equal(r.json.room.decor.owned[0].slot, 5, '標準の配置には保存する');
    assert.equal(place(r.json.room, 'plant').x, 518, '自由配置は上書きしない');
    const spot = await t.post({ chara_spot: 3 });
    assert.equal(spot.json.note, undefined, '自由な位置に立たせていなければ番号が効く');
    assert.equal(spot.json.room.chara.spot, 3);
    await t.post({ action: 'layout_update', changes: [{ id: 'chara', place: { x: 420, y: 330 } }] });
    assert.match((await t.post({ chara_spot: 2 })).json.note, /番号/);
    // 編集画面が「番号に戻す」を保存の前に正しく見せられるように、番号の座標も渡す
    const spots = (await t.call('GET', '/home')).json.layout.spots;
    const back = await t.post({ action: 'layout_update', changes: [{ id: 'chara', place: null }] });
    assert.deepEqual([back.json.room.chara.x, back.json.room.chara.y], [spots.chara.x, spots.chara.y]);
    assert.equal(back.json.room.chara.spot, 2);
  } finally { t.done(); }
});

test('止めると標準の配置だけになり、保存した並びは残る', async () => {
  const t = await setup();
  try {
    t.own('plant', 2);
    await t.post({ action: 'layout_update', changes: [{ id: 'plant', place: { on: 'floor', x: 420, y: 330 } }] });
    const s2 = await startServer({ store: t.store, clock: () => t.clock.now, config: { freeLayout: false } });
    try {
      const h = await (await fetch(s2.base + '/api/v1/home', { headers: { ...t.a.auth, accept: 'application/json' } })).json() as any;
      assert.equal(h.layout, null);
      assert.equal(h.decor.layers.find((l: any) => l.id === 'plant').x, 518);
      const r = await fetch(s2.base + '/api/v1/home', { method: 'POST', headers: { ...t.a.auth, accept: 'application/json' }, body: JSON.stringify({ action: 'layout_mode', mode: 'free', if_rev: h.rev }) });
      assert.equal(r.status, 409);
    } finally { s2.server.close(); }
    assert.equal(place((await t.call('GET', '/home')).json, 'plant').x, 420);
  } finally { t.done(); }
});

test('家具をたくさん持っていても、50点を1回で並べ替えられる', async () => {
  const t = await setup();
  try {
    const many = all.filter((f) => f.mount === 'floor' || f.mount === 'surface').slice(0, 50);
    for (const f of many) t.own(f.id);
    const r = await t.post({ action: 'layout_update', changes: many.map((f, i) => ({ id: f.id, place: { on: 'floor', x: 300 + (i % 10) * 20, y: 260 + Math.floor(i / 10) * 8 } })) });
    assert.equal(r.status, 200, r.json.error);
    assert.equal(r.json.room.layout.items.filter((i: any) => i.place).length, 50);
  } finally { t.done(); }
});
