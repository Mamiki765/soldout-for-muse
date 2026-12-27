// Muse Party の鍵が変わったとき、前の鍵でお店に入れなくなること (2.23.1)
// This program is free software under the GNU GPL v2 or later. See LICENSE.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { httpPartyVerifier } from '../src/api/party.js';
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
