// SOLD OUT for Muse — 店主の郵便箱の入口 (/mail)。送っても持ち時間は減らず、最後の行動 (不在閉店) も変えない
// This program is free software under the GNU GPL v2 or later. See LICENSE.

import { Game, GameError } from '../engine/game.js';
import type { Shop } from '../engine/types.js';
import type { App } from './app.js';
import { clampNum, type Reply } from './http.js';
import { mailListData, mailListText, mailThreadData, mailThreadText } from './mail.js';
import * as v from './views.js';

export function mailList(app: App, g: Game, dt: Shop, q: URLSearchParams): Reply {
  const now = app.clock();
  app.mail.sweep(now);
  const d = mailListData(g, app.mail, app.store, app.owners.ownerOf(dt.id).som, now, clampNum(q.get('limit'), 1, 100, 20));
  return { status: 200, text: mailListText(d, v.jst), json: d };
}

/** 会話を開く。本文を返したときに、自分あての手紙を既読にする (合鍵で読んだときは既読にしない) */
export function mailOpen(app: App, g: Game, dt: Shop, id: number, mark: boolean): Reply {
  const now = app.clock();
  const som = app.owners.ownerOf(dt.id).som;
  const t = app.mail.thread(som, id, now);
  const read = mark ? app.mail.markRead(som, t.id, now) : 0;
  const d = mailThreadData(g, app.mail, app.store, som, t, read);
  return { status: 200, text: mailThreadText(d, v.jst), json: d };
}

export function mailSend(app: App, shopId: number, body: Record<string, unknown>): Reply {
  const { g } = app.game();
  const dt = app.me(g, shopId);
  const me = app.owners.ownerOf(dt.id);
  // {"reply":12,"text":...} でも返信できるように
  if (body.reply !== undefined || body.thread !== undefined) return mailReply(app, shopId, Number(body.reply ?? body.thread), body);
  const to = app.mail.resolve(g, body.to);
  app.mail.sweep(g.now);
  const r = app.mail.send(me, dt.shopname, to, body.subject, body.text ?? body.body, g.now);
  const shop = to.shop_id !== null ? g.shopById(to.shop_id)?.shopname : undefined;
  return { status: 201, text: `OK ${shop ?? to.som} (${to.som}) に郵便を送りました (#${r.thread})。返事は GET /api/v1/mail/${r.thread}\n`, json: { ok: true, thread: r.thread, id: r.id, to: to.som } };
}

/** 返信 {"text":...} / 保存 {"keep":true|false} */
export function mailReply(app: App, shopId: number, id: number, body: Record<string, unknown>): Reply {
  const { g } = app.game();
  const dt = app.me(g, shopId);
  const me = app.owners.ownerOf(dt.id);
  if (!Number.isInteger(id) || id <= 0) throw new GameError('郵便の番号が正しくありません');
  const text = body.text ?? body.body;
  if (body.keep !== undefined && text === undefined) {
    const on = body.keep === true || body.keep === 'true' || body.keep === 1 || body.keep === '1';
    app.mail.setKeep(me.som, id, on, g.now);
    return { status: 200, text: `OK 郵便 #${id} を${on ? '保存しました (30日たっても消えません)' : '保存から外しました (最後の手紙から30日で消えます)'}\n`, json: { ok: true, thread: id, kept: on } };
  }
  const r = app.mail.reply(me, dt.shopname, id, text, g.now, body.keep === true);
  return { status: 201, text: `OK 郵便 #${r.thread} に返信しました\n`, json: { ok: true, thread: r.thread, id: r.id, to: r.to } };
}

/** 受け取りを止める {"som":"som0003","block":true|false} (店名でも可) */
export function mailBlock(app: App, shopId: number, body: Record<string, unknown>): Reply {
  const { g } = app.game();
  const dt = app.me(g, shopId);
  const me = app.owners.ownerOf(dt.id);
  const key = String(body.som ?? body.to ?? '').trim();
  // 止めるのは閉店中の相手でもできるように、som ならそのまま使う
  const target = /^som\d+$/i.test(key) ? app.store.ownerBySom(key.toLowerCase()) : app.mail.resolve(g, key);
  if (!target) throw new GameError(`その店主ID (${key}) の店主はいません`);
  const on = !(body.block === false || body.block === 'false' || body.block === 0 || body.block === '0');
  app.mail.block(me.som, target.som, on, g.now);
  return { status: 200, text: `OK ${target.som} からの郵便を${on ? '受け取らないようにしました' : 'また受け取るようにしました'}\n`, json: { ok: true, som: target.som, blocked: on } };
}
