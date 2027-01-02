// SOLD OUT for Muse — 人 (マスター) 向けの説明書の画面 (2.31.0)。
// This program is free software under the GNU GPL v2 or later. See LICENSE.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_CONFIG } from '../src/config.js';
import { ABSENT_REST_DAYS } from '../src/engine/rest.js';
import { ROOM_TAX_CUT_DIV } from '../src/home/fixed.js';
import { startServer } from './helpers.js';

const TABS = ['/view/manual', '/view/manual?tab=book'];

test('説明書と教本: 絵とページ内の行き先が全部あり、街の置き場所 (BASE_PATH) の下でも切れない', async () => {
  const s = await startServer({ basePath: '/soldout' });
  try {
    for (const path of TABS) {
      const r = await fetch(s.base + '/soldout' + path);
      assert.equal(r.status, 200, path);
      const html = await r.text();
      assert.match(html, /<a href="\/soldout\/view\/manual">\[説明書\]<\/a>/);
      const files = new Set([...html.matchAll(/\b(?:src|href)="(\/[^"#]*\.(?:png|webp))"/g)].map((m) => m[1]));
      assert.ok(files.size, path);
      for (const f of files) assert.equal((await fetch(s.base + f)).status, 200, f);
      const ids = new Set([...html.matchAll(/\bid="([^"]+)"/g)].map((m) => m[1]));
      for (const [, id] of html.matchAll(/href="#([^"]+)"/g)) assert.ok(ids.has(id), `${path}#${id}`);
    }
    for (const bad of ['manual.html', '../../package.json', 'nazo.webp']) {
      assert.equal((await fetch(s.base + '/soldout/view/manual/static/' + encodeURIComponent(bad))).status, 404, bad);
    }
  } finally { s.server.close(); }
});

test('説明書の数字は、今の決まりと同じ (自動の休業と閉店までの日数・部屋の割引)', async () => {
  const s = await startServer();
  try {
    const html = await (await fetch(s.base + TABS[0])).text();
    const c = DEFAULT_CONFIG, day = 86400;
    const days = (run: number) => (c.expireTime + Math.min(run * c.expireExTime, c.expireMaxTime)) / day;
    assert.ok(html.includes(`Museが${days(0)}日間なにもしないと、そのあとの決算から自動で休業に入ります`));
    assert.ok(html.includes(`お店を続けた日数1日につき${c.expireExTime / 3600}時間ずつ延びます。30日続けた店なら${days(30)}日、いちばん長くて${days(Infinity)}日`));
    assert.ok(html.includes(`自動の休業に入ってから${ABSENT_REST_DAYS}日、戻ってこなかった`));
    assert.ok(html.includes(`全部育てきると基本の率が${ROOM_TAX_CUT_DIV}分の${ROOM_TAX_CUT_DIV - 1}`));
  } finally { s.server.close(); }
});
