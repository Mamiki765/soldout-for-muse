// SOLD OUT for Muse — 観戦ページのいいねショップ (2.15.2)。
// This program is free software under the GNU GPL v2 or later. See LICENSE.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { likeShopLineup, type LikeShopOffer } from '../src/engine/likes.js';
import { jst } from '../src/api/views.js';
import { setViewerKey } from '../src/api/viewer.js';
import { likeFurniture } from '../src/home/furniture.js';
import { registerShop, startServer } from './helpers.js';

const PATH = '/view/likes/shop';
const fmt = (n: number) => n.toLocaleString('ja-JP');

function assertOffers(html: string, offers: LikeShopOffer[]): void {
  assert.match(html, /●いいねショップ/);
  assert.match(html, /<h2>いつでも<\/h2>/);
  assert.match(html, /<h2>決算ごと<\/h2>/);
  assert.match(html, /<h2>月ごと<\/h2>/);
  const rows = html.split('<tr>');
  assert.equal(rows.filter((row) => row.startsWith('<td><span class="no">')).length, offers.length);
  for (const x of offers) {
    const row = rows.find((line) => line.startsWith(`<td><span class="no">${x.item}</span> `));
    assert.ok(row, `${x.slot} の品番が見える`);
    assert.ok(row.includes(`>${x.name}</td>`), `${x.slot} の品名が見える`);
    assert.ok(row.includes(`<td class="nw">${x.count}${x.scale}</td>`), `${x.slot} の数量が見える`);
    assert.ok(row.includes(`<td class="nw">${fmt(x.likes)}いいね</td>`), `${x.slot} の価格が見える`);
    assert.ok(row.includes(`<td class="nw">${x.limit === null ? '所持上限まで' : `${x.limit}回`}</td>`), `${x.slot} の共通上限が見える`);
    if (x.resets_at !== null) assert.ok(html.includes(`次の枠の更新: ${jst(x.resets_at)} (日本時間)`), `${x.slot} の更新時刻が見える`);
  }
}

test('観戦いいねショップは市場と同じ合言葉で読め、実際の品ぞろえだけを見せる', async (t) => {
  const passphrase = 'likes-viewer-test';
  const { base, app, server, store } = await startServer({
    clock: () => Date.UTC(2026, 11, 17, 11, 54) / 1000,
    prepare: (store) => setViewerKey({ store }, passphrase),
    basePath: '/soldout',
  });
  t.after(() => { server.close(); });
  const hidden = await fetch(`${base}/soldout${PATH}`);
  assert.equal(hidden.status, 401);
  assert.doesNotMatch(await hidden.text(), /必要いいね|●いいねショップ/);
  const market = await fetch(`${base}/soldout/view/market?k=${passphrase}`);
  assert.equal(market.status, 200);
  const menu = await market.text();
  assert.ok(menu.includes(`href="/soldout/view/market">[市場]</a> <a href="/soldout${PATH}">[いいねショップ]</a>`));
  const cookie = market.headers.get('set-cookie')?.split(';')[0];
  assert.ok(cookie, '市場の観戦cookieを使って読める');

  const { shopId, auth } = await registerShop(`${base}/soldout`, 'テスト商店');
  const game = app.viewerGame();
  const shop = game.shopById(shopId)!;
  const lineup = likeShopLineup(game);
  const limited = lineup.find((x) => x.span === 'period' && x.limit !== null)!;
  const balance = '987654321012345678';
  shop.likes = { total: balance, balance, period: game.periodAt(game.now), periodEarned: '0', exchanged: 0,
    month: '2026-12', monthEarned: '0', auto: false, flowers: '0', bought: { p: { [limited.slot]: limited.limit! }, m: {} } };
  const before = structuredClone(shop.likes);
  const owner = store.ownerByShop(shopId)!;
  const storedBefore = store.ownerLikes(owner.som);
  const api = await fetch(`${base}/soldout/api/v1/likes/shop`, { headers: { ...auth, accept: 'application/json' } });
  assert.equal(api.status, 200);
  const apiCatalog = await api.json() as { balance: string; items: (LikeShopOffer & { left: number | null })[] };
  assert.equal(apiCatalog.balance, balance);
  assert.equal(apiCatalog.items.find((x) => x.slot === limited.slot)?.left, 0);
  assert.deepEqual(apiCatalog.items.map(({ left: _left, ...common }) => common), lineup);

  const visible = await fetch(`${base}/soldout${PATH}`, { headers: { cookie } });
  assert.equal(visible.status, 200);
  assert.match(visible.headers.get('content-type') ?? '', /^text\/html/);
  const html = await visible.text();
  assertOffers(html, lineup);
  for (const f of likeFurniture()) {
    assert.ok(html.includes(f.file) && html.includes(` ${f.name}</td><td class="nw">${fmt(f.likes)}いいね</td>`), `${f.name} の絵と価格が見える`);
  }
  assert.ok(!html.includes(balance) && !html.includes(BigInt(balance).toLocaleString('ja-JP')), '残高は出ない');
  assert.doesNotMatch(html, /テスト商店|残り0\/|likes_buy|<form/);
  assert.deepEqual(shop.likes, before);
  assert.deepEqual(store.ownerLikes(owner.som), storedBefore);
});

test('観戦いいねショップは月替わりと決算後の品ぞろえを表示する', async (t) => {
  const boundary = Date.UTC(2027, 0, 1) / 1000 - 9 * 3600;
  let now = boundary - 1;
  const { base, app, server } = await startServer({ clock: () => now });
  t.after(() => { server.close(); });
  const render = async () => {
    const g = app.viewerGame();
    const lineup = likeShopLineup(g);
    const res = await fetch(`${base}${PATH}`);
    assert.equal(res.status, 200);
    assertOffers(await res.text(), lineup);
    return { lineup, next: g.periodAfter(now) };
  };
  const first = await render();
  const before = first.lineup.find((x) => x.slot === 'catalog')!;
  assert.equal(before.resets_at, boundary);
  now = boundary;
  const second = await render();
  const after = second.lineup.find((x) => x.slot === 'catalog')!;
  assert.notEqual(after.item, before.item, '月替わりで家具カタログが替わる');
  assert.ok(after.resets_at! > boundary);
  const books = (offers: LikeShopOffer[]) => offers.filter((x) => x.slot.startsWith('jobbook-'));
  assert.deepEqual(books(second.lineup).map((x) => x.item), books(first.lineup).map((x) => x.item));
  assert.ok(books(second.lineup).every((x) => x.resets_at === after.resets_at));
  now = second.next;
  const third = await render();
  assert.notEqual(third.lineup.find((x) => x.slot === 'daily')!.item, second.lineup.find((x) => x.slot === 'daily')!.item, '決算で対象素材が替わる');
});
