// 保存障害・並行処理の総点検で見つけた回帰テスト。
// This program is free software under the GNU GPL v2 or later. See LICENSE.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ABSENT_REST_DAYS } from '../src/engine/rest.js';
import { ICON_SIZE } from '../src/api/owners.js';
import { PartyAuth } from '../src/api/party.js';
import { EMERGENCY_AFTER_MIN } from '../src/api/party-outage.js';
import { Tavern } from '../src/api/tavern.js';
import { itemNoByName } from '../src/data/catalog.js';
import { fakePartyVerifier, registerShop, startServer } from './helpers.js';

test('保存と読み戻しがともに失敗しても、未確定の閉店で /peek が店主と鍵を切り離さない', async (t) => {
  let now = 1_800_000_000;
  const { app, base, server, store } = await startServer({ clock: () => now, config: { expireTime: 1 } });
  t.after(() => server.close());
  const { auth, token, shopId } = await registerShop(base, '復旧商店');
  const owner = (await fakePartyVerifier(token))!.ownerId;
  const som = store.ownerByShop(shopId)!.som;
  const link = await fetch(base + '/api/v1/view-link?format=json', { method: 'POST', headers: auth, body: JSON.stringify({ fixed: true }) });
  assert.equal(link.status, 200);
  const key = new URL((await link.json() as { url: string }).url).searchParams.get('key')!;
  assert.equal(store.shopIdByFixedViewKey(key), shopId);
  const save = store.saveWorld.bind(store);
  const load = store.loadWorld.bind(store);
  try {
    // 2.31.0: 先に (次の決算から) 自動の休業に入り、その期限で閉店する
    now += app.config.expireTime + app.config.oneDayTime;
    assert.equal((await fetch(base + '/api/v1/items')).status, 200);
    now += ABSENT_REST_DAYS * 86400 + 1;
    store.saveWorld = () => { throw new Error('test: write unavailable'); };
    store.loadWorld = () => { throw new Error('test: read unavailable'); };
    assert.equal((await fetch(base + '/api/v1/items')).status, 500);
    // 保存しなかった閉店の情報を、番犬の読み取りで確定させてはならない。
    const peek = await fetch(base + '/api/v1/peek', { headers: auth });
    assert.equal(store.shopIdByPartyOwner(owner), shopId);
    assert.equal(store.ownerBySom(som)?.shop_id, shopId);
    assert.equal(store.shopIdByFixedViewKey(key), shopId);
    assert.equal(peek.status, 500);
  } finally {
    store.saveWorld = save;
    store.loadWorld = load;
  }
  // 読み戻せるようになったら、時間を進めない /peek ではまだ営業中の店を読める。
  assert.equal((await fetch(base + '/api/v1/peek', { headers: auth })).status, 200);
  assert.equal((await fetch(base + '/api/v1/peek', { headers: { authorization: 'Bearer ' + key } })).status, 200);
  // 通常の時間経過を正常に保存できたときだけ、閉店が確定する。
  assert.equal((await fetch(base + '/api/v1/items')).status, 200);
  assert.equal(store.shopIdByPartyOwner(owner), undefined);
  assert.ok(store.closedShop(shopId));
});

test('Party の照会を待っている間に最後の成功確認から1時間を超えたら、失敗した照会では古い鍵を通さない', async () => {
  const hour = 60 * 60_000;
  let now = 1_000_000_000;
  let down = false;
  const auth = new PartyAuth(async () => {
    if (down) {
      now += 2_000;
      throw new Error('test: timeout');
    }
    return { ownerId: 'o1', name: '試験' };
  }, undefined, undefined, undefined, 0);
  assert.ok(await auth.who('test', 'usual', () => now));
  now += hour - 1_000;
  down = true;
  await assert.rejects(auth.who('test', 'usual', () => now), /timeout/);
});

test('数でない処分数は、その行動だけ NG にして前後の行動を続ける', async (t) => {
  const { app, base, server } = await startServer();
  t.after(() => server.close());
  const { auth, shopId } = await registerShop(base, '入力商店');
  const item = itemNoByName('干し草');
  app.world.shops.find((s) => s.id === shopId)!.item[item - 1] = 3;
  const r = await fetch(base + '/api/v1/actions?format=json', { method: 'POST', headers: auth, body: JSON.stringify({
    actions: [
      { type: 'comment', text: '前' },
      { type: 'trash', item, count: { toString: null, valueOf: null } },
      { type: 'comment', text: '後' },
    ],
  }) });
  assert.equal(r.status, 200);
  const j = await r.json() as { results: { ok: boolean; msg: string[] }[] };
  assert.deepEqual(j.results.map((x) => x.ok), [true, false, true]);
  const dt = app.world.shops.find((s) => s.id === shopId)!;
  assert.equal(dt.comment, '後');
  assert.equal(dt.item[item - 1], 3);
});

/** 検品用の VP8L ヘッダだけ持つ画像データ (owners.test.ts と同じ方式) */
function icon(): string {
  const bytes = Buffer.alloc(26);
  bytes.write('RIFF', 0);
  bytes.writeUInt32LE(bytes.length - 8, 4);
  bytes.write('WEBPVP8L', 8);
  bytes.writeUInt32LE(6, 16);
  bytes[20] = 0x2f;
  bytes.writeUInt32LE((ICON_SIZE - 1) | ((ICON_SIZE - 1) << 14), 21);
  return bytes.toString('base64');
}

test('画像の初回登録が並行し、後着が差し替えになるときは鍵を確かめる (Party に届かないなら元の画像を残す)', async (t) => {
  let down = false;
  let asked = 0;
  const assetsDir = mkdtempSync(join(tmpdir(), 'sweep-image-race-'));
  const { app, base, server, store } = await startServer({ assetsDir, partyVerifier: async (token) => {
    asked++;
    if (down) throw new Error('test: Party down');
    return fakePartyVerifier(token);
  } });
  t.after(() => { server.close(); rmSync(assetsDir, { recursive: true, force: true }); });
  const { auth, shopId } = await registerShop(base, '画像商店');
  const ow = store.ownerByShop(shopId)!;
  // 2本とも入口で「今は画像がない」と見たところで止める。ファイル書込みの速度にテストが左右されない。
  const upload = app.owners.uploadIcon.bind(app.owners);
  let arrived = 0;
  let release!: () => void;
  const waiting = new Promise<void>((resolve) => { release = resolve; });
  app.owners.uploadIcon = async (...args: Parameters<typeof upload>) => {
    assert.equal(args[0].icon_file, null);
    if (++arrived === 2) { down = true; release(); }
    await waiting;
    return upload(...args);
  };
  const before = asked;
  const write = () => fetch(base + '/api/v1/profile/icon?format=json', {
    method: 'POST', headers: auth, body: JSON.stringify({ image_base64: icon() }),
  });
  const rs = await Promise.all([write(), write()]);
  const statuses = rs.map((r) => r.status).sort();
  assert.deepEqual(statuses, [201, 503]);
  assert.equal(asked - before, 1, '既に画像があるときだけ新しい照会が必要');
  const made = await rs.find((r) => r.status === 201)!.json() as { file: string };
  assert.equal(store.ownerByShop(shopId)!.icon_file, made.file);
  assert.deepEqual(store.recentAssets(10).filter((x) => x.som === ow.som).map((x) => x.file), [made.file]);
  assert.deepEqual(readdirSync(assetsDir), [made.file], '失敗側のファイルが残らない');
});

test('鍵変更の通知が届かなくても、新しい鍵が先に確かめられたら前の世代の鍵は通さない', async (t) => {
  let token = '';
  let gen = 0;
  const ownerId = 'o-key-rotation';
  const { app, base, server, store } = await startServer({
    partyVerifier: async (key) => key === token ? { ownerId, name: '鍵屋', gen } : undefined,
  });
  t.after(() => server.close());
  const before = 'mct_old';
  token = before;
  const ask = (path: string, key: string, body?: unknown) => fetch(base + '/api/v1' + path, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { authorization: 'Bearer ' + key }, body: body === undefined ? undefined : JSON.stringify(body),
  });
  assert.equal((await ask('/register', before, { shopname: '鍵屋商店' })).status, 201);
  assert.equal((await ask('/me', before)).status, 200);
  token = 'mct_new';
  gen++;
  // /api/internal/key-state は届かず、名簿照会もまだない。新しい鍵の認証だけで世代変更を知った。
  assert.equal((await ask('/me', token)).status, 200);
  assert.equal((await ask('/actions', before, { type: 'comment', text: '前の鍵' })).status, 401);
  assert.equal(app.world.shops[0].comment, '');
  assert.equal(store.partyKeyGen(ownerId), gen, '世代は再起動後にも残す');
});

/** 認証は済んだが本文はまだ読み終えていない通信を作る (実時間の sleep に頼らない)。 */
function stopBody(app: Awaited<ReturnType<typeof startServer>>['app']) {
  const read = app.bodyText.bind(app);
  let entered!: () => void;
  const atBody = new Promise<void>((resolve) => { entered = resolve; });
  let release!: () => void;
  const waiting = new Promise<void>((resolve) => { release = resolve; });
  app.bodyText = async (...args) => {
    entered();
    await waiting;
    return read(...args);
  };
  return { atBody, release };
}

test('Party 復旧前に認証済みの通信でも、本文を待つ間に復旧していたら書込みを確定しない', async (t) => {
  let up = true;
  let revoked = false;
  const { app, base, server } = await startServer({
    partyVerifier: async (token) => revoked ? undefined : fakePartyVerifier(token),
    tavern: new Tavern({
      partyUrl: 'http://party', publicUrl: 'http://party', internalKey: 'test',
      fetchImpl: (async () => { if (!up) throw new Error('test: Party down'); return new Response('{}'); }) as typeof fetch,
    }),
  });
  t.after(() => server.close());
  const { auth, shopId } = await registerShop(base, '非常時の店');
  const min = 60_000;
  const now = Date.now();
  up = false;
  for (let m = EMERGENCY_AFTER_MIN; m >= 0; m--) await app.watchParty(now - m * min);
  const gate = stopBody(app);
  const writing = fetch(base + '/api/v1/actions?format=json', {
    method: 'POST', headers: auth, body: JSON.stringify({ type: 'comment', text: '復旧前の鍵' }),
  });
  try {
    await gate.atBody;
    revoked = true;
    up = true;
    // 通知・定期同期はまだ届いていないが、Party が復旧したので次の操作は鍵を確かめ直すべき。
    await app.watchParty(now + 1);
  } finally {
    gate.release();
  }
  assert.equal((await writing).status, 503);
  assert.equal(app.world.shops.find((s) => s.id === shopId)!.comment, '');
  assert.equal((await fetch(base + '/api/v1/me', { headers: auth })).status, 401);
});

test('本文をゆっくり送る間に最後の成功確認から1時間が過ぎても、普通の操作を確定しない', async (t) => {
  let now = Date.now();
  t.mock.method(Date, 'now', () => now);
  let up = true;
  const { app, base, server } = await startServer({
    clock: () => 1_800_000_000,
    partyVerifier: async (token) => {
      if (!up) throw new Error('test: Party down');
      return fakePartyVerifier(token);
    },
  });
  t.after(() => server.close());
  const { auth, shopId } = await registerShop(base, '期限商店');
  now += 60 * 60_000 - 1000;
  up = false;
  const gate = stopBody(app);
  const writing = fetch(base + '/api/v1/actions?format=json', {
    method: 'POST', headers: auth, body: JSON.stringify({ type: 'comment', text: '期限切れの鍵' }),
  });
  await gate.atBody;
  now += 2000;
  gate.release();
  assert.equal((await writing).status, 503);
  assert.equal(app.world.shops.find((s) => s.id === shopId)!.comment, '');
});

test('店主名の即時反映中に鍵の持ち主が変わっていたら、前の店の名前を変えない', async (t) => {
  let moved = false;
  const { base, server, store } = await startServer({ partyVerifier: async (token) =>
    token === 'mct_a' && !moved ? { ownerId: 'o-a', name: '前の店主' } : { ownerId: 'o-b', name: '別の店主' },
  });
  t.after(() => server.close());
  const send = (key: string, path: string, body: unknown) => fetch(base + '/api/v1' + path + '?format=json', {
    method: 'POST', headers: { authorization: 'Bearer ' + key }, body: JSON.stringify(body),
  });
  const first = await send('mct_a', '/register', { shopname: '前の商店' });
  assert.equal(first.status, 201);
  const id = (await first.json() as { shop_id: number }).shop_id;
  assert.equal((await send('mct_b', '/register', { shopname: '別の商店' })).status, 201);
  assert.equal(store.ownerByShop(id)!.display_name, '前の店主');
  moved = true;
  assert.equal((await send('mct_a', '/profile', { sync_name: true })).status, 401);
  assert.equal(store.ownerByShop(id)!.display_name, '前の店主');
});

test('管理者確認の応答が遅れ、鍵が変わった後に届いても管理用ソースを返さない', async (t) => {
  let started!: () => void;
  const checking = new Promise<void>((resolve) => { started = resolve; });
  let release!: () => void;
  const waiting = new Promise<void>((resolve) => { release = resolve; });
  const { base, server } = await startServer({
    tavern: new Tavern({
      partyUrl: 'http://party', publicUrl: 'http://party', internalKey: 'test',
      fetchImpl: (async (url) => {
        if (String(url).endsWith('/api/internal/admin-check')) {
          started();
          await waiting;
          return Response.json({ admin: true, owner_id: 'o-a', key_gen: 0 });
        }
        return Response.json({});
      }) as typeof fetch,
    }),
  });
  t.after(() => server.close());
  const source = fetch(base + '/api/v1/source?format=json', { headers: { authorization: 'Bearer mct_a' } });
  try {
    await checking;
    const changed = await fetch(base + '/api/internal/key-state', {
      method: 'POST', headers: { 'x-internal-key': 'test' }, body: JSON.stringify({ owner_id: 'o-a', gen: 1 }),
    });
    assert.equal(changed.status, 200);
  } finally {
    release();
  }
  assert.equal((await source).status, 401);
});

test('店長室入場券の確認中に鍵が止まったら、古い券の応答でセッションを作らない', async (t) => {
  let started!: () => void;
  const checking = new Promise<void>((resolve) => { started = resolve; });
  let release!: () => void;
  const waiting = new Promise<void>((resolve) => { release = resolve; });
  const { base, server } = await startServer({
    partyVerifier: async () => ({ ownerId: 'o-a', name: '試験店主', gen: 0 }),
    tavern: new Tavern({
      partyUrl: 'http://party', publicUrl: 'http://party', internalKey: 'test',
      fetchImpl: (async (url) => {
        if (String(url).endsWith('/api/internal/dashboard-ticket/consume')) {
          started();
          await waiting;
          return Response.json({ owner_id: 'o-a', key_gen: 0 });
        }
        return Response.json({});
      }) as typeof fetch,
    }),
  });
  t.after(() => server.close());
  assert.equal((await fetch(base + '/api/v1/register', {
    method: 'POST', headers: { authorization: 'Bearer mct_a' }, body: JSON.stringify({ shopname: '店長室商店', tavern: false }),
  })).status, 201);
  const visit = fetch(base + '/view/shop?pt=test-ticket', { redirect: 'manual' });
  try {
    await checking;
    const changed = await fetch(base + '/api/internal/key-state', {
      method: 'POST', headers: { 'x-internal-key': 'test' }, body: JSON.stringify({ owner_id: 'o-a', gen: 1 }),
    });
    assert.equal(changed.status, 200);
  } finally {
    release();
  }
  const res = await visit;
  assert.equal(res.status, 401);
  assert.equal(res.headers.get('set-cookie'), null);
});

test('街を保存した後の噂の通知の故障では、確定済みの行動を巻き戻したり二重実行したりしない', async (t) => {
  const tavern = new Tavern({ partyUrl: 'http://party', publicUrl: 'http://party' });
  const { app, base, server, store } = await startServer({ tavern });
  t.after(() => server.close());
  const { auth, shopId } = await registerShop(base, '噂商店');
  const send = (body: unknown) => fetch(base + '/api/v1/actions?format=json', { method: 'POST', headers: auth, body: JSON.stringify(body) });
  // 更新の案内を先に済ませる。行動を実行した後の onLogs だけを故障させる。
  assert.equal((await fetch(base + '/api/v1/me', { headers: auth })).status, 200);
  tavern.onLogs = () => { throw new Error('test: news enqueue failure'); };
  const body = { request_id: 'once', type: 'comment', text: '確定した操作' };
  const first = await send(body);
  assert.equal(first.status, 200);
  const snapshot = () => store.loadWorld(app.clock()).shops.find((s) => s.id === shopId)!;
  assert.equal(snapshot().comment, '確定した操作');
  assert.equal(app.world.shops.find((s) => s.id === shopId)!.comment, snapshot().comment);
  const again = await send(body);
  assert.equal(again.status, 200);
  assert.equal((await again.json() as { replayed: number }).replayed, 1);
});

test('改名を保存できなかったら店主一覧の差分も進めず、保存できた改名だけを差分に出す', async (t) => {
  const { app, base, server, store } = await startServer();
  t.after(() => server.close());
  const { auth, shopId } = await registerShop(base, '改名前商店');
  assert.equal((await fetch(base + '/api/v1/me', { headers: auth })).status, 200);
  app.world.shops.find((s) => s.id === shopId)!.money = 1_000_000;
  app.persist([], app.clock());
  const original = store.ownerByShop(shopId)!;
  const save = store.saveWorld.bind(store);
  const rename = () => fetch(base + '/api/v1/actions?format=json', {
    method: 'POST', headers: auth, body: JSON.stringify({ type: 'rename', shopname: '改名後商店' }),
  });
  try {
    store.saveWorld = () => { throw new Error('test: write unavailable'); };
    assert.equal((await rename()).status, 500);
  } finally {
    store.saveWorld = save;
  }
  assert.equal(app.world.shops.find((s) => s.id === shopId)!.shopname, '改名前商店');
  assert.equal(store.ownerByShop(shopId)!.rev, original.rev);
  const r = await rename();
  assert.equal(r.status, 200);
  assert.equal((await r.json() as { results: { ok: boolean }[] }).results[0].ok, true);
  assert.ok(store.ownerByShop(shopId)!.rev > original.rev);
  assert.equal(store.loadWorld(app.clock()).shops.find((s) => s.id === shopId)!.shopname, '改名後商店');
});
