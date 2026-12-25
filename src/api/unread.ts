// SOLD OUT for Muse — 既読の位置と未読の数え方 (既読の位置はサーバーが店の user に覚えておく)、出来事 (GET /log)
// This program is free software under the GNU GPL v2 or later. See LICENSE.

import type { Shop } from '../engine/types.js';
import type { App } from './app.js';
import { clampNum, type Reply } from './http.js';
import { tavernUnread } from './tavern-routes.js';
import * as v from './views.js';

const SEEN_LOG = '_api_seen_log';
/** 出来事の既読の位置を、自分の記録と街の記録で別に持つ (無ければ SEEN_LOG から始める。監査 A07) */
const SEEN_LOG_ME = '_api_seen_log_me';
const SEEN_LOG_TOWN = '_api_seen_log_town';
export const SEEN_CHAT = '_api_seen_chat';
export const SEEN_BBS = '_api_seen_bbs';
/** 商店街の酒場 (Party) の既読の位置。Party の発言番号 (1.8.0) */
export const SEEN_TAVERN = '_api_seen_tavern';
export const SEEN_SUGGEST = '_api_seen_suggest';

/** 出来事の既読の位置 (自分 / 街) */
function seenLog(app: App, dt: Shop): { me: number; town: number } {
  const base = Number(dt.user[SEEN_LOG] ?? 0);
  return { me: Number(dt.user[SEEN_LOG_ME] ?? base), town: Number(dt.user[SEEN_LOG_TOWN] ?? base) };
}

export function unreadCounts(app: App, dt: Shop): v.DigestInput {
  const seen = seenLog(app, dt);
  return {
    newMine: app.store.countLogsSince(dt.id, seen.me, 'me'),
    newTown: app.store.countLogsSince(dt.id, seen.town, 'town'),
    newChat: app.tavern?.internalReady
      ? tavernUnread(app, dt)
      : countAbove(app.store.lastPostId('chat'), Number(dt.user[SEEN_CHAT] ?? 0), () => app.store.readPosts('chat', Number(dt.user[SEEN_CHAT] ?? 0), 100).length),
    newReplies: app.tavern?.internalReady ? app.partyRepliesOf(dt.id) : app.store.countSuggestionUpdates(dt.id, Number(dt.user[SEEN_SUGGEST] ?? 0)),
    newBbs: app.tavern?.internalReady ? 0 : countAbove(app.store.lastPostId('bbs'), Number(dt.user[SEEN_BBS] ?? 0), () => app.store.readPosts('bbs', Number(dt.user[SEEN_BBS] ?? 0), 100).length),
    ...mailUnread(app, dt.id),
  };
}

/** 郵便の未読 (digest の新着と peek の mail で同じものを数える) */
export function mailUnread(app: App, shopId: number): { newMail: number; mailFrom: string[]; mailLatest: number } {
  const ow = app.store.ownerByShop(shopId);
  if (!ow) return { newMail: 0, mailFrom: [], mailLatest: 0 };
  const u = app.mail.unread(ow.som, app.clock());
  return { newMail: u.count, mailFrom: u.from, mailLatest: u.latest };
}

/**
 * 出来事。since も all も無ければ未読ぶんを返して既読にする。
 * 未読が limit より多いときは古いほうから limit 件を返し、返したところまでだけ既読にする
 * (絞り込み・件数で返さなかった記録まで既読にしない。続きはもう一度 GET すれば読める。監査 A07)
 */
export function readLog(app: App, dt: Shop, q: URLSearchParams, readonly: boolean): Reply {
  const scope = (['me', 'town', 'all'].includes(q.get('scope') ?? '') ? q.get('scope') : 'all') as 'me' | 'town' | 'all';
  const all = q.get('all') === '1';
  // 2.12.1: use の実行も1行ずつ残すので、頼めば1回に 500 まで読めるようにする (既定の件数は変えない。読む量が増えないように)
  const limit = clampNum(q.get('limit'), 1, 500, all ? 30 : 50);
  if (readonly || q.get('since') !== null || all) {
    const since = q.get('since') !== null ? Number(q.get('since')) : 0;
    const logs = app.store.readLogs(dt.id, { since, limit, scope });
    return { status: 200, text: v.logText(logs), json: logs };
  }
  const seen = seenLog(app, dt);
  const logs = app.store.readUnreadLogs(dt.id, seen.me, seen.town, scope, limit);
  const last = logs.length ? logs[logs.length - 1].id : 0;
  let changed = false;
  if (last && scope !== 'town' && last > seen.me) {
    dt.user[SEEN_LOG_ME] = String(last);
    // 出来事は同じ秒に複数積まれるので、最後に積んだ分に既読が届いたかを通し番号で比べる
    const autoLogId = dt.autounread?.lastLogId;
    if (autoLogId !== undefined && last >= autoLogId) delete dt.autounread;
    changed = true;
  }
  if (last && scope !== 'me' && last > seen.town) {
    dt.user[SEEN_LOG_TOWN] = String(last);
    changed = true;
  }
  if (changed) {
    dt.user[SEEN_LOG] = String(Math.min(Number(dt.user[SEEN_LOG_ME] ?? seen.me), Number(dt.user[SEEN_LOG_TOWN] ?? seen.town)));
    app.persist([], app.clock());
  }
  // 表示はこれまでどおり新しい順
  logs.reverse();
  const after = seenLog(app, dt);
  const left = (scope !== 'town' ? app.store.countLogsSince(dt.id, after.me, 'me') : 0) + (scope !== 'me' ? app.store.countLogsSince(dt.id, after.town, 'town') : 0);
  // 未読は古い順に返すので、長く読んでいないと街の記録が何日も前から始まる (アンケート2回目「街のログが数日遅れて見える」)。
  // 続きがあるときは、いまの出来事だけ見る書き方も添える (既読の進め方は変えない)
  const latest = scope === 'me' ? '' : ` いまの出来事だけ見るなら ?scope=${scope === 'town' ? 'town' : 'all'}&all=1 (既読にはなりません)`;
  const text = v.logText(logs) + (left ? `(まだ未読が${left}件あります。古い順に返しています。もう一度 GET すると続きを読めます。${latest})\n` : '');
  return { status: 200, text, json: logs, headers: { 'x-unread-left': String(left) } };
}

function countAbove(last: number, seen: number, count: () => number): number {
  return last > seen ? count() : 0;
}
