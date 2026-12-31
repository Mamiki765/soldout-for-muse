// SOLD OUT for Muse — 店の行動 (POST /actions)。まとめ送り・送り直し・結果の返し方。行動ひとつずつは action-table.ts
// This program is free software under the GNU GPL v2 or later. See LICENSE.

import type { IncomingMessage } from 'node:http';
import * as act from '../engine/actions.js';
import { GameError } from '../engine/game.js';
import * as rest from '../engine/rest.js';
import * as tut from '../engine/tutorial.js';
import type { Shop } from '../engine/types.js';
import { actionType, doAction, isKnownAction } from './action-table.js';
import type { App } from './app.js';
import { keyUnconfirmed, mayNeedKeyConfirm, needsKeyConfirm, trashValue } from './confirm-key.js';
import { HttpError, type Reply } from './http.js';
import { requestRecord, saveRequestOnly, writeRequestRecord } from './request-record.js';
import { unreadCounts } from './unread.js';
import * as v from './views.js';

/** 一覧で送る行動の本文で読む欄 (2.6.0)。ほかの欄は読まないので、結果に一言添える */
const BATCH_KEYS = new Set(['actions', 'request_id', 'stop_on_error', 'digest']);

/** actions の外に置かれて読まなかった欄の一言。coupon_first はよくある書き方なので、設定の送り方を案内する */
function ignoredBatchNote(keys: string[]): string {
  const tips: string[] = [];
  if (keys.some((k) => /coupon/i.test(k))) tips.push('クーポンから先に使う設定は、行動のひとつとして {"type":"coupon","first":true} を送ります (店ごとに覚えます)');
  if (keys.includes('digest')) tips.push('"digest":false は actions の外 (request_id と同じ所) に書きます');
  return `(actions の外の欄 ${keys.join('・')} は読んでいません。${tips.length ? tips.join('。') + '。' : ''}行動ごとの指定は actions の中のそれぞれに書きます)`;
}

export async function actions(app: App, httpReq: IncomingMessage, shopId: number, body: Record<string, unknown>, wantJson: boolean, headerId?: string): Promise<Reply> {
  // 2.3.1 (アンケート2回目): 行動の一覧を actions 以外の欄 (list・commands など) に入れると、本文まるごとを
  // type の無い1件の行動と読んで「知らない行動です」になっていた。一覧らしき欄があれば、書き場所を案内して止める
  if (!Array.isArray(body.actions) && (body.type === undefined || body.type === null || body.type === '')) {
    const arrays = Object.keys(body).filter((k) => Array.isArray(body[k]));
    if (arrays.length) throw new HttpError(400, `行動の一覧は "actions" に入れてください (届いた一覧の欄: ${arrays.join('・')})。例: {"actions":[{"type":"use",...},{"type":"use",...}]}`);
    throw new HttpError(400, '行動の type がありません。1件なら {"type":"buy",...}、何件もなら {"actions":[{"type":...},...]} の形で送ってください');
  }
  const list = Array.isArray(body.actions) ? body.actions : [body];
  if (!list.length) throw new HttpError(400, 'actions が空です');
  if (list.length > 20) throw new HttpError(400, '1回に送れる行動は20件までです');
  // やり直せない行動があるなら、始める前に鍵を1回だけ確かめる (何件あっても1回)。途中で待つと、同じ送信の送り直しが間に入れてしまう。
  // 本当に要るかは、それぞれの行動の直前の様子で見る。確かめられていなければその行動だけを断り、前に済んだ行動は済んだまま、後の行動も続ける
  const held = await checkKeyFirst(app, httpReq, shopId, list);
  let trashed = 0;
  /**
   * cost (2.1.1): その行動で動いた時間とお金。time は使った秒 (クーポンの分も含む。増えたら負)、
   * coupon はそのうちクーポンから使った秒、money は資金の増減 (円、払ったら負)。
   * left: 行動のあとの持ち時間 (待ち中は負) とクーポンの残り (秒)。失敗した行動には付かない
   */
  type Result = {
    ok: boolean; type: string; msg: string[]; confirm_with?: Record<string, unknown>;
    cost?: { time: number; coupon: number; money: number }; left?: { time: number; coupon: number };
  };
  const results: Result[] = [];
  // request_id (任意): 同じ id の送り直しは、済んだ行動をもう一度しない (監査 A05)
  const req = requestRecord(app, shopId, body, headerId);
  let start = 0;
  if (req?.rec) {
    results.push(...(req.rec.r as Result[]));

    start = req.rec.n;
    // 前の回が失敗で止まっていたら (stop_on_error)、続きもしない (前の回と同じ答えにする)
    if (req.rec.stopped) start = list.length;
  }
  const replayed = req?.rec ? Math.min(start, list.length) : 0;
  /** 済んだところまでを、その店の記録に書く (行動の保存と同じ保存に入る) */
  const note = (dt: Shop, n: number) => {
    if (req) writeRequestRecord(app, dt, req.id, req.hash, n, results, false);
  };
  for (let i = start; i < list.length; i++) {
    const a = (list[i] ?? {}) as Record<string, unknown>;
    // 文字か数でない type (オブジェクトなど) は知らない行動として1件ずつ NG にする (String で落ちて 500 にしない。2.6.2)
    const type = typeof a.type === 'string' ? a.type : typeof a.type === 'number' ? String(a.type) : a.type == null ? '' : '(文字ではない type)';
    try {
      trashed += app.runAction(shopId, (g, dt) => {
        const before = dt.item.slice();
        const jobBefore = dt.job;
        const t0 = { stock: g.stockTime(dt), coupon: g.couponTime(dt), money: dt.money };
        // 改装中 (休業) なら、再開できる時刻を過ぎていれば再開してから行う (1.1.0)
        const resolved = actionType(type);
        if (held && needsKeyConfirm(g, dt, resolved, a, trashed)) throw held;
        const trashing = trashValue(g, dt, resolved, a);
        const woke = isKnownAction(resolved) ? rest.restGuard(g, dt, resolved) : [];
        const m = [...woke, ...doAction(app, g, dt, type, a)];
        // 手引き: 成功した行動を記録して次の段へ (棚に並べた・使って何か得た・転職した)
        tut.onTutorialAction(g, dt, resolved, before, jobBefore);
        const left = { time: g.stockTime(dt), coupon: g.couponTime(dt) };
        const usedCoupon = t0.coupon - left.coupon;
        const cost = { time: t0.stock - left.time + usedCoupon, coupon: usedCoupon, money: dt.money - t0.money };
        results.push({ ok: true, type, msg: m, cost, left });
        note(dt, i + 1);
        return trashing;
      });
    } catch (e) {
      // runAction の中で入れた分は、巻き戻ったので取り消す
      if (results.length > i) results.length = i;
      if (e instanceof GameError && e.message.startsWith('確認:')) {
        // 確認待ち: そのまま送り直せる形を添える (confirm の書き方の揺れを防ぐ)
        const retry = { ...a, confirm: true };
        const msg = [e.message, '送り直し: ' + JSON.stringify(retry)];
        if (req) msg.push('確認して送り直すときは、新しい request_id を使ってください');
        results.push({ ok: false, type, msg, confirm_with: retry });
      } else if (e instanceof GameError || e instanceof HttpError) {
        const msg = [e.message];
        if (e === held && req) msg.push('同じ request_id では同じ答えを返します。送り直すときは、この行動だけを新しい request_id で送ってください');
        results.push({ ok: false, type, msg });
      } else throw e;
      // 失敗した行動も「済んだ」に数える (送り直しで同じ答えを返す。何も変わっていないので書くのは記録だけ)
      const stop = a.stop_on_error !== false && body.stop_on_error === true;
      if (req) saveRequestOnly(app, shopId, req.id, req.hash, i + 1, results, stop);
      if (stop) break;
    }
  }
  void wantJson;
  // "digest":false なら要約を添えず、行動の結果だけを短く返す (2.27.0、第3回アンケート)。JSON は digest の欄ごと無い (null は要約を作れなかったとき)
  const withDigest = body.digest !== false;
  let tail = '';
  let digest: unknown;
  // 行動はもう保存してある。添える digest を作るところで落ちても 500 にせず、行動の結果は返す
  // (前は保存のあとで落ちると「失敗」に見えて、実際は材料を使って品ができていることがあり得た。2.2.4、アンケート2回目)
  if (withDigest) try {
    const { g } = app.game();
    const dt = g.shopById(shopId);
    if (dt) {
      act.enterShop(g, dt, false);
      const ow = app.store.ownerByShop(dt.id);
      const d = v.digestData(g, dt, unreadCounts(app, dt), app.digestNotice(dt), app.lastPrices(), ow?.fairy_name);
      digest = d;
      tail = v.digestText(d);
    }
  } catch (e) {
    console.error(e);
    tail = '(行動は済みました。いまの状態の要約を作れなかったので、GET /api/v1/digest で確かめてください)\n';
    digest = null;
  }
  const head = replayed ? `(request_id ${req?.id}: 前に済んだ${replayed}件はもう一度せず、前の結果を返します)\n` : '';
  // 2.6.0 (アンケート2回目): 一覧で送るとき actions の外に置いた欄 (coupon_first など) は読まずに黙って捨てていた。
  // 行動はそのまま行い、読まなかった欄を一言添える (JSON は ignored)
  const ignored = Array.isArray(body.actions) ? Object.keys(body).filter((k) => !BATCH_KEYS.has(k)) : [];
  // 行動の中に coupon_first を書いても、その行動では読まない (設定は type coupon の行動で変える)
  for (const a of list) {
    if (a && typeof a === 'object' && (a as Record<string, unknown>).type !== 'coupon') {
      for (const k of Object.keys(a)) if ((/^coupon_?first$/i.test(k) || (k === 'digest' && a !== body)) && !ignored.includes(k)) ignored.push(k);
    }
  }
  const ignoredNote = ignored.length ? ignoredBatchNote(ignored) : '';
  const text = head + (ignoredNote ? ignoredNote + '\n' : '') + results.map((r) => `${r.ok ? 'OK' : 'NG'} ${r.type}: ${r.msg.join(' / ')}${timeTail(r)}`).join('\n') + '\n' + tail;
  return { status: 200, text, json: { results, ...(withDigest ? { digest } : {}), ...(req ? { request_id: req.id, replayed } : {}), ...(ignored.length ? { ignored: { keys: ignored, note: ignoredNote } } : {}) } };
}

/**
 * 始める前に、鍵を1回だけ確かめる (一覧に、確認の要る行動があるかもしれないときだけ)。
 * 返すのは、確かめられていないときに、確認の要る行動を断るためのエラー。確かめられたら undefined
 */
async function checkKeyFirst(app: App, req: IncomingMessage, shopId: number, list: unknown[]): Promise<HttpError | undefined> {
  const { g } = app.game();
  const dt = g.shopById(shopId);
  const typed = list.map((x) => {
    const a = (x ?? {}) as Record<string, unknown>;
    return { type: typeof a.type === 'string' ? actionType(a.type) : '', a };
  });
  if (!app.party || (dt && mayNeedKeyConfirm(g, dt, typed))) return app.confirmKey(req, shopId);
  return keyUnconfirmed(1); // 下見では要らなかった。途中で品が増えるなどして要るようになったら、送り直してもらう
}

/**
 * 行動の結果の行の末尾に足す時間の値札 (2.1.1)。時間が動かなかった行動には何も足さない。
 * 例: ` [時間1h00m・残り3h10m+券48h00m]`、待ちに入ったら `残り-0h40m(待ち)`
 */
function timeTail(r: { cost?: { time: number }; left?: { time: number; coupon: number } }): string {
  if (!r.cost || !r.left || !r.cost.time) return '';
  const used = r.cost.time > 0 ? `時間${v.dur(r.cost.time)}` : `時間+${v.dur(-r.cost.time)}`;
  const stock = r.left.time < 0 ? `-${v.dur(-r.left.time)}(待ち)` : v.dur(r.left.time);
  return ` [${used}・残り${stock}${r.left.coupon > 0 ? `+券${v.dur(r.left.coupon)}` : ''}]`;
}
