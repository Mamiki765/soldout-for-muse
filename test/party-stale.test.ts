// Party に確かめられない間の、前の結果の使い方 (監査 B01)
// This program is free software under the GNU GPL v2 or later. See LICENSE.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PartyAuth } from '../src/api/party.js';

test('B01: 確かめられない間は24時間まで前の結果で通し、管理 (strict) は期限切れで通さない', async () => {
  let up = true;
  let now = 1_000_000_000;
  const auth = new PartyAuth(async () => {
    if (!up) throw new Error('down');
    return { ownerId: 'o1', name: 'a' };
  }, 6 * 3600_000, 60_000, undefined, 0);
  assert.equal((await auth.who('t', false, () => now))?.ownerId, 'o1');
  up = false;
  now += 7 * 3600_000; // 6時間の覚えが切れた
  assert.equal((await auth.who('t', false, () => now))?.ownerId, 'o1', 'ふつうは前の結果');
  await assert.rejects(auth.who('t', true, () => now), '管理は通さない');
  now += 18 * 3600_000; // 最後に確かめてから25時間
  await assert.rejects(auth.who('t', false, () => now), '24時間を過ぎたら通さない');
  up = true;
  assert.equal((await auth.who('t', true, () => now))?.ownerId, 'o1');
});

test('持ち主が付け替えられたトークン: forgetIfOlder は1分より古い覚えだけ捨て、聞き直すと新しい持ち主になる', async () => {
  let owner = 'o-new';
  let now = 1_000_000_000;
  let calls = 0;
  const auth = new PartyAuth(async () => {
    calls++;
    return { ownerId: owner, name: 'a' };
  });
  assert.equal((await auth.who('t', false, () => now))?.ownerId, 'o-new');
  owner = 'o-old'; // Party で chatctl move-token
  assert.equal((await auth.who('t', false, () => now))?.ownerId, 'o-new', '6時間は覚えたまま');
  assert.equal(auth.forgetIfOlder('t', 60_000, () => now + 30_000), false, '若い覚えは捨てない');
  assert.equal(auth.forgetIfOlder('t', 60_000, () => now + 61_000), true);
  assert.equal((await auth.who('t', false, () => now + 61_000))?.ownerId, 'o-old');
  assert.equal(calls, 2);
});
