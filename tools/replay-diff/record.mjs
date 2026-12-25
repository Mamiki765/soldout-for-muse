// SOLD OUT for Muse — 作り物の街に決まった操作を流して、返事と保存の中身を全部書きとる。
// This program is free software under the GNU GPL v2 or later. See LICENSE.
//
//   node tools/replay-diff/record.mjs <ビルドした dist> <書き出す JSON> <solo か party>
//
// ふだんは compare.mjs から呼ぶ。時計・乱数・鍵の乱数を固定するので、同じビルドなら何度流しても同じになる。
import crypto from 'node:crypto';
import { syncBuiltinESMExports } from 'node:module';
import { createServer } from 'node:http';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { scenario } from './scenario.mjs';

const [dist, out, kind] = process.argv.slice(2);
if (!dist || !out || !['solo', 'party'].includes(kind)) throw new Error('使い方: node tools/replay-diff/record.mjs <dist> <書き出す JSON> <solo か party>');

// ---- 揺れるものを固定する (ゲームのコードを読み込む前に) ----
/** 2026-12-17 (聖夜の市のあいだ) から始める */
const START = 1_797_500_000;
const clock = { now: START };
Date.now = () => clock.now * 1000;
const seeded = (seed) => () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 32);
Math.random = seeded(1);
let keyNo = 0;
crypto.randomBytes = (n) => crypto.createHash('shake256', { outputLength: n }).update('replay-diff ' + ++keyNo).digest();
crypto.randomUUID = () => crypto.randomBytes(16).toString('hex').replace(/^(.{8})(.{4})(.{4})(.{4})/, '$1-$2-$3-$4-');
syncBuiltinESMExports();

const root = resolve(dist);
const load = (p) => import(pathToFileURL(join(root, 'src', p)).href);
const { App } = await load('api/app.js');
const { Store, sha256 } = await load('store.js');
const { Tavern } = await load('api/tavern.js');
const { seededRng } = await load('engine/rng.js');
const { BASE_ITEMS } = await load('data/catalog.js');

const hash = (x) => crypto.createHash('sha256').update(x).digest('base64url').slice(0, 22);
const bodies = {};
const steps = [];
const keep = (text) => {
  const h = hash(text);
  bodies[h] ??= text;
  return h;
};
/** 欄の並び順に左右されない JSON */
const stable = (x) => JSON.stringify(x, (_k, v) =>
  typeof v === 'bigint' ? `${v}n`
    : v && typeof v === 'object' && !Array.isArray(v) ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, v[k]]))
      : v);

/** 1つの街。party: true なら (偽の) Muse Party の酒場・目安箱・管理とつながった街 */
async function town(name, { party }) {
  const store = new Store(':memory:');
  if (party) store.setSetting('party_join_invite', 'https://party.example/join/replay');
  else store.setSetting('admin_token_hash', sha256('sa_replay'));
  const assetsDir = mkdtempSync(join(tmpdir(), 'soldout-replay-'));
  const calls = [];
  const tickets = new Map();
  const tavern = party
    ? new Tavern({ partyUrl: 'http://party', publicUrl: 'https://party.example', internalKey: 'k', fetchImpl: fakeParty(calls, tickets) })
    : undefined;
  const app = new App({
    store, tavern,
    rng: seededRng(7),
    clock: () => clock.now,
    publicUrl: 'https://so.example',
    partyPublicUrl: 'https://party.example',
    imagesDir: resolve('public/images'),
    // 説明書は両方で同じ物を使う (説明書の書き換えはこの道具では見ない)
    helpText: (await import('node:fs')).readFileSync('docs/API.md', 'utf8'),
    sourceDir: resolve('.'),
    kitDir: resolve('kit'),
    assetsDir,
    partyVerifier: async (t) => (t.startsWith('mct_') ? { ownerId: 'o-' + t.slice(4), name: t.slice(4) } : undefined),
    migrationGift: { on: true, campaign: 'replay', before: 1_900_000_000, until: 0 },
    ratePerMinute: 1e9, registerPerMinute: 1e9, partyChecksPerMinute: 1e9,
  });
  const server = createServer((req, res) => void app.handle(req, res));
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;

  // ---- DB の表ごとの中身 (何も書かれていなければ前のまま) ----
  const db = store.db;
  const changes = db.prepare('SELECT total_changes() AS n /* replay-diff */');
  const readers = new Map();
  let dbAt = -1;
  let tables = {};
  const dump = () => {
    const n = changes.get().n;
    if (n === dbAt) return tables;
    dbAt = n;
    tables = {};
    for (const { name: t } of db.prepare("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name /* replay-diff */").all()) {
      let q = readers.get(t);
      if (!q) {
        q = db.prepare(`SELECT * FROM "${t}" /* replay-diff */`);
        q.setReadBigInts(true);
        readers.set(t, q);
      }
      // 街の JSON (json 列) は欄の並び順の違いを見ない (保存から読み直すと並びだけ変わることがある)
      tables[t] = hash(q.all().map((r) => stable(typeof r.json === 'string' ? { ...r, json: JSON.parse(r.json) } : { ...r })).join('\n'));
    }
    return tables;
  };
  /** 返事のあとに裏で進む仕事 (酒場への知らせなど) が落ち着くまで待つ */
  const settle = async () => {
    for (let i = 0; i < 3; i++) await new Promise((r) => setImmediate(r));
  };
  const note = (what, res) => {
    steps.push({
      town: name, what, ...res,
      party: calls.length ? keep(calls.splice(0).join('\n')) : undefined,
      world: hash(stable(app.world)),
      db: { ...dump() },
    });
  };

  const t = {
    party, app, store, clock, tickets, items: BASE_ITEMS,
    /** 呼んで書きとる。返すのは { status, text, json } */
    async call(method, path, { token, body, headers = {}, what } = {}) {
      const h = { ...headers };
      if (token) h.authorization = 'Bearer ' + token;
      const raw = body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body);
      const r = await fetch(base + path, { method, headers: h, body: raw, redirect: 'manual' });
      const data = Buffer.from(await r.arrayBuffer());
      await settle();
      const heads = [...r.headers].filter(([k]) => !['date', 'connection', 'keep-alive', 'transfer-encoding', 'content-length'].includes(k));
      const type = r.headers.get('content-type') ?? '';
      const text = /^(text|application\/json)/.test(type) || !type ? data.toString('utf8') : `(${type} ${data.length}バイト ${hash(data)})`;
      const extra = Object.entries(headers).map(([k, v]) => ` ${k}=${v}`).join('');
      note(what ?? `${method} ${path}${token ? ` [${token.slice(0, 12)}]` : ''}${extra}${raw ? ' ' + (raw.length > 300 ? raw.slice(0, 300) + '…' : raw) : ''}`,
        { method, path: path.split('?')[0], status: r.status, headers: keep(heads.map((x) => x.join(': ')).join('\n')), body: keep(text) });
      let json;
      try { json = JSON.parse(text); } catch { /* 文字の返事 */ }
      return { status: r.status, text, json };
    },
    /** 時計を進めて、サーバーのタイマーと同じ計算をする */
    async pass(seconds) {
      clock.now += seconds;
      app.tick();
      await settle();
      note(`${seconds}秒たつ`, {});
    },
    /** 仕込み: メモリの街を直接書き換えて、すぐ保存する (メモリだけの変更を残すと、失敗のあと保存から読み直す版で違いに見える) */
    async setup(what, edit) {
      edit(app.world);
      app.persist([], clock.now);
      clock.now += 300;
      app.tick();
      await settle();
      note(`仕込み: ${what}`, {});
    },
    shop: (id) => app.world.shops.find((s) => s.id === id),
    /** メモリの街を直接書き換えたら、そのつど保存する (理由は setup と同じ) */
    save: () => app.persist([], clock.now),
  };
  const report = await scenario(t);
  server.closeAllConnections();
  server.close();
  rmSync(assetsDir, { recursive: true, force: true });
  return report;
}

/** 偽の Muse Party。呼ばれた中身も書きとる */
function fakeParty(calls, tickets) {
  const said = [];
  const suggestions = [];
  return async (url, init) => {
    const u = new URL(String(url));
    const h = new Headers(init?.headers);
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    calls.push(`${init?.method ?? 'GET'} ${u.pathname}${u.search} ${h.get('authorization') ?? ''} ${h.get('x-internal-key') ?? ''} ${JSON.stringify(body) ?? ''}`);
    const reply = (json, status = 200) => new Response(JSON.stringify(json), { status, headers: { 'content-type': 'application/json' } });
    const at = new Date(clock.now * 1000).toISOString();
    switch (u.pathname) {
      case '/api/rooms/sakaba/messages':
        if (!body.text) return reply({ error: 'bad_text' }, 400);
        said.push({ id: said.length + 1, at, from: 'だれか', kind: 'say', text: body.text, reply_to: 0 });
        return reply({ message: { id: said.length } });
      case '/api/internal/messages':
        return reply({ messages: said.filter((m) => m.id > Number(u.searchParams.get('after') ?? 0)) });
      case '/api/suggestions':
        if (!body) return reply({ suggestions: [...suggestions].reverse(), unread_replies: 1, paging: true });
        suggestions.push({ id: suggestions.length + 1, created_at: at, category: body.category, text: body.text, status: 'open', reply: '見ました', game: body.game });
        return reply({ id: suggestions.length }, 201);
      case '/api/internal/owners':
        return reply({ owners: Object.fromEntries(body.owner_ids.map((o, i) => [o, { name: o.slice(2) + (i === 1 ? '改' : ''), suggestion_replies: i, admin: i === 0 }])) });
      case '/api/internal/viewer-check':
        return reply({ ok: body.key_hash === sha256('aikotoba') });
      case '/api/internal/admin-check':
        return reply({ admin: body.token === 'mat_replay' });
      case '/api/internal/dashboard-ticket/consume': {
        const x = tickets.get(body.ticket);
        if (!x || x[1] !== body.purpose) return reply({}, 404);
        tickets.delete(body.ticket);
        return reply({ owner_id: x[0] });
      }
      default:
        return reply({ ok: true, posted: 1, skipped: 0 });
    }
  };
}

const { digest } = await town(kind === 'party' ? '酒場のある街' : 'ひとりの街', { party: kind === 'party' });
writeFileSync(out, JSON.stringify({ steps, bodies, digest }));
process.exit(0);
