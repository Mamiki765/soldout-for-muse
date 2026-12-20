// SOLD OUT for Muse — Party の本人用店長室。テストの本人確認のみ。本物の鍵やセッションは使わない。
// This program is free software under the GNU GPL v2 or later. See LICENSE.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { renderPartyOwnerRoom, setViewerKey } from '../src/api/viewer.js';
import { jst } from '../src/api/views.js';
import { BASE_ITEMS } from '../src/data/catalog.js';
import { UPDATES_READ } from '../src/updates.js';
import { registerShop, startServer } from './helpers.js';

function privateReply(r: Awaited<ReturnType<typeof renderPartyOwnerRoom>>) {
  assert.equal(r.headers?.['cache-control'], 'private, no-store');
  assert.equal(r.headers?.['set-cookie'], undefined);
}

test('本人の最後に保存された1店だけ。時間がたっても決算・既読・ログ・セッションは変わらない', async (t) => {
  let now = Date.UTC(2026, 11, 20) / 1000;
  const { base, app, store, server } = await startServer({ clock: () => now });
  t.after(() => { server.close(); store.close(); });
  const a = await registerShop(base, '青空書店', 'sora');
  const b = await registerShop(base, '月見商店', 'tsuki');
  const own = store.partyOwnerOfShop(a.shopId)!;
  const other = store.partyOwnerOfShop(b.shopId)!;
  const dt = app.world.shops.find((s) => s.id === a.shopId)!;
  const item = BASE_ITEMS.find((it) => it?.name)!;
  dt.showcase = [item.no];
  dt.price = [54321];
  dt.item[item.no - 1] = 17;
  dt.money = 123456;
  dt.user._seen_version = 'before-visit';
  dt.user[UPDATES_READ] = 'still-unread';
  dt.autounread = { since: now, last: now, bought: {}, boughtYen: 0, delivered: {}, deliveredYen: 0,
    sold: { [item.no]: 1 }, soldYen: 9, time: 0, refunded: 0, count: 1 };
  store.saveWorld(app.world, [{ time: now, from: a.shopId, to: 0, mode: 1, msg: '自店の未読メモ' }], now, app.config.logExpireTime);
  const saved = now;
  dt.money++; // 未保存値を表示してはならない
  now += app.config.oneDayTime * 2;
  const state = structuredClone(app.world);
  const changes = () => store.db.prepare('SELECT total_changes() AS n').get()!.n;
  const before = changes();
  const render = (ownerId: string) => renderPartyOwnerRoom(store, async () => ({ ownerId }));
  const [me, them] = await Promise.all([render(own), render(other)]);
  for (const r of [me, them]) { assert.equal(r.status, 200); privateReply(r); }
  const html = me.html!;
  for (const literal of ['青空書店', '資金', '￥123,456', '陳列棚', '倉庫', item.name, '￥54,321', '<td>17</td>', jst(saved)]) assert.ok(html.includes(literal), literal);
  for (const literal of ['月見商店', '￥123,457', '自店の未読メモ', own, a.token, b.token, '<script', '<form']) assert.ok(!html.includes(literal), literal);
  assert.ok(them.html!.includes('月見商店') && !them.html!.includes('青空書店') && !them.html!.includes('￥123,456'));
  assert.equal((await render(own)).html, html);
  assert.deepEqual(app.world, state);
  assert.equal(changes(), before, '保存・既読・通知を含め SQLite への書き込みなし');
  assert.deepEqual(store.readLogs(a.shopId, { scope: 'me', limit: 1 }).map((l) => l.msg), ['自店の未読メモ']);
});

test('本人確認の失敗では店を調べない。不一致・閉店・公知の店番号では私的な画面を返さない', async (t) => {
  const { base, store, server } = await startServer();
  t.after(() => { server.close(); store.close(); });
  const neverRead = { partyOwnerRoom: () => assert.fail('本人確認前に店を照会した') };
  const unavailable = await renderPartyOwnerRoom(neverRead, async () => { throw Error('fixture-only'); });
  assert.equal(unavailable.status, 503);
  assert.ok(!unavailable.text?.includes('fixture-only'));
  privateReply(unavailable);
  for (const who of [null, { ownerId: ' ' }]) {
    const r = await renderPartyOwnerRoom(neverRead, async () => who);
    assert.equal(r.status, 401); privateReply(r);
  }
  const { shopId } = await registerShop(base, '浜風書店', 'hama');
  const ow = store.ownerByShop(shopId)!;
  const deny = async (ownerId: string) => {
    const r = await renderPartyOwnerRoom(store, async () => ({ ownerId }));
    assert.equal(r.status, 404); privateReply(r); assert.equal(r.html, undefined);
  };
  for (const foreign of ['unmapped-owner', String(shopId), ow.som]) await deny(foreign);
  const existing = await fetch(base + '/view/shop');
  assert.match(await existing.text(), /見学用リンク/);
  assert.equal(existing.headers.get('set-cookie'), null);
  store.db.prepare('UPDATE owners SET shop_id = NULL WHERE som = ?').run(ow.som);
  await deny(ow.party_owner_id!);
  store.db.prepare('UPDATE owners SET shop_id = ? WHERE som = ?').run(shopId, ow.som);
  store.db.prepare('DELETE FROM world_shops WHERE id = ?').run(shopId);
  await deny(ow.party_owner_id!);
});

test('新しい店長室を読んだ後も、従来の鍵・見学セッション・観戦ブックマークは同じ', async (t) => {
  const { base, app, store, server } = await startServer({ clock: () => Date.UTC(2026, 11, 20) / 1000 });
  t.after(() => { server.close(); store.close(); });
  const shop = await registerShop(base, '互換試験書店', 'book');
  const ownerId = store.partyOwnerOfShop(shop.shopId)!;
  setViewerKey(app, 'fixture-spectator-only');
  const issue = await fetch(base + '/api/v1/view-link', {
    method: 'POST', headers: { ...shop.auth, 'content-type': 'application/json' },
    body: JSON.stringify({ fixed: true }),
  });
  assert.equal(issue.status, 200);
  const spare = /vk_[\w-]+/.exec(await issue.text())?.[0];
  assert.ok(spare, 'old spare key generation');
  const shopView = await fetch(base + '/view/shop?key=' + encodeURIComponent(spare));
  assert.equal(shopView.status, 200);
  const shopCookie = shopView.headers.get('set-cookie')?.split(';', 1)[0];
  assert.ok(shopCookie?.startsWith('so_shop='), 'old fixed-key viewer session');
  await shopView.text();
  const accepted = await fetch(base + '/view/market?k=fixture-spectator-only');
  assert.equal(accepted.status, 200);
  const spectator = accepted.headers.get('set-cookie')?.split(';', 1)[0];
  assert.ok(spectator?.startsWith('so_vk='), 'old shared-phrase spectator session');
  await accepted.text();

  const capture = async () => {
    const probes = [
      { path: '/api/v1/me?include=likes', headers: { ...shop.auth, accept: 'application/json' }, expect: 200 },
      { path: '/api/v1/me?include=likes', headers: { authorization: 'Bearer ' + spare, accept: 'application/json' }, expect: 200 },
      { path: '/api/v1/tutorial', headers: { authorization: 'Bearer ' + spare }, expect: 403 },
      { path: '/view/shop', headers: { cookie: shopCookie }, expect: 200 },
      { path: '/view/likes/shop', headers: { cookie: spectator }, expect: 200 },
      { path: '/view/market', headers: { cookie: spectator }, expect: 200 },
      { path: '/view/market', headers: {}, expect: 401 },
    ];
    const snapshot = [];
    for (const { path, headers, expect } of probes) {
      const response = await fetch(base + path, { headers: headers as Record<string, string> });
      assert.equal(response.status, expect, path);
      assert.equal(response.headers.get('set-cookie'), null, path);
      snapshot.push([response.status, response.headers.get('content-type'), await response.text()]);
    }
    return snapshot;
  };
  const before = await capture();
  assert.match(before[3][2] as string, /互換試験書店/);
  const room = await renderPartyOwnerRoom(store, async () => ({ ownerId }));
  assert.equal(room.status, 200);
  privateReply(room);
  assert.deepEqual(await capture(), before);
});
