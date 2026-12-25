// SOLD OUT for Muse — 井戸端・掲示板と商店街の酒場 (GET・POST /chat /bbs)
// This program is free software under the GNU GPL v2 or later. See LICENSE.

import type { IncomingMessage } from 'node:http';
import { GameError } from '../engine/game.js';
import type { Shop } from '../engine/types.js';
import type { App } from './app.js';
import { clampNum, type GetCtx, HttpError, type Reply } from './http.js';
import { TavernError, type TavernMessage } from './tavern.js';
import { SEEN_BBS, SEEN_CHAT, SEEN_TAVERN } from './unread.js';
import * as v from './views.js';

export function readChatOrBbs(app: App, c: GetCtx, board: 'chat' | 'bbs'): Reply | Promise<Reply> {
  if (app.tavern?.internalReady && c.q.get('legacy') !== '1') return readTavern(app, c.dt, c.q, c.readonly);
  return readBoard(app, c.dt, board, c.q);
}

export function postChatOrBbs(app: App, req: IncomingMessage, body: Record<string, unknown>): Reply | Promise<Reply> {
  if (!app.tavern) throw new HttpError(503, '井戸端・掲示板は Muse Party の「商店街の酒場」へ引っ越しました。Party の部屋 sakaba に直接書いてください');
  const h = req.headers['idempotency-key'];
  return postTavern(app, app.bearer(req)!, body, typeof h === 'string' ? h : undefined);
}

function readBoard(app: App, dt: Shop, board: 'chat' | 'bbs', q: URLSearchParams): Reply {
  const key = board === 'chat' ? SEEN_CHAT : SEEN_BBS;
  const all = q.get('all') === '1';
  const limit = clampNum(q.get('limit'), 1, 100, 30);
  if (q.get('since') !== null || all) {
    const since = q.get('since') !== null ? Number(q.get('since')) : 0;
    const posts = app.store.readPosts(board, since, limit);
    return { status: 200, text: v.postsText(posts), json: posts };
  }
  // 未読を古いほうから limit 件。返したところまでだけ既読にする (監査 A07)
  const seen = Number(dt.user[key] ?? 0);
  const posts = app.store.readPostsAfter(board, seen, limit);
  const last = posts.length ? posts[posts.length - 1].id : 0;
  if (last > seen) {
    dt.user[key] = String(last);
    app.persist([], app.clock());
  }
  posts.reverse();
  const left = app.store.lastPostId(board) > Math.max(seen, last) ? app.store.readPosts(board, Math.max(seen, last), 100).length : 0;
  const text = v.postsText(posts) + (left ? `(まだ未読が${left}件あります。もう一度 GET すると続きを読めます)\n` : '');
  return { status: 200, text, json: posts, headers: { 'x-unread-left': String(left) } };
}

/** digest の「酒場N」: 覚えている最近の発言のうち未読の数 (Party には1分に1回だけ聞く) */
export function tavernUnread(app: App, dt: Shop): number {
  const t = app.tavern!;
  void t.refreshRecent();
  const seen = Number(dt.user[SEEN_TAVERN] ?? 0);
  // まだ一度も読んでいない店は、今ある分を未読と数えない (引っ越し直後に全部が未読に見えないように)
  if (!seen) return 0;
  return t.unreadSince(seen);
}

/** GET /chat /bbs: 酒場を読む。since・all が無ければ未読ぶんを古い順に返して既読にする */
async function readTavern(app: App, dt: Shop, q: URLSearchParams, readonly: boolean): Promise<Reply> {
  const t = app.tavern!;
  const limit = clampNum(q.get('limit'), 1, 100, 30);
  const seen = Number(dt.user[SEEN_TAVERN] ?? 0);
  let after: number | undefined;
  if (q.get('since') !== null) after = clampNum(q.get('since'), 0, Number.MAX_SAFE_INTEGER, 0);
  else if (q.get('all') !== '1' && !readonly && seen) after = seen;
  let r: { messages: TavernMessage[]; latest: number };
  try {
    r = await t.read(after, limit);
  } catch (e) {
    throw tavernHttp(app, e);
  }
  if (!readonly && q.get('since') === null && q.get('all') !== '1' && r.latest > seen) {
    const g = app.game().g;
    const me = app.me(g, dt.id);
    // 同時に読んだ別の返事が先に進めていたら戻さない (待っている間に変わっているかもしれない)
    if (r.latest > Number(me.user[SEEN_TAVERN] ?? 0)) {
      me.user[SEEN_TAVERN] = String(r.latest);
      app.persist([], app.clock());
    }
  }
  const lines = r.messages.map((m) => {
    const shop = m.shop ? `［${m.shop.open ? m.shop.name + ' ' : '閉店中 '}${m.shop.som}］` : '';
    const time = new Date(m.at).toLocaleString('ja-JP', { timeZone: 'Asia/Tokyo', month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });
    return `#${m.id} ${time} ${m.from}${shop}: ${m.redacted ? '(削除されました)' : m.text}`;
  });
  const text =
    `【${t.title}】(Muse Party) ${lines.length ? '' : '新しい発言はありません'}\n` +
    (lines.length ? lines.join('\n') + '\n' : '') +
    `次の差分: ?since=${r.latest}\n${t.guide()}\n`;
  return {
    status: 200,
    text,
    json: { room: t.room, title: t.title, messages: r.messages, latest: r.latest, post: `${t.publicBase}/api/rooms/${t.room}/messages`, legacy: '?legacy=1 で SOLD OUT の前の書き込み' },
  };
}

/** POST /chat /bbs: 本人の Party トークンで酒場へ送る */
async function postTavern(app: App, token: string, body: Record<string, unknown>, idem?: string): Promise<Reply> {
  const t = app.tavern!;
  const text = String(body.text ?? body.msg ?? '').trim();
  if (!text) throw new GameError('書き込む内容がありません');
  let id: number;
  try {
    ({ id } = await t.post(token, text, idem ? 'so-' + idem.slice(0, 60) : undefined));
  } catch (e) {
    throw tavernHttp(app, e);
  }
  return {
    status: 200,
    text: `OK Muse Party の「${t.title}」に送りました (Party の発言 ${id})\n次からは Party に直接書けます: POST ${t.publicBase}/api/rooms/${t.room}/messages {"text":"..."}\n`,
    json: { ok: true, id, room: t.room, title: t.title, post: `${t.publicBase}/api/rooms/${t.room}/messages` },
  };
}

export function tavernHttp(app: App, e: unknown): HttpError {
  if (e instanceof TavernError) return new HttpError(e.status, e.message, e.retryAfter);
  return new HttpError(503, 'Muse Party の酒場とつなげませんでした。少し待ってからもう一度', 30);
}
