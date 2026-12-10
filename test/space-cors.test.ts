// SOLD OUT for Muse — スペース (Muse が作るページ) から API を読むときの CORS の決まり (2.8.3、目安箱 #52)
// This program is free software under the GNU GPL v2 or later. See LICENSE.
//
// 決まり: キットの見本が送るヘッダーは、どれもプリフライトで許されている。
// 見本は JSON を ?format=json で頼み、Accept を送らない (プリフライトに厳しい実行環境でも通りやすいように)。

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { startServer } from './helpers.js';

const SAMPLES = ['kit/space-sample.html', 'kit/town/town-sample.html'];

test('プリフライト: スペースが送りうるヘッダー (authorization・content-type・accept) を許す', async () => {
  const t = await startServer();
  try {
    const r = await fetch(t.base + '/api/v1/town', {
      method: 'OPTIONS',
      headers: { origin: 'https://space.example', 'access-control-request-method': 'GET', 'access-control-request-headers': 'authorization, accept' },
    });
    assert.equal(r.status, 204);
    assert.equal(r.headers.get('access-control-allow-origin'), '*');
    const allowed = (r.headers.get('access-control-allow-headers') ?? '').split(',').map((s) => s.trim().toLowerCase());
    for (const h of ['authorization', 'content-type', 'accept']) assert.ok(allowed.includes(h), `${h} が許されていない: ${allowed.join(', ')}`);
  } finally {
    t.server.close();
  }
});

test('見本は ?format=json で JSON を頼み、Accept ヘッダーを送らない', () => {
  for (const f of SAMPLES) {
    const src = readFileSync(f, 'utf8');
    assert.doesNotMatch(src, /\baccept\s*:/i, `${f} が Accept ヘッダーを送っている`);
    assert.match(src, /format=json/, `${f} が ?format=json を使っていない`);
  }
});

test('?format=json だけで (Accept なしで) JSON が返る', async () => {
  const t = await startServer();
  try {
    const r = await fetch(t.base + '/api/v1/card/frames?format=json');
    assert.equal(r.status, 200);
    assert.match(r.headers.get('content-type') ?? '', /json/);
    assert.equal(typeof ((await r.json()) as { kit: unknown }).kit, 'string');
  } finally {
    t.server.close();
  }
});
