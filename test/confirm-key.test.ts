// やり直せない操作の前だけ、鍵がいまも正しいかを Party に確かめること (2.24.0)
// This program is free software under the GNU GPL v2 or later. See LICENSE.

import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { TRASH_CONFIRM_PRICE, TRASH_CONFIRM_TOTAL } from '../src/api/confirm-key.js';
import { PartyKeyNotice } from '../src/api/party.js';
import { BASE_ITEMS, itemNoByName } from '../src/data/catalog.js';
import { likeFurniture } from '../src/home/furniture.js';
import { changeLikes, earnLikes } from '../src/engine/likes.js';
import { fakePartyVerifier, registerShop, startServer } from './helpers.js';

const CHEAP = itemNoByName('干し草');
const DEAR = BASE_ITEMS.find((it) => it && it.no && it.price >= TRASH_CONFIRM_PRICE)!.no;
const FREE_JOB = itemNoByName('転職のススメ');

async function shop(t: TestContext) {
  const party = { asked: 0, up: true, revoked: false };
  const so = await startServer({
    partyVerifier: async (token) => {
      party.asked++;
      if (!party.up) throw new Error('down');
      if (party.revoked) throw new PartyKeyNotice(401, { error: 'token_reissued', message: '作り直されました' });
      return fakePartyVerifier(token);
    },
  });
  t.after(() => so.server.close());
  const { auth } = await registerShop(so.base, '守る店');
  const dt = () => so.app.world.shops[0];
  const call = async (path: string, body?: unknown, method = 'POST') => {
    const before = party.asked;
    const r = await fetch(so.base + '/api/v1' + path + '?format=json', { method, headers: auth, body: body === undefined ? undefined : JSON.stringify(body) });
    const json = (await r.json()) as { error?: string; results?: { ok: boolean; msg: string[] }[] };
    return { status: r.status, json, asked: party.asked - before, oks: json.results?.map((x) => x.ok) };
  };
  return { so, party, dt, call, act: (...actions: unknown[]) => call('/actions', { actions }) };
}

test('ふだんの操作と、いらない素材の処分・見込みを見るだけの送り方では、鍵を確かめに行かない', async (t) => {
  const { dt, act, call } = await shop(t);
  dt().item[CHEAP - 1] = 10;
  dt().item[FREE_JOB - 1] = 1;
  for (const a of [
    { type: 'trash', item: CHEAP, count: 5 }, { type: 'discard', item: '干し草', count: 'max' }, { type: 'comment', text: 'やあ' },
    { type: 'keep', item: CHEAP }, { type: 'unkeep' }, { type: 'close' }, { type: 'use', item: FREE_JOB, use: 0 },
  ]) assert.equal((await act(a)).asked, 0, JSON.stringify(a));
  assert.equal(dt().item[CHEAP - 1], 0);
  assert.equal((await call('/view-link', {})).asked, 0);
  assert.equal((await call('/view-link', { revoke: true })).asked, 0);
  assert.equal((await call('/profile/icon', undefined, 'DELETE')).asked, 0, '外す画像が無い');
});

test('やり直せない操作は、覚えている確認に頼らず聞く。まとめて送れば1回', async (t) => {
  const { dt, act, call, so } = await shop(t);
  dt().item[DEAR - 1] = 3;
  const many = Math.ceil(TRASH_CONFIRM_TOTAL / BASE_ITEMS[CHEAP].price);
  dt().item[CHEAP - 1] = many;
  dt().keep = [CHEAP];
  assert.equal((await act({ type: 'unkeep', item: CHEAP })).asked, 1);
  assert.equal((await act({ type: 'trash', item: CHEAP, count: 'max' })).asked, 1, '安い品でも合計が大きい');
  const r = await act({ type: 'trash', item: DEAR, count: 1 }, { type: 'dispose', item: DEAR, count: 1 }, { type: 'comment', text: 'a' });
  assert.equal(r.asked, 1);
  assert.deepEqual(r.oks, [true, true, true]);
  dt().item[FREE_JOB - 1] = 1;
  assert.equal((await act({ type: 'use', item: '転職のススメ', use: 0, confirm: true })).asked, 1);
  assert.equal((await act({ type: 'move', to: '1区1-1' })).asked, 1);
  assert.equal((await call('/view-link', { fixed: true })).asked, 1);
  const ow = so.store.ownerByShop(dt().id)!;
  so.store.updateOwner(ow.som, { icon_file: 'som0001_000001.webp' }, 0);
  assert.equal((await call('/profile/icon', undefined, 'DELETE')).asked, 1);
  assert.equal((await act({ type: 'close', confirm: 'closeshop' })).asked, 1);
  assert.equal(so.app.world.shops.filter((s) => s.status).length, 0);
});

/** 線の少し手前まで捨てる数 (2回で線を超える) */
const HALF = Math.ceil(TRASH_CONFIRM_TOTAL / BASE_ITEMS[CHEAP].price / 2);
const half = { type: 'trash', item: CHEAP, count: HALF };

test('処分の合計は、1回の送信ぶんを足して見る。分けて並べても、送信の途中で増えた品を全部捨てても抜けない', async (t) => {
  const { party, dt, act } = await shop(t);
  const have = () => dt().item[CHEAP - 1];
  dt().item[CHEAP - 1] = HALF * 4;
  assert.equal((await act(half)).asked, 0);
  assert.equal((await act(half)).asked, 0, '別の送信なら足さない');
  assert.equal((await act(half, half)).asked, 1);
  assert.equal(have(), 0);

  // 確かめられないとき: 線を超える手前までは済んだまま、超える分だけ断り、ほかは続ける
  dt().item[CHEAP - 1] = HALF * 3;
  party.up = false;
  const r = await act(half, half, { type: 'comment', text: '後' }, { ...half, count: 1 });
  assert.deepEqual(r.oks, [true, false, true, true]);
  assert.equal(have(), HALF * 2 - 1);
  assert.equal(dt().comment, '後');
});

test('買ってからすぐ全部捨てるのも、捨てる時点の手持ちで見る', async (t) => {
  const { so, party, dt, act } = await shop(t);
  const buy = { type: 'buy', item: DEAR, count: 1 };
  const stock = () => {
    dt().money = 1e9;
    dt().time = 0;
    so.app.world.wholestore[DEAR - 1] = 5;
  };
  stock();
  const ok = await act(buy, { type: 'trash', item: DEAR, count: 'all' });
  assert.deepEqual([ok.oks, ok.asked, dt().item[DEAR - 1]], [[true, true], 1, 0]);
  stock();
  party.up = false;
  for (const count of ['all', 1, true]) {
    const r = await act(buy, { type: 'trash', item: DEAR, count });
    assert.deepEqual(r.oks, [true, false], String(count));
  }
  assert.equal(dt().item[DEAR - 1], 3);
  // 多めに下見しただけで、捨てるのが少しなら断らない
  dt().item[CHEAP - 1] = 2;
  assert.deepEqual((await act({ type: 'comment', text: 'a' }, { type: 'trash', item: CHEAP, count: 'all' })).oks, [true, true]);
});

test('Party に確かめられないときは、その操作だけを断って、ほかの行動は行う', async (t) => {
  const { party, dt, act, call, so } = await shop(t);
  dt().keep = [CHEAP];
  dt().item[DEAR - 1] = 1;
  party.up = false;
  const r = await act({ type: 'comment', text: '前' }, { type: 'unkeep', item: CHEAP }, { type: 'trash', item: DEAR, count: 1 }, { type: 'comment', text: '後' });
  assert.equal(r.status, 200);
  assert.deepEqual(r.oks, [true, false, false, true]);
  assert.match(r.json.results![1].msg[0], /この操作はまだしていません/);
  assert.deepEqual([dt().keep, dt().item[DEAR - 1], dt().comment], [[CHEAP], 1, '後']);
  const ow = so.store.ownerByShop(dt().id)!;
  so.store.updateOwner(ow.som, { icon_file: 'som0001_000001.webp' }, 0);
  for (const [path, body, method] of [['/view-link', { fixed: true }, 'POST'], ['/profile/icon', undefined, 'DELETE'], ['/profile/icon', { image_base64: 'x' }, 'POST']] as const) {
    const x = await call(path, body, method);
    assert.deepEqual([x.status, x.json.error], [503, 'key_unconfirmed'], path);
  }
  assert.equal(so.store.ownerByShop(dt().id)!.icon_file, 'som0001_000001.webp');
});

test('鍵が止まったと分かったら、ふだんの鍵切れと同じ答えで、ほかの行動もしない', async (t) => {
  const { party, dt, act } = await shop(t);
  dt().keep = [CHEAP];
  party.revoked = true; // お店はまだ知らない
  const r = await act({ type: 'comment', text: '盗んだ鍵' }, { type: 'unkeep', item: CHEAP });
  assert.deepEqual([r.status, r.json.error], [401, 'token_reissued']);
  assert.deepEqual([dt().keep, dt().comment], [[CHEAP], '']);
  assert.equal((await act({ type: 'comment', text: '盗んだ鍵' })).status, 401, 'そのあとは、ふだんの操作もできない');
});

test('いいね家具を買う前は鍵を確かめる。確かめられなければ買わず、ふだんのいいねの買い物では聞かない', async (t) => {
  const { so, party, dt, act } = await shop(t);
  const [f, next] = likeFurniture();
  const buy = (x: { design: string }) => ({ type: 'likes_buy', design: x.design });
  const g = so.app.viewerGame();
  changeLikes(g, dt(), false, undefined);
  earnLikes(g, dt(), BigInt(f.likes) + BigInt(next.likes));
  const som = so.store.ownerByShop(dt().id)!.som;
  const now = () => [so.store.homeItems(som).map((i) => i.design), dt().likes!.balance];
  assert.equal((await act({ type: 'likes_buy', item: CHEAP })).asked, 0);
  so.store.saveWorld(g.world, [], g.now, 1, () => so.store.saveLikes(new Map([[dt().id, dt().likes!]])));
  const r = await act(buy(f));
  assert.deepEqual([r.oks, r.asked, ...now()], [[true], 1, [f.design], String(next.likes)]);
  party.up = false;
  assert.deepEqual((await act(buy(next), { type: 'comment', text: '後' })).oks, [false, true]);
  assert.deepEqual(now(), [[f.design], String(next.likes)], '払ってもいないし、届いてもいない');
});
