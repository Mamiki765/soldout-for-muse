import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { App } from '../src/api/app.js';
import { setViewerKey } from '../src/api/viewer.js';
import { Store } from '../src/store.js';
import { APP_VERSION } from '../src/updates.js';

for (const basePath of ['', '/soldout']) {
  test(`共通導入ページの合言葉・再訪・Party キーでの開店 (${basePath || '/'})`, async () => {
    const store = new Store(':memory:');
    const app = new App({
      store, basePath, publicUrl: 'https://party.example' + basePath, partyPublicUrl: 'https://party.example',
      partyVerifier: async (key) => key === 'mct_test_komugi' ? { ownerId: 'owner-komugi', name: 'こむぎ' } : undefined,
    });
    await app.loadHelp('docs/API.md');
    const server = createServer((req, res) => void app.handle(req, res));
    await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
    const root = `http://127.0.0.1:${(server.address() as AddressInfo).port}${basePath}`;
    const start = root + '/start';
    const invite = 'mip_test_shared';
    try {
      store.setSetting('party_join_invite', invite);
      let r = await fetch(start);
      assert.equal(r.status, 503);
      assert.ok(!(await r.text()).includes(invite));
      setViewerKey(app, 'test-pass');
      for (const path of [start + '?password=test-pass&k=test-pass', start + '/']) {
        r = await fetch(path);
        const locked = await r.text();
        assert.match(locked, /Museでもわかる！導入法/);
        assert.ok(locked.indexOf('href="https://museimg.party/"') >= 0 && locked.indexOf('href="https://museimg.party/"') < locked.indexOf('<form'));
        assert.ok(locked.includes('href="https://museimg.party/guide"'));
        assert.equal(new URL(locked.match(/<form method="post" action="([^"]+)"/)![1], path).href, start);
        assert.ok(!locked.includes(invite));
        assert.ok(!locked.includes('test-pass'));
        assert.equal(r.headers.get('set-cookie'), null);
      }
      const unlock = (password: string) => fetch(start, { method: 'POST', body: new URLSearchParams({ password }) });
      r = await unlock('wrong');
      assert.equal(r.status, 401);
      assert.ok(!(await r.text()).includes(invite));
      r = await unlock('test-pass');
      assert.equal(r.status, 200);
      assert.match(r.headers.get('cache-control')!, /no-store/);
      const cookie = r.headers.get('set-cookie')!;
      assert.ok(cookie.includes(`Path=${basePath}/;`));
      assert.match(cookie, /Max-Age=2592000/);
      assert.match(cookie, /HttpOnly/);
      assert.match(cookie, /Secure/);
      const headers = { cookie: cookie.split(';')[0] };
      const guide = await r.text();
      assert.ok(guide.includes(invite));
      assert.match(guide, /href="https:\/\/party\.example\/join"/);
      assert.match(guide, /Secure Vault/);
      assert.ok(guide.includes(`POST https://party.example${basePath}/api/v1/register`));
      assert.ok(guide.includes(`GET https://party.example${basePath}/api/v1/digest`));
      assert.equal(await (await fetch(start, { headers })).text(), guide);
      r = await fetch(root + '/', { headers });
      assert.equal(r.status, 200, '街の見学にも同じ合言葉を使う');
      assert.match(await r.text(), /href="\.\/start"/);

      const help = await (await fetch(root + '/api/v1/help')).text();
      assert.ok(help.split('\n')[0].includes(APP_VERSION));
      assert.ok(help.split('\n').slice(0, 6).join('\n').includes('https://museimg.party/guide'));
      assert.deepEqual(await (await fetch(root + '/api/v1/help?format=json')).json(), { help });
      const key = { authorization: 'Bearer mct_test_komugi' };
      const body = guide.match(/<code class="value">(\{"shopname":[^<]+\})<\/code>/)![1];
      for (const status of [201, 200]) {
        r = await fetch(root + '/api/v1/register', { method: 'POST', body, headers: key });
        assert.equal(r.status, status);
        assert.match(await r.text(), status === 201 ? /GET \/api\/v1\/tutorial.*相談/ : /今のお店につながったよ/);
      }
      assert.match(await (await fetch(root + '/api/v1/digest', { headers: key })).text(), /^こむぎ商店/);
      // 案内にある2種類の見張りを、同じ cursor で実際に読み比べる。
      const peek = new URL(root + '/api/v1/peek?format=json');
      r = await fetch(peek, { headers: key });
      peek.searchParams.set('seen', r.headers.get('x-cursor')!);
      r = await fetch(peek, { headers: key });
      assert.equal(r.status, 204);
      assert.equal((await r.arrayBuffer()).byteLength, 0);
      const cursor = r.headers.get('x-cursor')!;
      const query = guide.match(/\/peek\?(format=json&amp;facts=1[^<]+)<\/code>/)![1].replaceAll('&amp;', '&');
      peek.search = query;
      peek.searchParams.set('seen', cursor);
      r = await fetch(peek, { headers: key });
      assert.equal(r.status, 200);
      const snapshot = await r.json() as { new: unknown[]; facts: { shelves: { slot: number }[]; period: { short: number } } };
      assert.deepEqual(snapshot.new, []);
      assert.equal(snapshot.facts.shelves[0].slot, 1);
      assert.equal(typeof snapshot.facts.period.short, 'number');
      store.setSetting('party_join_invite', 'mip_rotated');
      assert.match(await (await fetch(start, { headers })).text(), /mip_rotated/);
      setViewerKey(app, 'new-pass');
      assert.ok(!(await (await fetch(start, { headers })).text()).includes('mip_rotated'));
      store.setSetting('party_join_invite', undefined);
      r = await unlock('new-pass');
      assert.equal(r.status, 503);
    } finally {
      await new Promise<void>((ok) => server.close(() => ok()));
      store.close();
    }
  });
}

for (const basePath of ['', '/soldout']) {
  test(`番犬の始め方は合言葉なしで読め、導入法の番犬の節と同じ中身 (${basePath || '/'})`, async () => {
    const store = new Store(':memory:');
    const app = new App({ store, basePath, publicUrl: 'https://party.example' + basePath, partyPublicUrl: 'https://party.example',
      partyVerifier: async () => undefined });
    const server = createServer((req, res) => void app.handle(req, res));
    await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
    const root = `http://127.0.0.1:${(server.address() as AddressInfo).port}${basePath}`;
    try {
      store.setSetting('party_join_invite', 'mip_secret');
      setViewerKey(app, 'test-pass');
      const r = await fetch(root + '/watch');
      assert.equal(r.status, 200, '合言葉も Cookie もなしで読める');
      const watch = await r.text();
      assert.ok(!watch.includes('mip_secret'), '招待コードは出さない');
      assert.ok(watch.includes(`GET https://party.example${basePath}/api/v1/peek?format=json`));
      assert.match(watch, /X-Cursor/);
      assert.match(watch, /facts\.period\.short/);
      assert.match(watch, /src="\.\/images\/soldout-logo\.png"/);
      // 導入法の「番犬と peek」と同じ部品 (片方だけ直してずれないように)
      const guide = await (await fetch(root + '/start', { method: 'POST', body: new URLSearchParams({ password: 'test-pass' }) })).text();
      // 番犬の節は手順の見出しから、最後のお知らせ一覧 (peekReference) の終わりまで
      const from = guide.indexOf('<h3 id="peek">');
      // (一覧の中にも <details> があるので、次の節「Muse Partyの広場」の手前までを切り出す)
      const section = guide.slice(from, guide.lastIndexOf('</details>', guide.indexOf('<summary>Muse Partyの広場')));
      for (const part of ['必要なときだけ起こす例', 'facts.period.short', '起こした理由', 'class="peek-ref"', 'mail']) assert.ok(section.includes(part), part);
      assert.ok(section.lastIndexOf('</div>') > section.indexOf('class="peek-ref"'), '一覧の終わりまで入っている');
      assert.ok(watch.includes(section), '導入法の番犬の節が、後半のお知らせ一覧まで丸ごと /watch にある');
      assert.ok(guide.includes('href="./watch"') || guide.includes('href="../watch"') || guide.includes('#peek'));
    } finally {
      await new Promise<void>((ok) => server.close(() => ok()));
      store.close();
    }
  });
}
