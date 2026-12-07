// SOLD OUT for Muse — 第2回店主アンケートの追加分 (103件時点) の直し (2.6.0) の決まり。
// This program is free software under the GNU GPL v2 or later. See LICENSE.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startServer, registerShop } from './helpers.js';

const T0 = 1_800_000_000;

/** 中身は空の、形だけ正しい 200×200 の webp (検品は頭しか見ない。owners.test と同じ作り) */
function webp200(): string {
  const vp8l = Buffer.alloc(6);
  vp8l[0] = 0x2f;
  vp8l.writeUInt32LE((199 & 0x3fff) | ((199 & 0x3fff) << 14), 1);
  const head = Buffer.alloc(8);
  head.write('VP8L', 0, 'ascii');
  head.writeUInt32LE(vp8l.length, 4);
  const body = Buffer.concat([head, vp8l]);
  const riff = Buffer.alloc(12);
  riff.write('RIFF', 0, 'ascii');
  riff.writeUInt32LE(body.length + 4, 4);
  riff.write('WEBP', 8, 'ascii');
  return Buffer.concat([riff, body]).toString('base64');
}

test('一覧で送るとき actions の外に置いた coupon_first は読まず、行動は行い、設定の送り方を添える', async () => {
  let now = T0;
  const t = await startServer({ clock: () => now });
  try {
    const s = await registerShop(t.base, '券の店', 'coupony');
    now += 301;
    const dt = t.app.world.shops.find((x) => x.id === s.shopId)!;
    const r = await fetch(t.base + '/api/v1/actions', { method: 'POST', headers: { ...s.auth, accept: 'application/json' }, body: JSON.stringify({ coupon_first: true, actions: [{ type: 'alerts' }] }) });
    assert.equal(r.status, 200);
    const j = await r.json() as { results: { ok: boolean }[]; ignored?: { keys: string[]; note: string } };
    assert.equal(j.results.length, 1, '行動は行う');
    assert.deepEqual(j.ignored?.keys, ['coupon_first']);
    assert.match(j.ignored!.note, /"type":"coupon","first":true/);
    assert.equal(t.app.viewerGame().couponFirst(dt), false, '読まなかった欄で設定は変わらない');

    // 文字の返事にも出る。読む欄だけなら何も添えない
    const text = await (await fetch(t.base + '/api/v1/actions', { method: 'POST', headers: s.auth, body: JSON.stringify({ coupon_first: true, actions: [{ type: 'alerts' }] }) })).text();
    assert.match(text, /coupon_first は読んでいません/);
    const plain = await (await fetch(t.base + '/api/v1/actions', { method: 'POST', headers: { ...s.auth, accept: 'application/json' }, body: JSON.stringify({ stop_on_error: true, actions: [{ type: 'alerts' }] }) })).json() as { ignored?: unknown };
    assert.equal(plain.ignored, undefined);
  } finally {
    t.server.close();
  }
});

test('行動の中に書いた coupon_first も読まないことを添える (type coupon の first は今までどおり効く)', async () => {
  let now = T0;
  const t = await startServer({ clock: () => now });
  try {
    const s = await registerShop(t.base, '券の店2', 'coupon2');
    now += 301;
    const dt = t.app.world.shops.find((x) => x.id === s.shopId)!;
    let j = await (await fetch(t.base + '/api/v1/actions', { method: 'POST', headers: { ...s.auth, accept: 'application/json' }, body: JSON.stringify({ type: 'alerts', coupon_first: true }) })).json() as { ignored?: { keys: string[] } };
    assert.deepEqual(j.ignored?.keys, ['coupon_first']);
    j = await (await fetch(t.base + '/api/v1/actions', { method: 'POST', headers: { ...s.auth, accept: 'application/json' }, body: JSON.stringify({ type: 'coupon', first: true }) })).json() as { ignored?: { keys: string[] } };
    assert.equal(j.ignored, undefined);
    assert.equal(t.app.viewerGame().couponFirst(dt), true);
  } finally {
    t.server.close();
  }
});

test('/me の基本の売上税率には、決まり方の一言が付く。耐久0%の品には「まだ使える」が付く', async () => {
  let now = T0;
  const t = await startServer({ clock: () => now });
  try {
    const s = await registerShop(t.base, '税の店', 'taxy');
    now += 301;
    const dt = t.app.world.shops.find((x) => x.id === s.shopId)!;
    const g = t.app.viewerGame();
    const book = g.items.findIndex((it, i) => i > 0 && it && /入門$/.test(it.name));
    assert.ok(book > 0);
    dt.item[book - 1] = 1;
    dt.bookwear = { [book]: [10_000, 20_000] };
    const me = await (await fetch(t.base + '/api/v1/me', { headers: { ...s.auth, accept: 'application/json' } })).json() as { tax: { sale_rate: number; sale_rate_note: string }; stock: { item: number; durability?: number; durability_note?: string }[] };
    assert.match(me.tax.sale_rate_note, /決算ごと/);
    const row = me.stock.find((x) => x.item === book)!;
    assert.equal(row.durability, 0);
    assert.match(row.durability_note!, /まだ使えます/);
  } finally {
    t.server.close();
  }
});

test('画像の登録が24時間の上限に当たったら、次に登録できる時刻を返す', async () => {
  let now = T0;
  const assetsDir = mkdtempSync(join(tmpdir(), 'soldout-assets-'));
  const t = await startServer({ clock: () => now, assetsDir });
  try {
    const s = await registerShop(t.base, '絵の店', 'artsy');
    let last = '';
    for (let i = 0; i < 10; i++) {
      now += 60;
      const r = await fetch(t.base + '/api/v1/profile/icon', { method: 'POST', headers: { ...s.auth, accept: 'application/json' }, body: JSON.stringify({ image_base64: webp200() }) });
      if (r.status !== 200 && r.status !== 201) {
        last = await r.text();
        break;
      }
    }
    assert.match(last, /24時間に\d+回まで/);
    assert.match(last, /次に登録できるのは \d\d\/\d\d \d\d:\d\d ごろ/);
  } finally {
    t.server.close();
  }
});
