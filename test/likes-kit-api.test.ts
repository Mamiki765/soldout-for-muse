// This program is free software under the GNU GPL v2 or later. See LICENSE.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { registerShop, startServer } from './helpers.js';

test('kit likes are opt-in, exact strings and private to the authenticated shop', async () => {
  const now = 1_800_000_000;
  const { app, base, server } = await startServer({ clock: () => now });
  try {
    const own = await registerShop(base, 'Likes shop', 'kitlikes');
    const other = await registerShop(base, 'Other shop', 'kitother');
    const shop = app.world.shops.find((s) => s.id === own.shopId)!;
    const amounts = { balance: '9007199254740993', total: '9007199254740999' };
    shop.likes = { ...amounts, period: 0, periodEarned: '0', exchanged: 0,
      month: '', monthEarned: '0', auto: true, flowers: '0', bought: { p: {}, m: {} } };
    const link = await fetch(base + '/api/v1/view-link?format=json', {
      method: 'POST', headers: own.auth, body: JSON.stringify({ fixed: true }),
    });
    assert.equal(link.status, 200);
    const key = new URL((await link.json()).url).searchParams.get('key');
    assert.ok(key?.startsWith('vk_'));
    const vk = { authorization: 'Bearer ' + key };
    const me = '/api/v1/me?format=json';
    const get = (path: string, headers?: Record<string, string>) => fetch(base + path, { headers });
    const without = await get(me, own.auth);
    assert.equal(without.status, 200);
    assert.equal((await without.json()).likes, undefined);
    for (const headers of [own.auth, vk]) {
      const response = await get(me + '&include=likes', headers);
      assert.equal(response.status, 200);
      assert.deepEqual((await response.json()).likes, amounts);
    }
    const another = await get(me + '&include=likes&shop_id=' + own.shopId, other.auth);
    assert.equal(another.status, 200);
    assert.deepEqual((await another.json()).likes, { balance: '0', total: '0' });
    assert.equal((await get(me + '&include=likes')).status, 401);
    assert.equal((await get('/api/v1/likes/shop', vk)).status, 403);
  } finally {
    server.close();
  }
});
