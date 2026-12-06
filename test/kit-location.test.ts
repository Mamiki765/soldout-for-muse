// SOLD OUT for Muse — スペース用キットの置き場所の決まり (2.2.4)。
// キットの zip の場所は start (入門の案内) が正: 「GET /api/v1/card/frames の kit」。
// 作り先 (build-kit.sh / sodeploy --kit)・サーバーの読み場所・card/frames の URL・説明書が、作業のたびに
// ばらばらに動いて 404 やミュートの迷子を生んだので、全部が1本につながっていることをここで確かめる。
// This program is free software under the GNU GPL v2 or later. See LICENSE.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { KIT_ZIP } from '../src/api/owners.js';
import { startServer } from './helpers.js';

const read = (f: string) => readFileSync(resolve(f), 'utf8');

test('キットの zip の名前: build-kit.sh の版とサーバーが案内する名前 (KIT_ZIP) が同じ', () => {
  const v = /^VERSION=(\S+)$/m.exec(read('tools/build-kit.sh'))?.[1];
  assert.ok(v, 'build-kit.sh に VERSION がある');
  assert.equal(KIT_ZIP, `soldout-kit-${v}.zip`, 'build-kit.sh の VERSION を上げたら owners.ts の KIT_ZIP も同時に上げる');
  assert.match(read('kit/README.md'), new RegExp(`^# .*キット ${v!.replace(/\./g, '\\.')}$`, 'm'), 'キットの README の版も同じ');
});

test('キットの作り先は data/assets/kit の1か所 (サーバーが /data/assets として読む場所)', () => {
  const kit = read('tools/build-kit.sh');
  assert.match(kit, /^ASSETS_ROOT="\$\{ASSETS_ROOT:-\$\(pwd\)\/data\/assets\}"$/m, 'build-kit.sh の既定は data/assets');
  assert.match(kit, /^OUT="\$ASSETS_ROOT\/kit"$/m);
  assert.match(read('tools/deploy.sh'), /^ASSETS_ROOT="\$APP_DIR\/data\/assets"/m, 'sodeploy --kit も data/assets に作る');
  const compose = read('compose.yml');
  assert.match(compose, /^\s*- \.\/data:\/data\s*$/m, 'data/ を /data につなぐ');
  assert.doesNotMatch(compose.replace(/#.*$/gm, ''), /:\/data\/assets|ASSETS_ROOT/, '/data/assets を別の場所につながない・ASSETS_ROOT で動かさない');
  for (const f of ['README.md', 'compose.yml', 'tools/build-kit.sh', 'tools/deploy.sh', 'Dockerfile', 'kit/README.md', 'docs/API.md']) {
    assert.doesNotMatch(read(f).replace(/^.*前は.*$/gm, ''), /\/srv\/bot-assets/, `${f} に古い置き場所 (/srv/bot-assets) の案内が残っていない`);
  }
});

test('案内はどれも「GET /api/v1/card/frames の kit」を指す (start が正)', () => {
  // start (入門の案内) は合言葉の奥にあるので、ページの元 (onboarding.ts) で確かめる
  const start = read('src/api/onboarding.ts');
  assert.match(start, /\/api\/v1\/card\/frames[^"]*">スペース用キットの配布先<\/a>にある <code>kit<\/code> がZIP/, 'start はキットの場所として card/frames の kit を案内する');
  assert.match(read('docs/API.md'), /GET\s+\/api\/v1\/card\/frames\s+.*キットの zip/);
  assert.match(read('kit/README.md'), /GET \/api\/v1\/card\/frames/);
});

test('card/frames の kit の URL で、data/assets/kit に置いた zip がそのまま取れる', async () => {
  const assetsDir = mkdtempSync(join(tmpdir(), 'soldout-kitloc-'));
  try {
    mkdirSync(join(assetsDir, 'kit'));
    writeFileSync(join(assetsDir, 'kit', KIT_ZIP), 'PK-test');
    const t = await startServer({ assetsDir, kitDir: resolve('kit') });
    try {
      const fr = (await (await fetch(t.base + '/api/v1/card/frames', { headers: { accept: 'application/json' } })).json()) as { kit: string };
      const path = new URL(fr.kit).pathname;
      assert.equal(path, `/assets/kit/${KIT_ZIP}`);
      const r = await fetch(t.base + path);
      assert.equal(r.status, 200, 'build-kit.sh の作り先 (assetsDir/kit) をサーバーが配る');
      assert.equal(await r.text(), 'PK-test');
    } finally {
      t.server.close();
    }
  } finally {
    rmSync(assetsDir, { recursive: true, force: true });
  }
});
