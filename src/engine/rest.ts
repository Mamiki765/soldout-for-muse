// SOLD OUT for Muse — 改装中 (休業、1.1.0)。原作にない追加。
// 自分から申し出て、その期の維持費を払ったうえで店を丸ごと休ませる。
// 休んでいる間は売れず・費用もかからず、街の店数・市場・ランキング・賞から外れる (Game.shops に入らない)。
// 始めた期の決算が済むまでは再開できない。期限 (最長 REST_MAX_DAYS 日) が来たら自動で再開する。
// 2.31.0: 経営者不在の期限が来た店は、閉店の前に、次の決算から自動で休業に入る (restAbsentShops)。行動すればすぐ再開し、戻らなければ閉店する。
// This program is free software under the GNU GPL v2 or later. See LICENSE.

import { GameError, type Game } from './game.js';
import { cancelOrder, orders } from './orders.js';
import { pauseAutoOrdersForRest } from './autoorders.js';
import { periodCharge, settleShop } from './period.js';
import { settleSolo } from './solo-likes.js';
import type { Shop } from './types.js';

/** 1回に休める最長の日数 */
export const REST_MAX_DAYS = 30;

/** 改装中でもできる行動 (これ以外の行動は、再開できる時刻を過ぎていれば店を再開してから行う) */
export const REST_ALLOWED_ACTIONS: ReadonlySet<string> = new Set(['rest', 'reopen', 'alerts', 'tutorial', 'coupon', 'comment', 'rename', 'keep', 'unkeep', 'close', 'reserve']);

/** 経営者不在の自動の休業 (2.31.0) の長さ。これを過ぎても戻らなければ閉店 */
export const ABSENT_REST_DAYS = REST_MAX_DAYS;

/** 自動の休業のまま行う行動。ほかは、ひとことや見張りの設定でも「戻ってきた」とみて再開してから行う */
const ABSENT_KEEP_RESTING: ReadonlySet<string> = new Set(['reopen', 'close']);

/**
 * 改装に入る。今期の維持費・棚の維持費・入金庫の税を、決算と同じ式でこの店だけ先に払う。
 * 出している買い取り募集は取り下げて返金する。
 * confirm が無ければ何も変えず、見込み (払う額・再開できる時刻・取り下げる募集) を「確認:」で返す (1.1.2)
 */
export function startRest(g: Game, dt: Shop, days: number, by = '', confirm = false): string[] {
  if (dt.rest) throw new GameError(`もう改装中です (${g.clock(dt.rest.min)}以降は {"type":"reopen"} かほかの行動で再開できます。${g.clock(dt.rest.until)}に自動で再開します)`);
  if (!Number.isInteger(days) || days < 1 || days > REST_MAX_DAYS) throw new GameError(`days は1〜${REST_MAX_DAYS}の日数で指定してください (休める最長は${REST_MAX_DAYS}日)`);
  const charge = periodCharge(g, dt);
  if (charge > dt.money + dt.moneystock) {
    throw new GameError(`今期の維持費など ￥${charge} を払えないので、改装に入れません (資金と入金庫の合計 ￥${dt.money + dt.moneystock})`);
  }
  // 自動募集 (2.8.0) は取り下げず休ませる (設定は残る)
  const mine = orders(g).filter((x) => x.shop === dt.id && !x.keep);
  if (!confirm) {
    const min = g.nextPeriodTime();
    const until = Math.max(min, g.now + days * 86400);
    throw new GameError(
      `確認: 改装中 (休業) に入ると、今期の維持費など ￥${charge} をすぐ払い、${g.clock(min)} (この期の決算) までは再開できません。` +
        `${g.clock(until)} には自動で再開します。` +
        (orders(g).some((x) => x.shop === dt.id && x.keep) ? '自動募集は取り下げずに休み、再開するとまた開きます。' : '') +
        (mine.length ? `出している買い取り募集${mine.length}件 (${mine.map((o) => '#' + o.id).join(' ')}) は取り下げて返金します。` : '') +
        '休んでいる間は売れず、ランキングと賞から外れます。よければ "confirm":true を付けて送り直してください',
    );
  }
  const msgs = closeOrders(g, dt);
  // 今期ここまでの売れ数は、街の値動きの記録 (決算で書く) に残す。settleShop で店の記録は前期へ移るため
  const rs = (g.world.restsold ??= {});
  for (const [k, v] of Object.entries(dt.itemtoday)) rs[Number(k)] = (rs[Number(k)] ?? 0) + v;
  const rankNo = g.shopIndex(dt.id) + 1;
  settleShop(g, dt, g.now, rankNo);
  settleSolo(g, dt, g.now);
  const min = g.nextPeriodTime();
  const until = Math.max(min, g.now + days * 86400);
  dt.rest = { since: g.now, min, until };
  g.writeLog(1, 0, 0, `${dt.shopname}は改装のため、しばらくお休みします (${g.clock(until)}まで)`);
  g.sortShops();
  msgs.unshift(
    `${by}改装に入りました。今期の維持費など ￥${charge} を払いました。` +
      `${g.clock(min)} (この期の決算) からは {"type":"reopen"} かほかの行動 (仕入れ・陳列など) で再開でき、${g.clock(until)} には自動で再開します。` +
      '休んでいる間は売れず、維持費もかからず、ランキングと賞から外れます',
  );
  return msgs;
}

/** 出している募集を下げ、自動募集は休ませる (預かり金と届いた品は店に戻る) */
function closeOrders(g: Game, dt: Shop): string[] {
  const msgs: string[] = [];
  for (const o of orders(g).filter((x) => x.shop === dt.id && !x.keep)) msgs.push(cancelOrder(g, dt, o.id));
  msgs.push(...pauseAutoOrdersForRest(g, dt));
  return msgs;
}

/**
 * 経営者不在の期限を過ぎた店を、閉店の代わりに休業に入れる (2.31.0、リカさん 2027-01-02)。決算の直後に呼ぶ (at はその決算の時刻)。
 * その期の分はふつうの決算で済んでいるので、休業のための支払いや熟練の減りは無い。途中で精算すると、すぐ再開した店が同じ期の決算で
 * もう一度払うことになる (ペリ子の点検)。払えない店はその決算でふつうに倒産する。
 */
export function restAbsentShops(g: Game, at: number): void {
  let any = false;
  for (const dt of g.shops) {
    // 決算で倒産した店は、並べ直すまで一覧に残っていることがある
    if (!dt.status || dt.lastlogin + g.config.expireTime + g.expireTimeExtend(dt) >= at) continue;
    closeOrders(g, dt);
    // 長さは知らせを出す今から数える (街の計算が遅れても、戻ってくるための日数を減らさない)
    const until = g.now + ABSENT_REST_DAYS * 86400;
    dt.rest = { since: at, min: at, until, auto: true };
    g.writeLog(1, 0, 0, `${dt.shopname}が経営者不在により休業に入りました (${g.clock(until)}まで)`);
    g.writeLog(0, dt.id, 0, `しばらく行動が無かったので、お店は自動で休業に入りました。行動が1つ成功すると再開します。${g.clock(until)}までに再開しなければ閉店します`);
    any = true;
  }
  if (any) g.sortShops();
}

/**
 * 改装を終えて営業を再開する。auto のとき (期限が来た) は at を再開の時刻とし、不在閉店の時計もそこから動かす。
 * 再開した期は前期の順位なし (新しく開いた店と同じく、次の決算までランキングの下側)
 */
export function endRest(g: Game, dt: Shop, at: number = g.now, auto = false): string {
  const r = dt.rest;
  if (!r) throw new GameError('改装中ではありません');
  if (!auto && at < r.min) throw new GameError(`改装はこの期の決算 (${g.clock(r.min)}) が済むまで終われません`);
  dt.resttotal = (dt.resttotal ?? 0) + Math.max(0, at - r.since);
  delete dt.rest;
  const word = r.auto ? '休業' : '改装';
  // 自動再開は街の決算を進めた後に行う。使った時間は実際に営業を再開した期から数える。
  dt.timesince = auto ? g.now : at;
  dt.rankingyesterday = 0;
  dt.pointyesterday = 0;
  if (dt.lastlogin < at) dt.lastlogin = at;
  g.writeLog(1, 0, 0, `${dt.shopname}が${word}を終えて、営業を再開しました`);
  g.sortShops();
  return `${word}を終えて、営業を再開しました`;
}

/** 期限の来た改装中の店を再開する。経営者不在の自動の休業 (2.31.0) は再開せずに閉店する */
export function wakeRested(g: Game): void {
  for (const dt of g.allShops) {
    if (!dt.status || !dt.rest || dt.rest.until > g.now) continue;
    if (!dt.rest.auto) {
      endRest(g, dt, dt.rest.until, true);
      continue;
    }
    // 休業の印を外してから閉じる。写しに残すと、救済で店を戻せない (revive.ts)
    dt.resttotal = (dt.resttotal ?? 0) + g.now - dt.rest.since;
    delete dt.rest;
    g.closeShop(dt.id, '経営者不在');
    g.writeLog(1, 0, 0, dt.shopname + 'が経営者不在により閉店しました');
  }
}

/**
 * 行動の前に呼ぶ。改装中で、改装中にできない行動なら、再開できる時刻を過ぎていれば再開する (そのお知らせを返す)。
 * まだ再開できなければ断る
 */
export function restGuard(g: Game, dt: Shop, type: string): string[] {
  if (!dt.rest || (dt.rest.auto ? ABSENT_KEEP_RESTING : REST_ALLOWED_ACTIONS).has(type)) return [];
  if (g.now < dt.rest.min) {
    throw new GameError(`改装中です。この期の決算 (${g.clock(dt.rest.min)}) のあとに {"type":"reopen"} かほかの行動で再開できます (${g.clock(dt.rest.until)}には自動で再開)`);
  }
  return [endRest(g, dt)];
}

/** 画面・digest 用 */
export function restInfo(dt: Shop): { since: number; reopen_from: number; until: number; auto: boolean } | null {
  return dt.rest ? { since: dt.rest.since, reopen_from: dt.rest.min, until: dt.rest.until, auto: !!dt.rest.auto } : null;
}
