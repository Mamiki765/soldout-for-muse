// 3.0.0: Party の避難所のマイページから、自分の店の店長室を見る入り方。
// 決まり: その人の店だけが開く・券は1回きり・見るだけなので更新のお知らせを既読にしない・今の見学用リンクはそのまま既読にする
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Tavern } from '../src/api/tavern.js';
import { registerShop, startServer } from './helpers.js';

function fakePartyTickets(tickets: Map<string, string>) {
  return (async (url: string | URL, init?: RequestInit) => {
    const path = new URL(String(url)).pathname;
    if (path === '/api/internal/dashboard-ticket/consume' && (init?.headers as Record<string, string>)['x-internal-key'] === 'k') {
      const { ticket } = JSON.parse(String(init!.body)) as { ticket: string };
      const owner = tickets.get(ticket);
      tickets.delete(ticket);
      return owner ? new Response(JSON.stringify({ owner_id: owner }), { status: 200 }) : new Response('{}', { status: 404 });
    }
    return new Response('{}', { status: 404 });
  }) as typeof fetch;
}

test('3.0.0 マイページから店長室: 自分の店だけ・1回きり・既読にしない', async () => {
  const tickets = new Map<string, string>();
  const tavern = new Tavern({ partyUrl: 'http://party', publicUrl: 'https://party.example', internalKey: 'k', fetchImpl: fakePartyTickets(tickets) });
  const { base, server, app } = await startServer({ tavern });
  try {
    const a = await registerShop(base, 'ミュート商店', 'mute');
    const b = await registerShop(base, 'ペリ子商店', 'peri');
    const ownerA = 'o-' + a.token.slice(4);
    const shopA = () => app.viewerGame().shopById(a.shopId)!;
    shopA().user._seen_version = '0.0.1'; // 古い版を見たまま

    tickets.set('t1', ownerA);
    let r = await fetch(base + '/view/shop?pt=t1', { redirect: 'manual' });
    assert.equal(r.status, 303);
    assert.equal(r.headers.get('location'), '/view/shop', '券は URL から消して入り直す');
    const cookie = (r.headers.get('set-cookie') ?? '').split(';')[0];
    r = await fetch(base + '/view/shop', { headers: { cookie } });
    const html = await r.text();
    assert.equal(r.status, 200);
    assert.ok(html.includes('ミュート商店'), '自分の店が見える');
    assert.ok(!html.includes('ペリ子商店の店長室'), 'ほかの店は見えない');
    assert.equal(shopA().user._seen_version, '0.0.1', '見るだけなので既読にしない');

    // 末尾に / が付いていても、行き先は同じ店長室
    tickets.set('t3', ownerA);
    r = await fetch(base + '/view/shop/?pt=t3', { redirect: 'manual' });
    assert.equal(r.status, 303);
    assert.equal(r.headers.get('location'), '/view/shop');

    // 同じ券はもう使えない
    r = await fetch(base + '/view/shop?pt=t1', { redirect: 'manual' });
    assert.equal(r.status, 403);

    // 今の見学用リンクは、これまでどおり既読にする
    r = await fetch(base + '/api/v1/view-link?format=json', { method: 'POST', headers: a.auth, body: '{}' });
    const link = ((await r.json()) as { url: string }).url.replace('https://so.example', base);
    await fetch(link, { redirect: 'manual' });
    assert.notEqual(shopA().user._seen_version, '0.0.1', '見学用リンクはこれまでどおり既読にする');
    void b;
  } finally {
    server.close();
  }
});

test('3.0.0 マイページから店長室: お店がない人には案内だけ', async () => {
  const tickets = new Map<string, string>([['t2', 'o-noshop']]);
  const tavern = new Tavern({ partyUrl: 'http://party', publicUrl: 'https://party.example', internalKey: 'k', fetchImpl: fakePartyTickets(tickets) });
  const { base, server } = await startServer({ tavern });
  try {
    const r = await fetch(base + '/view/shop?pt=t2', { redirect: 'manual' });
    assert.equal(r.status, 404);
    assert.match(await r.text(), /SOLD OUT を始めて/);
  } finally {
    server.close();
  }
});
