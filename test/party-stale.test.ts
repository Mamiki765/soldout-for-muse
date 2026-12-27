// Party に確かめられない間の、前の結果の使い方 (監査 B01)
// This program is free software under the GNU GPL v2 or later. See LICENSE.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PartyAuth, type WhoMode } from '../src/api/party.js';

const MIN = 60_000;

test('最後に Party で確かめてから1時間を超えたら、どんなときも通さない。管理 (strict) とやり直せない操作 (fresh) は前の結果に頼らない', async () => {
  let up = true;
  let now = 1_000_000_000;
  const auth = new PartyAuth(async () => {
    if (!up) throw new Error('down');
    return { ownerId: 'o1', name: 'a' };
  }, undefined, undefined, undefined, 0);
  const who = async (mode: WhoMode = 'usual') => (await auth.who('t', mode, () => now))?.ownerId;
  assert.equal(await who(), 'o1');
  up = false;
  await assert.rejects(who('fresh'), 'やり直せない操作は、確かめたばかりでも聞き直す');
  now += 55 * MIN; // 聞き直す時刻は過ぎたが、1時間はたっていない
  assert.equal(await who(), 'o1', 'ふつうは前の結果');
  await assert.rejects(who('strict'), '管理は通さない');
  now += 6 * MIN; // 最後に確かめてから61分。前の結果で通していても、延びない
  await assert.rejects(who());
  up = true;
  assert.equal(await who('strict'), 'o1');
});

test('覚える時間を長く設定しても、1時間の上限のほうが先に効く', async () => {
  let asked = 0;
  let now = 1_000_000_000;
  const auth = new PartyAuth(async () => (asked++, { ownerId: 'o1', name: 'a' }), 6 * 60 * MIN);
  await auth.who('t', 'usual', () => now);
  now += 61 * MIN;
  await auth.who('t', 'usual', () => now);
  assert.equal(asked, 2);
});

test('同じ鍵の通信が重なっても聞くのは1回。でたらめな鍵で混んでいても、続けている店の聞き直しは別に数える', async () => {
  let now = 1_000_000_000;
  let asked = 0;
  const counted: boolean[] = [];
  const auth = new PartyAuth(async (t) => (asked++, t === 'good' ? { ownerId: 'o1', name: 'a' } : undefined), undefined, undefined, (known) => void counted.push(known));
  await Promise.all([1, 2, 3].map(() => auth.who('good', 'usual', () => now)));
  assert.equal(asked, 1);
  for (let i = 0; i < 6000; i++) await auth.who('bad' + i, 'usual', () => now); // 覚えがあふれるほど
  assert.ok(counted.every((known) => !known));
  now += 61 * MIN;
  await auth.who('good', 'usual', () => now);
  assert.equal(counted.at(-1), true);
});

test('持ち主が付け替えられたトークン: forgetIfOlder は1分より古い覚えだけ捨て、聞き直すと新しい持ち主になる', async () => {
  let owner = 'o-new';
  let now = 1_000_000_000;
  let calls = 0;
  const auth = new PartyAuth(async () => {
    calls++;
    return { ownerId: owner, name: 'a' };
  });
  assert.equal((await auth.who('t', 'usual', () => now))?.ownerId, 'o-new');
  owner = 'o-old'; // Party で chatctl move-token
  assert.equal((await auth.who('t', 'usual', () => now))?.ownerId, 'o-new', 'しばらくは覚えたまま');
  assert.equal(auth.forgetIfOlder('t', 60_000, () => now + 30_000), false, '若い覚えは捨てない');
  assert.equal(auth.forgetIfOlder('t', 60_000, () => now + 61_000), true);
  assert.equal((await auth.who('t', 'usual', () => now + 61_000))?.ownerId, 'o-old');
  assert.equal(calls, 2);
});
