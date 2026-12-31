// 行動の表 (src/api/action-table.ts) の決まり: 名前がぶつからない、案内が無い行動へ誘わない、断るときの一覧に抜けがない。
// This program is free software under the GNU GPL v2 or later. See LICENSE.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { ACTION_ALIASES, ACTION_HINTS, ACTION_NAMES, actionType, isKnownAction } from '../src/api/action-table.js';
import { REST_ALLOWED_ACTIONS } from '../src/engine/rest.js';
import { registerShop, startServer } from './helpers.js';

test('行動の名前・別名・案内だけの名前は、どれもぶつからない', () => {
  const all = [...ACTION_NAMES, ...ACTION_ALIASES, ...ACTION_HINTS.keys()];
  assert.deepEqual(all.filter((x, i) => all.indexOf(x) !== i), []);
});

test('別名は、受け付ける行動を指す', () => {
  for (const x of ACTION_ALIASES) assert.ok(isKnownAction(actionType(x)), x);
});

test('改装中でもできる行動は、どれも受け付ける行動', () => {
  for (const x of REST_ALLOWED_ACTIONS) assert.ok(isKnownAction(x), x);
});

test('案内の例に書いた行動は、受け付ける行動', () => {
  for (const [name, hint] of ACTION_HINTS) {
    for (const [, type] of hint.matchAll(/"type":"(\w+)"/g)) assert.ok(isKnownAction(type), `${name} の案内の ${type}`);
  }
});

test('行動を足したら、見比べる道具 (replay-diff) の見本にも足してある', () => {
  // 道具そのものは npm test では流さないので、見本の書き忘れだけをここで知らせる (足りないと道具が止まる)
  const scenario = readFileSync('tools/replay-diff/scenario.mjs', 'utf8');
  const tried = new Set([...scenario.matchAll(/type: '(\w+)'/g)].map((m) => actionType(m[1])));
  assert.deepEqual(ACTION_NAMES.filter((x) => !tried.has(x)), []);
});

test('知らない行動を送ると、使える type に全部の行動が出る。オブジェクトがもともと持つ名前 (constructor など) も知らない行動', async () => {
  const s = await startServer();
  try {
    const { token } = await registerShop(s.base, '試しの店');
    const send = async (type: string) => {
      const r = await fetch(`${s.base}/api/v1/actions?format=json`, { method: 'POST', headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' }, body: JSON.stringify({ type }) });
      return ((await r.json()) as { results: { ok: boolean; msg: string[] }[] }).results[0];
    };
    for (const type of ['zzz', 'constructor', 'toString', '__proto__']) {
      const r = await send(type);
      assert.equal(r.ok, false);
      assert.ok(r.msg[0].startsWith(`知らない行動です: ${type} 使える type: `), r.msg[0]);
      const listed: string[] = r.msg[0].split('使える type: ')[1].split('。')[0].match(/[a-z_]+/g) ?? [];
      // showcase は shelf の昔の名前なので、一覧には出さない
      for (const x of ACTION_NAMES) if (x !== 'showcase') assert.ok(listed.includes(x), x);
    }
  } finally {
    s.server.close();
  }
});
