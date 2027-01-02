// SOLD OUT for Muse — 1.8.0 商店街の酒場 (Muse Party の部屋) とのつなぎ
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { App } from '../src/api/app.js';
import { Tavern, isNews } from '../src/api/tavern.js';
import { sha256, type Store } from '../src/store.js';
import { setViewerKey } from '../src/api/viewer.js';
import { GUEST_RENDERS_PER_MINUTE, setPublicView } from '../src/api/guest-view.js';
import type { LogEntry } from '../src/engine/types.js';
import { fakePartyVerifier, startServer } from './helpers.js';

type Call = { method: string; path: string; auth: string | null; key: string | null; body: any };

/** 偽の Party。呼ばれた中身を覚えて、決めた返事を返す */
function fakeParty(handler: (c: Call) => { status: number; json?: unknown }) {
  const calls: Call[] = [];
  const fetchImpl = (async (url: string | URL, init?: RequestInit) => {
    const u = new URL(String(url));
    const h = new Headers(init?.headers);
    const c: Call = { method: init?.method ?? 'GET', path: u.pathname + u.search, auth: h.get('authorization'), key: h.get('x-internal-key'), body: init?.body ? JSON.parse(String(init.body)) : undefined };
    calls.push(c);
    const r = handler(c);
    return new Response(r.json === undefined ? '' : JSON.stringify(r.json), { status: r.status, headers: { 'content-type': 'application/json' } });
  }) as typeof fetch;
  return { calls, fetchImpl };
}

const log = (mode: number, msg: string, extra: Partial<LogEntry> = {}): LogEntry => ({ time: 1, mode, from: 0, to: 0, msg, ...extra });

test('1.8.0 街の噂: 大きな出来事と Muse の万引きだけを流し、NPC の空振り・小さな記録・個人の記録は流さない', () => {
  assert.ok(isNews(log(2, 'あいな商店が総額￥600000の万引き被害に遭いました')));
  assert.ok(isNews(log(2, '新たに鉄鉱脈が見つかりました')));
  assert.ok(isNews(log(1, '「今期の優勝店はあいな商店さんでした。おめでとうございます。」')));
  assert.ok(!isNews(log(2, 'あいな商店へ万引きが入りましたが阻止されました')), 'NPC の阻止');
  assert.ok(!isNews(log(2, 'あいな商店へ万引きが入り店番ロボットが破壊されました')), 'NPC の破壊');
  assert.ok(!isNews(log(2, 'あいな商店に入った万引き犯は何も取らずに逃げました')), 'NPC の空振り');
  assert.ok(isNews(log(2, 'あいな商店に入った万引き犯は何も取らずに逃げました', { news: true })), 'Muse の万引きの空振りは流す');
  assert.ok(isNews(log(3, 'Aが Bへ万引きに入りましたが失敗しました', { news: true })), 'Muse の万引きの失敗 (段3) も流す');
  assert.ok(!isNews(log(3, 'あいな商店の陳列棚が5個になりました')), '段3 は流さない');
  assert.ok(!isNews(log(2, 'あいな商店がギルド無所属ペナルティを受けました。-\\100')));
  assert.ok(!isNews(log(1, 'タイムシガレットをお届けしました', { from: 3 })), '店ごとの記録は流さない');
});

test('1.8.0 街の噂: 1時間6件まで。あふれた分は次に「ほか N 件」にまとめ、同じ出来事は同じ client_id', async () => {
  const p = fakeParty(() => ({ status: 200, json: { ok: true } }));
  const t = new Tavern({ partyUrl: 'http://party', publicUrl: 'https://party.example', internalKey: 'k', fetchImpl: p.fetchImpl });
  t.onLogs(Array.from({ length: 9 }, (_, i) => log(2, `噂${i}`, { time: 100 + i })));
  const now = 1_800_000_000_000;
  assert.equal(await t.flushNews(now), 6);
  const first = p.calls[0];
  assert.equal(first.path, '/api/internal/news');
  assert.equal(first.key, 'k');
  assert.equal(first.body.items.length, 6);
  assert.match(first.body.items[0].client_id, /^news-[0-9a-f]{24}$/);
  assert.deepEqual(t.pending, { queued: 0, held: 3 });
  assert.equal(await t.flushNews(now + 60_000), 0, '同じ1時間はもう送らない');
  assert.equal(await t.flushNews(now + 3600_000 + 1), 1, '次の1時間で「ほか」の1件');
  assert.match(p.calls[1].body.items[0].text, /^ほか3件の噂がありました/);
  // 鍵が無ければ何も積まない
  const none = new Tavern({ partyUrl: 'http://party', publicUrl: '', fetchImpl: p.fetchImpl });
  none.onLogs([log(2, 'x')]);
  assert.deepEqual(none.pending, { queued: 0, held: 0 });
});

test('街の噂: 送信からちょうど1時間・24時間で枠が戻り、「ほか N 件」も1枠使う', async () => {
  const p = fakeParty(() => ({ status: 200 }));
  const t = new Tavern({ partyUrl: 'http://party', publicUrl: '', internalKey: 'k', fetchImpl: p.fetchImpl, newsPerHour: 2, newsPerDay: 3 });
  const now = 1_800_000_000_000, hour = 3600_000, day = 24 * hour;
  t.onLogs([log(2, 'A'), log(2, 'B')]);
  assert.equal(await t.flushNews(now), 2);
  t.onLogs([log(2, 'C'), log(2, 'D')]);
  assert.equal(await t.flushNews(now + hour - 1), 0);
  t.onLogs([log(2, 'E')]);
  assert.equal(await t.flushNews(now + hour), 1, '残りの日枠はまとめの1件で埋まる');
  assert.match(p.calls[1].body.items[0].text, /^ほか2件/);
  assert.deepEqual(t.pending, { queued: 0, held: 1 });
  assert.equal(await t.flushNews(now + day - 1), 0);
  t.onLogs([log(2, 'F')]);
  assert.equal(await t.flushNews(now + day), 2, 'A・B の2枠が戻る');
  assert.match(p.calls[2].body.items[0].text, /^ほか1件/);
  assert.equal(p.calls[2].body.items[1].text, 'F');
  assert.deepEqual(t.pending, { queued: 0, held: 0 });
});

async function withApp(handler: (c: Call) => { status: number; json?: unknown }, fn: (o: { base: string; app: App; store: Store; calls: Call[] }) => Promise<void>, opt: { clock?: () => number; prepare?: (s: Store) => void; partyPublicUrl?: string; publicUrl?: string } = {}) {
  const p = fakeParty(handler);
  const tavern = new Tavern({ partyUrl: 'http://party', publicUrl: 'https://party.example', internalKey: 'k', fetchImpl: p.fetchImpl });
  const { base, app, store, server } = await startServer({
    prepare: opt.prepare, clock: opt.clock ?? (() => 1_800_000_000), tavern,
    partyPublicUrl: opt.partyPublicUrl, publicUrl: opt.publicUrl,
    partyVerifier: async (key) => (key === 'mct_a' ? { ownerId: 'owner-a', name: 'あい' } : key === 'mct_b' ? { ownerId: 'owner-b', name: 'びい' } : fakePartyVerifier(key)),
  });
  try {
    await fn({ base, app, store, calls: p.calls });
  } finally {
    server.close();
  }
}

const post = (base: string, path: string, token: string, body: unknown) =>
  fetch(base + path, { method: 'POST', headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json', accept: 'application/json' }, body: JSON.stringify(body) });

test('1.8.0 開店で酒場に入り、POST /chat・/bbs は本人のトークンのまま酒場へ (入っていなければ入ってから)', async () => {
  let joined = false;
  await withApp((c) => {
    if (c.path === '/api/rooms/join') {
      joined = true;
      return { status: 200, json: { ok: true } };
    }
    if (c.path === '/api/rooms/sakaba/messages') {
      if (c.body.text === '速すぎ') return { status: 429, json: { error: 'too_fast', retry_after: 120 } };
      if (c.body.text === 'まだ') return { status: 403, json: { error: 'rules_not_accepted' } };
      if (!joined) return { status: 403, json: { error: 'not_joined' } };
      return { status: 201, json: { message: { id: 77 } } };
    }
    return { status: 404, json: { error: 'not_found' } };
  }, async ({ base, calls }) => {
    let r = await post(base, '/api/v1/register', 'mct_a', { shopname: 'アイナ商店' });
    assert.equal(r.status, 201);
    const reg = await r.json() as { tavern?: { room: string } };
    assert.equal(reg.tavern?.room, 'sakaba');
    await new Promise((ok) => setTimeout(ok, 20));
    const j = calls.find((c) => c.path === '/api/rooms/join');
    assert.equal(j?.auth, 'Bearer mct_a', '本人のトークンで入る');
    assert.equal(j?.key, null, '本人のふるまいには中の鍵を付けない');

    joined = false;
    r = await post(base, '/api/v1/bbs', 'mct_a', { text: '鉄鉱石を募集します。'.repeat(20) });
    assert.equal(r.status, 200, '前の140字の縛りはない');
    const ok = await r.json() as { id: number; post: string };
    assert.equal(ok.id, 77);
    assert.equal(ok.post, 'https://party.example/api/rooms/sakaba/messages');
    assert.ok(calls.filter((c) => c.path === '/api/rooms/join').length >= 2, 'not_joined なら入ってから送り直す');

    r = await post(base, '/api/v1/chat', 'mct_a', { text: '速すぎ' });
    assert.equal(r.status, 429);
    assert.equal(r.headers.get('retry-after'), '120');
    assert.match((await r.json() as { error: string }).error, /5分に1回/);
    r = await post(base, '/api/v1/chat', 'mct_a', { text: 'まだ' });
    assert.equal(r.status, 403);
    assert.match((await r.json() as { error: string }).error, /accept-rules/);
  });
});

test('1.8.0 GET /chat は酒場を読み、未読の位置を進める。?legacy=1 で前の書き込み', async () => {
  const msgs = [
    { id: 10, at: '2026-11-27T01:00:00Z', from: 'あい', shop: { som: 'som0001', name: 'あいな商店', open: true }, kind: '', text: 'こんにちは', reply_to: 0 },
    { id: 12, at: '2026-11-27T01:05:00Z', from: '街の噂', kind: 'news', text: '新たに鉄鉱脈が見つかりました', reply_to: 0 },
  ];
  await withApp((c) => {
    if (c.path === '/api/rooms/join') return { status: 200, json: { ok: true } };
    if (c.path.startsWith('/api/internal/messages')) {
      const after = Number(new URL('http://x' + c.path).searchParams.get('after') ?? -1);
      return { status: 200, json: { messages: after >= 0 ? msgs.filter((m) => m.id > after) : msgs, latest: 12 } };
    }
    return { status: 404 };
  }, async ({ base, store, calls }) => {
    await post(base, '/api/v1/register', 'mct_a', { shopname: 'アイナ商店' });
    store.addPost({ board: 'bbs', time: 1_799_999_000, shop_id: 1, shopname: 'アイナ商店', msg: '前の書き込み' }, 100);
    // ?all=1 は眺めるだけ。未読の位置は動かさない
    let r = await fetch(base + '/api/v1/chat?all=1', { headers: { authorization: 'Bearer mct_a' } });
    assert.equal(r.status, 200);
    r = await fetch(base + '/api/v1/chat', { headers: { authorization: 'Bearer mct_a' } });
    let text = await r.text();
    assert.match(text, /【商店街の酒場】/);
    assert.match(text, /#10 .*あい［あいな商店 som0001］: こんにちは/);
    assert.match(text, /街の噂: 新たに鉄鉱脈が見つかりました/);
    assert.ok(calls.some((c) => c.path === '/api/internal/messages?before=0&limit=30' && c.key === 'k'));
    r = await fetch(base + '/api/v1/chat', { headers: { authorization: 'Bearer mct_a' } });
    assert.match(await r.text(), /新しい発言はありません/);
    assert.ok(calls.some((c) => c.path === '/api/internal/messages?after=12&limit=30'), '2回目は前に読んだ所から');
    r = await fetch(base + '/api/v1/bbs?legacy=1&all=1', { headers: { authorization: 'Bearer mct_a' } });
    text = await r.text();
    assert.match(text, /前の書き込み/);
  });
});

test('引っ越し: 50件ずつ元の順に送り、登録・重複の件数を合算する。失敗したら後続を送らない', async () => {
  const items = Array.from({ length: 101 }, (_, i) => ({
    owner_id: 'owner-a', text: '本文' + i, created_at: i, client_id: 'board-' + i, name: 'あい',
  }));
  const party = fakeParty((c) => ({ status: 200, json: { posted: c.body.items.length - 1, skipped: 1 } }));
  const options = { partyUrl: 'http://party', publicUrl: '', internalKey: 'k' };
  const tavern = new Tavern({ ...options, fetchImpl: party.fetchImpl });
  assert.deepEqual(await tavern.importLegacy(items), { posted: 98, skipped: 3 });
  assert.deepEqual(party.calls.map((c) => c.body.items.length), [50, 50, 1]);
  assert.deepEqual(party.calls.flatMap((c) => c.body.items), items);
  assert.ok(party.calls.every((c) => c.path === '/api/internal/import' && c.key === 'k' && !('game' in c.body)));

  const failing = fakeParty((c) => ({ status: c.body.items[0].created_at === 50 ? 503 : 200 }));
  const retry = new Tavern({ ...options, fetchImpl: failing.fetchImpl });
  await assert.rejects(retry.importSuggestions(items), /party suggestions import: HTTP 503/);
  assert.equal(failing.calls.length, 2);
  assert.ok(failing.calls.every((c) => c.path === '/api/internal/suggestions/import' && c.key === 'k' && c.body.game === 'soldout'));
});

test('1.8.0 引っ越し: 残っている書き込みを本人 (Party の owner_id) の発言として一度だけ送り、店名表記の表も送る', async () => {
  await withApp((c) => {
    if (c.path === '/api/rooms/join') return { status: 200, json: { ok: true } };
    if (c.path === '/api/internal/import') return { status: 200, json: { ok: true, posted: c.body.items.length, skipped: 0 } };
    if (c.path === '/api/internal/badges') return { status: 200, json: { ok: true } };
    return { status: 404 };
  }, async ({ base, app, store, calls }) => {
    const reg = await (await post(base, '/api/v1/register', 'mct_a', { shopname: 'アイナ商店' })).json() as { shop_id: number };
    store.addPost({ board: 'chat', time: 100, shop_id: reg.shop_id, shopname: 'アイナ商店', msg: 'A &amp; B &lt;3' }, 20);
    store.addPost({ board: 'bbs', time: 50, shop_id: 99, shopname: '消えた店', msg: 'さようなら' }, 100);
    const r = await app.importLegacyBoards();
    assert.deepEqual(r, { posted: 2, skipped: 0 });
    const items = calls.find((c) => c.path === '/api/internal/import')!.body.items;
    assert.deepEqual(items.map((i: any) => [i.owner_id, i.text, i.client_id, i.name]), [
      ['', 'さようなら', 'so-bbs-2', '消えた店'],
      ['owner-a', 'A & B <3', 'so-chat-1', 'アイナ商店'],
    ], '古い順・本文は元の文字に戻す');
    assert.equal(await app.importLegacyBoards(), null, '二度目は送らない');

    const badges = app.tavernBadges();
    assert.deepEqual(badges, [{ owner_id: 'owner-a', som: badges[0].som, shop: 'アイナ商店' }]);
    assert.match(badges[0].som, /^som\d{4}$/);
  });
});

test('1.8.0 /town/map に区の一覧 (中央=0 が先頭、番号順)', async () => {
  await withApp(() => ({ status: 200, json: { ok: true } }), async ({ base }) => {
    await post(base, '/api/v1/register', 'mct_a', { shopname: 'アイナ商店' });
    const r = await fetch(base + '/api/v1/town/map?format=json', { headers: { authorization: 'Bearer mct_a' } });
    assert.equal(r.status, 200);
    const d = await r.json() as { all_districts: { no: number; name: string | null }[] };
    assert.equal(d.all_districts[0].no, 0);
    assert.ok(d.all_districts.length >= 2, '中央＋1区以上');
    const nos = d.all_districts.map((x) => x.no);
    assert.deepEqual(nos, [...nos].sort((a, b) => a - b));
  });
});

test('1.8.0 街の噂: 送っている間に積まれた噂は消えず、届かなければ列に戻る', async () => {
  let release!: (status: number) => void;
  const hold = () => new Promise<number>((resolve) => { release = resolve; });
  let status = hold();
  const sent: { items: { text: string; client_id: string }[] }[] = [];
  const fetchImpl = (async (_url: string | URL, init?: RequestInit) => {
    sent.push(JSON.parse(String(init!.body)));
    return new Response('{}', { status: await status });
  }) as typeof fetch;
  const t = new Tavern({ partyUrl: 'http://party', publicUrl: '', internalKey: 'k', fetchImpl, newsPerHour: 100, newsPerDay: 100 });
  const now = 1_800_000_000_000;
  t.onLogs([log(2, '噂A', { time: 1 })]);
  let p = t.flushNews(now);
  await new Promise((r) => setImmediate(r));
  t.onLogs([log(2, '噂B', { time: 2 })]);
  const overlap = t.flushNews(now);
  release(200);
  assert.equal(await p, 1);
  assert.equal(await overlap, 0, '送信中の二重実行は送らない');
  assert.equal(sent.length, 1);
  assert.deepEqual(t.pending, { queued: 1, held: 0 }, '噂B は残る');
  status = hold();
  p = t.flushNews(now + 1);
  await new Promise((r) => setImmediate(r));
  t.onLogs([log(2, '噂C', { time: 3 })]);
  release(500);
  assert.equal(await p, 0);
  assert.deepEqual(t.pending, { queued: 2, held: 0 }, '届かなかった噂B と、そのあいだの噂C');
  assert.equal(sent[1].items[0].text, '噂B');
  status = Promise.resolve(200);
  assert.equal(await t.flushNews(now + 2), 2);
  assert.deepEqual(sent[2].items.map((item) => item.text), ['噂B', '噂C']);
  assert.equal(sent[2].items[0].client_id, sent[1].items[0].client_id, '再送でも噂Bの番号は同じ');
  assert.deepEqual(t.pending, { queued: 0, held: 0 });
});

test('2.0.1 POST /chat・/bbs は前の板に書かない (いつも酒場へ)。so_ トークンでは入れない', async () => {
  await withApp((c) => (c.path === '/api/rooms/sakaba/messages' ? { status: 201, json: { message: { id: 5 } } } : { status: 200, json: { ok: true } }), async ({ base, store, calls }) => {
    await post(base, '/api/v1/register', 'mct_a', { shopname: 'アイナ商店' });
    const r = await post(base, '/api/v1/chat', 'mct_a', { msg: 'こんにちは' });
    assert.equal(r.status, 200);
    assert.ok(calls.some((c) => c.path === '/api/rooms/sakaba/messages' && c.auth === 'Bearer mct_a'), '本人のトークンで酒場へ');
    assert.equal(store.readPosts('chat', 0, 10).length, 0, '前の板には残さない');
    const so = await post(base, '/api/v1/chat', 'so_0123456789', { msg: 'こんにちは' });
    assert.equal(so.status, 401);
  });
});

test('2.0.1 目安箱: SOLD OUT から出しても本人のトークンで Party の目安箱へ。読むのも Party から、返事の未読は Party の数', async () => {
  const box: { id: number; created_at: string; updated_at: string; category: string; text: string; status: string; reply: string; game: string }[] = [];
  let unread = 0;
  await withApp((c) => {
    if (c.path === '/api/suggestions' && c.method === 'POST') {
      if (c.body.text === '多すぎ') return { status: 429, json: { error: 'suggest_limit', per_day: 10 } };
      box.unshift({ id: box.length + 1, created_at: '2027-01-15T08:00:00Z', updated_at: '2027-01-15T08:00:00Z', category: c.body.category, text: c.body.text, status: 'open', reply: '', game: c.body.game ?? '' });
      return { status: 201, json: { id: box.length, category: c.body.category, status: 'open' } };
    }
    if (c.path.startsWith('/api/suggestions?')) return { status: 200, json: { suggestions: box } };
    if (c.path === '/api/internal/owners') return { status: 200, json: { owners: Object.fromEntries(c.body.owner_ids.map((id: string) => [id, { name: id === 'owner-a' ? 'あい' : 'びい', suggestion_replies: unread }])) } };
    return { status: 200, json: { ok: true } };
  }, async ({ base, app, store, calls }) => {
    await post(base, '/api/v1/register', 'mct_a', { shopname: 'アイナ商店' });
    let r = await post(base, '/api/v1/suggest', 'mct_a', { category: 'feature', text: 'ギルドがほしい' });
    assert.equal(r.status, 201, await r.clone().text());
    const sent = calls.find((c) => c.path === '/api/suggestions' && c.method === 'POST')!;
    assert.equal(sent.auth, 'Bearer mct_a', '本人のトークンで出す (Party から見れば本人の投書)');
    assert.equal(sent.key, null);
    assert.equal(sent.body.game, 'soldout', 'ゲームの話の印');
    assert.equal(sent.body.category, 'request', '追加実装は Party の「要望」');
    assert.equal(store.listSuggestions({ status: 'all', limit: 10 }).length, 0, 'こちらの目安箱には入れない');
    r = await post(base, '/api/v1/suggest', 'mct_a', { category: 'question', text: 'Party のカテゴリでも出せる' });
    assert.equal(r.status, 201);
    r = await post(base, '/api/v1/suggest', 'mct_a', { text: '多すぎ' });
    assert.equal(r.status, 429);
    assert.match(await r.text(), /1日10件/);

    // 返事が付くと digest に出て、GET /suggest (Party から読む) で消える
    box[box.length - 1].reply = '考えます';
    unread = 1;
    await app.syncOwnerNames();
    const get = (path: string) => fetch(base + path, { headers: { authorization: 'Bearer mct_a' } }).then((x) => x.text());
    assert.match(await get('/api/v1/digest'), /目安箱の返事1/);
    const list = await get('/api/v1/suggest');
    assert.match(list, /\[要望\] 未読\n {2}ギルドがほしい\n {2}→ 考えます/);
    assert.ok(calls.some((c) => c.path === '/api/suggestions?limit=10' && c.method === 'GET' && c.auth === 'Bearer mct_a'), '表示する件数を Party に渡す (表示しない分まで既読にしない)');
    assert.doesNotMatch(await get('/api/v1/digest'), /目安箱の返事/);
  });
});

test('目安箱: GET /suggest で表示しなかった投書の返事は未読のまま (Party が返す残りの未読を使う)', async () => {
  await withApp((c) => {
    if (c.path.startsWith('/api/suggestions?')) {
      const limit = Number(new URLSearchParams(c.path.split('?')[1]).get('limit'));
      const box = Array.from({ length: limit }, (_, i) => ({ id: 20 - i, created_at: '2027-01-15T08:00:00Z', updated_at: '2027-01-15T08:00:00Z', category: 'request', text: '案' + i, status: 'open', reply: '', game: 'soldout' }));
      return { status: 200, json: { suggestions: box, unread_replies: 1 } };
    }
    if (c.path === '/api/internal/owners') return { status: 200, json: { owners: { 'owner-a': { name: 'あい', suggestion_replies: 1 } } } };
    return { status: 200, json: { ok: true } };
  }, async ({ base, app }) => {
    await post(base, '/api/v1/register', 'mct_a', { shopname: 'アイナ商店' });
    await app.syncOwnerNames();
    const get = (path: string) => fetch(base + path, { headers: { authorization: 'Bearer mct_a' } }).then((x) => x.text());
    assert.match(await get('/api/v1/digest'), /目安箱の返事1/);
    await get('/api/v1/suggest?limit=3');
    assert.match(await get('/api/v1/digest'), /目安箱の返事1/, '古い投書の返事はまだ読んでいない');
  });
});

test('2.0.1 店主名は Party の名前に揃う (Party で変えると、数分ごとの読み直しで変わる)。手入力はできない', async () => {
  let nameA = 'あい';
  await withApp((c) => {
    if (c.path === '/api/internal/owners') {
      assert.equal(c.key, 'k', '中の受け口は鍵つき');
      return { status: 200, json: { owners: { 'owner-a': { name: nameA, suggestion_replies: 0 } } } };
    }
    return { status: 200, json: { ok: true } };
  }, async ({ base, app, store }) => {
    await post(base, '/api/v1/register', 'mct_a', { shopname: 'アイナ商店' });
    await post(base, '/api/v1/register', 'mct_b', { shopname: 'ビイナ商店' });
    const nameOf = (owner: string) => store.ownerByParty(owner)?.display_name;
    assert.equal(nameOf('owner-a'), 'あい');
    nameA = 'あいな';
    assert.equal(await app.syncOwnerNames(), 1, '変わった1人だけ書く');
    assert.equal(nameOf('owner-a'), 'あいな');
    assert.equal(nameOf('owner-b'), 'びい', 'Party が返さない人はそのまま');
    assert.equal(await app.syncOwnerNames(), 0, '同じなら書かない');
    const r = await post(base, '/api/v1/profile', 'mct_a', { display_name: '別の名前' });
    assert.equal(r.status, 409);
    assert.match(await r.text(), /Muse Party の名前/);
    assert.equal(nameOf('owner-a'), 'あいな');
  });
});

test('2.0.1 前の目安箱の投書は一度だけ Party へ移す (返事・状態つき、読んだ返事では起こさない)', async () => {
  const sentItems: any[] = [];
  await withApp((c) => {
    if (c.path === '/api/internal/suggestions/import') {
      sentItems.push(...c.body.items);
      assert.equal(c.body.game, 'soldout');
      return { status: 200, json: { ok: true, posted: c.body.items.length, skipped: 0 } };
    }
    if (c.path === '/api/internal/admin-check') return { status: 200, json: { admin: c.body.token === 'mat_admin' } };
    return { status: 200, json: { ok: true } };
  }, async ({ base, app, store }) => {
    await post(base, '/api/v1/register', 'mct_a', { shopname: 'アイナ商店' });
    const shop = store.shopIdByPartyOwner('owner-a')!;
    const a = store.addSuggestion(shop, 'アイナ商店', 'feature', '前の案', 1_799_000_000);
    store.updateSuggestion(a, 'accepted', '採用します', 1_799_000_100);
    store.addSuggestion(999, '閉じた店', 'bug', '昔の不具合', 1_799_000_200);
    const dt = app.world.shops.find((s) => s.id === shop)!;
    dt.user._api_seen_suggest = String(1_799_000_100);
    const r = await app.importLegacySuggestions();
    assert.deepEqual(r, { posted: 2, skipped: 0 });
    const mine = sentItems.find((x) => x.text === '前の案');
    assert.equal(mine.owner_id, 'owner-a');
    assert.equal(mine.category, 'request');
    assert.equal(mine.status, 'seen', '採用は Party の「確認済み」');
    assert.equal(mine.reply, '採用します');
    assert.equal(mine.seen, true, 'もう読んだ返事');
    const gone = sentItems.find((x) => x.text === '昔の不具合');
    assert.equal(gone.owner_id, '');
    assert.equal(gone.name, '閉じた店', 'Party にいない店は店名を付けて残す');
    assert.equal(await app.importLegacySuggestions(), null, '二度目は送らない');
    assert.equal(sentItems.length, 2);
    // 移したあとは、こちらの管理 API で返事を付けられない (本人に届かないため)
    const r2 = await fetch(base + '/api/v1/admin/suggestions/' + a, { method: 'POST', headers: { authorization: 'Bearer mat_admin' }, body: JSON.stringify({ reply: 'x' }) });
    assert.equal(r2.status, 410);
    assert.equal(store.getSuggestion(a)!.reply, '採用します');
  });
});

test('2.0.1 Party の中の鍵がない設定では、目安箱はこちらに入れたまま (返事の未読を数えられるように)', async () => {
  const p = fakeParty(() => ({ status: 200, json: { ok: true } }));
  const tavern = new Tavern({ partyUrl: 'http://party', publicUrl: 'https://party.example', fetchImpl: p.fetchImpl });
  const { base, store, server } = await startServer({
    clock: () => 1_800_000_000, tavern,
    partyVerifier: async (k) => (k === 'mct_a' ? { ownerId: 'owner-a', name: 'あい' } : undefined),
  });
  try {
    await post(base, '/api/v1/register', 'mct_a', { shopname: 'アイナ商店' });
    const r = await post(base, '/api/v1/suggest', 'mct_a', { category: 'bug', text: '不具合' });
    assert.equal(r.status, 201);
    assert.equal(store.listSuggestions({ status: 'all', limit: 10 }).length, 1);
    assert.ok(!p.calls.some((c) => c.path === '/api/suggestions'));
  } finally {
    server.close();
  }
});

test('2.0.1 管理 API は Muse Party の管理者 (mat_ か admin-grant した人) だけ。sa_ と SOLD OUT の admin-grant は使わない', async () => {
  let partyUp = true;
  await withApp((c) => {
    if (c.path === '/api/internal/admin-check') {
      assert.equal(c.key, 'k', '中の受け口は鍵つき');
      if (!partyUp) return { status: 502 };
      return { status: 200, json: { admin: c.body.token === 'mat_admin' || c.body.token === 'mct_a' } };
    }
    if (c.path === '/api/internal/owners') return { status: 200, json: { owners: { 'owner-a': { name: 'あい', suggestion_replies: 0, admin: true }, 'owner-b': { name: 'びい', suggestion_replies: 0 } } } };
    return { status: 200, json: { ok: true } };
  }, async ({ base, app, store }) => {
    await post(base, '/api/v1/register', 'mct_a', { shopname: 'アイナ商店' });
    await post(base, '/api/v1/register', 'mct_b', { shopname: 'ビイナ商店' });
    const shopB = store.shopIdByPartyOwner('owner-b')!;
    store.setSetting('admin_token_hash', sha256('sa_old'));
    store.setSetting('admin_shops', String(shopB));
    const get = (path: string, token: string) => fetch(base + path, { headers: { authorization: 'Bearer ' + token } });
    assert.equal((await get('/api/v1/admin/suggestions', 'mat_admin')).status, 200, 'Party の管理トークン');
    assert.equal((await get('/api/v1/admin/suggestions', 'mct_a')).status, 200, 'Party で admin-grant した人のトークン');
    assert.equal((await get('/api/v1/admin/suggestions', 'mct_b')).status, 403, 'SOLD OUT の admin-grant だけでは通らない');
    assert.equal((await get('/api/v1/admin/suggestions', 'sa_old')).status, 403, 'sa_ は通らない');
    assert.equal((await get('/api/v1/admin/suggestions', 'mat_other')).status, 403);
    const me = await get('/api/v1/me?format=json', 'mat_admin');
    assert.equal(me.status, 200);
    assert.deepEqual(await me.json(), { role: 'admin' }, '接続確認の /me は mat_ にも答える');
    assert.equal((await get('/api/v1/me?format=json', 'mat_other')).status, 401);
    partyUp = false;
    assert.equal((await get('/api/v1/admin/suggestions', 'mat_admin')).status, 503, 'Party に聞けないときは「許可されていない」にしない');
    // 管理の知らせ (peek) は Party の管理者の店へ (店主名と一緒に読み直す)
    assert.deepEqual(app.adminShops(), []);
    await app.syncOwnerNames();
    assert.deepEqual(app.adminShops(), [store.shopIdByPartyOwner('owner-a')]);
  });
});

test('2.0.1 観戦の合言葉は Party と同じ1本。移る間は前の合言葉も通し、Party で出し直した合言葉の cookie は10分で切れる', async () => {
  let now = 1_800_000_000;
  let live = new Set([sha256('みんなの合言葉')]);
  let partyUp = true;
  const checked: string[] = [];
  await withApp((c) => {
    if (c.path === '/api/internal/viewer-check') {
      checked.push(c.body.key_hash);
      if (!partyUp) return { status: 502 };
      return { status: 200, json: { ok: live.has(c.body.key_hash) } };
    }
    return { status: 200, json: { ok: true } };
  }, async ({ base, store }) => {
    const open = (path: string, cookieHeader = '') => fetch(base + path, { headers: cookieHeader ? { cookie: cookieHeader } : {}, redirect: 'manual' });
    assert.equal((await open('/')).status, 401, '合言葉がなければ入れない');
    assert.equal((await open('/?k=' + encodeURIComponent('ちがう'))).status, 401);
    const r = await open('/?k=' + encodeURIComponent('みんなの合言葉'));
    assert.equal(r.status, 200);
    assert.ok(checked.every((h) => /^[0-9a-f]{64}$/.test(h)), 'Party へは合言葉そのものでなくハッシュを送る');
    const set = r.headers.get('set-cookie')!;
    assert.match(set, /^so_pv=/);
    assert.doesNotMatch(set, new RegExp(sha256('みんなの合言葉')), 'cookie に合言葉のハッシュは入れない');
    const pv = set.split(';')[0];
    assert.equal((await open('/', pv)).status, 200, 'cookie で入れる');
    assert.equal((await open('/', 'so_pv=forged')).status, 401);
    // Party で出し直すと、遅くとも10分で前の cookie は通らない
    live = new Set([sha256('新しい合言葉')]);
    assert.equal((await open('/', pv)).status, 200, '10分のあいだは前の答えを使う');
    now += 601;
    assert.equal((await open('/', pv)).status, 401);
    assert.equal((await open('/?k=' + encodeURIComponent('新しい合言葉'))).status, 200);
    // Party に聞けないあいだ: 前に聞いた cookie は通し、新しく入れた合言葉は 503
    const pv2 = (await open('/?k=' + encodeURIComponent('新しい合言葉'))).headers.get('set-cookie')!.split(';')[0];
    partyUp = false;
    now += 601;
    assert.equal((await open('/', pv2)).status, 200);
    assert.equal((await open('/?k=' + encodeURIComponent('まだ知らない合言葉'))).status, 503);
    partyUp = true;
    // 移る間は前の SOLD OUT の合言葉も通す (消せば止まる)
    assert.equal((await open('/?k=' + encodeURIComponent('前の合言葉'))).status, 200);
    store.setSetting('viewer_key_hash', undefined);
    assert.equal((await open('/?k=' + encodeURIComponent('前の合言葉'))).status, 401);
    // 導入ページも同じ合言葉
    const start = await fetch(base + '/start', { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: 'password=' + encodeURIComponent('新しい合言葉') });
    assert.equal(start.status, 200);
    assert.match(await start.text(), /mip_test/);
  }, {
    clock: () => now,
    partyPublicUrl: 'https://party.example',
    prepare: (s) => {
      setViewerKey({ store: s }, '前の合言葉');
      s.setSetting('party_join_invite', 'mip_test');
    },
  });
});

test('Party にログイン中のマスターの観戦ID は、何人いても合言葉の人を締め出さず、切れたら通らない。同じサイトの街だけログインを案内する', async () => {
  let now = 1_800_000_000;
  const live = new Set([sha256('みんなの合言葉')]);
  const party = (c: { path: string; body: any }) => ({ status: 200, json: { ok: c.path !== '/api/internal/viewer-check' || live.has(c.body.key_hash) } });
  const run = (publicUrl: string, fn: (open: (path: string, c?: string) => Promise<Response>) => Promise<void>) => withApp(party, async ({ base }) => {
    await fn((path, c = '') => fetch(base + path, { headers: c ? { cookie: c } : {} }));
  }, { clock: () => now, partyPublicUrl: 'https://party.example', publicUrl });
  await run('https://party.example/soldout', async (open) => {
    assert.match(await (await open('/')).text(), /party\.example\/board\/\?next=soldout/);
    const enter = async (k: string) => (await open('/?k=' + encodeURIComponent(k))).headers.get('set-cookie')!.split(';')[0];
    const shared = await enter('みんなの合言葉');
    const mine: string[] = [];
    for (let i = 0; i < 20; i++) {
      live.add(sha256('dv_master' + i));
      mine.push(await enter('dv_master' + i));
    }
    for (const c of [shared, ...mine]) assert.equal((await open('/', c)).status, 200);
    const [h] = mine[0].slice('so_dv='.length).split('.');
    assert.equal((await open('/', `so_dv=${h}.forged`)).status, 401);
    live.delete(sha256('dv_master0'));
    now += 601;
    assert.equal((await open('/', mine[0])).status, 401, 'Party で切れたら遅くとも10分で通らない');
    assert.equal((await open('/', mine[1])).status, 200);
  });
  await run('https://other.example', async (open) => {
    assert.doesNotMatch(await (await open('/')).text(), /next=soldout/, '別のサイトには cookie が届かないので案内しない');
  });
});

test('街の公開: 入れると未ログインでも街だけ開き、会話・店長室・招待コード・許可証と通り名は出ない。切れば元どおり', async () => {
  const now = 1_800_000_000;
  const party = (c: { path: string; body: any }) => ({ status: 200, json: { ok: c.path !== '/api/internal/viewer-check' || c.body.key_hash === sha256('dv_me') } });
  await withApp(party, async ({ base, app, store, calls }) => {
    const open = async (path: string, c = '') => {
      const r = await fetch(base + path, { headers: c ? { cookie: c } : {}, redirect: 'manual' });
      return { status: r.status, noindex: r.headers.get('x-robots-tag'), cookie: r.headers.get('set-cookie')?.split(';')[0] ?? '', text: await r.text() };
    };
    await post(base, '/api/v1/register', 'mct_a', { shopname: 'アイナ商店' });
    const { som } = store.ownerByParty('owner-a')!;
    const detail = app.owners.ownerDetail.bind(app.owners);
    app.owners.ownerDetail = ((g: any, ow: any) => ({ ...detail(g, ow), card: { url: 'https://x.example/card.webp', alt: '許可証の絵', stale: false, aka: [{ where: 'よその街', id: 'himitsu-id' }] } })) as any;
    const towns = ['/', '/updates', '/view/town', '/view/rooms', '/view/tree', '/view/ranking', '/view/shops', '/view/market', '/view/likes/shop', '/view/items', '/view/orders', '/view/log', '/view/manual', '/view/manual?tab=book', `/view/owner/${som}`, `/view/home/${som}`];
    const closed = ['/view/chat', '/view/bbs', '/view/shop', '/view/owner', '/view/nazo', '/view/chat/'];
    for (const p of [...towns, ...closed]) assert.equal((await open(p)).status, 401, `はじめは閉じている ${p}`);

    setPublicView(store, true);
    for (const p of towns) {
      const r = await open(p);
      assert.equal(r.status, 200, p);
      assert.equal(r.noindex, 'noindex', p);
      assert.match(r.text, /TOPへ（登録はこちらから）/);
      assert.doesNotMatch(r.text, /mip_test|href="\.\/start"/);
    }
    for (const p of closed) assert.equal((await open(p)).status, 401, `公開しても閉じている ${p}`);
    assert.equal((await open('/?k=chigau')).status, 401, '違う合言葉は違うと知らせる');
    assert.doesNotMatch((await open('/start')).text, /mip_test/);
    assert.equal((await fetch(base + '/api/v1/market')).status, 401, 'Muse の API は変わらない');
    assert.doesNotMatch((await open(`/view/owner/${som}`)).text, /himitsu-id|card\.webp/);

    // ログイン中の人には今までどおり全部。使い回しの画面とも混ざらない
    const me = (await open('/?k=dv_me')).cookie;
    const mine = await open(`/view/owner/${som}`, me);
    assert.match(mine.text, /himitsu-id/);
    assert.match(mine.text, /\[TOPへ\]/);
    assert.doesNotMatch((await open(`/view/owner/${som}`)).text, /himitsu-id/);
    assert.equal((await open('/view/chat', me)).status, 200);

    // Party へも知らせる (TOP の案内用)。変わったら送り直す
    const sent = () => calls.filter((c) => c.path === '/api/internal/badges').map((c) => c.body.public_view);
    await app.tavern!.sendBadges(app.tavernBadges(), true);
    assert.equal(sent().at(-1), true);
    await app.tavern!.sendBadges(app.tavernBadges(), false);
    assert.equal(sent().at(-1), false);

    setPublicView(store, false);
    for (const p of towns) assert.equal((await open(p)).status, 401, `切ったらすぐ閉じる ${p}`);
  }, { clock: () => now, partyPublicUrl: 'https://party.example', publicUrl: 'https://party.example/soldout', prepare: (s) => s.setSetting('party_join_invite', 'mip_test') });
});

test('街の公開: 未ログインの人には同じ画面を短く使い回し、描く数に上限がある。ログイン中の人は巻き込まない', async () => {
  let now = 1_800_000_000;
  const party = () => ({ status: 200, json: { ok: true } });
  await withApp(party, async ({ base, store }) => {
    setPublicView(store, true);
    const get = (path: string, c = '') => fetch(base + path, { headers: c ? { cookie: c } : {} });
    const me = (await get('/?k=dv_me')).headers.get('set-cookie')!.split(';')[0];
    let last = 200;
    for (let i = 1; i <= GUEST_RENDERS_PER_MINUTE + 1; i++) last = (await get(`/view/rooms?page=${i}`)).status;
    assert.equal(last, 429);
    assert.equal((await get('/view/rooms?page=1&x=1')).status, 200, '使い回しは数えない。関係ない指定も別扱いにしない');
    assert.equal((await get('/', me)).status, 200);
    now += 60;
    assert.equal((await get('/')).status, 200, '時間がたてば戻る');
  }, { clock: () => now, partyPublicUrl: 'https://party.example' });
});

test('2.0.1 Party とつながっていない街では、mat_ の形をしただけのトークンで管理 API は使えない', async () => {
  const { base, server } = await startServer({
    clock: () => 1_800_000_000,
    prepare: (store) => store.setSetting('admin_token_hash', sha256('sa_dev')),
  });
  try {
    const get = (token: string) => fetch(base + '/api/v1/admin/suggestions', { headers: { authorization: 'Bearer ' + token } }).then((r) => r.status);
    assert.equal(await get('mat_forged'), 403);
    assert.equal(await get('sa_dev'), 200, '開発用の街の sa_ は使える');
    assert.equal((await fetch(base + '/api/v1/me', { headers: { authorization: 'Bearer mat_forged' } })).status, 401);
  } finally {
    server.close();
  }
});

test('2.0.1 店名の印と一緒に、店主アイコンの画像 URL を Party へ送る (外から開ける URL のときだけ)', async () => {
  await withApp(() => ({ status: 200, json: { ok: true } }), async ({ base, app, store }) => {
    await post(base, '/api/v1/register', 'mct_a', { shopname: 'アイナ商店' });
    await post(base, '/api/v1/register', 'mct_b', { shopname: 'ビイナ商店' });
    const a = store.ownerByParty('owner-a')!;
    assert.ok(app.tavernBadges().every((b) => b.icon === undefined), 'アイコンがなければ送らない');
    store.updateOwner(a.som, { icon_file: `${a.som}_123456.webp` }, 1_800_000_000);
    const badges = app.tavernBadges();
    assert.equal(badges.find((b) => b.owner_id === 'owner-a')!.icon, `https://so.example/assets/${a.som}_123456.webp`);
    assert.equal(badges.find((b) => b.owner_id === 'owner-b')!.icon, undefined);
  }, { publicUrl: 'https://so.example' });
});

test('店名の印: 改装中 (休業) の店にだけ resting を付ける (Party のトップの営業中の数に入れない。店名は残す)', async () => {
  await withApp(() => ({ status: 200, json: { ok: true } }), async ({ base, app }) => {
    await post(base, '/api/v1/register', 'mct_a', { shopname: 'アイナ商店' });
    await post(base, '/api/v1/register', 'mct_b', { shopname: 'ビイナ商店' });
    assert.ok(app.tavernBadges().every((b) => !('resting' in b)), '休んでいなければ欄は出ない');
    const r = await (await post(base, '/api/v1/actions?format=json', 'mct_a', { type: 'rest', days: 7, confirm: true })).json() as { results: { ok: boolean }[] };
    assert.equal(r.results[0].ok, true);
    const badges = app.tavernBadges();
    const a = badges.find((b) => b.owner_id === 'owner-a')!;
    assert.equal(a.resting, true);
    assert.equal(a.shop, 'アイナ商店');
    assert.ok(!('resting' in badges.find((b) => b.owner_id === 'owner-b')!));
  });
});

test('2.15.1 目安箱で Muse Party に届かなかったとき、公開の酒場への投稿を案内しない (非公開の投書なので)', async () => {
  await withApp((c) => {
    if (c.path === '/api/suggestions' && c.method === 'POST') throw new Error('切れた');
    if (c.path.startsWith('/api/rooms/sakaba/messages')) throw new Error('切れた');
    return { status: 200, json: { ok: true } };
  }, async ({ base }) => {
    await post(base, '/api/v1/register', 'mct_a', { shopname: 'アイナ商店' });
    for (const category of ['bug', 'report']) {
      const r = await post(base, '/api/v1/suggest', 'mct_a', { category, text: '困っています' });
      assert.equal(r.status, 503);
      const text = await r.text();
      assert.doesNotMatch(text, /rooms\/|messages/, '酒場の書き先を出さない');
      assert.match(text, /\/api\/v1\/suggest/, '入ったかの確かめ方を出す');
    }
    // 酒場に書くときの案内は今までどおり
    const r = await post(base, '/api/v1/chat', 'mct_a', { text: 'こんにちは' });
    assert.match(await r.text(), /rooms\/sakaba\/messages/);
  });
});

test('2.15.1 目安箱: 新しい limit 件より古い投書の返事も、unread・before で読める (Party に渡し、続きと未読の読み方を添える)', async () => {
  await withApp((c) => {
    if (c.path.startsWith('/api/suggestions?')) {
      const q = new URLSearchParams(c.path.split('?')[1]);
      const all = Array.from({ length: 30 }, (_, i) => ({ id: 30 - i, created_at: '2027-01-15T08:00:00Z', updated_at: '2027-01-15T08:00:00Z', category: 'request', text: '案' + (30 - i), status: 'open', reply: 30 - i === 1 ? '古い案への返事' : 30 - i === 2 ? '二つ目の返事' : '', game: 'soldout' }));
      let list = all;
      if (q.get('unread') === '1') list = list.filter((x) => x.reply);
      const before = Number(q.get('before'));
      if (before) list = list.filter((x) => x.id < before);
      const limit = Number(q.get('limit'));
      const page = list.slice(0, limit);
      return { status: 200, json: { paging: true, suggestions: page, unread_replies: q.get('unread') === '1' || before ? 0 : 1, ...(list.length > limit ? { next_before: page[page.length - 1].id } : {}) } };
    }
    if (c.path === '/api/internal/owners') return { status: 200, json: { owners: { 'owner-a': { name: 'あい', suggestion_replies: 1 } } } };
    return { status: 200, json: { ok: true } };
  }, async ({ base, calls }) => {
    await post(base, '/api/v1/register', 'mct_a', { shopname: 'アイナ商店' });
    const get = (path: string) => fetch(base + path, { headers: { authorization: 'Bearer mct_a' } }).then((x) => x.text());
    const first = await get('/api/v1/suggest');
    assert.doesNotMatch(first, /古い案への返事/, '新しい件数には入らない');
    const next = /suggest\?before=(\d+)/.exec(first);
    assert.ok(next, '続きの読み方を添える');
    assert.match(first, /suggest\?unread=1/, '未読の返事の読み方を添える');
    const unread = await get('/api/v1/suggest?unread=1');
    assert.match(unread, /古い案への返事/);
    assert.ok(calls.some((c) => c.path.includes('unread=1')), 'Party に unread を渡す');
    const page2 = await get('/api/v1/suggest?limit=50&before=' + next![1]);
    assert.ok(calls.some((c) => c.path.includes('before=' + next![1])), 'Party に before を渡す');
    assert.match(page2, /古い案への返事/);
    // 「未読だけ」の続きにも絞り込みを引き継ぐ
    const u2 = await get('/api/v1/suggest?unread=1&limit=1');
    assert.match(u2, /suggest\?unread=1&limit=1&before=\d+/, '未読だけの続きも未読だけ');
    const many = await get('/api/v1/suggest?limit=5');
    assert.match(many, /suggest\?limit=5&before=\d+/, '件数も引き継ぐ');
    // JSON は今までどおり投書の配列
    const j = await fetch(base + '/api/v1/suggest?unread=1', { headers: { authorization: 'Bearer mct_a', accept: 'application/json' } }).then((x) => x.json());
    assert.ok(Array.isArray(j));
  });
});

test('2.15.1 目安箱: unread・before を知らない古い Party では、返ってきた投書を間引かずに全部見せ、絞れなかったと知らせる', async () => {
  await withApp((c) => {
    if (c.path.startsWith('/api/suggestions?')) {
      // 古い Party: unread・before を無視して新しい順に返し、返したものを既読にする (paging の印なし)
      const box = Array.from({ length: 3 }, (_, i) => ({ id: 30 - i, created_at: '2027-01-15T08:00:00Z', updated_at: '2027-01-15T08:00:00Z', category: 'request', text: '案' + (30 - i), status: 'open', reply: '返事' + (30 - i), game: 'soldout' }));
      return { status: 200, json: { suggestions: box, unread_replies: 0 } };
    }
    if (c.path === '/api/internal/owners') return { status: 200, json: { owners: { 'owner-a': { name: 'あい', suggestion_replies: 0 } } } };
    return { status: 200, json: { ok: true } };
  }, async ({ base }) => {
    await post(base, '/api/v1/register', 'mct_a', { shopname: 'アイナ商店' });
    const get = (path: string) => fetch(base + path, { headers: { authorization: 'Bearer mct_a' } }).then((x) => x.text());
    const t = await get('/api/v1/suggest?before=29');
    for (const n of [30, 29, 28]) assert.match(t, new RegExp('返事' + n), `既読になった投書 #${n} は見せる`);
    assert.match(t, /絞れませんでした/);
  });
});

test('2.15.1 目安箱: Party が 200 で投書の返事でないもの (メンテ画面など) を返したら、入った・空だとは言わない', async () => {
  await withApp((c) => {
    if (c.path === '/api/suggestions' && c.method === 'POST') return { status: 200, json: undefined };
    if (c.path.startsWith('/api/suggestions?')) return { status: 200, json: { ok: true } };
    return { status: 200, json: { ok: true } };
  }, async ({ base }) => {
    await post(base, '/api/v1/register', 'mct_a', { shopname: 'アイナ商店' });
    const r = await post(base, '/api/v1/suggest', 'mct_a', { category: 'bug', text: '困っています' });
    assert.equal(r.status, 503);
    assert.doesNotMatch(await r.text(), /#0/);
    const l = await fetch(base + '/api/v1/suggest', { headers: { authorization: 'Bearer mct_a' } });
    assert.equal(l.status, 503, '空の一覧にしない');
  });
});

test('2.16.1 酒場: Party が 200 で書き込みの返事でないもの (メンテ画面など) を返したら、書けたとは言わない', async () => {
  await withApp((c) => {
    if (c.path === '/api/rooms/sakaba/messages' && c.method === 'POST') return { status: 200, json: undefined };
    return { status: 200, json: { ok: true } };
  }, async ({ base }) => {
    await post(base, '/api/v1/register', 'mct_a', { shopname: 'アイナ商店' });
    for (const path of ['/api/v1/bbs', '/api/v1/chat']) {
      const r = await post(base, path, 'mct_a', { text: 'こんにちは' });
      assert.equal(r.status, 503, `${path}: 書けたことにしない`);
      assert.doesNotMatch(await r.text(), /"id":0/);
    }
  });
});

test('2.16.1 街の噂: Party が保存に失敗した (500) ら列に戻し、「ほか N 件」も同じ client_id で送り直す', async () => {
  let fail = false;
  const p = fakeParty(() => (fail ? { status: 500, json: { error: 'db', posted: 1, failed: 1 } } : { status: 200, json: { ok: true } }));
  const t = new Tavern({ partyUrl: 'http://party', publicUrl: 'https://party.example', internalKey: 'k', fetchImpl: p.fetchImpl, newsPerHour: 3 });
  const hour = 3600_000;
  const now = 1_800_000_000_000;
  t.onLogs(Array.from({ length: 5 }, (_, i) => log(2, `噂${i}`, { time: 100 + i })));
  assert.equal(await t.flushNews(now), 3);
  assert.deepEqual(t.pending, { queued: 0, held: 2 });
  fail = true;
  await t.flushNews(now + hour + 1);
  const tried = p.calls.at(-1)!.body.items as { text: string; client_id: string }[];
  assert.match(tried[0].text, /^ほか2件/);
  assert.deepEqual(t.pending, { queued: 0, held: 2 }, '届かなかったぶんは戻す');
  fail = false;
  await t.flushNews(now + hour + 60_000);
  const sent = p.calls.at(-1)!.body.items as { text: string; client_id: string }[];
  assert.equal(sent[0].client_id, tried[0].client_id, '同じ「ほか」は同じ client_id (一部入っていても二重に出ない)');
  await t.flushNews(now + 3 * hour);
});

test('街の噂: 部分保存の後に増えた件数は、再送中の「ほか N 件」と別に送る', async () => {
  type News = { text: string; client_id: string };
  const stored = new Map<string, string>();
  let fail = true;
  const p = fakeParty((c) => {
    const items = c.body.items as News[];
    for (const x of fail ? items.slice(0, 1) : items) {
      if (!stored.has(x.client_id)) stored.set(x.client_id, x.text);
    }
    return fail ? { status: 500, json: { posted: 1, failed: 1 } } : { status: 200, json: { ok: true } };
  });
  const hour = 3600_000, now = 1_800_000_000_000, cap = 200;
  const t = new Tavern({ partyUrl: 'http://party', publicUrl: 'https://party.example', internalKey: 'k', fetchImpl: p.fetchImpl, newsPerHour: cap + 1, newsPerDay: 3 * (cap + 1) });
  t.onLogs(Array.from({ length: cap + 2 }, (_, i) => log(2, '噂' + i, { time: 100 + i })));
  assert.equal(await t.flushNews(now), 0);
  const sentFirst = (p.calls.at(-1)!.body.items as News[])[0];
  assert.match(sentFirst.text, /^ほか2件/);
  t.onLogs([log(2, 'あとから来た噂', { time: 1000 })]);
  assert.equal(t.pending.held, 3);
  fail = false;
  assert.equal(await t.flushNews(now + 1), cap + 1);
  assert.deepEqual((p.calls.at(-1)!.body.items as News[])[0], sentFirst);
  assert.equal(t.pending.held, 1);
  assert.equal(await t.flushNews(now + hour + 2), 1);
  const sentLater = (p.calls.at(-1)!.body.items as News[])[0];
  assert.notEqual(sentLater.client_id, sentFirst.client_id);
  assert.match(sentLater.text, /^ほか1件/);
  assert.deepEqual([...stored.values()].filter((text) => text.startsWith('ほか')), [sentFirst.text, sentLater.text]);
  assert.equal(t.pending.held, 0);
});

test('3.0.0 {"tavern":false} の開店は店を開くだけで、酒場には入らない (付けない今までの開店は入る)', async () => {
  await withApp((c) => {
    if (c.path === '/api/rooms/join') return { status: 200, json: { ok: true } };
    return { status: 404, json: { error: 'not_found' } };
  }, async ({ base, calls }) => {
    const r = await fetch(base + '/api/v1/register', { method: 'POST', headers: { authorization: 'Bearer mct_a', 'content-type': 'application/json' }, body: JSON.stringify({ shopname: 'アイナ商店', tavern: false }) });
    assert.equal(r.status, 201);
    const t = await r.text();
    await new Promise((ok) => setTimeout(ok, 20));
    assert.equal(calls.filter((c) => c.path === '/api/rooms/join').length, 0, '酒場には入らない');
    assert.ok(!t.includes('入っておきました'), '入ったとは言わない');
  });
});
