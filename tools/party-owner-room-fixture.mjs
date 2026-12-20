// 明示起動でだけ使う Party→SO の結合試験。通常の SOLD OUT サーバーには登録しない。
// :memory: の合成店舗と 127.0.0.1 だけで動き、本番DB・認証情報・ネットワーク設定には触れない。
// This program is free software under the GNU GPL v2 or later. See LICENSE.

import { timingSafeEqual } from 'node:crypto';
import { createServer } from 'node:http';
import { Store } from '../dist/src/store.js';
import { MAX_ITEM } from '../dist/src/data/catalog.js';
import { DEFAULT_CONFIG } from '../dist/src/config.js';
import { newShop, newWorld } from '../dist/src/engine/types.js';
import { renderPartyOwnerRoom } from '../dist/src/api/viewer.js';

const ENV = process.env;
const PART = '/api/internal/entry/soldout/consume';
const READ = '/internal/owner-room/read';
const keyFormat = /^(?:fixture-[A-Za-z0-9_-]{16,80}|[A-Za-z0-9_-]{43})$/;
const ticketFormat = /^[A-Za-z0-9_-]{43}$/;
const callKey = ENV.SO_FIXTURE_PARTY_CALL_KEY;
const consumeKey = ENV.SO_FIXTURE_CONSUME_KEY;
const party = new URL(ENV.SO_FIXTURE_PARTY_URL ?? 'http://invalid.invalid');
const ownerIds = JSON.parse(ENV.SO_FIXTURE_OWNER_IDS ?? 'null');
function isOwnerId(s) { return typeof s === 'string' && /^[A-Za-z0-9_-]{1,100}$/.test(s); }
if (ENV.NODE_ENV === 'production' || party.protocol !== 'http:' || party.hostname !== '127.0.0.1'
    || !party.port || party.pathname !== '/' || party.search || party.hash || party.username || party.password
    || !callKey || !consumeKey || !keyFormat.test(callKey) || !keyFormat.test(consumeKey) || callKey === consumeKey
    || !Array.isArray(ownerIds) || ownerIds.length !== 2 || !ownerIds.every(isOwnerId) || ownerIds[0] === ownerIds[1]) {
  throw new Error('loopback Party URL, two fixture keys and two distinct fixture owner IDs required');
}

const store = new Store(':memory:');
const now = Math.floor(Date.now() / 1000);
const world = newWorld(now, MAX_ITEM);
for (const [i, [shopname, money]] of [['青空書店', 123456], ['月見商店', 654321]].entries()) {
  const shop = newShop(world.nextid++, MAX_ITEM);
  Object.assign(shop, { shopname, money, status: 1, foundation: now, lastlogin: now, showcasecount: 1 });
  world.shops.push(shop);
  store.linkPartyOwner(ownerIds[i], shop.id, now);
  store.createOwner({ partyOwnerId: ownerIds[i], shopId: shop.id, name: ['そら', 'つき'][i], nameSource: 'party', now });
}
store.saveWorld(world, [], now, DEFAULT_CONFIG.logExpireTime);
// 試験中に SOLD OUT 側で書き込みが混ざったら、読取成功にしない。
store.db.exec('PRAGMA query_only = ON');
const expectedAuth = Buffer.from('Bearer ' + callKey);

function authorized(req) {
  const v = Buffer.from(req.headers.authorization ?? '');
  return v.length === expectedAuth.length && timingSafeEqual(v, expectedAuth);
}

function send(res, status, body, type = 'text/plain; charset=utf-8') {
  res.writeHead(status, {
    'content-type': type, 'cache-control': 'private, no-store', 'referrer-policy': 'no-referrer',
    'x-content-type-options': 'nosniff',
  });
  res.end(body);
}

/** 本文サイズを先に確認し、固定の券だけを読む。ID・用途・戻り先は本文から指定できない。 */
async function readTicket(req) {
  if (req.headers['content-type'] !== 'application/json') return null;
  const n = Number(req.headers['content-length']);
  if (!Number.isSafeInteger(n) || n < 1 || n > 256) return null;
  const chunks = [];
  for await (const c of req) chunks.push(c);
  const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  if (!body || typeof body !== 'object' || Object.keys(body).length !== 1 || typeof body.ticket !== 'string'
      || !ticketFormat.test(body.ticket)) return null;
  return body.ticket;
}

async function consume(ticket) {
  const r = await fetch(new URL(PART, party), {
    method: 'POST', signal: AbortSignal.timeout(2500), redirect: 'error',
    headers: { authorization: 'Bearer ' + consumeKey, 'content-type': 'application/json', accept: 'application/json' },
    body: JSON.stringify({ ticket, audience: 'soldout', purpose: 'owner-room/read' }),
  });
  if (r.status === 404) { await r.body?.cancel(); return null; }
  if (r.status !== 200 || !/^application\/json(?:;|$)/i.test(r.headers.get('content-type') ?? '')) {
    await r.body?.cancel();
    throw new Error('Party consume unavailable');
  }
  const body = await r.json();
  if (!body || typeof body !== 'object' || Object.keys(body).length !== 1 || !isOwnerId(body.owner_id)) {
    throw new Error('Party consume returned an invalid identity');
  }
  return { ownerId: body.owner_id };
}

const server = createServer({ maxHeaderSize: 2048, requestTimeout: 5000, headersTimeout: 5000 }, async (req, res) => {
  if (req.method !== 'POST' || req.url !== READ || !authorized(req) || req.headers.origin || req.headers.cookie) {
    return send(res, 404, '表示できません。');
  }
  let ticket;
  try { ticket = await readTicket(req); } catch { /* 一般的な404で閉じる */ }
  if (!ticket) return send(res, 404, '表示できません。');
  try {
    const view = await renderPartyOwnerRoom(store, () => consume(ticket));
    if (view.status === 200) return send(res, 200, view.html, 'text/html; charset=utf-8');
    if (view.status === 503) return send(res, 503, 'いまは本人確認ができません。');
    return send(res, 404, '表示できません。');
  } catch {
    return send(res, 503, 'いまはお店を表示できません。');
  }
});
server.listen(0, '127.0.0.1', () => console.log('READY http://127.0.0.1:' + server.address().port));
process.stdin.resume();
process.stdin.once('end', () => {
  server.close(() => store.close());
  server.closeAllConnections();
});
