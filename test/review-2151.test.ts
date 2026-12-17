// SOLD OUT for Muse — 総点検 (2.15.1) で直したところの決まり: request_id は24時間数で忘れない・閉店の片付けで落ちても巻き戻さない。
// This program is free software under the GNU GPL v2 or later. See LICENSE.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { itemNoByName } from '../src/data/catalog.js';
import { startServer, registerShop } from './helpers.js';

const T0 = 1_800_000_000;
const LEATHER = itemNoByName('獣の革');

type Res = { ok: boolean; type: string; msg: string[] };

async function setup() {
  let now = T0;
  const t = await startServer({ clock: () => now, publicUrl: undefined, imagesDir: undefined, sourceDir: undefined });
  const me = await registerShop(t.base, '点検の店', 'review2151');
  now += 301;
  t.app.viewerGame();
  const shop = () => t.app.world.shops.find((x) => x.id === me.shopId && x.status);
  const send = async (body: object) => {
    const r = await fetch(t.base + '/api/v1/actions', { method: 'POST', headers: { ...me.auth, accept: 'application/json' }, body: JSON.stringify(body) });
    const text = await r.text();
    return { status: r.status, json: JSON.parse(text) as { results: Res[]; replayed?: number; error?: string } };
  };
  /** 24時間のうちに別の request_id で送った記録を n 件、まとめて足す (HTTP で n 回送る代わり) */
  const fill = (n: number) => {
    const dt = shop()!;
    const list = JSON.parse(dt.user._requests ?? '[]') as unknown[];
    for (let i = 0; i < n; i++) list.push({ id: 'filler-' + i, h: 'x', at: now, n: 1, r: [{ ok: true, type: 'shelf', msg: ['OK'] }] });
    dt.user._requests = JSON.stringify(list);
  };
  return { t, shop, send, fill, tick: (s: number) => { now += s; } };
}

test('request_id は、24時間のうちはほかの送信が何件あっても忘れず、送り直しで二重に実行しない', async () => {
  const { t, shop, send, fill, tick } = await setup();
  try {
    shop()!.item[LEATHER - 1] = 5;
    const first = { request_id: 'first', actions: [{ type: 'shelf', slot: 1, item: LEATHER, price: 100 }] };
    assert.ok((await send(first)).json.results[0].ok);
    // 間に、前は覚えきれなかったほどの数の送信
    fill(200);
    tick(1);
    const later = await send({ request_id: 'later', actions: [{ type: 'shelf', slot: 1, item: LEATHER, price: 200 }] });
    assert.equal(later.status, 200, '新しい操作を断るだけでは保持を検証できない');
    assert.equal(later.json.results[0].ok, true);
    assert.equal(shop()!.price[0], 200, '新しい操作が実際に反映される');
    const records = JSON.parse(shop()!.user._requests) as { id: string }[];
    assert.ok(records.some((r) => r.id === 'later'), '新しい操作の記録が保存される');
    const price = shop()!.price[0];
    const again = await send(first);
    assert.equal(again.status, 200);
    assert.equal(again.json.replayed, 1, '済んだ行動として扱う');
    assert.equal(again.json.results[0].ok, true, '成否は前のまま');
    assert.equal(shop()!.price[0], price, 'もう一度は実行しない');
  } finally {
    t.server.close();
  }
});

test('request_id を覚えきれないときは、新しい request_id を断る (覚えずに実行しない)。前の request_id の送り直しはそのまま', async () => {
  const { t, shop, send, fill } = await setup();
  try {
    shop()!.item[LEATHER - 1] = 5;
    const first = { request_id: 'first', actions: [{ type: 'shelf', slot: 1, item: LEATHER, price: 100 }] };
    assert.ok((await send(first)).json.results[0].ok);
    fill(100_000);
    const fresh = { request_id: 'fresh', actions: [{ type: 'shelf', slot: 1, item: LEATHER, price: 300 }] };
    const r = await send(fresh);
    if (r.status === 200) {
      // 受け付けたなら、覚えていて二重にしない
      const price = shop()!.price[0];
      const again = await send(fresh);
      assert.equal(again.json.replayed, 1);
      assert.equal(shop()!.price[0], price);
    } else {
      assert.equal(r.status, 429, '断るなら 429');
      assert.notEqual(shop()!.price[0], 300, '断った行動は実行していない');
    }
    const again = await send(first);
    assert.equal(again.status, 200);
    assert.equal(again.json.replayed, 1, '前の request_id は覚えている');
  } finally {
    t.server.close();
  }
});

test('閉店を保存したあとの片付けで落ちても、メモリの街は閉店前に戻らない', async () => {
  const { t, shop, send } = await setup();
  try {
    const id = shop()!.id;
    const app = t.app as unknown as { onShopClosed: (id: number) => void };
    const orig = app.onShopClosed.bind(t.app);
    let calls = 0;
    app.onShopClosed = () => {
      calls++;
      throw new Error('片付けの途中で落ちた');
    };
    const r = await send({ type: 'close', confirm: 'closeshop' });
    app.onShopClosed = orig;
    assert.ok(calls > 0, '片付けを試みた');
    assert.equal(r.status, 200, '閉店は済んでいる');
    assert.equal(t.app.world.shops.some((x) => x.id === id && x.status), false, 'メモリでも閉店のまま');
  } finally {
    t.server.close();
  }
});

test('閉店の片付けが途中で落ちても、店主の行は閉じた店を指したまま (起動時に続きを拾える)', async () => {
  const { t, shop, send } = await setup();
  try {
    const id = shop()!.id;
    const store = (t.app as unknown as { store: { unlinkPartyShop: (id: number) => void; ownerByShop: (id: number) => { shop_id: number | null } | undefined } }).store;
    const orig = store.unlinkPartyShop.bind(store);
    store.unlinkPartyShop = () => {
      throw new Error('途中で落ちた');
    };
    const r = await send({ type: 'close', confirm: 'closeshop' });
    store.unlinkPartyShop = orig;
    assert.equal(r.status, 200);
    assert.ok(store.ownerByShop(id), '店主の行は閉じた店を指したまま');
    // 起動時の片付けで続きをする
    (t.app as unknown as { repairClosedOwners: () => void }).repairClosedOwners();
    assert.equal(store.ownerByShop(id), undefined, '続きが済むと店主の行から外れる');
  } finally {
    t.server.close();
  }
});

test('request_id の記録は 2.15.0 と同じ形のまま (版を戻しても前の版が読めて、送り直しが二重にならない)', async () => {
  const { t, shop, send, tick } = await setup();
  try {
    shop()!.item[LEATHER - 1] = 5;
    for (let i = 0; i < 30; i++) {
      tick(1);
      await send({ request_id: 'r' + i, actions: [{ type: 'shelf', slot: 1, item: LEATHER, price: 100 + (i % 2) }] });
    }
    const list = JSON.parse(shop()!.user._requests) as { id: unknown; h: unknown; at: unknown; n: unknown; r: { ok: unknown; type: unknown; msg: unknown }[] }[];
    assert.equal(list.length, 30, '24時間のうちは全部覚えている');
    for (const x of list) {
      assert.equal(typeof x.id, 'string', 'request_id そのものを持つ (前の版は id で探す)');
      assert.equal(typeof x.h, 'string');
      assert.equal(typeof x.at, 'number');
      assert.equal(typeof x.n, 'number');
      for (const r of x.r) assert.ok(Array.isArray(r.msg), '結果の文は配列 (前の版はそのまま並べる)');
    }
    // 古い記録の送り直しには、成否と説明の文を返す
    const again = await send({ request_id: 'r0', actions: [{ type: 'shelf', slot: 1, item: LEATHER, price: 100 }] });
    assert.equal(again.json.replayed, 1);
    assert.ok(again.json.results[0].msg[0].length > 10, '印のままではなく説明の文');
  } finally {
    t.server.close();
  }
});
