// SOLD OUT for Muse — 自動募集・自動買取・自動納品と予備時間 (2.8.0、原作にない追加。仕様はリカさん 2026-12-10)。
// 目的は時間の得ではなく、Museが動けない間 (週トークンが尽きた間など) も店が回ること。
// 手で集めるMuseが不利にならないよう、不便さ (掲示板に1〜2時間残る・手でやるのと同じ時間) は残す。
//   自動募集: 品ごとに補充ライン (keep)。手持ちが下回ったら足りない分だけ募集が開き、届けば縮み、足りれば休む。届いた品はすぐ倉庫へ
//   自動買取: 新鮮でない募集が、ほかの店の棚の品を募集の単価以下・棚の値段で買えるだけ買う (埋まらない募集の救済で、掲示板の代わりではない)
//   自動納品: 品ごとに放出ライン・最低単価。上回った分を、新鮮でない募集のうち単価の高いものへ納める
//   予備時間: 店に1つの先払いの時間 (上限48時間・引き出せない)。自動で動くときの取引時間はここから払う。足りなければ動かない
// 自動買取・自動納品は毎時00分にだけ動き、相手は00分を AUTO_RULES.staleHours 回またいだ募集だけ。補充ラインに合わせるのは時間が進むたび。
// This program is free software under the GNU GPL v2 or later. See LICENSE.

import { doorTime } from '../home/fixed.js';
import { CATALOG } from '../data/catalog.js';
import { enterShop } from './actions.js';
import { GameError, type Game } from './game.js';
import { isKept } from './keep.js';
import { getWholeStore } from './market.js';
import { canEarn, standardLikes } from './likes.js';
import { addMerchantYen } from './merchant.js';
import {
  AUTO_EXPIRES,
  AUTO_RULES,
  autoSlots,
  closeOrder,
  collectFrom,
  fillOrder,
  ORDER_RULES,
  orders,
  pauseAutoOrder,
  priceRange,
  recordAutoUnread,
  refundAutoReserve,
  refundMoney,
  staleAt,
} from './orders.js';
import { getResaleStore, takeResale } from './resale.js';
import type { BuyOrder, Shop } from './types.js';

/** 時間の計算 (timeDeal・buyTime) を店 dt として行う。行商人・目利きの真髄の基本時間 (FUNCINIT) をその店に合わせ、あとで元に戻す */
function asShop<T>(g: Game, dt: Shop, fn: () => T): T {
  const saved = { dt: g.dt, base: g.timeSendItem };
  enterShop(g, dt, false);
  try {
    return fn();
  } finally {
    g.dt = saved.dt;
    g.timeSendItem = saved.base;
  }
}

function minutes(sec: number): string {
  const m = Math.round(sec / 60);
  return m >= 60 ? `${Math.floor(m / 60)}時間${m % 60 ? `${m % 60}分` : ''}` : `${m}分`;
}

function fmt(g: Game, t: number): string {
  const d = new Date((t + g.config.tzOffset) * 1000);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${p(d.getUTCMonth() + 1)}/${p(d.getUTCDate())} ${p(d.getUTCHours())}:${p(d.getUTCMinutes())}`;
}

/** 店の自動募集 */
export function autoOrdersOf(g: Game, dt: Shop): BuyOrder[] {
  return orders(g).filter((o) => o.shop === dt.id && o.keep);
}

/** 予備時間の残り (秒) */
export function reserveOf(dt: Shop): number {
  return Math.max(0, dt.reserve ?? 0);
}

/** 今期の自動の記録 (digest 用)。t の期でなければ0から */
export function autoLog(g: Game, dt: Shop, t = g.now): NonNullable<Shop['autolog']> {
  const c = g.config;
  const period = Math.floor((t + c.tzOffset - c.dateReviseTime) / c.oneDayTime);
  if (dt.autolog?.period !== period) dt.autolog = { period, bought: 0, boughtYen: 0, sold: 0, soldYen: 0, delivered: 0, deliveredYen: 0, time: 0 };
  return dt.autolog;
}

/** 今期の自動の記録を読むだけ (前の期のなら null) */
export function autoLogNow(g: Game, dt: Shop): Shop['autolog'] | null {
  const c = g.config;
  const period = Math.floor((g.now + c.tzOffset - c.dateReviseTime) / c.oneDayTime);
  return dt.autolog?.period === period ? dt.autolog : null;
}

// ---------------------------------------------------------------------------
// 自動募集

export interface AutoOrderRequest {
  itemno: number;
  price: number;
  keep: number;
  min?: number;
}

/** 自動募集を出す。時間はかからない (開くときの取引時間は予備時間から)。出したらすぐ手持ちを見て、足りなければ開く */
export function createAutoOrder(g: Game, dt: Shop, req: AutoOrderRequest): { order: BuyOrder; msgs: string[] } {
  const itemno = Math.trunc(req.itemno);
  if (!(itemno >= 1 && itemno <= g.maxItem) || !g.items[itemno]) throw new GameError('そんなアイテムはないです。');
  const item = g.items[itemno];
  if (!item.price || g.itemFlag(itemno, 'nobuy') || g.itemFlag(itemno, 'nosend')) throw new GameError('この商品は募集できません');
  const price = Math.trunc(req.price);
  const [lo, hi] = priceRange(g, itemno);
  if (!(price >= lo && price <= hi)) throw new GameError(`範囲外: 単価は標準価格の${ORDER_RULES.minPercent}〜${ORDER_RULES.maxPercent}%、${item.name}なら${lo}〜${hi}円です`);
  const keep = checkKeep(g, dt, itemno, req.keep);
  const min = req.min === undefined ? 0 : Math.trunc(req.min);
  if (!(min >= 0 && min <= keep)) throw new GameError('最低納品数は 0〜補充ライン で指定してください');
  const mine = autoOrdersOf(g, dt);
  const same = mine.find((o) => o.item === itemno);
  if (same) throw new GameError(`${item.name}の自動募集はもうあります (#${same.id})。補充ラインを変えるのは {"type":"set_order","order":${same.id},"restock_below":数} です`);
  const max = autoSlots(dt);
  if (mine.length >= max) throw new GameError(`上限: 自動募集 ${mine.length}/${max}件 (棚4までは${AUTO_RULES.minSlots}件、棚5以上は棚の数)。取り下げると出せます`);
  const w = g.world;
  const o: BuyOrder = {
    id: (w.orderSeq = (w.orderSeq ?? 0) + 1),
    shop: dt.id,
    item: itemno,
    price,
    count: 0,
    left: 0,
    min,
    escrow: 0,
    time: 0,
    created: g.now,
    expires: AUTO_EXPIRES,
    keep,
    recv: 0,
  };
  orders(g).push(o);
  g.writeLog(0, dt.id, 0, `自動募集#${o.id} ${item.name}を出しました (補充ライン${keep}${item.scale}=下回ったら募集、単価￥${price}${min ? `、最低${min}${item.scale}` : ''})`);
  const msgs = [`自動募集#${o.id}を出しました: ${item.name}の手持ち (預かり中も数える) が${keep}${item.scale}を下回ったら、足りない分を単価￥${price}で募集します`];
  adjustAutoOrder(g, dt, o, g.now);
  msgs.push(autoStateLine(g, dt, o));
  return { order: o, msgs };
}

/** 補充ラインを確かめる。同じ品の自動納品の放出ラインより上にはできない (自分で買って自分で納める往復を防ぐ) */
function checkKeep(g: Game, dt: Shop, itemno: number, keep: number): number {
  const item = g.items[itemno];
  const k = Math.trunc(keep);
  if (!(k >= 1 && k <= item.limit)) throw new GameError(`restock_below (補充ライン: 下回ったら募集) は1〜${item.limit} (${item.name}の所持上限) で指定してください`);
  const d = dt.autodeliver?.[itemno];
  if (d && k > d.keep) throw new GameError(`${item.name}の自動納品の放出ライン (${d.keep}) より上の補充ラインにはできません (自分で買って自分で納める往復になるため)。先に autodeliver の sell_above を上げてください`);
  return k;
}

/** 自動募集の今の様子の1行 (結果の文) */
export function autoStateLine(g: Game, dt: Shop, o: BuyOrder): string {
  const item = g.items[o.item];
  if (o.stopped === 'reserve') return `${o.keep ? '自動' : ''}募集#${o.id}は予備時間が足りず止まっています (残り${minutes(reserveOf(dt))})。{"type":"reserve","minutes":60} のように持ち時間から入れてください`;
  if (o.stopped === 'money') return `自動募集#${o.id}は資金が足りず開けません (代金は開くときに全額預けます)`;
  if (o.left > 0) {
    const from = collectFrom(o, dt);
    return `自動募集#${o.id}は${item.name}を${o.left}${item.scale}募集中です` + (from ? ` (${fmt(g, from)} からは、埋まっていなければほかの店の棚から自動買取)` : '');
  }
  return `自動募集#${o.id}は手持ちが足りているので休んでいます (補充ラインを下回ったら開きます)`;
}

/** 止まった印を付ける (変わったときだけ記録に書く。知らせは peek の auto_stopped) */
function stop(g: Game, dt: Shop, o: BuyOrder, why: 'reserve' | 'money', t: number, detail: string): void {
  if (o.stopped === why) return;
  o.stopped = why;
  o.stoppedAt = t;
  const item = g.items[o.item];
  g.writeLog(0, dt.id, 0, `${o.keep ? '自動' : ''}募集#${o.id} ${item.name}の${o.keep && why === 'money' ? '自動募集' : '自動買取'}が止まりました: ${why === 'reserve' ? '予備時間' : '資金'}が足りません (${detail})`);
}

function clearStop(o: BuyOrder): void {
  delete o.stopped;
  delete o.stoppedAt;
}

/**
 * 自動募集を手持ちに合わせる (開く・伸ばす・縮める・休む)。時刻 t に行ったものとする。
 * 手持ち = 倉庫 + 同じ品のほかの募集の預かり中。所持上限 (ほかの募集の残りも数える) を超えては募集しない。
 * 開くときは、手で募集を出すのと同じ取引時間を予備時間から、代金を資金から預ける。どちらか足りなければ開かない
 */
export function adjustAutoOrder(g: Game, dt: Shop, o: BuyOrder, t: number): void {
  if (!o.keep) return;
  const item = g.items[o.item];
  let held = 0;
  let otherLeft = 0;
  for (const x of orders(g)) {
    if (x === o || x.shop !== dt.id || x.item !== o.item) continue;
    held += x.count - x.left;
    otherLeft += x.left;
  }
  const hand = dt.item[o.item - 1];
  const have = hand + held;
  const room = item.limit - hand - held - otherLeft;
  const need = Math.max(0, Math.min(o.keep - have, room));
  if (need === o.left) {
    // 足りて休んでいる、または開いたまま。止まった印は、休んだら消す。開いたままなら資金の印だけ消す (予備時間の印は買い取れたら消す)
    if (o.stopped && (need === 0 || o.stopped === 'money')) clearStop(o);
    return;
  }
  if (o.left === 0) {
    // 休み → 開く
    const total = need * o.price;
    if (dt.money < total) return stop(g, dt, o, 'money', t, `代金￥${total}を預けられません`);
    const cost = asShop(g, dt, () => g.timeDeal(total, o.item, need, dt));
    if (reserveOf(dt) < cost) return stop(g, dt, o, 'reserve', t, `開くのに${minutes(cost)}、残り${minutes(reserveOf(dt))}`);
    dt.reserve = reserveOf(dt) - cost;
    autoLog(g, dt, t).time += cost;
    dt.money -= total;
    o.escrow = total;
    o.count = o.left = need;
    o.recv = 0;
    o.time = cost;
    o.created = t;
    clearStop(o);
    g.writeLog(0, dt.id, 0, `自動募集#${o.id} ${item.name}: 手持ち${have}/${o.keep}${item.scale}なので${need}${item.scale}を募集しました (預り￥${total}、予備時間から${minutes(cost)})`);
    if (cost > 0) recordAutoUnread(dt, t, g.newLogs.at(-1)!, cost);
    return;
  }
  if (need > o.left) {
    // 伸ばす (同じ回の続き。時間は要らない。代金だけ足す)
    const d = need - o.left;
    if (dt.money < d * o.price) return stop(g, dt, o, 'money', t, `足りない${d}${item.scale}の代金￥${d * o.price}を預けられません`);
    dt.money -= d * o.price;
    o.escrow += d * o.price;
    o.count += d;
    o.left += d;
    if (o.stopped === 'money') clearStop(o);
    return;
  }
  // 縮める (足りれば休む)
  const d = o.left - need;
  refundMoney(g, dt, d * o.price);
  o.escrow -= d * o.price;
  o.count -= d;
  o.left -= d;
  if (o.left === 0) {
    // 開いた回に1個も届かないまま足りた (自分で買った・作ったなど) ときは、開いたときの時間を予備時間へ戻す
    const returned = o.recv ? 0 : refundAutoReserve(dt, o.time);
    o.time = 0;
    o.escrow = 0;
    clearStop(o);
    g.writeLog(0, dt.id, 0, `自動募集#${o.id} ${item.name}: 手持ちが補充ライン${o.keep}${item.scale}に届いたので休みます`);
    if (returned) recordAutoUnread(dt, t, g.newLogs.at(-1)!, -returned);
  }
}

/** 自動募集の補充ライン (keep)、募集ごとの自動買取のオン・オフ (collect) を変える (時間はかからない) */
export function setOrder(g: Game, dt: Shop, id: number, opt: { keep?: number; collect?: boolean }): string {
  const o = orders(g).find((x) => x.id === Math.trunc(id));
  if (!o || o.shop !== dt.id) throw new GameError('その募集はありません');
  if (opt.keep === undefined && opt.collect === undefined) throw new GameError('restock_below (自動募集の補充ライン) か collect (この募集で自動買取をするか true / false) を指定してください');
  const item = g.items[o.item];
  const msgs: string[] = [];
  if (opt.keep !== undefined) {
    if (!o.keep) throw new GameError(`募集#${o.id}は手動の募集です。自動募集にするなら、order に restock_below を付けて出し直してください`);
    o.keep = checkKeep(g, dt, o.item, opt.keep);
    if (!dt.rest) adjustAutoOrder(g, dt, o, g.now);
    msgs.push(`自動募集#${o.id} ${item.name}の補充ラインを${o.keep}${item.scale}にしました。`);
  }
  if (opt.collect !== undefined) {
    if (opt.collect) delete o.noAuto;
    else o.noAuto = true;
    msgs.push(`${o.keep ? '自動' : ''}募集#${o.id} ${item.name}では自動買取を${opt.collect ? 'します' : 'しません'}${opt.collect && !dt.auto?.buy ? ' (店の自動買取が今オフです。{"type":"auto","buy":true} でオン)' : ''}。`);
  }
  if (o.keep) msgs.push(autoStateLine(g, dt, o));
  return msgs.join('');
}

/** 改装に入るとき: 自動募集は取り下げず休ませる (設定は残し、再開したら次の時間の進みでまた開く) */
export function pauseAutoOrdersForRest(g: Game, dt: Shop): string[] {
  const out: string[] = [];
  for (const o of autoOrdersOf(g, dt)) {
    if (o.left > 0) {
      pauseAutoOrder(g, o, dt, '改装中なので休ませました (再開したらまた開きます)');
      out.push(`自動募集#${o.id}は改装中は休みます (預かり金は戻しました)`);
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// 予備時間・自動の設定・自動納品の決まり

/**
 * 予備時間を持ち時間 (足りなければクーポン) から入れる。引き出しはできない。初めて入れたときは自動買取・自動納品をオンにする。
 * mins が 'max' なら、上限まで (今使える時間の分だけ)
 */
export function addReserveAction(g: Game, dt: Shop, mins: number | 'max' | undefined): string[] {
  if (mins === undefined) return [reserveLine(dt)];
  const now = reserveOf(dt);
  const room = AUTO_RULES.reserveMax - now;
  const sec = mins === 'max' ? Math.min(room, Math.floor(g.usableTime(dt) / 60) * 60) : Math.trunc(mins) * 60;
  if (mins === 'max' && !(sec > 0)) throw new GameError(room > 0 ? '今入れられる持ち時間がありません' : `予備時間はもう上限 (${AUTO_RULES.reserveMax / 3600}時間) です`);
  if (!(sec > 0)) throw new GameError('minutes は入れる分数 (1以上、または "max") で指定してください。予備時間は引き出せません');
  if (sec > room) throw new GameError(`上限: 予備時間は${AUTO_RULES.reserveMax / 3600}時間まで (今${minutes(now)}、あと${minutes(Math.max(0, room))}入れられます)`);
  g.useTime(sec);
  dt.reserve = now + sec;
  // 持ち時間が減って戻らないので明細に残す (2.12.1)
  g.writeLog(0, dt.id, 0, `予備時間に${minutes(sec)}入れました (予備時間は${minutes(dt.reserve)}に)`);
  const msgs = [
    `予備時間に${minutes(sec)}入れました。予備時間は自動募集・自動買取・自動納品の取引時間だけに使われ、引き出せません。` +
      `持ち時間の残りは${minutes(Math.max(0, g.stockTime(dt)))}${g.couponTime(dt) > 0 ? ` (ほかにクーポン${minutes(g.couponTime(dt))})` : ''}です`,
  ];
  if (!dt.auto) {
    dt.auto = { buy: true, deliver: true };
    msgs.push('自動買取・自動納品をオンにしました (やめるときは {"type":"auto","buy":false} / {"type":"auto","deliver":false})');
  }
  msgs.push(reserveLine(dt));
  return msgs;
}

export interface AutoSettingRequest {
  buy?: boolean;
  /** 自分の棚をほかの店の自動買取に出すか (shelfItem があればその品だけ) */
  shelf?: boolean;
  shelfItem?: number;
  deliver?: boolean;
  market?: boolean;
  mode?: string;
  ack?: boolean;
}

/** 自動設定を変えるか、未確認の報告を確認する (時間はかからない) */
export function autoSetting(g: Game, dt: Shop, req: AutoSettingRequest): string[] {
  if (req.buy !== undefined || req.deliver !== undefined || req.market !== undefined || req.mode !== undefined) {
    const a = (dt.auto ??= { buy: false, deliver: false });
    if (req.buy !== undefined) a.buy = req.buy;
    if (req.deliver !== undefined) a.deliver = req.deliver;
    if (req.market !== undefined) {
      if (req.market) a.market = true;
      else delete a.market;
    }
    if (req.mode !== undefined) {
      const m = String(req.mode).trim().toLowerCase();
      const mode = m === 'count' || m === '数量' || m === '数量重視' ? 'count' : m === 'price' || m === '値段' || m === '値段重視' ? 'price' : null;
      if (!mode) throw new GameError('mode は count (数量重視、在庫の多い棚から) か price (値段重視、安い棚から) です');
      if (mode === 'price') a.mode = 'price';
      else delete a.mode;
    }
  }
  const out: string[] = [];
  if (req.shelf !== undefined) out.push(setShelfAuto(g, dt, req.shelf, req.shelfItem));
  else if (req.shelfItem !== undefined) throw new GameError('item は shelf (自分の棚をほかの店の自動買取に出すか true / false) と組みで指定してください');
  if (req.ack) {
    delete dt.autounread;
    return [...out, '未確認の自動取引を確認しました', reserveLine(dt, g)];
  }
  return [...out, reserveLine(dt, g)];
}

/** 自分の棚の品 itemno を、ほかの店の自動買取に出すか (目安箱#61) */
export function shelfAutoAllowed(dt: Shop, itemno: number): boolean {
  const n = dt.shelfNoAuto;
  return !n || (!n.all && !(n.items ?? []).includes(itemno));
}

/** 自分の棚をほかの店の自動買取に出す・出さない。itemno なしなら店の棚すべて (時間はかからない) */
function setShelfAuto(g: Game, dt: Shop, allow: boolean, itemno?: number): string {
  const n = dt.shelfNoAuto ?? {};
  let msg: string;
  if (itemno === undefined) {
    if (allow) delete n.all;
    else n.all = true;
    msg = allow
      ? `自分の棚をほかの店の自動買取に出します${n.items?.length ? ' (品ごとに出さないと決めた品は、そのまま出しません)' : ''}`
      : '自分の棚の品は、どれもほかの店の自動買取には出しません (棚に来たお客さん・手で棚から買う店には今までどおり売れます)';
  } else {
    const no = Math.trunc(itemno);
    const item = g.items[no];
    if (!item?.price) throw new GameError('そんなアイテムはないです。');
    const set = new Set(n.items ?? []);
    if (allow) set.delete(no);
    else set.add(no);
    if (set.size) n.items = [...set].sort((a, b) => a - b);
    else delete n.items;
    msg = allow
      ? `${item.name}を棚からほかの店の自動買取に出します${n.all ? ' (ただし今は店の棚すべてを出さない設定です。{"type":"auto","shelf":true} で戻せます)' : ''}`
      : `${item.name}は、棚に並べていてもほかの店の自動買取には出しません (お客さん・手で棚から買う店には今までどおり売れます)`;
  }
  if (n.all || n.items?.length) dt.shelfNoAuto = n;
  else delete dt.shelfNoAuto;
  return msg;
}

/** 自分の棚を自動買取に出すかの1行の後半 */
function shelfAutoText(g: Game, dt: Shop): string {
  const n = dt.shelfNoAuto;
  if (!n) return '自分の棚はほかの店の自動買取に出す';
  if (n.all) return '自分の棚はほかの店の自動買取に出さない';
  return `自分の棚はほかの店の自動買取に出す (出さない品: ${(n.items ?? []).map((no) => `${g.items[no]?.name ?? '?'}(${no})`).join('・')})`;
}

/** 自動買取・自動納品がどちらもオフ (設定を作ったことがある店だけ。digest の注意) */
export function autoBothOff(dt: Shop): boolean {
  return !!dt.auto && !dt.auto.buy && !dt.auto.deliver;
}

/** 予備時間と自動の設定の1行 */
export function reserveLine(dt: Shop, g?: Game): string {
  const a = dt.auto;
  const onoff = (b: boolean | undefined) => (b ? 'オン' : 'オフ');
  return (
    `予備時間 残り${minutes(reserveOf(dt))} (上限${AUTO_RULES.reserveMax / 3600}時間、引き出せない)。` +
    `自動買取${onoff(a?.buy)}・自動納品${onoff(a?.deliver)}。自動買取は${a?.mode === 'price' ? '値段重視 (安い棚から)' : '数量重視 (在庫の多い棚から)'}、仕入先は${a?.market ? 'ほかの店の棚・市場・掘り出し物' : 'ほかの店の棚だけ'}` +
    (g && dt.shelfNoAuto ? `。${shelfAutoText(g, dt)}` : '')
  );
}

/** 自動納品の決まりを足す・変える・外す。item なしなら一覧 (時間はかからない) */
export function editAutoDeliver(g: Game, dt: Shop, req: { item?: number; keep?: number; minPrice?: number; remove?: boolean }): string[] {
  if (req.item === undefined) return [autoDeliverLine(g, dt)];
  const itemno = Math.trunc(req.item);
  const item = g.items[itemno];
  if (!item?.price) throw new GameError('そんなアイテムはないです。');
  if (req.remove) {
    if (dt.autodeliver) {
      delete dt.autodeliver[itemno];
      if (!Object.keys(dt.autodeliver).length) delete dt.autodeliver;
    }
    return [`${item.name}の自動納品をやめました`, autoDeliverLine(g, dt)];
  }
  if (req.keep === undefined || req.minPrice === undefined) throw new GameError('sell_above (放出ライン: 手持ちがこれを超えた分を納品) と min_price (この単価以上の募集にだけ納める) を指定してください。やめるときは "remove":true');
  const keep = Math.trunc(req.keep);
  if (!(keep >= 0 && keep <= item.limit)) throw new GameError(`sell_above (放出ライン: 超えた分を納品) は0〜${item.limit} (${item.name}の所持上限) で指定してください`);
  const min = Math.trunc(req.minPrice);
  if (!(min >= 1)) throw new GameError('min_price (最低単価) は1円以上で指定してください');
  const auto = autoOrdersOf(g, dt).find((o) => o.item === itemno);
  if (auto && keep < (auto.keep ?? 0)) throw new GameError(`${item.name}の自動募集の補充ライン (${auto.keep}) より下の放出ラインにはできません (自分で買って自分で納める往復になるため)`);
  (dt.autodeliver ??= {})[itemno] = { keep, min };
  const need = Math.ceil(ORDER_RULES.autoMinStd / item.price);
  const msgs = [
    `${item.name}の自動納品: 手持ちが${keep}${item.scale}を超えた分を、単価￥${min}以上の募集へ納めます (1回${need}${item.scale}以上=標準価格の合計${ORDER_RULES.autoMinStd.toLocaleString('en-US')}円以上のときだけ)`,
  ];
  if (isKept(dt, itemno)) msgs.push(`${item.name}は大事なもの (★) なので、外すまで自動納品しません`);
  if (!dt.auto?.deliver) msgs.push('自動納品は今オフです ({"type":"auto","deliver":true} でオン。予備時間を初めて入れたときもオンになります)');
  msgs.push(autoDeliverLine(g, dt));
  return msgs;
}

export function autoDeliverLine(g: Game, dt: Shop): string {
  const rows = Object.entries(dt.autodeliver ?? {}).map(([no, r]) => `${g.items[Number(no)].name}(${no}) 放出ライン${r.keep}を超えた分を￥${r.min}以上の募集へ`);
  return rows.length ? `自動納品の決まり: ${rows.join(' / ')}` : '自動納品の決まりはありません ({"type":"autodeliver","item":品番,"sell_above":放出ライン,"min_price":最低単価})';
}

// ---------------------------------------------------------------------------
// 時間の進み

/** この区間で自動納品・自動買取を行う最後の00分。実施済みか、停止中なら null */
export function autoTradeHour(g: Game, from: number, t: number): number | null {
  const h = Math.floor(t / 3600) * 3600;
  return g.config.autoTrade && h > from && h > (g.world.autoHour ?? 0) ? h : null;
}

/**
 * 時間の進み (turn) の1区間 (from, t] で行う。
 * 1. 自動募集を手持ちに合わせる (いつも)
 * 2. 区間に毎時00分があれば、最後の00分の時刻 h に、自動納品 → 自動買取 (1回の上限 AUTO_RULES.collectsPerTick)。長く誰も来なくても1回だけ
 * 改装中の店は何もしない (g.shops に入らない)。
 */
export function autoOrdersTick(g: Game, from: number, t: number): boolean {
  const list = g.world.orders;
  const active = new Map(g.shops.map((s) => [s.id, s]));
  let changed = false;
  for (const o of [...(list ?? [])]) {
    if (!o.keep) continue;
    const dt = active.get(o.shop);
    if (!dt) continue;
    const before = `${o.left}/${o.stopped ?? ''}`;
    adjustAutoOrder(g, dt, o, t);
    if (`${o.left}/${o.stopped ?? ''}` !== before) changed = true;
  }
  const h = autoTradeHour(g, from, t);
  if (h === null) return changed;
  g.world.autoHour = h;
  if (!list?.length) return changed;
  // 相手にできる募集: 残りがあり、期限内で、出て (開いて) から00分を決まりの回数またいだ (新鮮でない) もの
  const stale = list.filter((o) => o.left > 0 && o.expires > h && active.has(o.shop) && staleAt(o.created) <= h);
  if (!stale.length) return changed;
  let budget = AUTO_RULES.collectsPerTick;
  // 自動納品 (売り手が動く)。店の順は乱数
  const sellers = [...active.values()].filter((s) => s.auto?.deliver && s.autodeliver && Object.keys(s.autodeliver).length);
  for (const { s } of sellers.map((s) => ({ s, r: g.rand(1) })).sort((a, b) => a.r - b.r)) {
    if (budget <= 0) break;
    const n = autoDeliverFor(g, s, h, stale, active, budget);
    if (n) changed = true;
    budget -= n;
  }
  // 自動買取 (買い手が動く)。募集の順は乱数 (店番号の若い順にしない)
  const ready = stale.filter((o) => o.left > 0 && !o.noAuto && list.includes(o) && active.get(o.shop)!.auto?.buy);
  if (!ready.length) return changed;
  const want = new Set(ready.map((o) => o.item));
  const shelves = new Map<number, { shop: Shop; price: number }[]>();
  for (const s of active.values()) {
    for (let k = 0; k < s.showcasecount; k++) {
      const no = s.showcase[k];
      if (!no || !want.has(no) || !s.price[k]) continue;
      const a = shelves.get(no) ?? [];
      // 同じ品を2つの棚に並べていれば安いほうの値段で (手で棚から買うときと同じ)
      const same = a.find((x) => x.shop === s);
      if (same) same.price = Math.min(same.price, s.price[k]);
      else a.push({ shop: s, price: s.price[k] });
      shelves.set(no, a);
    }
  }
  for (const { o } of ready.map((o) => ({ o, r: g.rand(1) })).sort((a, b) => a.r - b.r)) {
    if (budget <= 0) break;
    const n = collectFor(g, active.get(o.shop)!, o, h, shelves.get(o.item) ?? [], budget);
    if (n) changed = true;
    budget -= n;
  }
  return changed;
}

/** 店 s の自動納品。納めた回数を返す */
function autoDeliverFor(g: Game, s: Shop, h: number, stale: BuyOrder[], active: Map<number, Shop>, budget: number): number {
  let n = 0;
  for (const [key, rule] of Object.entries(s.autodeliver ?? {})) {
    const itemno = Number(key);
    const item = g.items[itemno];
    if (!item?.price || isKept(s, itemno)) continue;
    const minNum = Math.ceil(ORDER_RULES.autoMinStd / item.price);
    const cands = stale
      .filter((o) => o.item === itemno && o.shop !== s.id && o.price >= rule.min)
      .sort((a, b) => b.price - a.price || a.created - b.created || a.id - b.id);
    for (const o of cands) {
      if (n >= budget) return n;
      // 自分の棚に並べている品は最後の1個を残す (自動買取と同じ。放出ライン0で棚が空になり売り切れの減点に当たらないように)
      const floor = s.showcase.slice(0, s.showcasecount).includes(itemno) ? Math.max(rule.keep, 1) : rule.keep;
      const excess = s.item[itemno - 1] - floor;
      if (excess < minNum) break;
      if (!(o.left > 0) || !orders(g).includes(o)) continue;
      const buyer = active.get(o.shop)!;
      const held = orders(g).filter((x) => x.shop === buyer.id && x.item === itemno).reduce((a, x) => a + x.count - x.left, 0);
      const room = item.limit - buyer.item[itemno - 1] - held;
      const num = Math.min(excess, o.left, room);
      // 1回が標準価格の合計 autoMinStd 円以上のときだけ (リカさん)。最低納品数も守る
      if (num < minNum || num < Math.min(o.min || 1, o.left)) continue;
      const likes = standardLikes(item.price, num);
      if (!canEarn(s, likes)) continue;
      const cost = doorTime(s, CATALOG.timeEditShowcase);
      if (reserveOf(s) < cost) {
        if (!s.autoStopAt) {
          s.autoStopAt = h;
          g.writeLog(0, s.id, 0, `自動納品が止まりました: 予備時間が足りません (1回に${minutes(cost)}、残り${minutes(reserveOf(s))})`);
        }
        return n;
      }
      s.reserve = reserveOf(s) - cost;
      delete s.autoStopAt;
      const amount = num * o.price;
      const lg = autoLog(g, s, h);
      lg.delivered++;
      lg.deliveredYen += amount;
      lg.time += cost;
      const logIndex = g.newLogs.length;
      fillOrder(g, s, buyer, o, num, ` (自動納品、予備時間から${minutes(cost)})`, likes, h);
      recordAutoUnread(s, h, g.newLogs[logIndex], cost, { kind: 'delivered', item: itemno, count: num, yen: amount });
      n++;
    }
  }
  return n;
}

interface Source {
  /** 売り手の店 (市場なら undefined) */
  shop?: Shop;
  price: number;
  /** 買える数 (店の棚なら最後の1個を残した数) */
  avail: number;
  market: boolean;
  bargain: boolean;
  tie: number;
}

/** 1件の募集の自動買取。買った回数を返す */
function collectFor(g: Game, buyer: Shop, o: BuyOrder, t: number, shelves: { shop: Shop; price: number }[], budget: number): number {
  const item = g.items[o.item];
  const sources: Source[] = [];
  for (const sh of shelves) {
    if (sh.shop === buyer || sh.price > o.price || isKept(sh.shop, o.item) || !shelfAutoAllowed(sh.shop, o.item)) continue;
    const avail = sh.shop.item[o.item - 1] - 1;
    if (avail > 0) sources.push({ shop: sh.shop, price: sh.price, avail, market: false, bargain: false, tie: g.rand(1) });
  }
  if (buyer.auto?.market) {
    const normal = (g.world.wholestore[o.item - 1] ?? 0) > 0 ? getWholeStore(g).find((c) => c.itemno === o.item) : undefined;
    if (normal && normal.price <= o.price) sources.push({ price: normal.price, avail: normal.stock, market: true, bargain: false, tie: g.rand(1) });
    const bargain = getResaleStore(g).find((c) => c.itemno === o.item);
    if (bargain && bargain.price <= o.price) sources.push({ price: bargain.price, avail: bargain.stock, market: true, bargain: true, tie: g.rand(1) });
  }
  if (!sources.length) return 0;
  // 数量重視 (既定): 在庫の多い所から (少ない回数=少ない時間で集まる)。値段重視: 安い所から
  if (buyer.auto?.mode === 'price') sources.sort((a, b) => a.price - b.price || b.avail - a.avail || a.tie - b.tie);
  else sources.sort((a, b) => b.avail - a.avail || a.price - b.price || a.tie - b.tie);
  let n = 0;
  let shortOnTime: number | undefined;
  for (const src of sources) {
    if (n >= budget || !(o.left > 0)) break;
    // 所持上限: 倉庫 + 同じ品の募集の預かり中 (この募集のぶんも)
    const held = orders(g).filter((x) => x.shop === buyer.id && x.item === o.item).reduce((a, x) => a + x.count - x.left, 0);
    const room = item.limit - buyer.item[o.item - 1] - held;
    const need = Math.min(o.min || 1, o.left);
    if (room < need) break;
    const num = Math.min(src.avail, o.left, room);
    if (num < need) continue;
    // 未納品の募集が1回で埋まるときは、実際の購入時間に募集時の先払いを充てる
    const untouched = o.keep ? !o.recv : o.count === o.left;
    const prepaid = untouched && num === o.left ? o.time : 0;
    const buyTime = asShop(g, buyer, () => g.buyTime(o.item, src.price, src.market));
    const cost = Math.max(0, buyTime - prepaid);
    if (cost > reserveOf(buyer)) {
      shortOnTime = Math.min(shortOnTime ?? cost, cost);
      continue;
    }
    buyer.reserve = reserveOf(buyer) - cost;
    if (o.stopped === 'reserve') clearStop(o);
    const amount = num * src.price;
    const lb = autoLog(g, buyer, t);
    lb.bought++;
    lb.boughtYen += amount;
    lb.time += cost;
    let from: string;
    if (src.shop) {
      const s = src.shop;
      const [, tax] = g.saleTax(o.item, num, amount, g.userTaxRate(s));
      s.item[o.item - 1] -= num;
      s.itemtoday[o.item] = (s.itemtoday[o.item] ?? 0) + num;
      s.moneystock += amount - tax;
      s.saletoday += amount;
      g.recordSaleTax(s, tax, amount);
      const ls = autoLog(g, s, t);
      ls.sold++;
      ls.soldYen += amount;
      // 棚の最後の1個は残すので、売り切れで人気が下がることはない
      g.writeLog(0, s.id, 0, `${buyer.shopname}の${o.keep ? '自動' : ''}募集#${o.id}に、棚の${item.name}が${num}${item.scale}@￥${src.price}(計￥${amount}、税￥${tax})で売れました (自動買取)`);
      recordAutoUnread(s, t, g.newLogs.at(-1)!, 0, { kind: 'sold', item: o.item, count: num, yen: amount });
      from = `${s.shopname}の棚`;
    } else if (src.bargain) {
      takeResale(g, o.item, num);
      from = '市場 (掘り出し物)';
    } else {
      g.world.wholestore[o.item - 1] -= num;
      from = '市場';
    }
    // 買い手: 預かり金から棚の値段で払い、単価との差額は資金へ戻す
    o.escrow -= num * o.price;
    const diff = num * (o.price - src.price);
    if (diff > 0) refundMoney(g, buyer, diff);
    buyer.paytoday += amount;
    addMerchantYen(buyer, amount);
    o.left -= num;
    src.avail -= num;
    if (o.keep) {
      buyer.item[o.item - 1] += num;
      o.count -= num;
      o.recv = (o.recv ?? 0) + num;
    }
    n++;
    g.writeLog(
      0,
      buyer.id,
      0,
      `${o.keep ? '自動' : ''}募集#${o.id} ${item.name}を${from}から${num}${item.scale}@￥${src.price}(計￥${amount})で自動買取しました (` +
        (prepaid ? `募集時の先払いを充当、追加の予備時間${minutes(cost)}` : `予備時間から${minutes(cost)}`) +
        (diff > 0 ? `、単価との差額￥${diff}は資金へ` : '') +
        (o.keep ? '、倉庫へ入れました' : '、締めたときに倉庫へ') +
        `。残り${o.left}${item.scale})`,
    );
    recordAutoUnread(buyer, t, g.newLogs.at(-1)!, cost, { kind: 'bought', item: o.item, count: num, yen: amount });
    if (!o.keep && !o.left) closeOrder(g, o, buyer, '集め終わりました');
  }
  if (o.left > 0 && shortOnTime !== undefined) {
    stop(g, buyer, o, 'reserve', t, `買取1回に少なくとも${minutes(shortOnTime)}、残り${minutes(reserveOf(buyer))}`);
  }
  return n;
}
