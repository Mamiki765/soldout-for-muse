// Muse Party の鍵が変わったとき、前の鍵でお店に入れなくなること (2.23.1)
// This program is free software under the GNU GPL v2 or later. See LICENSE.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, request } from 'node:http';
import type { AddressInfo } from 'node:net';
import { httpPartyVerifier, PartyAuth } from '../src/api/party.js';
import { Tavern } from '../src/api/tavern.js';
import { startServer } from './helpers.js';

/** 鍵を1つだけ通す偽の Party。slow は、答えを決めてから届くまでのあいだに起きること (1回だけ) */
async function fakeParty() {
  const p = { key: '', gen: 0, up: true, disputed: false, slow: undefined as (() => Promise<void>) | undefined };
  const server = createServer((req, res) => {
    void (async () => {
      if (!p.up) return void res.writeHead(502).end();
      const ok = req.headers.authorization === 'Bearer ' + p.key && !p.disputed;
      const [status, body] = ok ? [200, { owner_id: 'o-1', name: 'かぎ子', key_gen: p.gen }]
        : p.disputed ? [403, { error: 'key_disputed', message: 'これはマスターへの伝言です。止めてあります' }]
          : [401, { error: 'token_reissued', message: 'これはマスターへの伝言です。作り直されました', cancel_until: '2026-12-30T10:00:00+09:00' }];
      const slow = p.slow;
      p.slow = undefined;
      await slow?.();
      res.writeHead(status as number, { 'content-type': 'application/json' }).end(JSON.stringify(body));
    })();
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  return { p, server, url: `http://127.0.0.1:${(server.address() as AddressInfo).port}` };
}

test('前の鍵は、覚えていても・遅れた返事でも・知らせの逆順や再起動のあとでも通らない', async (t) => {
  const { p, server: party, url } = await fakeParty();
  t.after(() => party.close());
  const start = (store?: Awaited<ReturnType<typeof startServer>>['store']) =>
    startServer({ store, partyVerifier: httpPartyVerifier(url), tavern: new Tavern({ partyUrl: url, publicUrl: url, internalKey: 'k', fetchImpl: (async () => new Response('{}')) as typeof fetch }) });
  let so = await start();
  t.after(() => so.server.close());
  const notice = async (gen: number, headers: Record<string, string> = {}) =>
    (await fetch(so.base + '/api/internal/key-state', { method: 'POST', headers: { 'x-internal-key': 'k', ...headers }, body: JSON.stringify({ owner_id: 'o-1', gen }) })).status;
  const me = async (key: string) => {
    const r = await fetch(so.base + '/api/v1/me?format=json', { headers: { authorization: 'Bearer ' + key } });
    return { status: r.status, body: (await r.json()) as Record<string, unknown> };
  };
  const refused = async (key: string, status = 401, error = 'token_reissued') => {
    const r = await me(key);
    assert.equal(r.status, status);
    assert.equal(r.body.error, error);
    assert.equal(r.body.ok, false);
    assert.match(String(r.body.message), /マスターへの伝言/);
  };
  const a = 'mct_a';
  p.key = a;
  const opened = await fetch(so.base + '/api/v1/register', { method: 'POST', headers: { authorization: 'Bearer ' + a }, body: JSON.stringify({ shopname: '鍵のお店', tavern: false }) });
  assert.equal(opened.status, 201);
  assert.equal((await me(a)).status, 200);

  // 外から来た知らせは受けない
  assert.equal(await notice(99, { 'x-internal-key': 'x' }), 404);
  assert.equal(await notice(99, { 'cf-ray': '1' }), 404);
  assert.equal((await me(a)).status, 200);

  // A→B: 覚えていた A は、知らせが来たらすぐ通らない。Party が落ちていても、前の覚えでは通さない
  p.key = 'mct_b';
  p.gen = 1;
  assert.equal(await notice(1), 200);
  p.up = false;
  assert.equal((await me(a)).status, 503);
  p.up = true;
  so.server.close();
  so = await start(so.store); // 再起動 (しばらく控える状態も解ける)
  await refused(a);
  const r = await fetch(so.base + '/api/v1/me', { headers: { authorization: 'Bearer ' + a } });
  assert.match(await r.text(), /^NG これはマスターへの伝言です/);

  // B→C: B の確認中に鍵が変わった。遅れて届いた「正しい」は使わないし、覚えない
  p.slow = async () => {
    p.key = 'mct_c';
    p.gen = 2;
    await notice(2);
  };
  await refused('mct_b');
  await refused('mct_b');
  assert.equal((await me('mct_c')).status, 200);

  // 取り消しで全部止まる。前の知らせがあとから届いても、送り直しでも、再起動しても戻らない
  p.disputed = true;
  p.gen = 3;
  for (const g of [3, 1, 3]) assert.equal(await notice(g), 200);
  await refused('mct_c', 403, 'key_disputed');
  so.server.close();
  so = await start(so.store);
  for (const k of [a, 'mct_b', 'mct_c']) await refused(k, 403, 'key_disputed');

  // Party の DB が前の控えに戻って、止めた鍵がまた「正しい」になっても、通さない
  Object.assign(p, { disputed: false, key: 'mct_c', gen: 2 });
  for (let i = 0; i < 2; i++) assert.equal((await me('mct_c')).status, 503);

  // 決着のあとは第三の鍵だけ。店はそのまま
  p.disputed = false;
  p.key = 'mct_third';
  p.gen = 4;
  await notice(4);
  for (const k of [a, 'mct_b', 'mct_c']) await refused(k);
  const last = await me('mct_third');
  assert.equal(last.status, 200);
  assert.match(JSON.stringify(last.body), /鍵のお店/);
});

/** 本文を途中まで送って止め、between を済ませてから残りを送る */
async function slowPost(url: string, key: string, body: string, between: () => Promise<void>) {
  return new Promise<{ status: number; body: Record<string, unknown> }>((resolve, reject) => {
    const r = request(url, { method: 'POST', headers: { authorization: 'Bearer ' + key, 'content-length': Buffer.byteLength(body) } }, (res) => {
      let s = '';
      res.on('data', (c) => (s += c)).on('end', () => resolve({ status: res.statusCode!, body: JSON.parse(s) as Record<string, unknown> }));
    });
    r.on('error', reject);
    r.write(body.slice(0, 1));
    setTimeout(() => void between().then(() => r.end(body.slice(1)), reject), 100); // 鍵の確認が済むのを待つ
  });
}

test('鍵を確かめたあと本文を送っているあいだに鍵が変わったら、店の操作も開店も確定しない', async (t) => {
  const { p, server: party, url } = await fakeParty();
  t.after(() => party.close());
  const so = await startServer({ partyVerifier: httpPartyVerifier(url), tavern: new Tavern({ partyUrl: url, publicUrl: url, internalKey: 'k', fetchImpl: (async () => new Response('{}')) as typeof fetch }) });
  t.after(() => so.server.close());
  const change = async () => {
    p.gen += 1;
    p.key = 'mct_' + p.gen;
    const r = await fetch(so.base + '/api/internal/key-state', { method: 'POST', headers: { 'x-internal-key': 'k' }, body: JSON.stringify({ owner_id: 'o-1', gen: p.gen }) });
    assert.equal(r.status, 200);
  };
  const shops = () => so.app.world.shops.length;
  p.key = 'mct_0';
  // 開店: 本文のあとで鍵を確かめるので、前の鍵では開けない
  const open = JSON.stringify({ shopname: '鍵のお店', tavern: false });
  assert.equal((await slowPost(so.base + '/api/v1/register?format=json', p.key, open, change)).status, 401);
  assert.equal(shops(), 0);
  assert.equal((await slowPost(so.base + '/api/v1/register?format=json', p.key, open, async () => {})).status, 201);
  // 店の操作
  const act = JSON.stringify({ actions: [{ type: 'comment', text: '前の鍵のコメント' }] });
  const r = await slowPost(so.base + '/api/v1/actions?format=json', p.key, act, change);
  assert.equal(r.status, 401);
  assert.equal(r.body.error, 'key_changed');
  const comment = () => so.app.world.shops[0].comment;
  assert.equal(comment(), '');
  // 鍵が変わらなければ、ゆっくり送っても断らない
  assert.equal((await slowPost(so.base + '/api/v1/actions?format=json', p.key, act, async () => {})).status, 200);
  assert.equal(comment(), '前の鍵のコメント');
});

test('鍵の知らせが届かなくても、数分ごとの読み直しで前の鍵は止まる', async (t) => {
  const { p, server: party, url } = await fakeParty();
  t.after(() => party.close());
  const owners = async () => Response.json({ owners: { 'o-1': { name: 'かぎ子', suggestion_replies: 0, key_gen: p.gen } } });
  const so = await startServer({ partyVerifier: httpPartyVerifier(url), tavern: new Tavern({ partyUrl: url, publicUrl: url, internalKey: 'k', fetchImpl: owners as typeof fetch }) });
  t.after(() => so.server.close());
  p.key = 'mct_0';
  const call = async (path: string, init: RequestInit = {}) => (await fetch(so.base + path, { ...init, headers: { authorization: 'Bearer mct_0' } })).status;
  assert.equal(await call('/api/v1/register', { method: 'POST', body: JSON.stringify({ shopname: '鍵のお店', tavern: false }) }), 201);
  await so.app.syncOwnerNames();
  p.disputed = true;
  p.gen = 1;
  assert.equal(await call('/api/v1/me'), 200); // まだ知らない
  await so.app.syncOwnerNames();
  assert.equal(await call('/api/v1/me'), 403);
});

test('Party と世代を揃えられていないあいだは、覚えている確認結果を長く使わず聞き直す', async () => {
  let asked = 0;
  let synced = true;
  let now = 1_000_000;
  const auth = new PartyAuth(async () => (asked++, { ownerId: 'o-1', name: '', gen: 0 }), 1000, undefined, undefined, undefined, undefined, undefined, () => synced, 100);
  const who = () => auth.who('mct_a', 'usual', () => now);
  await who();
  now += 500;
  await who();
  assert.equal(asked, 1);
  synced = false;
  await who();
  assert.equal(asked, 2);
  now += 50;
  await who();
  assert.equal(asked, 2);
});
