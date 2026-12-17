// SOLD OUT for Muse — スペース用キットが店長室でいいねを読む決まり。
// This program is free software under the GNU GPL v2 or later. See LICENSE.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';

const html = readFileSync('kit/space-sample.html', 'utf8');
const script = html.match(/<script type="module">([\s\S]*?)<\/script>/)?.[1];
assert.ok(script, 'スペース見本のスクリプトがある');

async function openRoom(likes: unknown, key: string | null = 'vk_test') {
  const requests: string[] = [];
  const el = () => ({
    innerHTML: '',
    classList: { add() {}, remove() {} },
    addEventListener() {},
  });
  const nodes = new Map<string, ReturnType<typeof el>>();
  const querySelector = (selector: string) => {
    if (!nodes.has(selector)) nodes.set(selector, el());
    return nodes.get(selector)!;
  };
  const me = { shop: '試験商店', shelves: [], stock: [], sale: {}, likes };
  const responses: Record<string, unknown> = {
    '/api/v1/me': me,
    '/api/v1/digest': { warnings: [] },
    '/api/v1/items': [],
    '/api/v1/orders': {},
  };
  // 本物の見本の最初の show('room') を実行。通信と DOM だけ置き換える。
  await runInNewContext(script!, {
    document: { querySelector, querySelectorAll: () => [], addEventListener() {} },
    localStorage: { getItem: (k: string) => k === 'soldout.key' ? key : k === 'soldout.server' ? 'https://mock.invalid' : null },
    fetch: (uri: string, options: { method: string; headers: Record<string, string> }) => {
      assert.equal(options.method, 'GET');
      assert.equal(options.headers.authorization, 'Bearer ' + key);
      const u = new URL(uri);
      assert.equal(u.origin, 'https://mock.invalid');
      assert.equal(u.searchParams.get('format'), 'json');
      assert.ok(Object.hasOwn(responses, u.pathname), '店長室の既存API以外は読まない');
      u.searchParams.delete('format');
      requests.push(u.pathname + u.search);
      return { ok: true, json: () => Promise.resolve(responses[u.pathname]) };
    },
  });
  return { requests, markup: querySelector('[data-view="room"]').innerHTML };
}

test('キットの店長室は既存の店情報と一緒に所持・累計いいねを桁落ちせずに表示する', async () => {
  const { requests, markup } = await openRoom({ balance: '0', total: '9223372036854775807' });
  assert.deepEqual(requests, ['/api/v1/me?include=likes', '/api/v1/digest', '/api/v1/items', '/api/v1/orders?mine=1']);
  assert.match(markup, /所持いいね<\/span><b>0<\/b>/);
  assert.match(markup, /累計いいね<\/span><b>9,223,372,036,854,775,807<\/b>/);
});

test('キットの店長室は古いサーバーや値が壊れた応答でいいねの欄を出さない', async () => {
  for (const likes of [undefined, { balance: '<b>偽の数字</b>', total: '7' }]) {
    const { markup } = await openRoom(likes);
    assert.match(markup, /<h2>お店<\/h2>/);
    assert.doesNotMatch(markup, /所持いいね|累計いいね|偽の数字/);
  }
});

test('キットは合鍵の未設定時に店情報を読まない', async () => {
  const { requests, markup } = await openRoom({ balance: '2', total: '3' }, null);
  assert.deepEqual(requests, []);
  assert.equal(markup, '');
});
