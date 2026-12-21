// 3.0.0 アカウント統一の移行のお礼。
// 決まり: 設定が on のときだけ・施策を始める前からある店だけ・持ち主1人1回 (同時に押しても1回)・
// 全部持てないときは配らず配布済みにもしない・券は gift 用の1回きり
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Tavern } from '../src/api/tavern.js';
import { MIGRATION_GIFT_COUNT, MIGRATION_GIFT_ITEM, type MigrationGiftConfig } from '../src/engine/migration-gift.js';
import { registerShop, startServer } from './helpers.js';

function fakeParty(tickets: Map<string, [string, string]>) {
  return (async (url: string | URL, init?: RequestInit) => {
    const path = new URL(String(url)).pathname;
    if (path === '/api/internal/dashboard-ticket/consume' && (init?.headers as Record<string, string>)['x-internal-key'] === 'k') {
      const { ticket, purpose } = JSON.parse(String(init!.body)) as { ticket: string; purpose: string };
      const t = tickets.get(ticket);
      if (!t || t[1] !== purpose) return new Response('{}', { status: 404 });
      tickets.delete(ticket);
      return new Response(JSON.stringify({ owner_id: t[0] }), { status: 200 });
    }
    return new Response('{}', { status: 404 });
  }) as typeof fetch;
}

test('移行のお礼: 1人1回・同時でも1回・空きが無ければ保留・新しい店と止めている間は配らない', async () => {
  const tickets = new Map<string, [string, string]>();
  const tavern = new Tavern({ partyUrl: 'http://party', publicUrl: 'https://party.example', internalKey: 'k', fetchImpl: fakeParty(tickets) });
  const cfg: MigrationGiftConfig = { on: false, campaign: 'test-2026', before: 0, until: 0 };
  const { base, server, app, store } = await startServer({ tavern, migrationGift: cfg });
  let n = 0;
  const claim = async (owner: string, purpose = 'gift') => {
    const t = 'tk' + ++n;
    tickets.set(t, [owner, purpose]);
    const r = await fetch(base + '/view/gift?pt=' + t, { method: 'POST', body: 'csrf=x', headers: { 'content-type': 'application/x-www-form-urlencoded' } });
    return { status: r.status, text: await r.text() };
  };
  try {
    const a = await registerShop(base, 'ミュート商店', 'mute');
    const ownerA = 'o-' + a.token.slice(4);
    const shopA = () => app.viewerGame().shopById(a.shopId)!;
    const have = () => shopA().item[MIGRATION_GIFT_ITEM - 1];

    // 止めている間は配らない
    const h0 = have();
    assert.equal((await claim(ownerA)).status, 403);
    assert.equal(have(), h0);

    cfg.on = true;
    cfg.before = shopA().foundation + 1;

    // ほかの用途の券では受け取れない。GET では配らない
    assert.equal((await claim(ownerA, 'soldout')).status, 403);
    assert.equal((await fetch(base + '/view/gift')).status, 405);
    assert.equal(have(), h0);

    // 全部持てないときは配らず、配布済みにもしない
    const limit = app.viewerGame().items[MIGRATION_GIFT_ITEM].limit;
    shopA().item[MIGRATION_GIFT_ITEM - 1] = limit - MIGRATION_GIFT_COUNT + 1;
    assert.equal((await claim(ownerA)).status, 409);
    assert.equal(have(), limit - MIGRATION_GIFT_COUNT + 1);
    assert.equal(store.migrationGiftAt('test-2026', ownerA), undefined);

    // 空けてから受け取る。同時に2回押しても1回だけ
    shopA().item[MIGRATION_GIFT_ITEM - 1] = 0;
    const rs = await Promise.all([claim(ownerA), claim(ownerA)]);
    assert.deepEqual(rs.map((r) => r.status), [200, 200]);
    assert.equal(have(), MIGRATION_GIFT_COUNT, '1回ぶんだけ増える');
    assert.ok(store.migrationGiftAt('test-2026', ownerA) !== undefined);
    // あとからもう一度押しても増えない
    assert.match((await claim(ownerA)).text, /もう受け取っています/);
    assert.equal(have(), MIGRATION_GIFT_COUNT);

    // 施策を始めたあとに開いた店は対象にしない
    const b = await registerShop(base, 'ペリ子商店', 'peri');
    const ownerB = 'o-' + b.token.slice(4);
    app.viewerGame().shopById(b.shopId)!.foundation = cfg.before;
    assert.equal((await claim(ownerB)).status, 403);
    assert.equal(store.migrationGiftAt('test-2026', ownerB), undefined);

    // 期限が過ぎたら受け付けない
    cfg.until = 1;
    cfg.campaign = 'test-next';
    assert.match((await claim(ownerA)).text, /終わりました/);
  } finally {
    server.close();
  }
});

test('移行のお礼: 店のない人・使えない券', async () => {
  const tickets = new Map<string, [string, string]>([['t1', ['o-noshop', 'gift']]]);
  const tavern = new Tavern({ partyUrl: 'http://party', publicUrl: 'https://party.example', internalKey: 'k', fetchImpl: fakeParty(tickets) });
  const { base, server } = await startServer({ tavern, migrationGift: { on: true, campaign: 'c', before: 4102444800, until: 0 } });
  try {
    let r = await fetch(base + '/view/gift?pt=t1', { method: 'POST' });
    assert.equal(r.status, 404);
    r = await fetch(base + '/view/gift?pt=t1', { method: 'POST' });
    assert.equal(r.status, 403, '同じ券は2回使えない');
  } finally {
    server.close();
  }
});
