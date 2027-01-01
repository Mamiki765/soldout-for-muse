// SOLD OUT for Muse — 2.22.0 の決まり: お部屋めぐりとあしあと (12/24 リカさん)
// This program is free software under the GNU GPL v2 or later. See LICENSE.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { registerShop, startServer } from './helpers.js';
import { DEFAULT_CONFIG } from '../src/config.js';
import { purgeOwner } from '../src/purge.js';
import { Store } from '../src/store.js';
import { displayedFurniture } from '../src/home/furniture.js';
import { ROOMS_PER_PAGE, VISIT_KEEP_SECONDS, VISITORS_SHOWN } from '../src/home/visits.js';
import layout from '../src/home/layout.json' with { type: 'json' };

const DAY = DEFAULT_CONFIG.oneDayTime;
const made = layout.furniture.filter((f) => !f.gift).map((f) => f.id);
/** いいね家具は作れない印 (gift) も付いているが、配布品には数えない (2.30.0) */
const likes = layout.furniture.filter((f) => 'likes' in f).map((f) => f.id);
const gifts = layout.furniture.filter((f) => f.gift && !likes.includes(f.id)).map((f) => f.id);

async function setup(names: string[]) {
  const clock = { now: 1_800_000_000 };
  const s = await startServer({ clock: () => clock.now, ratePerMinute: 100_000 });
  const shops = [];
  for (const [i, n] of names.entries()) {
    const r = await registerShop(s.base, n, `rooms${i}`);
    shops.push({ ...r, som: s.store.ownerByShop(r.shopId)!.som });
  }
  const call = async (auth: Record<string, string>, method: string, path: string, body?: unknown) => {
    const r = await fetch(s.base + '/api/v1' + path, { method, headers: { ...auth, accept: 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: r.status, json: (await r.json()) as any };
  };
  const text = async (auth: Record<string, string>, path: string) => (await fetch(s.base + '/api/v1' + path, { headers: auth })).text();
  /** 自作 m 個・配布品 n 個を部屋に出し、時刻 at に模様替えしたことにする */
  const furnish = (som: string, m: number, n: number, at: number) => {
    [...made.slice(0, m), ...gifts.slice(0, n)].forEach((id, i) => s.store.putHomeItem(som, id, i + 1));
    s.store.saveHomeRoom({ som, bg: 'room-1', chara_spot: 1, partner_spot: null, chara_pick: null, partner_pick: null }, at);
    s.store.markDecorated(som, at);
  };
  return { ...s, clock, shops, call, text, furnish };
}

test('お部屋めぐり: 自作の数 → 模様替えの新しい日 → 配布品の数。自作も配布品も出していない店は載らない', async () => {
  const t = await setup(['自作二古い', '自作二新しい', '配布だけ多い', '配布だけ少ない', '何もない店', 'しまっただけ', '自作一つ店']);
  try {
    const [old, fresh, giftMany, giftFew, none, stored, one] = t.shops;
    const now = t.clock.now;
    t.furnish(old.som, 2, 3, now - 5 * DAY);
    t.furnish(fresh.som, 2, 0, now - DAY);
    // 同じ日の中では、時刻が古くても配布品の多いほうが先
    const noon = Math.floor((now + DEFAULT_CONFIG.tzOffset) / 86400) * 86400 - DEFAULT_CONFIG.tzOffset + 43200;
    t.furnish(giftFew.som, 0, 1, noon + 60);
    t.furnish(giftMany.som, 0, 2, noon);
    t.furnish(one.som, 1, 0, now - 20 * DAY);
    t.store.putHomeItem(stored.som, made[0], null);
    const d = (await t.call(none.auth, 'GET', '/rooms')).json;
    assert.deepEqual(d.rooms.map((r: any) => r.som), [fresh, old, one, giftMany, giftFew].map((x) => x.som));
    assert.equal(d.total, 5);
    const r = d.rooms.find((x: any) => x.som === old.som);
    assert.deepEqual([r.made, r.gifts], [2, 3]);
    const byNew = (await t.call(none.auth, 'GET', '/rooms?sort=new')).json.rooms.map((x: any) => x.decorated_at);
    assert.deepEqual(byNew, [...byNew].sort((a, b) => b - a));
    assert.match(await t.text(none.auth, '/rooms'), /家具2・配布品3/);
    // 一覧だけでは付かない
    assert.deepEqual((await t.call(fresh.auth, 'GET', '/home')).json.visitors, []);
  } finally {
    t.server.close();
  }
});

test('お部屋めぐり: いいね家具は作った家具と同じ数に入り、並び順にも効く。配布品は別に数える (2.30.0)', async () => {
  const t = await setup(['自作だけの店', 'いいね家具の店', '配布品の店']);
  try {
    const [crafted, liked, gifted] = t.shops;
    const now = t.clock.now;
    // 模様替えは自作だけの店がいちばん新しい。数で並ばなければ、この店が先頭に来る
    t.furnish(crafted.som, 1, 0, now);
    t.furnish(liked.som, 1, 1, now - 5 * DAY);
    t.store.putHomeItem(liked.som, likes[0], 5);
    t.furnish(gifted.som, 0, 3, now);
    const rooms = (await t.call(crafted.auth, 'GET', '/rooms')).json.rooms;
    assert.deepEqual(rooms.map((r: any) => [r.som, r.made, r.gifts]), [[liked.som, 2, 1], [crafted.som, 1, 0], [gifted.som, 0, 3]]);
    // どのいいね家具も、家具のほうに入る
    for (const id of likes) assert.equal(displayedFurniture([id]).made.length, 1, id);
    for (const id of gifts) assert.equal(displayedFurniture([id]).gifts.length, 1, id);
    const page = await (await fetch(t.base + '/view/rooms', { headers: crafted.auth })).text();
    assert.match(page, /家具2・配布品1/);
  } finally {
    t.server.close();
  }
});

test('お部屋めぐり: ページをたどると、どの店も1度ずつ出る', async () => {
  const t = await setup(Array.from({ length: ROOMS_PER_PAGE + 2 }, (_, i) => `部屋の店${String.fromCharCode(0x3042 + i * 2)}`));
  try {
    for (const s of t.shops) t.furnish(s.som, 1, 0, t.clock.now);
    const a = (await t.call(t.shops[0].auth, 'GET', '/rooms')).json;
    const b = (await t.call(t.shops[0].auth, 'GET', '/rooms?page=2')).json;
    assert.equal(a.pages, 2);
    assert.deepEqual([...a.rooms, ...b.rooms].map((r: any) => r.som).sort(), t.shops.map((s) => s.som).sort());
  } finally {
    t.server.close();
  }
});

test('お部屋めぐり: 自由配置で見せている店は、自由配置に出ている家具を数える', async () => {
  const t = await setup(['自由の店名']);
  try {
    const [a] = t.shops;
    t.furnish(a.som, 1, 0, t.clock.now);
    t.store.putHomeItem(a.som, made[1], null);
    const count = async () => (await t.call(a.auth, 'GET', '/rooms')).json.rooms[0]?.made ?? 0;
    assert.equal(await count(), 1);
    const place = { on: 'floor', x: 300, y: 300 };
    t.store.putHomeLayout(a.som, 'free', JSON.stringify({ v: 1, places: { [made[0]]: place, [made[1]]: place }, people: {} }), t.clock.now);
    assert.equal(await count(), 2);
    t.store.putHomeLayout(a.som, 'slots', JSON.stringify({ v: 1, places: {}, people: {} }), t.clock.now);
    assert.equal(await count(), 1);
  } finally {
    t.server.close();
  }
});

test('お部屋めぐり: 自由配置・標準の店が混ざっても、他店の所持品・製作中・収納中・閉店の部屋は見せない', async () => {
  const t = await setup(['自由の部屋', '標準の部屋', '収納だけの部屋', '閉店した部屋']);
  try {
    const [free, slots, hidden, closed] = t.shops;
    const name = (id: string) => layout.furniture.find((f) => f.id === id)!.name;
    const place = { on: 'floor', x: 300, y: 300 };
    const setFree = (som: string, ids: string[]) => t.store.putHomeLayout(som, 'free', JSON.stringify({
      v: 1, places: Object.fromEntries(ids.map((id) => [id, place])), people: {},
    }), t.clock.now);

    t.store.putHomeItem(free.som, made[0], 1); // 標準枠の品は、自由配置に出さなければ数えない
    t.store.putHomeItem(free.som, made[1], null, t.clock.now);
    t.store.putHomeItem(free.som, made[2], null, t.clock.now + 60);
    t.store.putHomeItem(slots.som, made[3], 1); // ほかの店が持っているだけでは自由配置に出ない
    setFree(free.som, [made[1], made[2], made[3]]);
    t.store.putHomeItem(hidden.som, made[0], 1);
    setFree(hidden.som, []);
    t.furnish(closed.som, 1, 0, t.clock.now);
    t.store.db.prepare('UPDATE owners SET shop_id = NULL WHERE som = ?').run(closed.som);

    const get = async () => (await t.call(slots.auth, 'GET', '/rooms')).json;
    const d = await get();
    assert.equal(d.total, 2);
    assert.deepEqual(d.rooms.find((r: any) => r.som === free.som).items, [name(made[1])]);
    assert.deepEqual(d.rooms.find((r: any) => r.som === slots.som).items, [name(made[3])]);
    t.clock.now += 60;
    assert.deepEqual((await get()).rooms.find((r: any) => r.som === free.som).items, [name(made[1]), name(made[2])]);
  } finally {
    t.server.close();
  }
});

test('模様替えの時刻は、家具を置く・しまうと進み、立ち位置を変えただけでは進まない', async () => {
  const t = await setup(['模様替え店']);
  try {
    const [a] = t.shops;
    const id = layout.furniture.find((f) => !f.gift && f.mount === 'floor')!.id;
    t.store.putHomeItem(a.som, id, null);
    const start = t.clock.now;
    const at = () => (t.store.db.prepare('SELECT decorated_at FROM home_rooms WHERE som = ?').get(a.som) as { decorated_at: number }).decorated_at;
    let h = (await t.call(a.auth, 'GET', '/home')).json;
    const slot = h.decor.catalog.find((c: any) => c.id === id).fits[0];
    h = (await t.call(a.auth, 'POST', '/home', { action: 'place', id, slot, if_rev: h.rev })).json.room;
    assert.equal(at(), start);
    t.clock.now += 600;
    const moved = await t.call(a.auth, 'POST', '/home', { chara_spot: 3 });
    assert.equal(moved.status, 200);
    assert.equal(at(), start);
    const put = await t.call(a.auth, 'POST', '/home', { action: 'place', id, slot: null, if_rev: moved.json.room.rev });
    assert.equal(put.status, 200);
    assert.equal(at(), start + 600);
    // 自由配置へ切り替えただけ・戻しただけで、見た目が同じなら進まない (PR 278 のレビュー)
    t.clock.now += 600;
    let sw = await t.call(a.auth, 'POST', '/home', { action: 'place', id, slot, if_rev: put.json.room.rev });
    const placed = at();
    assert.equal(placed, t.clock.now);
    for (const mode of ['free', 'slots', 'free']) {
      t.clock.now += 600;
      sw = await t.call(a.auth, 'POST', '/home', { action: 'layout_mode', mode, if_rev: sw.json.room.rev });
      assert.equal(sw.status, 200, JSON.stringify(sw.json));
      assert.equal(sw.json.room.layout.mode, mode);
      assert.equal(at(), placed, mode);
    }
    // 自由配置: 家具を動かすと進み、店主だけ動かしても進まない
    t.clock.now += 600;
    let r = await t.call(a.auth, 'POST', '/home', { action: 'layout_update', if_rev: sw.json.room.rev, changes: [{ id, place: { on: 'floor', x: 330, y: 300 } }] });
    assert.equal(r.status, 200, JSON.stringify(r.json));
    const free = t.clock.now;
    assert.equal(at(), free);
    t.clock.now += 600;
    r = await t.call(a.auth, 'POST', '/home', { action: 'layout_update', if_rev: r.json.room.rev, changes: [{ id: 'chara', place: { x: 309, y: 317 } }] });
    assert.equal(r.status, 200, JSON.stringify(r.json));
    assert.equal(at(), free);
    // 並びの違う標準の配置へ戻すと、見た目が変わるので進む
    r = await t.call(a.auth, 'POST', '/home', { action: 'layout_mode', mode: 'slots', if_rev: r.json.room.rev });
    assert.equal(at(), t.clock.now);
  } finally {
    t.server.close();
  }
});

test('あしあと: 同じ部屋には1期に1回。軒数の上限は無い。郵便への案内は新しく残したときだけ', async () => {
  const t = await setup(['見に行く店', ...Array.from({ length: 12 }, (_, i) => `見られる店${String.fromCharCode(0x3042 + i * 2)}`)]);
  try {
    const [guest, ...hosts] = t.shops;
    for (const h of hosts) assert.deepEqual((await t.call(guest.auth, 'GET', '/home/' + h.som)).json.footprint, { left: true });
    assert.deepEqual((await t.call(guest.auth, 'GET', '/home/' + hosts[0].som)).json.footprint, { left: false });
    const again = await t.text(guest.auth, '/home/' + hosts[0].som);
    assert.match(again, /もう残してあります/);
    assert.doesNotMatch(again, /残しました|郵便/);
    assert.equal((await t.call(hosts[0].auth, 'GET', '/home')).json.visitors.length, 1);
    t.clock.now += DAY;
    assert.match(await t.text(guest.auth, '/home/' + hosts[0].som), /あしあとを残しました。.*郵便/);
    assert.equal((await t.call(hosts[0].auth, 'GET', '/home')).json.visitors.length, 2);
  } finally {
    t.server.close();
  }
});

test('あしあと: 自分の部屋・?quiet=1・店の合鍵・観戦ページでは付かない', async () => {
  const t = await setup(['見に行く店', '見られる店']);
  try {
    const [guest, host] = t.shops;
    const link = (await t.call(guest.auth, 'POST', '/view-link', { fixed: true })).json;
    const vk = JSON.stringify(link).match(/vk_[\w-]+/)![0];
    assert.equal((await t.call(guest.auth, 'GET', `/home/${host.som}?quiet=1`)).json.footprint, null);
    assert.equal((await t.call({ authorization: 'Bearer ' + vk }, 'GET', '/home/' + host.som)).json.footprint, null);
    assert.equal((await t.call(host.auth, 'GET', '/home/' + host.som)).json.footprint, null);
    assert.equal((await fetch(t.base + '/view/home/' + host.som)).status, 200);
    assert.deepEqual((await t.call(host.auth, 'GET', '/home')).json.visitors, []);
  } finally {
    t.server.close();
  }
});

test('来た店: ほかの店には見えない。受け取りを止めた相手は出ない。30日で消える。件数に上限', async () => {
  const t = await setup(['見られる店', '来た店あ', '来た店い']);
  try {
    const [host, a, b] = t.shops;
    for (const g of [a, b]) await t.call(g.auth, 'GET', '/home/' + host.som);
    const seen = (await t.call(a.auth, 'GET', '/home/' + host.som)).json;
    assert.ok(!('visitors' in seen));
    t.store.db.prepare('INSERT INTO mail_blocks(som, blocked, created_at) VALUES(?,?,?)').run(host.som, b.som, t.clock.now);
    assert.deepEqual((await t.call(host.auth, 'GET', '/home')).json.visitors.map((x: any) => x.som), [a.som]);
    const put = t.store.db.prepare('INSERT OR IGNORE INTO home_visits(host, guest, period, at) VALUES(?,?,?,?)');
    for (let i = 1; i <= VISITORS_SHOWN + 3; i++) put.run(host.som, a.som, i, t.clock.now - i);
    assert.equal((await t.call(host.auth, 'GET', '/home')).json.visitors.length, VISITORS_SHOWN);
    // 時計を30日進めると不在で閉店するので、あしあとのほうを古くする
    t.store.db.prepare('UPDATE home_visits SET at = at - ?').run(VISIT_KEEP_SECONDS + 1);
    assert.deepEqual((await t.call(host.auth, 'GET', '/home')).json.visitors, []);
  } finally {
    t.server.close();
  }
});

test('digest の1行: 前の期に来た店があるときだけ。自分の部屋を開くか次の決算で消え、合鍵で開いても消えない', async () => {
  const t = await setup(['見られる店', '来た店あ']);
  try {
    const [host, a] = t.shops;
    const line = async () => /店が部屋を見に来ました/.test(await t.text(host.auth, '/digest'));
    const vk = JSON.stringify((await t.call(host.auth, 'POST', '/view-link', { fixed: true })).json).match(/vk_[\w-]+/)![0];
    await t.call(a.auth, 'GET', '/home/' + host.som);
    assert.equal(await line(), false);
    t.clock.now += DAY;
    assert.equal((await t.call(host.auth, 'GET', '/digest')).json.room_visitors, 1);
    await t.call({ authorization: 'Bearer ' + vk }, 'GET', '/home');
    assert.equal(await line(), true);
    await t.call(host.auth, 'GET', '/home');
    assert.equal(await line(), false);
    // 次に来た分は、また出る。開かなくても、その次の決算で消える
    await t.call(a.auth, 'GET', '/home/' + host.som);
    t.clock.now += DAY;
    assert.equal(await line(), true);
    t.clock.now += DAY;
    assert.equal(await line(), false);
  } finally {
    t.server.close();
  }
});

test('退会の処理で、残したあしあとも残されたあしあとも消える', async () => {
  const t = await setup(['退会する店', '残る店名']);
  try {
    const [a, b] = t.shops;
    await t.call(a.auth, 'GET', '/home/' + b.som);
    await t.call(b.auth, 'GET', '/home/' + a.som);
    const n = () => (t.store.db.prepare('SELECT COUNT(*) AS n FROM home_visits WHERE host = ? OR guest = ?').get(a.som, a.som) as { n: number }).n;
    assert.equal(n(), 2);
    purgeOwner(t.store, DEFAULT_CONFIG, a.som, t.clock.now);
    assert.equal(n(), 0);
  } finally {
    t.server.close();
  }
});

test('観戦ページのお部屋めぐり: 店名の HTML はそのまま出さず、部屋へのリンクがある', async () => {
  const t = await setup(['飾った店名']);
  try {
    const [a] = t.shops;
    t.furnish(a.som, 1, 0, t.clock.now);
    t.store.db.prepare('UPDATE owners SET display_name = ? WHERE som = ?').run('<b>x</b>', a.som);
    const html = await (await fetch(t.base + '/view/rooms')).text();
    assert.ok(html.includes(`/view/home/${a.som}`));
    assert.ok(!html.includes('<b>x</b>'));
  } finally {
    t.server.close();
  }
});

test('前の版の保存データ: 模様替えの時刻は、はじめは部屋の更新時刻を写す', () => {
  const dir = mkdtempSync(join(tmpdir(), 'soldout-rooms-'));
  try {
    const file = join(dir, 'so.db');
    new Store(file).db.close();
    const db = new DatabaseSync(file);
    db.exec("ALTER TABLE home_rooms DROP COLUMN decorated_at; INSERT INTO home_rooms(som, updated_at) VALUES('som0001', 1234)");
    db.close();
    const s = new Store(file);
    assert.equal((s.db.prepare('SELECT decorated_at AS d FROM home_rooms').get() as { d: number }).d, 1234);
    s.db.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
