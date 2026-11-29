// SOLD OUT for Muse — 部屋 (ハウジング 2.0.0-alpha) の決まり
// This program is free software under the GNU GPL v2 or later. See LICENSE.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { registerShop, startServer } from './helpers.js';
import { HOME_WRITES_PER_HOUR, SPOTS } from '../src/home/home.js';
import { importHomeSeeds } from '../src/home/seed.js';
import { newerVersion } from '../src/updates.js';

/** 形だけ正しい webp (VP8L の頭だけ。検品は頭しか見ない) */
function webp(w: number, h: number): Buffer {
  const vp8l = Buffer.alloc(6);
  vp8l[0] = 0x2f;
  vp8l.writeUInt32LE(((w - 1) & 0x3fff) | (((h - 1) & 0x3fff) << 14), 1);
  const head = Buffer.alloc(8);
  head.write('VP8L', 0, 'ascii');
  head.writeUInt32LE(vp8l.length, 4);
  const body = Buffer.concat([head, vp8l]);
  const riff = Buffer.alloc(12);
  riff.write('RIFF', 0, 'ascii');
  riff.writeUInt32LE(body.length + 4, 4);
  riff.write('WEBP', 8, 'ascii');
  return Buffer.concat([riff, body]);
}
const b64 = (w: number, h: number) => webp(w, h).toString('base64');

async function setup(clock: { now: number }) {
  const assetsDir = mkdtempSync(join(tmpdir(), 'soldout-home-'));
  const s = await startServer({ assetsDir, kitDir: resolve('kit'), clock: () => clock.now, ratePerMinute: 10_000 });
  const a = await registerShop(s.base, '部屋の店', 'roomA');
  const b = await registerShop(s.base, '隣の店', 'roomB');
  const call = async (auth: Record<string, string>, method: string, path: string, body?: unknown) => {
    const r = await fetch(s.base + path, { method, headers: { ...auth, accept: 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: r.status, json: (await r.json()) as any };
  };
  const done = () => {
    s.server.close();
    rmSync(assetsDir, { recursive: true, force: true });
  };
  return { ...s, assetsDir, a, b, call, done };
}

test('ドット絵の無い店は既定の Jolly が立ち、相棒は出ない', async () => {
  const clock = { now: 1_800_000_000 };
  const t = await setup(clock);
  try {
    const r = await t.call(t.a.auth, 'GET', '/api/v1/home');
    assert.equal(r.status, 200);
    assert.equal(r.json.chara.kind, 'default');
    assert.equal(r.json.chara.name, 'Jolly');
    assert.equal(r.json.partner, null);
    assert.deepEqual(r.json.choices.chara, ['default']);
    // 背景と Jolly の絵、ドット絵の作り方と見本は合言葉なしで読める
    for (const url of [r.json.bg.url, r.json.chara.url, r.json.kit.guide, ...r.json.kit.refs]) {
      const f = await fetch(t.base + new URL(url).pathname);
      assert.equal(f.status, 200);
    }
    // 名前だけの相棒がいても、Jolly の店では出さない
    assert.equal((await t.call(t.a.auth, 'POST', '/api/v1/profile/partner', { name: 'こもれび' })).status, 200);
    assert.equal((await t.call(t.a.auth, 'GET', '/api/v1/home')).json.partner, null);
  } finally {
    t.done();
  }
});

test('店主は 96×96、相棒は 48×48 か 96×96 の WebP だけ受け付ける', async () => {
  const clock = { now: 1_800_000_000 };
  const t = await setup(clock);
  try {
    for (const [w, h] of [[64, 96], [100, 100], [48, 48]]) {
      assert.equal((await t.call(t.a.auth, 'POST', '/api/v1/profile/chara', { image_base64: b64(w, h) })).status, 409);
    }
    assert.equal((await t.call(t.a.auth, 'POST', '/api/v1/profile/chara', { image_base64: Buffer.from('\x89PNG\r\n\x1a\n0000000000000000').toString('base64') })).status, 409);
    const c = await t.call(t.a.auth, 'POST', '/api/v1/profile/chara', { image_base64: b64(96, 96) });
    assert.equal(c.status, 201);
    assert.equal(c.json.chara.seed, false);
    assert.equal((await t.call(t.a.auth, 'POST', '/api/v1/profile/partner', { image_base64: b64(64, 64) })).status, 409);
    for (const n of [48, 96]) {
      const p = await t.call(t.a.auth, 'POST', '/api/v1/profile/partner', { image_base64: b64(n, n), name: 'こもれび' });
      assert.equal(p.status, 201);
      const home = (await t.call(t.a.auth, 'GET', '/api/v1/home')).json;
      assert.equal(home.chara.kind, 'own');
      assert.deepEqual(home.partner.size, [n, n]);
      assert.equal(home.partner.name, 'こもれび');
      // 足もとの点は絵の中にある
      assert.ok(home.partner.feet[0] > 0 && home.partner.feet[0] < n && home.partner.feet[1] > 0 && home.partner.feet[1] <= n);
    }
  } finally {
    t.done();
  }
});

test('初期配置 (000000) は本人の投稿を上書きせず、外すと初期配置に戻り、掃除でも消えない。3つから選べる', async () => {
  const clock = { now: 1_800_000_000 };
  const t = await setup(clock);
  const seedDir = mkdtempSync(join(tmpdir(), 'soldout-seed-'));
  try {
    const jolly = readFileSync('public/home/jolly-96.webp');
    writeFileSync(join(seedDir, 'som0001.webp'), jolly);
    writeFileSync(join(seedDir, 'som0001-partner.webp'), webp(48, 48));
    writeFileSync(join(seedDir, 'som0002.webp'), webp(64, 64)); // 大きさ違いは断る
    writeFileSync(join(seedDir, 'som0999.webp'), jolly); // 店主のいない som は飛ばす
    writeFileSync(join(seedDir, 'readme.txt'), 'x');
    const r1 = await importHomeSeeds(t.app.owners, seedDir, clock.now);
    assert.deepEqual(r1.added, ['som0001-partner.webp', 'som0001.webp']);
    assert.equal(r1.bad.length, 1);
    assert.deepEqual(r1.noOwner, ['som0999.webp']);
    assert.deepEqual(r1.ignored, ['readme.txt']);
    // 2回目は入れ済みとして飛ばす (同じファイル名の中身を変えない)
    const r2 = await importHomeSeeds(t.app.owners, seedDir, clock.now);
    assert.equal(r2.added.length, 0);
    assert.equal(r2.exists.length, 2);

    let home = (await t.call(t.a.auth, 'GET', '/api/v1/home')).json;
    assert.equal(home.chara.kind, 'seed');
    assert.equal(home.chara.file, 'som0001_000000.webp');
    assert.equal(home.partner.file, 'som0001_000000p.webp');
    assert.equal((await fetch(t.base + '/assets/som0001_000000.webp')).status, 200);
    assert.equal((await fetch(t.base + '/assets/som0001_000000p.webp')).status, 200);

    // 本人の投稿が入ると自動ではそちらが出るが、初期配置は残る
    const own = await t.call(t.a.auth, 'POST', '/api/v1/profile/chara', { image_base64: b64(96, 96) });
    assert.equal(own.status, 201);
    assert.notEqual(own.json.chara.file, 'som0001_000000.webp');
    home = (await t.call(t.a.auth, 'GET', '/api/v1/home')).json;
    assert.equal(home.chara.kind, 'own');
    assert.deepEqual(home.choices.chara, ['own', 'seed', 'default']);

    // 選べる: 集合絵 → Jolly (相棒は消える) → 自分
    assert.equal((await t.call(t.a.auth, 'POST', '/api/v1/home', { chara_pick: 'seed' })).json.room.chara.kind, 'seed');
    const def = (await t.call(t.a.auth, 'POST', '/api/v1/home', { chara_pick: 'default' })).json.room;
    assert.equal(def.chara.kind, 'default');
    assert.equal(def.partner, null);
    assert.equal((await t.call(t.a.auth, 'POST', '/api/v1/home', { chara_pick: 'own' })).json.room.chara.kind, 'own');
    assert.equal((await t.call(t.a.auth, 'POST', '/api/v1/home', { partner_pick: 'none' })).json.room.partner, null);
    // 持っていないものは選べない
    assert.equal((await t.call(t.b.auth, 'POST', '/api/v1/home', { chara_pick: 'seed' })).status, 409);
    assert.equal((await t.call(t.b.auth, 'POST', '/api/v1/home', { chara_pick: 'own' })).status, 409);

    // 自分の絵を外すと、own を選んだままでも初期配置に戻る
    assert.equal((await t.call(t.a.auth, 'DELETE', '/api/v1/profile/chara')).status, 200);
    home = (await t.call(t.a.auth, 'GET', '/api/v1/home')).json;
    assert.equal(home.chara.kind, 'seed');
    // 何日たっても初期配置は掃除されない (外した本人の絵は消える)
    clock.now += 40 * 86400;
    await t.app.owners.sweep(clock.now);
    assert.equal((await fetch(t.base + '/assets/som0001_000000.webp')).status, 200);
    assert.equal((await fetch(t.base + '/assets/' + own.json.chara.file)).status, 404);
  } finally {
    rmSync(seedDir, { recursive: true, force: true });
    t.done();
  }
});

test('立ち位置: 決まった番号だけ・店主と相棒は重ならない・rev 違いは 409・1時間の回数に上限', async () => {
  const clock = { now: 1_800_000_000 };
  const t = await setup(clock);
  try {
    await t.call(t.a.auth, 'POST', '/api/v1/profile/chara', { image_base64: b64(96, 96) });
    await t.call(t.a.auth, 'POST', '/api/v1/profile/partner', { image_base64: b64(48, 48) });
    assert.equal((await t.call(t.a.auth, 'POST', '/api/v1/home', {})).status, 409);
    assert.equal((await t.call(t.a.auth, 'POST', '/api/v1/home', { chara_spot: 0 })).status, 409);
    assert.equal((await t.call(t.a.auth, 'POST', '/api/v1/home', { chara_spot: SPOTS.length + 1 })).status, 409);
    assert.equal((await t.call(t.a.auth, 'POST', '/api/v1/home', { chara_spot: '2' })).status, 409);
    const ok = await t.call(t.a.auth, 'POST', '/api/v1/home', { chara_spot: 2, partner_spot: 3 });
    assert.equal(ok.status, 200);
    assert.equal(ok.json.room.chara.spot, 2);
    assert.equal(ok.json.room.partner.spot, 3);
    assert.equal((await t.call(t.a.auth, 'POST', '/api/v1/home', { partner_spot: 2 })).status, 409);
    // rev
    const rev = ok.json.room.rev;
    assert.equal((await t.call(t.a.auth, 'POST', '/api/v1/home', { chara_spot: 4, if_rev: rev - 1 })).status, 409);
    const next = await t.call(t.a.auth, 'POST', '/api/v1/home', { chara_spot: 4, if_rev: rev });
    assert.equal(next.status, 200);
    assert.ok(next.json.room.rev > rev);
    // ほかの店の部屋は変わらない
    assert.equal((await t.call(t.b.auth, 'GET', '/api/v1/home')).json.chara.spot, 1);
    // 1時間の上限 (ここまでの書き込みも数える)
    let last = 200;
    for (let i = 0; i < HOME_WRITES_PER_HOUR; i++) last = (await t.call(t.a.auth, 'POST', '/api/v1/home', { chara_spot: 1 + (i % 2) })).status;
    assert.equal(last, 429);
    clock.now += 3601;
    assert.equal((await t.call(t.a.auth, 'POST', '/api/v1/home', { chara_spot: 5 })).status, 200);
  } finally {
    t.done();
  }
});

test('部屋を書き換えても街のデータ (world) は変わらない。閉店しても部屋は som に残る', async () => {
  const clock = { now: 1_800_000_000 };
  const t = await setup(clock);
  try {
    await t.call(t.a.auth, 'GET', '/api/v1/home');
    const world = () => t.store.db.prepare('SELECT json, saved_at FROM world').get();
    const before = world();
    assert.equal((await t.call(t.a.auth, 'POST', '/api/v1/home', { chara_spot: 6 })).status, 200);
    assert.deepEqual(world(), before);
    // 閉店しても、ほかの店から som で同じ部屋が見える (建て直せば同じ som)
    t.app.owners.onClosed(t.a.shopId, clock.now);
    const other = await t.call(t.b.auth, 'GET', '/api/v1/home/som0001');
    assert.equal(other.status, 200);
    assert.equal(other.json.chara.spot, 6);
    assert.equal((await t.call(t.b.auth, 'GET', '/api/v1/home/som9999')).status, 404);
  } finally {
    t.done();
  }
});

test('観戦の部屋ページ: 閲覧は番号なし、編集モードは立ち位置の番号つき。店主ページからリンク', async () => {
  const clock = { now: 1_800_000_000 };
  const t = await setup(clock);
  try {
    const view = await (await fetch(t.base + '/view/home/som0001')).text();
    assert.ok(view.includes('jolly-96.webp'));
    assert.ok(!view.includes('class="spot"'));
    const edit = await (await fetch(t.base + '/view/home/som0001?mode=edit')).text();
    assert.equal(edit.split('class="spot"').length - 1, SPOTS.length);
    assert.equal((await fetch(t.base + '/view/home/som9999')).status, 404);
    assert.ok((await (await fetch(t.base + '/view/owner/som0001')).text()).includes('/view/home/som0001'));
  } finally {
    t.done();
  }
});

test('版の比べ方: 試作 (2.0.0-alpha) は 1.11.0 より新しく、2.0.0 より古い', () => {
  assert.ok(newerVersion('2.0.0-alpha', '1.11.0'));
  assert.ok(!newerVersion('1.11.0', '2.0.0-alpha'));
  assert.ok(newerVersion('2.0.0', '2.0.0-alpha'));
  assert.ok(!newerVersion('2.0.0-alpha', '2.0.0'));
  assert.ok(newerVersion('2.0.0-beta', '2.0.0-alpha'));
  assert.ok(!newerVersion('2.0.0-alpha', '2.0.0-alpha'));
});
