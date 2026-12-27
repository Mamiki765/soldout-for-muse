// Party が長く落ちたときの非常モード (2.23.1)
// This program is free software under the GNU GPL v2 or later. See LICENSE.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EMERGENCY_AFTER_MIN, PartyOutage } from '../src/api/party-outage.js';
import { PartyAuth, PartyBlocked, type PartyWho } from '../src/api/party.js';
import { Tavern } from '../src/api/tavern.js';
import { itemNoByName } from '../src/data/catalog.js';
import { Store } from '../src/store.js';
import { startServer } from './helpers.js';

const MIN = 60_000;
const HOUR = 60 * MIN;
const AFTER = EMERGENCY_AFTER_MIN * MIN;
const T0 = 1_800_000_000_000;

/** from から to まで、1分ごとに落ちているのを見る */
function watchDown(o: PartyOutage, from: number, to: number): void {
  for (let t = from; t <= to; t += MIN) o.note(false, t);
}

test('続けて落ちたときだけ入る。1回でも戻れば数え直し、再起動しても数え方は続く', () => {
  const store = new Store(':memory:');
  let o = new PartyOutage(store);
  watchDown(o, T0, T0 + AFTER - MIN);
  assert.equal(o.active(T0 + AFTER - MIN), false);
  o = new PartyOutage(store); // 再起動
  o.note(false, T0 + AFTER);
  assert.equal(o.active(T0 + AFTER), true);
  o = new PartyOutage(store); // 非常モード中の再起動
  assert.equal(o.active(T0 + AFTER + MIN), true);
  o.note(true, T0 + AFTER + 2 * MIN); // 戻った
  assert.equal(o.active(T0 + AFTER + 2 * MIN), false);
  assert.equal(new PartyOutage(store).active(T0 + AFTER + 2 * MIN), false);
  o.note(false, T0 + AFTER + 3 * MIN);
  assert.equal(o.active(T0 + AFTER + 3 * MIN), false);

  // お店のほうが長く止まっていたら、そのあいだ Party が落ちていたかは分からないので数え直す
  const p = new PartyOutage(new Store(':memory:'));
  p.note(false, T0);
  p.note(false, T0 + 5 * HOUR);
  assert.equal(p.active(T0 + 5 * HOUR), false);
});

test('最後に確かめてから24時間を超えた鍵は、非常モードの途中でも切れる。入るまでの時間は変えられる', () => {
  const o = new PartyOutage(new Store(':memory:'), 3 * MIN);
  const checked = T0 - 20 * HOUR; // 落ちる20時間前に確かめた鍵は、落ちて4時間で切れる
  watchDown(o, T0, T0 + 3 * MIN);
  assert.equal(o.covers(checked, T0 + 3 * MIN), true);
  watchDown(o, T0 + 4 * MIN, T0 + 4 * HOUR);
  assert.equal(o.covers(checked, T0 + 4 * HOUR), true);
  watchDown(o, T0 + 4 * HOUR + MIN, T0 + 4 * HOUR + MIN);
  assert.equal(o.covers(checked, T0 + 4 * HOUR + MIN), false);
  assert.equal(o.covers(T0, T0 + 4 * HOUR + MIN), true, 'あとに確かめた鍵は、まだ通る');
});

test('非常モードでは、ふだんの操作だけ前に確かめた鍵で通す。止めたと分かっている鍵は通さない。戻ったら来た順に確かめる', async () => {
  const store = new Store(':memory:');
  const outage = new PartyOutage(store);
  const p = { up: true, asked: 0, blocked: '' };
  const counted: boolean[] = [];
  const boot = () => new PartyAuth(async (t): Promise<PartyWho | undefined> => {
    p.asked++;
    if (!p.up) throw new Error('down');
    if (t === p.blocked) throw new PartyBlocked('suspended');
    return t.startsWith('bad') ? undefined : { ownerId: 'o-' + t, name: t, gen: 0 };
  }, undefined, undefined, (known) => void counted.push(known), undefined, undefined, (id) => store.partyKeyGen(id), undefined, undefined,
  { load: (h) => store.seenKey(h), save: (h, w, at) => store.saveSeenKey(h, w, at, 72 * HOUR), drop: (h) => store.dropSeenKey(h) },
  outage);
  let auth = boot();
  let now = T0;
  const who = async (t: string, mode: 'usual' | 'strict' | 'fresh' = 'usual') => (await auth.who(t, mode, () => now))?.ownerId;
  for (const t of ['a', 'stopped', 'reissued']) await who(t);
  p.blocked = 'stopped';
  await assert.rejects(who('stopped', 'fresh'));
  store.raisePartyKeyGen('o-reissued', 1);

  p.up = false;
  const down = T0 + 5 * HOUR;
  watchDown(outage, down, down + AFTER - MIN);
  now = down + AFTER - MIN;
  await assert.rejects(who('a'), '入る前は、1時間の上限のまま');
  outage.note(false, (now = down + AFTER));
  auth = boot(); // 再起動しても、確かめてあった鍵は通る
  const asked = p.asked;
  assert.equal(await who('a'), 'o-a');
  assert.equal(p.asked, asked, '落ちている Party には聞きに行かない');
  await assert.rejects(who('a', 'fresh'));
  await assert.rejects(who('a', 'strict'));
  for (const t of ['stopped', 'reissued', 'unknown']) await assert.rejects(who(t), t);

  // 戻った: まとめては聞かず、来たときに確かめる。あいだに止められた鍵はそこで断る
  now += MIN;
  outage.note(true, now);
  p.up = true;
  const back = p.asked;
  auth = boot();
  assert.equal(p.asked, back);
  assert.equal(await who('a'), 'o-a');
  assert.equal(p.asked, back + 1);
  assert.equal(counted.at(-1), true, '再起動の直後でも、続けている店はでたらめな鍵と別に数える');
  p.blocked = 'a';
  now += 2 * HOUR;
  await assert.rejects(who('a'));
});

test('戻ったら、まだ新しい確認結果も使わず、次に来たときに全員確かめ直す。再起動しても・お店が止まっていても同じ', async () => {
  for (const restart of [false, true]) {
    const store = new Store(':memory:');
    let outage = new PartyOutage(store);
    let up = true;
    const asked: string[] = [];
    const boot = () => new PartyAuth(async (t): Promise<PartyWho | undefined> => {
      asked.push(t);
      if (!up) throw new Error('down');
      return { ownerId: 'o-' + t, name: t, gen: 0 };
    }, undefined, undefined, undefined, 0, undefined, undefined, undefined, undefined,
    { load: (h) => store.seenKey(h), save: (h, w, at) => store.saveSeenKey(h, w, at, 72 * HOUR), drop: (h) => store.dropSeenKey(h) }, outage);
    let auth = boot();
    const at = (t: string, now: number) => auth.who(t, 'usual', () => now);
    for (const t of ['a', 'b']) await at(t, T0); // 落ちる直前に確かめた (ふだんなら30分は聞き直さない)
    watchDown(outage, T0 + MIN, T0 + MIN + AFTER);
    let back = T0 + AFTER + 2 * MIN;
    if (restart) {
      // 非常モードのままお店が止まり、数え直しになってから Party が戻った
      back += 20 * MIN;
      outage = new PartyOutage(store);
      outage.note(false, back - MIN);
      assert.equal(outage.active(back - MIN), false);
    }
    outage.note(true, back);
    if (restart) outage = new PartyOutage(store);
    if (restart) auth = boot();
    asked.length = 0;
    up = false;
    await assert.rejects(at('a', back + MIN), '確かめられなければ、戻る前の結果では通さない');
    up = true;
    for (const t of ['a', 'b', 'a', 'b']) assert.equal((await at(t, back + 2 * MIN))?.ownerId, 'o-' + t);
    assert.deepEqual(asked, ['a', 'a', 'b'], '1人1回だけ確かめ直す');
  }
});

test('10分たたずに戻ったときは、非常モードに入っていないので、覚えている結果をそのまま使う', () => {
  const store = new Store(':memory:');
  const o = new PartyOutage(store);
  watchDown(o, T0, T0 + AFTER - MIN);
  o.note(true, T0 + AFTER);
  assert.equal(o.recoveredAt, 0);
});

test('非常モードのあいだは、鍵の確認だけ応答していても、やり直せない操作と管理は断る', async () => {
  const outage = new PartyOutage(new Store(':memory:'));
  let asked = 0;
  const auth = new PartyAuth(async () => (asked++, { ownerId: 'o-a', name: 'a' }), undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, outage);
  await auth.who('a', 'usual', () => T0);
  watchDown(outage, T0 + MIN, T0 + MIN + AFTER);
  const now = T0 + MIN + AFTER;
  for (const mode of ['fresh', 'strict'] as const) await assert.rejects(auth.who('a', mode, () => now), mode);
  assert.equal((await auth.who('a', 'usual', () => now))?.ownerId, 'o-a');
  assert.equal(asked, 1);
  outage.note(true, now + MIN);
  assert.equal((await auth.who('a', 'fresh', () => now + MIN))?.ownerId, 'o-a');
});

test('サーバーを通して: Party が落ち続けると営業を続けられ、やり直せない操作だけ断り、戻ると自動で終わる', async (t) => {
  let status = 200;
  let calls = 0;
  const net = (async (url: string) => {
    if (String(url).endsWith('/healthz')) calls++;
    if (status === 0) throw new Error('down');
    return new Response('{}', { status });
  }) as unknown as typeof fetch;
  let authUp = false; // 鍵の確認だけ応答する
  let who: PartyWho | undefined = { ownerId: 'o-1', name: 'かぎ子' };
  const boot = (store?: Store) => startServer({
    store,
    partyVerifier: async () => {
      if (status === 0 && !authUp) throw new Error('down');
      return who;
    },
    tavern: new Tavern({ partyUrl: 'http://party', publicUrl: 'http://party', internalKey: 'k', fetchImpl: net }),
  });
  let so = await boot();
  t.after(() => so.server.close());
  const call = async (path: string, body?: unknown) => {
    const r = await fetch(so.base + '/api/v1' + path + '?format=json', { method: body ? 'POST' : 'GET', headers: { authorization: 'Bearer mct_a' }, body: body ? JSON.stringify(body) : undefined });
    return { status: r.status, json: (await r.json()) as { results?: { ok: boolean }[] } };
  };
  assert.equal((await call('/register', { shopname: '灯りの店', tavern: false })).status, 201);
  // 覚えを2時間前のものにする (時計は進められないので、記録のほうを戻して再起動する)
  const now = Date.now();
  (so.store as unknown as { db: { exec(s: string): void } }).db.exec(`UPDATE party_seen_keys SET checked_at = ${now - 2 * HOUR}`);
  so.server.close();
  so = await boot(so.store);
  status = 429; // 混んでいるだけなら、落ちているとは数えない
  for (let m = AFTER / MIN; m >= 0; m--) await so.app.watchParty(now - m * MIN);
  status = 0;
  assert.equal((await call('/me')).status, 503);
  for (let m = AFTER / MIN; m >= 0; m--) await so.app.watchParty(now - m * MIN);
  assert.ok(calls > 0);
  assert.equal((await call('/me')).status, 200);
  const r = await call('/actions', { actions: [{ type: 'comment', text: '営業中' }, { type: 'unkeep', item: itemNoByName('干し草') }] });
  assert.deepEqual(r.json.results!.map((x) => x.ok), [true, false]);
  authUp = true;
  so.app.party!.resume(); // 届かなかったあとの20秒の控えが過ぎた
  const half = await call('/actions', { actions: [{ type: 'comment', text: '営業中2' }, { type: 'unkeep', item: itemNoByName('干し草') }] });
  assert.deepEqual(half.json.results!.map((x) => x.ok), [true, false], '鍵の確認だけ応答していても断る');
  status = 200;
  who = undefined; // 落ちているあいだに使えなくなった鍵
  await so.app.watchParty(now + MIN);
  assert.equal((await call('/me')).status, 401);
});

/** 返事を1つずつ手で返せる Party */
function manualParty() {
  const waiting: ((r: PartyWho | undefined | Error) => void)[] = [];
  const ask = (t: string) => new Promise<PartyWho | undefined>((ok, ng) => waiting.push((r) => (r instanceof Error ? ng(r) : ok(r))));
  return { waiting, ask, ok: { ownerId: 'o-a', name: 'a', gen: 0 } as PartyWho };
}
const settle = () => new Promise((r) => setImmediate(r));

test('戻る前に始めた照会には相乗りしない。その返事は、戻ったあとの確認結果にならない', async () => {
  const outage = new PartyOutage(new Store(':memory:'));
  const { waiting, ask, ok } = manualParty();
  const auth = new PartyAuth(ask, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, outage);
  watchDown(outage, T0, T0 + AFTER);
  const back = T0 + AFTER + MIN;
  const before = auth.who('a', 'usual', () => back - 1);
  outage.note(true, back);
  auth.resume();
  const after = auth.who('a', 'usual', () => back + 1);
  assert.equal(waiting.length, 2, '新しく聞き直す');
  waiting[0](ok); // 止められる前の、古い返事
  await settle();
  waiting[1](undefined); // いまの返事
  assert.equal(await after, undefined);
  // 先に来ていたほうも、いまの返事に合わせる
  for (let i = 2; i < 4; i++) waiting[i]?.(undefined);
  assert.equal(await before, undefined);
  const again = auth.who('a', 'usual', () => back + 2);
  for (const w of waiting) w(undefined);
  assert.equal(await again, undefined, '古い返事を覚えていない');
});

test('戻る前に始めた照会が、戻ったあとに失敗しても、次の確認を止めない', async () => {
  const outage = new PartyOutage(new Store(':memory:'));
  const { waiting, ask, ok } = manualParty();
  const auth = new PartyAuth(ask, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, outage);
  watchDown(outage, T0, T0 + AFTER);
  const back = T0 + AFTER + MIN;
  const before = auth.who('a', 'usual', () => back - 1);
  outage.note(true, back);
  auth.resume();
  waiting[0](new Error('down'));
  await settle();
  waiting[1](ok);
  assert.equal((await before)?.ownerId, 'o-a');
  const next = auth.who('b', 'usual', () => back + 1);
  waiting[2](ok);
  assert.equal((await next)?.ownerId, 'o-a');
});

test('あとから始めた照会で止められたと分かったら、先に始めた照会の返事で通し直さない', async () => {
  const { waiting, ask, ok } = manualParty();
  const auth = new PartyAuth(ask);
  const old = auth.who('a', 'usual', () => T0);
  const fresh = auth.who('a', 'fresh', () => T0 + 1);
  waiting[1](new PartyBlocked('suspended'));
  await assert.rejects(fresh);
  waiting[0](ok);
  await settle();
  assert.equal(waiting.length, 3, '食い違うので聞き直す');
  waiting[2](new PartyBlocked('suspended'));
  await assert.rejects(old);

  // 先に始めた照会が届かなかったときも、覚えていた前の結果では通さない
  const p = manualParty();
  const auth2 = new PartyAuth(p.ask);
  const seen = auth2.who('a', 'usual', () => T0);
  p.waiting[0](ok);
  await seen;
  const later = auth2.who('a', 'usual', () => T0 + 55 * MIN); // 聞き直す時刻は過ぎ、1時間の内側
  const stopped = auth2.who('a', 'fresh', () => T0 + 55 * MIN);
  p.waiting[2](new PartyBlocked('suspended'));
  await assert.rejects(stopped);
  p.waiting[1](new Error('down'));
  await assert.rejects(later);
});

test('やり直せない操作と管理は、聞いているあいだに非常モードに入っても断る', async () => {
  for (const mode of ['fresh', 'strict'] as const) {
    const outage = new PartyOutage(new Store(':memory:'));
    const { waiting, ask, ok } = manualParty();
    const auth = new PartyAuth(ask, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, outage);
    let now = T0;
    const p = auth.who('a', mode, () => now);
    watchDown(outage, T0, (now = T0 + AFTER));
    waiting[0](ok);
    await assert.rejects(p, mode);
  }
});

test('本番と同じ組み立て: 非常モードのあいだは、Party が管理者だと答えても管理の書き込みを断る。読むだけは通る', async (t) => {
  let up = true;
  let adminAsked = 0;
  const net = (async (url: string) => {
    const path = new URL(String(url)).pathname;
    if (path === '/healthz') {
      if (!up) throw new Error('down');
      return new Response('{}');
    }
    if (path === '/api/internal/admin-check') {
      adminAsked++;
      return Response.json({ admin: true, owner_id: 'o-admin', key_gen: 0 });
    }
    return Response.json({});
  }) as unknown as typeof fetch;
  const so = await startServer({ tavern: new Tavern({ partyUrl: 'http://party', publicUrl: 'http://party', internalKey: 'k', fetchImpl: net }) });
  t.after(() => so.server.close());
  const notices = () => so.store.readLogs(0, { limit: 100, scope: 'all' }).filter((l) => l.msg.includes('お知らせ')).length;
  const url = (p: string) => `${so.base}/api/v1/admin${p}?format=json`;
  const send = (p: string, body?: BodyInit) => fetch(url(p), { method: body ? 'POST' : 'GET', headers: { authorization: 'Bearer mat_x' }, body, ...(body instanceof ReadableStream ? { duplex: 'half' } : {}) } as RequestInit);
  const text = (x: string) => JSON.stringify({ text: x });
  const down = async () => {
    up = false;
    const now = Date.now();
    for (let m = AFTER / MIN; m >= 0; m--) await so.app.watchParty(now - m * MIN);
  };
  assert.equal((await send('/notice', text('ふだん'))).status, 200);
  assert.equal(notices(), 1);

  // 本文を送っている途中で非常モードに入った
  let go!: () => void;
  const gate = new Promise<void>((r) => (go = r));
  const enc = new TextEncoder();
  const asked = adminAsked;
  const slow = send('/notice', new ReadableStream({
    async start(c) {
      c.enqueue(enc.encode('{"text":'));
      await gate;
      c.enqueue(enc.encode('"途中"}'));
      c.close();
    },
  }));
  while (adminAsked === asked) await new Promise((r) => setTimeout(r, 5));
  await down();
  go();
  assert.equal((await slow).status, 503);
  const r = await send('/notice', text('非常モード中'));
  assert.equal(r.status, 503);
  assert.equal(notices(), 1);
  assert.equal((await send('/stats')).status, 200);
  assert.equal((await send('/surveys')).status, 200);

  up = true;
  await so.app.watchParty();
  assert.equal((await send('/notice', text('戻った'))).status, 200);
  assert.equal(notices(), 2);
});
