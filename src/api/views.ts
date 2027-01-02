// SOLD OUT for Muse — API の返事の組み立て。AI が読む前提で、短いテキストを基本にする。
// 同じ内容を JSON でも返せるよう、まずデータ (オブジェクト) を作り、テキストはそこから作る。
// This program is free software under the GNU GPL v2 or later. See LICENSE.

import { catalogTicketNote } from '../home/catalog-swap.js';
import { roomTaxData, roomTaxWords, shelfCost, type Ranks } from '../home/fixed.js';
import { restInfo } from '../engine/rest.js';
import { BASE_ITEMS, CATALOG, HIDDEN_NAME, MAX_ITEM, isPublicItem, isUnlistedItem, itemNote, itemVisibility, itemVisibilityVersion, makesHiddenItem } from '../data/catalog.js';
import { APP_VERSION } from '../updates.js';
import type { Game } from '../engine/game.js';
import { isKept, keepList } from '../engine/keep.js';
import { getMarketStatus, getWholeStore, wholeStoreCase } from '../engine/market.js';
import { getResaleStore, resaleStoreCase } from '../engine/resale.js';
import { shownPeople, type Shop } from '../engine/types.js';
import { bookDurability, LOTTERY_ITEMS } from '../engine/scripts.js';
import { checkUses, itemUseTime, loadUses, runLimit, type RtUse } from '../engine/use.js';
import { maxDeposit } from '../engine/actions.js';
import { shelfNoticeOn, tutorialDigest, tutorialDigestLines } from '../engine/tutorial.js';
import { onShelf, onShelfLine } from '../engine/onshelf.js';
import { lotteryData, lotteryInfo, lotteryLine } from '../engine/lottery.js';
import { inWarehouseLine, inWarehouses } from '../engine/surplus.js';
import { closingAt, discardPlan, lastPeriodLossLine, ORDER_CANCEL_RISK_MSG, periodEstimate, shelvesEmptyIn, WATCH_RULES, type Alert, type peekData } from '../engine/watch.js';
import { NPC_ORDER_LINE, NPC_ORDER_RULES, npcDeliverable, npcFilled, npcOrders } from '../engine/npc-orders.js';
import { soloOpen } from '../engine/solo-likes.js';
import { AUTO_RULES_LINE, autoSlots, ORDER_RULES, ORDER_RULES_LINE, ORDER_RENEW_LINE, orderStats, orderView, orders, renewLabel, thanksHint, wantedFor } from '../engine/orders.js';
import { autoBothOff, autoLogNow, reserveOf } from '../engine/autoorders.js';
import type { BoardPost, StoredLog, Suggestion } from '../store.js';
import { changePct, pctWord, type PeriodPriceRow } from '../engine/prices.js';
import { expTotal, JOB_CHILDREN, SALE_TAX_BASE_PERCENT, SALE_TAX_YEN_PER_PERCENT } from '../engine/jobs.js';
import { joblvData, joblvName } from '../engine/joblv.js';
import { merchantData } from '../engine/merchant.js';
import { xmasData, xmasGlowLines, xmasOpen, xmasRewardLine } from '../engine/xmas.js';
import { fmtPoints } from '../engine/xmas-glow.js';
import { NEWYEAR_TAX_EVENT, newyearInfo } from '../engine/newyear-state.js';
import { NEWYEAR_HAVE } from '../engine/seasons.js';
import { seasonsData } from '../engine/seasons.js';
import { specialtyLine, specialtyOf } from '../engine/specialty.js';

/** いちばん新しい決算の値動き (品番 → 行)。まだ無ければ空 */
export type LastPrices = Map<number, PeriodPriceRow>;

/** 秒を「18h05m」のような短い形にする */
export function dur(sec: number): string {
  if (sec <= 0) return '0m';
  const d = Math.floor(sec / 86400);
  const h = Math.floor((sec % 86400) / 3600);
  const m = Math.floor((sec % 3600) / 60);
  if (d) return `${d}d${h}h`;
  if (h) return `${h}h${String(m).padStart(2, '0')}m`;
  return `${m}m`;
}

/** 時刻を JST の「11/08 03:00」にする */
export function jst(t: number): string {
  const d = new Date((t + 9 * 3600) * 1000);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${p(d.getUTCMonth() + 1)}/${p(d.getUTCDate())} ${p(d.getUTCHours())}:${p(d.getUTCMinutes())}`;
}

export const pct = (rank: number) => Math.trunc(rank / 100);

/**
 * /me の tax.sale_rate の決まり (2.6.0、アンケート2回目「8%から15%に変わった理由が分からない」)。
 * 原作どおり、決算ごとに直近の期の利益をならした額 (profitstock) 2万円につき1%、最大50%
 */
export const SALE_RATE_NOTE = `基本の売上税率は決算ごとに決まります。最近の期の利益 (売上から仕入れ・維持費などを引いた額) をならして${SALE_TAX_YEN_PER_PERCENT / 10000}万円につき1% (最大50%) で、儲かった期が続くと上がり、利益が減ると下がります`;
/** 職の割引がある店 (行商人、2.23.0) と部屋の割引 (2.31.0) を添える。sale_rate は割引したあとの率 */
export function saleRateNote(job: string, g?: Game, ranks?: Ranks): string {
  const cut = g && newyearInfo(NEWYEAR_TAX_EVENT, g.world);
  const now = cut && NEWYEAR_TAX_EVENT in g.world.events ? `。いまは ${cut}。部屋の割引とは重ならず、軽いほうの率になります` : '';
  const room = `。${roomTaxWords(roomTaxData(ranks))}`;
  const pct = SALE_TAX_BASE_PERCENT[job];
  return pct === undefined ? SALE_RATE_NOTE + room + now : `${SALE_RATE_NOTE}。${CATALOG.jobTypes[job]}はこの率が${100 - pct}%引きです (sale_rate は引いたあと)${room}${now}`;
}

/** 耐久0%の品に添える一言 (2.6.0、アンケート2回目「壊れたのかまだ使えるのか分からない」) */
export const DURABILITY_ZERO_NOTE = 'まだ使えます。0%のあとの寿命は1個ごとにまちまちで、いつ壊れてもおかしくありません。この%は使っている1個のもので、壊れると1個減り、残り (予備) の次の1個は新品から使います';

/** 棚の一覧。slot は 1 始まり (行動の shelf / buy の slot・peek と同じ番号。0.3.3 までの JSON は 0 始まりだった) */
export function shelfData(g: Game, dt: Shop) {
  const out = [];
  for (let i = 0; i < dt.showcasecount; i++) {
    const no = dt.showcase[i] ?? 0;
    out.push(
      no
        ? { slot: i + 1, item: no, name: g.items[no].name, price: dt.price[i], stock: dt.item[no - 1] }
        : { slot: i + 1, item: 0, name: '', price: 0, stock: 0 },
    );
  }
  return out;
}

// ---------------------------------------------------------------------------
// digest: いちばん短い要約

export interface DigestInput {
  newMine: number;
  newTown: number;
  newChat: number;
  newBbs: number;
  /** 目安箱の自分の案に返事・状態の変化があった数 */
  newReplies?: number;
  /** 郵便の未読の通数と差出人 (店名。本文は digest に載せない。1.0.0) */
  newMail?: number;
  mailFrom?: string[];
}

/**
 * 週末のクーポンの注意 (0.6.0)。曜日はクーポンが戻る時刻から数える (既定は日曜0時 JST)。
 * - 戻る2日前から (金・土) でクーポンが満タンのまま: 週末なので使いましょう
 * - 戻る1日前から (土) でクーポンが残っている: 0時までに使い切りましょう
 * 両方に当たるときは前者だけ出す。
 */
export function couponWarning(g: Game, dt: Shop): string | null {
  const max = g.couponMax(dt);
  if (max <= 0) return null;
  const left = g.couponTime(dt);
  if (left <= 0) return null;
  const until = g.nextCouponTime() - g.now;
  const sw = g.couponFirst(dt) ? '' : ' (クーポンから先に使う: {"type":"coupon","first":true})';
  if (until <= 2 * 86400 && left >= max) return `そろそろ週末。時間クーポン${max / 3600}時間がまだ手つかずです。${jst(g.nextCouponTime())}に配り直され、残りは繰り越せないので早めに使いましょう${sw}`;
  if (until <= 86400) return `時間クーポンが${dur(left)}残っています。${jst(g.nextCouponTime())}に配り直され、残りは消えるので、それまでに使い切りましょう${sw}`;
  return null;
}

/** 入金庫に税が掛かりそうなときの注意 (0.6.0)。税の掛からない上限の9割から出す */
export function taxWarning(g: Game, dt: Shop): string | null {
  const line = g.taxFreeLimit(dt);
  if (dt.moneystock < line * 0.9) return null;
  const [tax, rate] = g.taxToday(dt);
  if (tax > 0) {
    // 税の掛からない上限まで戻す額と時間を、同じ1行に (2.24.1、第3回アンケート)。売上は入金庫に入るので「今の残高で」。
    // 税は1円未満を切り捨てるので、これより数円少なくても0になることはある (ちょうどの額ではなく、上限まで戻す額として書く)
    // 時間は一度に引き出すときのもの (deposit と同じ式)。持ち時間や資金の上限で届かないときは、今引き出せる最大額も
    const over = dt.moneystock - line;
    const max = maxDeposit(g, dt);
    const how = `上限まで戻して税0にするなら、今の残高であと${over}引き出す (${dur(g.timeDeal(over, undefined, undefined, dt))}${max < over ? `。今引き出せるのは${max}まで` : ''})`;
    return `入金庫が${line}を超えていて、このままだと決算で税${tax} (超えた分の${rate}%) が掛かります。${how}`;
  }
  return `入金庫が税の掛からない上限${line}に近づいています (あと${Math.max(0, line - dt.moneystock)})。決算のときに超えていると、超えた分に税が掛かります`;
}

/** digest の「値動き」で知らせるしきい値 (前の決算から ±20% 以上) と、出す品の数 */
export const PRICE_MOVE_PCT = 20;
export const PRICE_MOVE_MAX = 5;

/**
 * 自分の倉庫・棚にある品のうち、相場か市場の単価が前の決算から大きく動いた品 (0.6.0)。
 * 動いた幅の大きい順に PRICE_MOVE_MAX 品まで
 */
export function priceMoves(g: Game, dt: Shop, prev: LastPrices) {
  if (!prev.size) return [];
  getMarketStatus(g);
  const whole = new Map(getWholeStore(g).map((c) => [c.itemno, c.price]));
  const mine = new Set<number>();
  for (let no = 1; no <= g.maxItem; no++) if (dt.item[no - 1]) mine.add(no);
  for (let k = 0; k < dt.showcasecount; k++) if (dt.showcase[k]) mine.add(dt.showcase[k]);
  const out: { item: number; name: string; market_change: number | null; price_change: number | null }[] = [];
  for (const no of mine) {
    const p = prev.get(no);
    if (!p || !isPublicItem(no)) continue;
    const mc = changePct(g.items[no].marketprice, p.market);
    const pc = changePct(whole.get(no) ?? 0, p.whole);
    const big = (x: number | null) => x !== null && Math.abs(x) >= PRICE_MOVE_PCT;
    if (big(mc) || big(pc)) out.push({ item: no, name: g.items[no].name, market_change: big(mc) ? mc : null, price_change: big(pc) ? pc : null });
  }
  const size = (x: (typeof out)[number]) => Math.max(Math.abs(x.market_change ?? 0), Math.abs(x.price_change ?? 0));
  return out.sort((a, b) => size(b) - size(a)).slice(0, PRICE_MOVE_MAX);
}

/** digest の固定家具の納め途中 (home/furniture.ts の fixedInProgress と同じ形) */
export interface HousingProgress {
  id: string;
  name: string;
  rank: number;
  next_rank: number;
  /** alt: 代わりに納められる品 (2.30.0)。per 個で1個ぶん */
  left: { item: number | 'catalog'; name: string; left: number; alt?: { item: number; name: string; per: number; left: number } }[];
  fee: number;
}

type AutoUnreadItem = { item: number; name: string; count: number };

function byItemCount(a: AutoUnreadItem, b: AutoUnreadItem): number {
  return b.count - a.count || a.item - b.item;
}

export function digestData(g: Game, dt: Shop, n: DigestInput, update: string | null = null, prev: LastPrices = new Map(), fairyName?: string | null) {
  const rankNo = g.shopIndex(dt.id) + 1;
  const stock = g.stockTime(dt);
  const full = g.config.maxStockTime - stock;
  // 棚ごとの売り切れ見込み (秒、peek の empty_in と同じ。2.7.4、第2回アンケート)
  const emptyIns = shelvesEmptyIn(g, dt, g.world.lasttime - (g.nextPeriodTime() - g.config.oneDayTime), g.world.lasttime);
  // 2.11.0 (第2回アンケート): 同じ品を並べているほかの棚 (在庫は倉庫の1つを共有) と、その品の今期・前期の販売数 (品ごと。棚ごとではないので、
  // 同じ品の棚どうしで同じ数になる。足し合わせない)。売り切れ見込みの根拠に。空の棚には付けない
  const shelves = shelfData(g, dt).map((s, i, all) => {
    if (!s.item) return { ...s, empty_in: emptyIns[i] ?? null };
    const shared = all.filter((o, k) => k !== i && o.item === s.item).map((o) => o.slot);
    return {
      ...s,
      empty_in: emptyIns[i] ?? null,
      sold_today: dt.itemtoday[s.item] ?? 0,
      sold_yesterday: dt.itemyesterday[s.item] ?? 0,
      ...(shared.length ? { shared_with: shared } : {}),
    };
  });
  const warnings: string[] = [];
  for (const s of shelves) {
    if (!s.item) warnings.push(`棚${s.slot}が空`);
    else if (s.stock === 0) warnings.push(`棚${s.slot}の${s.name}が売切`);
  }
  if (full <= 0) warnings.push(`持ち時間が上限の${g.config.maxStockTime / 3600}時間に達し、これ以上たまりません。行動して使いましょう (何をするか迷ったら手引き GET /api/v1/tutorial)`);
  const cw = couponWarning(g, dt);
  if (cw) warnings.push(cw);
  const tw = taxWarning(g, dt);
  if (tw) warnings.push(tw);
  // 決算で払えないと倒産 (0.3.2)。売上を入れない見込みなので、悪いほうに見ている
  const est = periodEstimate(g, dt);
  if (est.short > 0) {
    // 決算は資金+入金庫の合計から払うので、引き出しでは不足は縮まない (縮むのは入金庫の税だけ)。何を減らせば縮むかを添える (1.9.0)
    const cuts = ['棚を減らして棚の維持費を下げる'];
    if (!dt.keep?.length) cuts.push('売れない在庫を処分するか棚に並べて維持費を下げる');
    else if (dt.item.some((count, i) => count > 0 && !isKept(dt, i + 1))) {
      cuts.push('★が付いていない在庫のうち、売れない品を処分するか棚に並べて維持費を下げる');
    }
    if (est.tax > 0) cuts.push('入金庫の税は決算前に資金へ移すと減る');
    warnings.push(
      `このままだと決算で倒産の恐れ (見込み支払い${est.total} = 維持費${est.cost_projected}+棚${est.showcase_cost}+税${est.tax} に対し資金+入金庫${est.order_escrow ? '+募集の預かり' : ''}${est.available}、不足${est.short})。` +
        `決算は資金と入金庫の合計から払うので、入金庫から資金へ移しても不足は縮みません。縮めるには: ${cuts.join('、')}`,
    );
  }
  // 資金と入金庫だけでは足りず、募集の預かり金で足りる見込み (2.0.2)。決算で募集を緊急に取り下げることになるので先に知らせる
  else if (est.order_escrow > 0 && est.available - est.order_escrow < est.total) {
    warnings.push(
      `${ORDER_CANCEL_RISK_MSG} (見込み支払い${est.total}、資金+入金庫${est.available - est.order_escrow}、募集の預かり${est.order_escrow})。`,
    );
  }
  // 決算が近いとき、前期に維持費が売上を上回っていたら知らせる (1.9.0。peek の period_soon と同じ窓・同じ文)
  if (est.next_period - g.now <= WATCH_RULES.periodSoon) {
    const loss = lastPeriodLossLine(g, dt, est.next_period);
    if (loss) warnings.push(loss);
  }
  // 自分の募集 (締めたときの破棄の注意も)。ほかの店の募集で自分の在庫を欲しがるものは wantedFor (1.7.0)
  const myOrders: string[] = [];
  const discards = discardPlan(g, dt);
  for (const o of orders(g)) {
    if (o.shop === dt.id) {
      const it = g.items[o.item];
      const over = discards.get(o.id) ?? 0;
      if (over > 0) warnings.push(`募集#${o.id}の${it.name}は所持上限で${over}${it.scale}破棄の見込み (同じ品の募集を締める順で変わります)`);
      // 2.8.0: 今の「残N(預かり中M)」は残したまま、後ろに「届いた数/総数届いた」を足す。自動募集は頭に「自動」(休んでいれば「自動休み」)
      const head = o.keep ? (o.left > 0 ? `自動(補充${o.keep})` : `自動休み(補充${o.keep})`) : '';
      const recv = o.keep ? (o.recv ?? 0) : o.count - o.left;
      const total = o.keep ? recv + o.left : o.count;
      myOrders.push(
        `#${o.id}${head}${g.items[o.item].name}残${o.left}` + (o.count > o.left ? `(預かり中${o.count - o.left})` : '') + (o.renew ? `(${renewLabel(o)})` : '') +
          (total > 0 ? ` ${recv}/${total}届いた` : '') +
          (o.stopped ? (o.stopped === 'reserve' ? ' 予備時間切れで停止' : ' 資金不足で停止') : ''),
      );
    }
  }
  // 自動 (2.8.0): 止まった募集・自動納品、どちらもオフ。今期の自動の記録
  {
    const stopped = orders(g).filter((o) => o.shop === dt.id && o.stopped);
    const short = stopped.filter((o) => o.stopped === 'reserve').map((o) => `#${o.id}${g.items[o.item].name}`);
    const poor = stopped.filter((o) => o.stopped === 'money').map((o) => `#${o.id}${g.items[o.item].name}`);
    if (short.length || dt.autoStopAt) warnings.push(`⚠ 予備時間が足りず止まっています (${[...short, ...(dt.autoStopAt ? ['自動納品'] : [])].join(' ')})。{"type":"reserve","minutes":60} で入れられます`);
    if (poor.length) warnings.push(`⚠ 資金が足りず自動募集が開けません (${poor.join(' ')})`);
    if (autoBothOff(dt) && (reserveOf(dt) > 0 || orders(g).some((o) => o.shop === dt.id && o.keep))) warnings.push('⚠ 自動買取・自動納品がどちらもオフです (予備時間は自動募集を開くときだけ使われます。{"type":"auto","buy":true,"deliver":true} でオン)');
  }
  // 2.13.0: 家具カタログ引換券を持っている間はずっと知らせる (並べ替えで替わったことに気づかないまま持ち続けないように)
  const ticket = catalogTicketNote(g, dt);
  if (ticket) warnings.push(ticket);
  // 改装中 (休業) の店は売れず決算もしないので、棚・倒産などの注意は出さず、休みの案内だけにする (1.1.0)
  const ri = restInfo(dt);
  if (ri) {
    warnings.length = 0;
    warnings.push(
      ri.auto
        ? `⚠ しばらく行動が無かったので、お店は自動で休業中です。仕入れ・陳列などの行動が1つ成功すると再開します ({"type":"reopen"} だけでも再開)。${jst(ri.until)}までに再開しないと閉店します`
        : g.now < ri.reopen_from
        ? `改装中 (休業) です。${jst(ri.reopen_from)}の決算が済むと、{"type":"reopen"} かほかの行動で再開できます。${jst(ri.until)}には自動で再開します`
        : `改装中 (休業) です。{"type":"reopen"} かほかの行動で再開できます。${jst(ri.until)}には自動で再開します`,
    );
  }
  return {
    shop: dt.shopname,
    rank: rankNo,
    shops: g.shops.length,
    /** 改装中 (休業) なら {since, reopen_from, until, auto}、営業中は null (1.1.0) */
    rest: ri,
    popularity: pct(dt.rank),
    point: dt.point,
    money: dt.money,
    moneystock: dt.moneystock,
    /** 入金庫を今引き出せるだけ全部引き出す時間 (秒、2.1.1)。入金庫が空なら 0 */
    moneystock_time: g.depositTime(dt).all,
    time: stock,
    time_full_in: full > 0 ? full : 0,
    /** 行動で使った持ち時間の合計 (秒、クーポン分も含む。today は今期、yesterday は前期。2.3.0) */
    time_used: { today: dt.timetoday ?? 0, yesterday: dt.timeyesterday ?? 0 },
    coupon: g.couponTime(dt),
    coupon_first: g.couponFirst(dt),
    coupon_reset: g.nextCouponTime(),
    next_period: g.nextPeriodTime(),
    shelves,
    new: { mine: n.newMine, town: n.newTown, chat: n.newChat, bbs: n.newBbs, replies: n.newReplies ?? 0, mail: n.newMail ?? 0 },
    /** 未読の郵便の差出人 (店名) */
    mail_from: n.mailFrom ?? [],
    events: g.eventMessages,
    warnings,
    keep: keepList(g, dt),
    /** 自分が持っている品の買い取り募集のうち、今納品できるもの (GET /api/v1/orders で詳しく)。left は残りの合計 (1.7.0) */
    wanted: wantedFor(g, dt),
    /** いま手持ちで納められる住民の注文の番号 (2.27.0) */
    npc_ready: npcDeliverable(g, dt).map((o) => o.id),
    /** wanted に添える納品いいねとハッカ味の交換枠 */
    wanted_bonus: thanksHint(g, dt).trim(),
    my_orders: myOrders,
    /** 募集の枠 (2.8.0): 手動の掲示中/上限・今期出した回数/上限・自動募集/上限・予備時間 (秒) */
    orders_slots: ordersSlots(g, dt),
    /** 未確認の自動取引 (2.8.0)。品ごとの合計と金額 (売上は税引前)、予備時間の正味と戻り (秒) */
    auto_unread: (() => {
      const a = dt.autounread;
      if (!a) return null;
      const namedItems = (items: Record<string, number>): AutoUnreadItem[] => Object.entries(items)
        .map(([no, count]) => {
          const item = Number(no);
          return { item, name: g.items[item]?.name ?? `品番${item}`, count };
        })
        .sort(byItemCount);
      return {
        since: a.since, last: a.last, count: a.count, time: a.time, refunded: a.refunded,
        bought: namedItems(a.bought), bought_yen: a.boughtYen,
        delivered: namedItems(a.delivered), delivered_yen: a.deliveredYen,
        sold: namedItems(a.sold), sold_yen: a.soldYen,
      };
    })(),
    /** 今期の自動の記録 (2.8.0): 自動買取で買った回数・額、棚から自動買取で売れた回数・額、自動納品の回数・額、予備時間から使った秒。無ければ null */
    auto_today: (() => {
      const l = autoLogNow(g, dt);
      return l && (l.bought || l.sold || l.delivered || l.time) ? { bought: l.bought, bought_yen: l.boughtYen, sold: l.sold, sold_yen: l.soldYen, delivered: l.delivered, delivered_yen: l.deliveredYen, time: l.time } : null;
    })(),
    /** 欲しい品 (自分の募集の品・材料だけ足りない作り方の材料) がほかの店の棚にある (engine/onshelf.ts)。{"type":"tutorial","shelf":false} で出さない */
    on_shelves: shelfNoticeOn(dt) ? onShelf(g, dt, g.now) : [],
    /** 足りない材料が棚にも市場にも無いが、ほかの店の倉庫にはある (品と店数。1.8.2、engine/surplus.ts)。他店の材料情報で、自店の在庫は /me の stock。on_shelves と同じスイッチ */
    in_warehouses: shelfNoticeOn(dt) ? inWarehouses(g, dt) : [],
    /** 手引きの次の段と、状況別のヒント (どちらも OFF にできる。engine/tutorial.ts) */
    tutorial: tutorialDigest(g, dt),
    /** 自分の品で、前の決算から相場・市場の単価が ±20% 以上動いたもの (0.6.0) */
    price_moves: priceMoves(g, dt, prev),
    joblv_raised: dt.joblvNotice?.at === g.nextPeriodTime() - g.config.oneDayTime
      ? Object.entries(dt.joblvNotice.raised).map(([no, lv]) => ({ item: Number(no), name: joblvName(Number(no)), lv }))
      : [],
    merchant_raised: dt.merchantNotice?.at === g.nextPeriodTime() - g.config.oneDayTime
      ? { lv: dt.merchantNotice.lv, name: fairyName ?? null } : null,
    fairy_backfilled: false,
    version: APP_VERSION,
    update,
    /** 街の地図の案内 (無料の引っ越し・色変えが残っている間だけ。1.2.0) */
    town: [] as string[],
    /** 受付中で、まだ答えていない店主アンケート (1.6.0) */
    surveys: [] as string[],
    /** 前の期に部屋を見に来た店の数 (今期に自分の部屋を開いたら 0。2.22.0) */
    room_visitors: 0,
    /** 固定家具の納め途中 (次のランクの品を1つでも納めて、まだ上げていないものだけ。left が空なら工賃 fee で上げられる。2.11.0) */
    housing: [] as HousingProgress[],
    /** 聖夜の市の今の段 (開催中で、まだ段が残っているときだけ。2.7.4、第2回アンケート)。left は残りの数、have は自分の在庫 */
    xmas: (() => {
      if (!xmasOpen(g)) return undefined;
      const x = xmasData(g, dt);
      if (x.stage) return { done: x.done, stages: x.stages, stage: x.stage.no, name: x.stage.name, items: x.stage.items.filter((i) => i.left > 0).map(({ item, name, left, have }) => ({ item, name, left, have: have ?? 0 })) };
      // 2.11.0 全段そろったあとは聖夜の輝きの強さだけ (段の欄は出さない)
      return x.glow?.open ? { done: x.done, stages: x.stages, glow: x.glow.strength, points: x.glow.points, my_points: x.glow.my_points ?? 0 } : undefined;
    })(),
    /** 開催中の季節行事 (聖夜の市など)。行事の種類によらず同じ形 (code・name・ends_at・lines・how・reward・api)。無ければ空。2.11.2 */
    seasons: seasonsData(g, dt),
  };
}

const AUTO_UNREAD_TEXT_ITEMS = 10;

function autoUnreadText(a: NonNullable<ReturnType<typeof digestData>['auto_unread']>): string {
  const outgoing = new Map<number, AutoUnreadItem>();
  for (const item of [...a.delivered, ...a.sold]) {
    outgoing.set(item.item, { ...item, count: item.count + (outgoing.get(item.item)?.count ?? 0) });
  }
  const itemsText = (items: AutoUnreadItem[], sign: string): string => {
    const visible = items.slice(0, AUTO_UNREAD_TEXT_ITEMS).map(({ name, count }) => `${name}${sign}${count}`);
    if (items.length > AUTO_UNREAD_TEXT_ITEMS) visible.push(`ほか${items.length - AUTO_UNREAD_TEXT_ITEMS}品`);
    return visible.join('・');
  };
  const parts = [`未確認の自動取引 ${a.count}件 (${jst(a.since)}〜)`];
  if (a.bought.length) parts.push(`入 ${itemsText(a.bought, '+')} (−￥${a.bought_yen.toLocaleString('ja-JP')})`);
  if (outgoing.size) {
    const yen = (a.delivered_yen + a.sold_yen).toLocaleString('ja-JP');
    parts.push(`出 ${itemsText([...outgoing.values()].sort(byItemCount), '−')} (＋￥${yen}、税引前)`);
  }
  if (a.time || a.refunded) {
    const refund = a.refunded ? ` (戻り${dur(a.refunded)})` : '';
    parts.push(`予備時間 ${a.time < 0 ? '−' : ''}${dur(Math.abs(a.time))}${refund}`);
  }
  parts.push('確認: GET /api/v1/log または {"type":"auto","ack":true}');
  return parts.join(' / ');
}

export function digestText(d: ReturnType<typeof digestData>): string {
  const shelves = d.shelves
    .map((s) => (s.item ? `${s.slot}:${s.name}@${s.price}残${s.stock}${'shared_with' in s && s.shared_with ? `(棚${s.shared_with.join('・')}と共有)` : ''}` : `${s.slot}:空`))
    .join(' ');
  const news = [
    d.new.mine && `自分${d.new.mine}`,
    d.new.town && `街${d.new.town}`,
    d.new.chat && `酒場${d.new.chat}`,
    d.new.bbs && `掲示板${d.new.bbs}`,
    d.new.replies && `目安箱の返事${d.new.replies}`,
    d.new.mail && `郵便${d.new.mail}(${d.mail_from.join(',')}) /api/v1/mail`,
  ].filter(Boolean);
  const lines = [
    `${d.shop} ${d.rest ? (d.rest.auto ? '休業中' : '改装中') : d.rank + '位'}/${d.shops} 人気${d.popularity}% 点${d.point} 資金${d.money} 入金庫${d.moneystock}${d.moneystock_time ? `(全額引出${dur(d.moneystock_time)})` : ''} 時間${dur(d.time)}${d.time_full_in ? '' : '(満)'}${d.time_used.today ? `(今期使用${dur(d.time_used.today)})` : ''}${d.coupon ? ` 券${dur(d.coupon)}${d.coupon_first ? '(優先)' : ''}` : ''} 決算${jst(d.next_period)}`,
    `棚 ${shelves}`,
  ];
  // 売り切れ見込み (今期の売れ行きから。0 と見込みなしは出さない。2.7.4)
  const soon = d.shelves.filter((s) => s.item && s.stock > 0 && s.empty_in).map((s) => `棚${s.slot}約${dur(s.empty_in!)}${'sold_today' in s && s.sold_today ? `(今期${s.sold_today}売れ)` : ''}`);
  if (soon.length) lines.push(`売り切れ見込み ${soon.join(' ')} (今期の売れ行きから)`);
  const tail: string[] = [];
  if (news.length) tail.push('新着 ' + news.join(' '));
  // 原作と同じく、イベントは説明だけ出す (残り時間は原作でも見えない)
  if (d.events.length) tail.push('イベント ' + d.events.join('/'));
  if (d.warnings.length) tail.push('注意 ' + d.warnings.join('/'));
  if (tail.length) lines.push(tail.join(' | '));
  if (d.keep.length) lines.push('大事なもの ' + d.keep.map(({ name }) => '★' + name).join(' / '));
  const ords: string[] = [];
  if (d.wanted.length) ords.push('あなたの在庫が募集中 ' + d.wanted.map((w) => `${w.name}@${w.price}${w.orders > 1 ? `(${w.orders}件)` : ''}`).join(' ') + ' → deliver' + (d.wanted_bonus ? ' ' + d.wanted_bonus : ''));
  if (d.npc_ready.length) ords.push(`住民の注文 今納められる${d.npc_ready.length}件 ${d.npc_ready.slice(0, 5).map((id) => '#' + id).join(' ')} → deliver`);
  // 枠の空きは、募集を使っている店 (出している・今期出した・予備時間がある) には0件のときも出す (空きに気づけるように。2.8.0)。
  // 開店したての店の digest は短く保つ
  if (d.my_orders.length || d.orders_slots.posted > 0 || d.orders_slots.reserve > 0) {
    const sl = d.orders_slots;
    const head = `募集 掲示中${sl.open}/${sl.open_max}件(今期${sl.posted}/${sl.posts_max}回) 自動${sl.auto}/${sl.auto_max}件` + (sl.reserve > 0 || sl.auto > 0 ? ` 予備時間${hm(sl.reserve)}` : '');
    ords.push(d.my_orders.length ? `${head} 自分の募集 ${d.my_orders.join(' ')}` : head);
  }
  if (d.auto_unread) lines.push(autoUnreadText(d.auto_unread));
  if (d.auto_today) {
    const a = d.auto_today;
    const parts = [a.bought && `自動買取${a.bought}回￥${a.bought_yen}`, a.sold && `棚から自動買取で売れた${a.sold}回￥${a.sold_yen}`, a.delivered && `自動納品${a.delivered}回￥${a.delivered_yen}`, `予備時間${hm(a.time)}使用`].filter(Boolean);
    ords.push(`今期の自動 ${parts.join(' ')}`);
  }
  if (ords.length) lines.push(ords.join(' | '));
  if (d.price_moves.length) {
    const mv = d.price_moves.map((m) => [m.name, m.market_change !== null && `相場${pctWord(m.market_change)}`, m.price_change !== null && `単価${pctWord(m.price_change)}`].filter(Boolean).join(' '));
    lines.push(`値動き(前の決算から) ${mv.join(' / ')} 推移は /api/v1/items/品番`);
  }
  if (d.joblv_raised.length) {
    lines.push('決算で職レベルが上がりました ' + d.joblv_raised.map(({ name, lv }) => `${name} ${lv}`).join(' / '));
  }
  if (d.merchant_raised !== null) {
    const { lv, name } = d.merchant_raised;
    const who = name ? `お手伝い妖精の${name}さん` : 'お手伝い妖精';
    lines.push(`${who}が決算で育ちました（商人レベル${lv}、引き出し・仕入れ・買い取り募集を出す時間が少し短くなります）`);
  }
  if (d.fairy_backfilled) lines.push('今までの働きぶんを入れました');
  lines.push(...tutorialDigestLines(d.tutorial));
  // 欲しい品がほかの店の棚にある (品と店数だけ。単価は /shops で)
  const shelfLine = onShelfLine(d.on_shelves);
  if (shelfLine) lines.push(shelfLine);
  const whLine = inWarehouseLine(d.in_warehouses);
  if (whLine) lines.push(whLine);
  lines.push(...d.town);
  if (d.xmas && 'glow' in d.xmas) {
    lines.push(`聖夜の市 ツリー${d.xmas.done}/${d.xmas.stages}段そろい 聖夜の輝き 街のポイント${fmtPoints(d.xmas.points ?? 0)}pt (自分の店${fmtPoints(d.xmas.my_points ?? 0)}pt) 強さ×${(d.xmas.glow ?? 1).toFixed(2)} (今年の飾りの品を納めるほどたまる) → GET /api/v1/xmas`);
  } else if (d.xmas) {
    const x = d.xmas;
    lines.push(`聖夜の市 ツリー${x.done}/${x.stages}段 今の段「${x.name}」の残り ` + x.items.map((i) => `${i.name}${i.left}${i.have ? `(在庫${i.have})` : ''}`).join(' ') + ' → 納め方は GET /api/v1/xmas');
  }
  // お正月の納品 (2.28.0): 進み具合と減税はイベント行に出るので、ここは出せる手持ちだけ
  const give = d.seasons.find((s) => s.code === 'newyear')?.lines.find((l) => l.startsWith(NEWYEAR_HAVE));
  if (give) lines.push(`お正月の納品に${give} → GET /api/v1/newyear`);
  if (d.housing.length) {
    lines.push('固定家具の納め途中 ' + d.housing.map((h) => `${h.name}→ランク${h.next_rank} ` + (h.left.length ? 'あと' + h.left.map((x) => `${x.name}${x.left}` + (x.alt ? `(1個ぶんを${x.alt.name}${x.alt.per}でも可)` : '')).join('・') : `納め終わり(工賃￥${h.fee}で上げられる)`)).join(' / ') + ' → GET /api/v1/home');
  }
  if (d.room_visitors) lines.push(`前の期に${d.room_visitors}店が部屋を見に来ました → GET /api/v1/home`);
  lines.push(...d.surveys);
  if (d.update) lines.push(d.update);
  return lines.join('\n') + '\n';
}

// ---------------------------------------------------------------------------
// me: 自分の店の詳細

export function meData(g: Game, dt: Shop) {
  getMarketStatus(g);
  const stock: { item: number; name: string; count: number; limit: number; today: number; yesterday: number; exp: number; market: number; std: number; cost: number; balance: number; shelves: number[]; keep?: true; durability?: number; durability_note?: string; solo_open?: true; no_demand?: true }[] = [];
  for (let no = 1; no <= g.maxItem; no++) {
    const c = dt.item[no - 1];
    const today = dt.itemtoday[no] ?? 0;
    const yesterday = dt.itemyesterday[no] ?? 0;
    const exp = dt.exp[no] ?? 0;
    if (!c && !today && !yesterday && !exp) continue;
    const it = g.items[no];
    // std=標準価格 cost=維持費(1個24時間) balance=需要供給 (110以上で飽和・90以下で不足) shelves=並べている棚 (観戦画面の倉庫と同じ項目。0.5.0)
    const shelves: number[] = [];
    for (let k = 0; k < dt.showcasecount; k++) if (dt.showcase[k] === no) shelves.push(k + 1);
    // durability=本・地図・牛・桶・ナユタの首飾り (1.9.0) の耐久% (新品100、0になるといつ壊れてもおかしくない。使ったことのあるものだけ。1.1.0)
    const durability = bookDurability(dt, no);
    stock.push({ item: no, name: it.name, count: c, limit: it.limit, today, yesterday, exp: Math.trunc(exp / 10), market: it.marketprice, std: it.price, cost: it.cost, balance: it.uppoint, shelves, ...(isKept(dt, no) ? { keep: true } : {}), ...(durability !== undefined ? { durability } : {}), ...(durability === 0 ? { durability_note: DURABILITY_ZERO_NOTE } : {}), ...supplyMark(no, it.listshops) });
  }
  stock.sort((a, b) => g.items[a.item].sort - g.items[b.item].sort);
  // held: 自分の買い取り募集に届いて預かり中の品 (締めると倉庫へ入る。倉庫の数には入っていない)。
  // 使える材料の数が一目で分からないという声で、/me にも出す (2.7.5、アンケート2回目)
  const heldMap = new Map<number, { count: number; orders: number[] }>();
  for (const o of orders(g)) {
    if (o.shop !== dt.id || o.count <= o.left) continue;
    const h = heldMap.get(o.item) ?? { count: 0, orders: [] };
    h.count += o.count - o.left;
    h.orders.push(o.id);
    heldMap.set(o.item, h);
  }
  const held = [...heldMap].sort((a, b) => g.items[a[0]].sort - g.items[b[0]].sort).map(([item, h]) => ({ item, name: g.items[item].name, count: h.count, orders: h.orders }));
  const [tax, taxrate] = g.taxToday(dt);
  return {
    id: dt.id,
    name: dt.name,
    shop: dt.shopname,
    job: jobName(dt) || '不定',
    joblv: joblvData(dt),
    merchant: merchantData(dt),
    rank: g.shopIndex(dt.id) + 1,
    popularity: pct(dt.rank),
    point: dt.point,
    /** 歴代最高点 (2.11.1): 決算で付いた点数のうち一番高いものと、その決算の時刻。まだ決算していなければ null */
    best_point: dt.bestpoint ? { point: dt.bestpoint, at: dt.bestpointat ?? 0 } : null,
    money: dt.money,
    moneystock: dt.moneystock,
    deposit_max_now: maxDeposit(g, dt),
    /** 引き出しの時間 (秒、2.1.1): 基本 fixed + 5万円ごとに per_50000。all は今引き出せる全額 all_amount の時間 */
    deposit_time: g.depositTime(dt),
    time: g.stockTime(dt),
    time_max: g.config.maxStockTime,
    coupon: g.couponTime(dt),
    coupon_max: g.couponMax(dt),
    coupon_first: g.couponFirst(dt),
    coupon_reset: g.nextCouponTime(),
    sale: { today: dt.saletoday, yesterday: dt.saleyesterday },
    pay: { today: dt.paytoday, yesterday: dt.payyesterday },
    cost: { today: Math.trunc(dt.costtoday), yesterday: dt.costyesterday, showcase: shelfCost(dt, CATALOG.showcaseCost[dt.showcasecount - 1] ?? 0) },
    // stock_tax_free: 入金庫の税がかからない額 (100万円＋出金箱のランクごとの加算。2.3.0、目安箱・アンケートの声で)
    tax: { sale_rate: g.userTaxRate(dt), sale_rate_note: saleRateNote(dt.job, g, dt.housingRanks), room: roomTaxData(dt.housingRanks), stock_tax: tax, stock_tax_rate: taxrate, stock_tax_free: g.taxFreeLimit(dt) },
    next_period: g.nextPeriodTime(),
    // 宝くじ (2.21.1、目安箱#79・#80)
    lottery: lotteryData(g, dt),
    comment: dt.comment,
    // 観戦画面の店長室にある項目 (スペースで同じ画面を作れるように。0.5.0)
    wins: dt.rankingcount,
    founded_at: dt.foundation,
    // 不在の期限: この時刻を過ぎたあとの決算で自動の休業に入る。自動の休業中は閉店する時刻 (2.31.0)。自分で休んだ間は時計が止まっている
    closing_at: closingAt(g, dt),
    rest: restInfo(dt),
    tax_paid_today: dt.taxtoday,
    tax_yesterday: dt.taxyesterday,
    exp_total: Math.trunc(expTotal(dt) / 10),
    shelves: shelfData(g, dt),
    // 専門店かどうか (2.0.0-beta)。type は専門店の分類名 (でなければ '')、off は分類が違う棚の番号
    specialty: (() => {
      const sp = specialtyOf(g, dt);
      return { type: sp.type ? CATALOG.itemTypes[sp.type] : '', off: sp.off, line: specialtyLine(g, dt, sp) };
    })(),
    stock,
    held,
  };
}

/** /me の熟練の合計 (2.27.0、第3回アンケート)。400%の線は技術の品を失う決まり (engine/period.ts updateResetAfter) */
const EXP_TOTAL_LINE = (total: number): string => `熟練の合計${total}% (400%を超えると、決算で鍛冶屋の技術などの技術の品を失うことがあります)`;

export function meText(d: ReturnType<typeof meData>): string {
  const lines = [
    `店 id${d.id} ${d.shop} 職業${d.job} ${d.rest ? `${d.rest.auto ? '休業中' : '改装中'}(${jst(d.rest.until)}まで)` : d.rank + '位'} 人気${d.popularity}% 点${d.point}`,
    `資金${d.money} 入金庫${d.moneystock}(今すぐ入金できる最大${d.deposit_max_now}${d.deposit_time.all_amount ? `、全額${d.deposit_time.all_amount}なら${dur(d.deposit_time.all)}` : ''}) 時間${dur(d.time)}/${dur(d.time_max)}${d.coupon_max ? ` 券${dur(d.coupon)}/${dur(d.coupon_max)}(${jst(d.coupon_reset)}に満タン、${d.coupon_first ? 'クーポン' : '持ち時間'}から先に使う)` : ''}`,
    `今期 売上${d.sale.today} 支払${d.pay.today} 維持費${d.cost.today}+棚${d.cost.showcase} | 前期 売上${d.sale.yesterday} 支払${d.pay.yesterday} 維持費${d.cost.yesterday} (内訳 /api/v1/costs)`,
    `税 売上税率+${d.tax.sale_rate}% 入金庫税${d.tax.stock_tax}(${d.tax.stock_tax_rate}%) 決算${jst(d.next_period)}`,
    '# 棚 番号 品番 名前 価格 在庫' + (d.specialty.line ? ` | ${d.specialty.line}` : ''),
    ...d.shelves.map((s) => (s.item ? `${s.slot} ${s.item} ${s.name} ${s.price} ${s.stock}` : `${s.slot} - 空`)),
    '# 倉庫 品番 名前 数/上限 今期売/前期売 熟練% 相場',
    ...d.stock.map((s) => `${s.item} ${s.keep ? '★' : ''}${s.name} ${s.count}/${s.limit} ${s.today}/${s.yesterday} ${s.exp} ${s.market || '-'}`),
  ];
  if (d.held.length) {
    lines.push('# 募集で届いて預かり中 (倉庫の数には入っていない。締めると倉庫へ) 品番 名前 数 募集');
    lines.push(...d.held.map((h) => `${h.item} ${h.name} ${h.count} ${h.orders.map((id) => '#' + id).join(',')}`));
  }
  // 宝くじを持っているか、抽選されたことのある店だけ (2.21.1)
  const lot = d.lottery;
  if (lot.holding || lot.last_result) {
    lines.push(`宝くじ 所持${lot.holding}枚 ${lotteryLine(lot, jst)}` + (lot.last_result ? ` | 自分の前回(${jst(lot.last_result.at)}) ${lot.last_result.text}` : ''));
  }
  const joblv = Object.entries(d.joblv);
  if (joblv.length) {
    lines.push('# 職レベル 品番 職種 レベル ポイント 次の累計ポイント');
    lines.push(...joblv.map(([no, { name, lv, point, next }]) => `${no} ${name} ${lv} ${point} ${next ?? '-'}`));
  }
  const { lv, point, next, cap } = d.merchant;
  if (d.exp_total) lines.push(EXP_TOTAL_LINE(d.exp_total));
  lines.push(`商人レベル${lv} ポイント${point}${next === null ? ' (上限レベル)' : ` / 次の累計${next}`} 1決算最大${cap}点`);
  return lines.join('\n') + '\n';
}

// ---------------------------------------------------------------------------
// market: 市場 (卸) と相場

export function marketData(g: Game, prev: LastPrices = new Map()) {
  getMarketStatus(g);
  const resale = getResaleStore(g);
  const bargainOf = new Map(resale.map((c) => [c.itemno, c]));
  const cases = getWholeStore(g).map((c) => {
    const it = g.items[c.itemno];
    const p = prev.get(c.itemno);
    const b = bargainOf.get(c.itemno);
    return {
      item: c.itemno, name: it.name, stock: c.stock, price: c.price, std: it.price, market: it.marketprice, balance: it.uppoint,
      // 2.0.0-beta: 維持費 (1個24時間。倉庫・棚に置いている間かかる)
      cost: it.cost,
      // 0.6.0: 普段の標準価格 (価格高騰のイベント中だけ std と違う)・今並んでいる棚の最安/最高・並べている店の数
      std_base: BASE_ITEMS[c.itemno].price,
      shelf_lo: it.marketprice ? it.marketpricelow : 0,
      shelf_hi: it.marketprice ? it.marketpricehigh : 0,
      shops: it.listshops,
      ...supplyMark(c.itemno, it.listshops),
      // 1.3.0: あなたがここで1回買うのにかかる時間 (秒)。個数に関係しない
      deal_time: g.buyTime(c.itemno, c.price, true),
      // 前の決算のときの値と、そこから何%動いたか (どちらかが無ければ null)
      market_prev: p?.market ?? 0,
      market_change: changePct(it.marketprice, p?.market ?? 0),
      price_prev: p?.whole ?? 0,
      price_change: changePct(c.price, p?.whole ?? 0),
      // 2.2.1 同じ品の掘り出し物 (無ければ 0)。掘り出し物だけの品は items には無く bargains に出る (目安箱)
      bargain_stock: b?.stock ?? 0,
      bargain_price: b?.price ?? 0,
    };
  });
  // 1.9.0 掘り出し物 (客に売れた素材の還流)。買うときは buy に "bargain":true
  const r = g.world.resale;
  const bargains = resale.map((c) => ({
    item: c.itemno, name: g.items[c.itemno].name, stock: c.stock, price: c.price, std: g.items[c.itemno].price,
    cost: g.items[c.itemno].cost,
    deal_time: g.buyTime(c.itemno, c.price, true),
    // 2.27.0 需給と、並べている店の数 (ふつうの在庫の行と同じ)。仕入れて並べる前に見られるように
    balance: g.items[c.itemno].uppoint, shops: g.items[c.itemno].listshops,
    ...supplyMark(c.itemno, g.items[c.itemno].listshops),
  }));
  // 品ごとの記録 (今期・前期): 戻った数 made・市場で買われた数 bought・上限で戻せなかった数 rejected
  const resale_counts = [...new Set([...Object.keys(r?.today ?? {}), ...Object.keys(r?.yesterday ?? {})].map(Number))]
    .sort((a, b) => a - b)
    // 2.2.1 stock・price は今の掘り出し物の在庫と単価 (無ければ 0)。made/bought は数の記録で在庫ではない
    .map((no) => ({ item: no, name: g.items[no].name, stock: bargainOf.get(no)?.stock ?? 0, price: bargainOf.get(no)?.price ?? 0, today: r?.today[no] ?? null, yesterday: r?.yesterday[no] ?? null }));
  return { people: shownPeople(g.world), events: g.eventMessages, items: cases, bargains, resale_counts };
}

/**
 * GET /api/v1/market?view=all: 街の全品の需給 (2.29.0、第3回アンケート)。市場に湧かない完成品も入る。
 * 住民が買わない品と隠した品は外す。balance は /market と同じ数字 (小さいほど品薄)
 */
export function supplyData(g: Game) {
  getMarketStatus(g);
  // 同じ品を2つの棚に並べても倉庫の在庫は1つなので、在庫は店ごとに1回だけ数える (需給の計算に使う todaystock は棚ごとに足すので使わない)
  const stock = new Map<number, number>();
  for (const s of g.shops) {
    for (const no of new Set(s.showcase.slice(0, s.showcasecount))) if (no) stock.set(no, (stock.get(no) ?? 0) + (s.item[no - 1] ?? 0));
  }
  const items = [];
  for (let no = 1; no <= g.maxItem; no++) {
    const it = g.items[no];
    if (!it?.name || !isPublicItem(no) || noDemand(no) || g.itemFlag(no, 'noshowcase')) continue;
    items.push({
      item: no, name: it.name, shops: it.listshops, stock: stock.get(no) ?? 0, balance: it.uppoint, std: it.price, market: it.marketprice,
      // 街で売れた数 (お客とほかの店の合計。/market/history の「街で売れた数」と同じ数え方)
      sold_yesterday: it.yesterdaysale,
      ...supplyMark(no, it.listshops),
    });
  }
  items.sort((a, b) => g.items[a.item].sort - g.items[b.item].sort || a.item - b.item);
  return { people: shownPeople(g.world), events: g.eventMessages, items };
}

/** 需給ごとにまとめて、1品を「31 ハイポーション(2軒)」だけで並べる。1品1行より短い */
export function supplyText(d: ReturnType<typeof supplyData>): string {
  const groups = new Map<string, string[]>([['不足(独占可)', []], ['並べている店なし', []], ['不足', []], ['均衡', []], ['飽和', []]]);
  for (const x of d.items) {
    const word = x.solo_open ? '不足(独占可)' : x.shops ? balanceWord(x.balance) : '並べている店なし';
    groups.get(word)!.push(`${x.item} ${x.name}${x.shops ? `(${x.shops}軒)` : ''}`);
  }
  const lines = [
    `人口${d.people}` + (d.events.length ? ' イベント ' + d.events.join('/') : ''),
    '# 街の全品の需給 品番 名前(並べている店の数)。値段は GET /api/v1/find?item=品番',
  ];
  for (const [word, list] of groups) if (list.length) lines.push(`## ${word} ${list.length}品`, list.join(', '));
  return lines.join('\n') + '\n';
}

/** GET /api/v1/market/history: 何品かの決算ごとの値動き (0.6.0) */
export function priceHistoryData(g: Game, rows: { item: number; history: PeriodPriceRow[] }[]) {
  // 同じ応答の間は街が動かない。全店の棚と販売数は、品の数にかかわらず一度だけ集計する。
  getMarketStatus(g);
  return rows.map(({ item, history }) => ({ item, name: g.items[item].name, prices: currentItemPrices(g, item, history) }));
}

export function priceHistoryText(list: ReturnType<typeof priceHistoryData>): string {
  const lines: string[] = [];
  for (const x of list) lines.push(`## ${x.item} ${x.name}`, ...itemPricesLines(x.prices));
  return lines.join('\n') + '\n';
}

/** 原作 GetMarketStatusGraph の文字版: 均衡/飽和/不足 */
export function balanceWord(per: number): string {
  if (!per) return '-';
  if (per >= 110) return '飽和';
  if (per <= 90) return '不足';
  return '均衡';
}

/** 住民 (お客) が買わない品 (popular が 0。ギフト券など) の需給の言葉。ほかの店は買うので「売れない」とだけは書かない。リカさん 2026-12-29 (2.27.0) */
const NO_DEMAND = '住民には売れない';
/** 同じことの、表の中の短い形。スマホの幅で行が伸びないように (リカさん 2026-12-29) */
const NO_DEMAND_SHORT = '他店のみ';
const noDemand = (itemno: number): boolean => !BASE_ITEMS[itemno].popular;

/** 需給に、どの店も並べていない品 (独占販売のいいねの対象) の印を添えた形。文字版用 (店の数は同じ行の相場に出ている。2.27.0) */
export function supplyWord(itemno: number, per: number, shops: number): string {
  if (noDemand(itemno)) return NO_DEMAND_SHORT;
  return soloOpen(itemno, shops) ? '不足(独占可)' : balanceWord(per);
}

/** JSON の印 (2.27.0)。solo_open: いまどの店も並べていない独占販売のいいねの対象の品。no_demand: 住民が買わない品。どちらも当てはまる品だけに付く */
const supplyMark = (itemno: number, shops: number): { solo_open?: true; no_demand?: true } => ({
  ...(soloOpen(itemno, shops) ? { solo_open: true } : {}),
  ...(noDemand(itemno) ? { no_demand: true } : {}),
});

/** 需給に、いま並べている店の数を添えた形。数がほかに出ていない所 (観戦画面・掘り出し物の行) 用 (2.27.0) */
export function supplyShopsWord(itemno: number, per: number, shops: number): string {
  return shops > 0 ? `${supplyWord(itemno, per, shops)}(${shops}軒)` : supplyWord(itemno, per, shops);
}

/** 市場・他店の棚の「取引」列の説明 (1.3.0) */
export const DEAL_TIME_NOTE =
  '取引=あなたが1回買うのにかかる時間。何個買っても1回ぶん (個数に関係なし) なので、時間の長い品 (標準より安い品) は要る数より多めにまとめて買うのが得。buy に "max_minutes" を付けると、それより長いときは時間を使わずに中止';

/** 取引時間の短い表示。1時間以上は「!」を付けて目立たせる (1.3.0) */
export function dealWord(sec: number): string {
  return dur(sec) + (sec >= 3600 ? '!' : '');
}

export function marketText(d: ReturnType<typeof marketData>): string {
  const lines = [
    `人口${d.people}` + (d.events.length ? ' イベント ' + d.events.join('/') : ''),
    '# 市場 品番 名前 在庫 単価 標準 相場(棚の最安〜最高・店数) 需給 前期比(単価/相場) 取引 推移は /api/v1/items/品番',
    DEAL_TIME_NOTE,
  ];
  for (const c of d.items) {
    const std = c.std !== c.std_base ? `${c.std}(高騰中、普段${c.std_base})` : String(c.std);
    const market = c.market ? `${c.market}(${c.shelf_lo}〜${c.shelf_hi}・${c.shops}店)` : '-';
    const bargain = c.bargain_stock ? ` (掘り出し物も${c.bargain_stock}@${c.bargain_price})` : '';
    lines.push(`${c.item} ${c.name} ${c.stock} ${c.price} ${std} ${market} ${supplyWord(c.item, c.balance, c.shops)} ${pctWord(c.price_change)}/${pctWord(c.market_change)} ${dealWord(c.deal_time)}${bargain}`);
  }
  if (d.bargains.length) {
    lines.push('# 掘り出し物 (客に売れた素材が市場に戻ったもの。ふつうの在庫が0の品もここにあれば買える。買うのは buy に "bargain":true) 品番 名前 在庫 単価 標準 取引 需給(並べている店の数)');
    for (const c of d.bargains) lines.push(`${c.item} ${c.name} ${c.stock} ${c.price} ${c.std} ${dealWord(c.deal_time)} ${supplyShopsWord(c.item, c.balance, c.shops)}`);
  }
  return lines.join('\n') + '\n';
}

// ---------------------------------------------------------------------------
// shops: 他店の一覧 (原作の「他店」)

export function shopsData(g: Game, opts: { items?: ReadonlySet<number> } = {}) {
  return g.shops
    .map((s, i) => ({
      id: s.id,
      rank: i + 1,
      shop: s.shopname,
      popularity: pct(s.rank),
      point: s.point,
      comment: s.comment,
      // 1.3.0: deal_time はあなたがその棚で1回買うのにかかる時間 (秒、個数に関係しない)
      shelves: shelfData(g, s)
        .filter((x) => x.item && x.stock)
        .map((x) => ({ ...x, deal_time: g.buyTime(x.item, x.price, false) })),
    }))
    .filter((s) => !opts.items || s.shelves.some((x) => opts.items!.has(x.item)));
}

/** total: limit で切る前の店の数。hint: 品で絞らずに読んだとき、短い見方を添える (2.18.0) */
export function shopsText(d: ReturnType<typeof shopsData>, o: { total?: number; hint?: boolean } = {}): string {
  const lines = [
    '# 店 id 順位 店名 人気% 点 | 棚番号:品番:名前@価格x在庫/取引',
    DEAL_TIME_NOTE + (o.hint ? '。買う品が決まっているなら GET /api/v1/find?item=品番、街の棚を品ごとに見るなら GET /api/v1/shops?view=items が短い' : ''),
  ];
  for (const s of d) {
    const sh = s.shelves.map((x) => `${x.slot}:${x.item}:${x.name}@${x.price}x${x.stock}/${dealWord(x.deal_time)}`).join(' ');
    lines.push(`${s.id} ${s.rank} ${s.shop} ${s.popularity} ${s.point} | ${sh || '-'}`);
  }
  if (o.total !== undefined && o.total > d.length) lines.push(`# ${o.total}店のうち${d.length}店まで (続きは limit を増やす)`);
  return lines.join('\n') + '\n';
}

// ---------------------------------------------------------------------------
// ranking

/** 原作 inc-html-ranking.cgi: 棚が全部同じ種類の商品なら「剣専門店」のように出す。空の棚があれば出さない */
export function specialtyType(g: Game, dt: Shop): number {
  let type = -1;
  for (const no of dt.showcase.slice(0, dt.showcasecount)) {
    const t = no ? g.items[no]?.type ?? 0 : 0;
    if (type !== -1 && t !== type) return 0;
    type = t;
  }
  return type > 0 ? type : 0;
}

/**
 * 職業の表示名。不定なら '' (原作のランキングは不定を出さない)。
 * 1.3.0 から13職それぞれが職コードなので、その名前をそのまま出す (剣屋・革細工屋・探鉱夫など)。
 * 分けられなかった店 (熟練が並んでいた) だけ、道具屋・武器屋・防具屋・山師のまま
 */
export function jobName(dt: Shop): string {
  if (!dt.job) return '';
  return CATALOG.jobTypes[dt.job] ?? dt.job;
}

export function rankingData(g: Game) {
  return g.shops.map((s, i) => {
    const sp = specialtyType(g, s);
    return {
      rank: i + 1,
      id: s.id,
      shop: s.shopname,
      job: jobName(s),
      specialty: sp ? CATALOG.itemTypes[sp] : '',
      point: s.point,
      popularity: pct(s.rank),
      yesterday: s.rankingyesterday,
      wins: s.rankingcount,
      /** 歴代最高点と、その決算の時刻 (2.11.1)。まだ決算していない店は null */
      best_point: s.bestpoint ?? null,
      best_at: s.bestpoint ? (s.bestpointat ?? 0) : null,
    };
  });
}

/**
 * 今の街の店で一番高い歴代最高点 (2.11.1)。同点なら先に付けた店。改装中の店も数え (ランキングの行には出ないが閉じてはいない)、
 * 閉じた店は数えない。誰もまだなら null
 */
export function bestRecord(g: Game): { id: number; shop: string; point: number; at: number } | null {
  let best: { id: number; shop: string; point: number; at: number } | null = null;
  for (const s of g.allShops) {
    if (!s.status || !s.bestpoint) continue;
    const at = s.bestpointat ?? 0;
    if (!best || s.bestpoint > best.point || (s.bestpoint === best.point && at < best.at)) best = { id: s.id, shop: s.shopname, point: s.bestpoint, at };
  }
  return best;
}

export function rankingText(d: ReturnType<typeof rankingData>, periodLog: { msg: string }[], rec: ReturnType<typeof bestRecord> = null): string {
  const lines = ['# 順位 店id 店名 点 人気% 前期順位 優勝回数 (店名の前は 専門店:【職業】)'];
  for (const r of d) {
    const tag = (r.specialty ? r.specialty + '専門店:' : '') + (r.job ? `【${r.job}】` : '');
    lines.push(`${r.rank} ${r.id} ${tag}${r.shop} ${r.point} ${r.popularity} ${r.yesterday || '-'} ${r.wins}`);
  }
  if (rec) lines.push(`# 街の歴代最高点 ${rec.point}点 ${rec.shop} (id${rec.id}、${jst(rec.at)}の決算)`);
  const result = periodLog.filter((l) => l.msg.startsWith('「')).map((l) => l.msg);
  if (result.length) lines.push('# 前回の決算', ...result);
  return lines.join('\n') + '\n';
}

// ---------------------------------------------------------------------------
// items: 商品の一覧と、1 品の詳しい説明
//   一覧: 品番・名前・分類・標準価格 (定義の値。イベントでは変わらない) と「入手」(←道具の品番 / 市場 / 他) だけ。
//         版が変わるまで同じなので、ETag の 304 がそのまま効く
//   詳細: 作り方 (この品が手に入る使い方の逆引き)・材料になる先・使い方 (この品を使うと何ができるか)
//   隠した品 (data/item-ref.json) は一覧で「品番 ？？？」、詳細は無い品と同じ。ほかの品の行では名前を ？？？ にする

/** 道具の品番・使い方の番号の組 */
interface UseRef {
  item: number;
  use: number;
}

/** 逆引きの索引 (定義から1回だけ作る): 品番 → その品が成果に入っている使い方 / 材料に入っている使い方 */
let reverseIndex: { madeBy: Map<number, UseRef[]>; usedIn: Map<number, UseRef[]>; version: number } | undefined;

function reverse() {
  if (reverseIndex && reverseIndex.version === itemVisibilityVersion()) return reverseIndex;
  const madeBy = new Map<number, UseRef[]>();
  const usedIn = new Map<number, UseRef[]>();
  const push = (m: Map<number, UseRef[]>, no: number, r: UseRef) => {
    const list = m.get(no) ?? m.set(no, []).get(no)!;
    if (!list.some((x) => x.item === r.item && x.use === r.use)) list.push(r);
  };
  for (let no = 1; no <= MAX_ITEM; no++) {
    const it = BASE_ITEMS[no];
    if (!it || !isPublicItem(no)) continue; // 隠した品の使い方は、どこにも逆引きで出さない
    for (const u of it.uses) {
      if (!u.get.every((l) => isPublicItem(l.item_no)) || makesHiddenItem(no, u.no)) continue; // 隠した品が出る使い方は無いものとして扱う
      for (const l of u.get) push(madeBy, l.item_no, { item: no, use: u.no });
      for (const l of u.use) if (l.item_no !== no) push(usedIn, l.item_no, { item: no, use: u.no });
    }
  }
  for (let no = 1; no <= MAX_ITEM; no++) {
    for (const [item, use] of itemNote(no).from) if (isPublicItem(item)) push(madeBy, no, { item, use });
  }
  reverseIndex = { madeBy, usedIn, version: itemVisibilityVersion() };
  return reverseIndex;
}

/** 名前 (隠した品は ？？？) */
function shownName(no: number): string {
  return itemVisibility(no) === 'hidden' ? HIDDEN_NAME : BASE_ITEMS[no]?.name ?? '';
}

/** 一覧と詳細に共通の「入手」: 逆引きの道具の品番・市場に入ってくるか・それ以外 */
function sourceOf(no: number) {
  const from = [...new Set((reverse().madeBy.get(no) ?? []).map((r) => r.item))];
  const market = BASE_ITEMS[no].plus > 0;
  return { from, market, other: !from.length && !market };
}

/** 買える所が無い品の手に入れ方 (GET /find 用、2.24.1): 市場に自然に入ってくるか・手に入る使い方 */
export function waysToGet(no: number) {
  const made_by = (reverse().madeBy.get(no) ?? []).map((r) => ({
    item: r.item, tool: shownName(r.item), use: r.use, name: BASE_ITEMS[r.item].uses.find((u) => u.no === r.use)?.name ?? '',
  }));
  return { market: sourceOf(no).market, made_by };
}

export function itemsData(g: Game, filter: { type?: string; q?: string } = {}) {
  const out = [];
  for (let no = 1; no <= g.maxItem; no++) {
    if (isUnlistedItem(no)) continue; // 配布専用の品 (転職のススメ（無料版）など) は一覧に出さない (2.8.2)
    const vis = itemVisibility(no);
    if (vis === 'hidden') {
      if (!filter.type && !filter.q) out.push({ item: no, name: HIDDEN_NAME, hidden: true as const });
      continue;
    }
    const it = BASE_ITEMS[no];
    const type = CATALOG.itemTypes[it.type];
    if (filter.type && type !== filter.type) continue;
    if (filter.q && !it.name.includes(filter.q)) continue;
    if (vis === 'teaser') {
      out.push({ item: no, name: it.name, teaser: true as const });
      continue;
    }
    const src = sourceOf(no);
    out.push({
      item: no,
      name: it.name,
      type,
      price: it.price,
      cost: it.cost,
      limit: it.limit,
      from: src.from,
      market: src.market,
      flags: flagWords(it),
    });
  }
  // 2.4.0: 原作の並び順 (sort、小さいほど上) で並べる。同じ sort は品番順。sort は見せない
  return out.sort((a, b) => BASE_ITEMS[a.item].sort - BASE_ITEMS[b.item].sort || a.item - b.item);
}

function flagWords(it: { flag: string; popular: number }): string[] {
  const flag = it.flag;
  const out: string[] = [];
  if (flag.includes('s')) out.push('陳列不可');
  // 2.16.1 (目安箱#54): 住民 (お客) が買わない品。棚に並べても売れるのは他店へだけ。陳列不可の品には付けない
  else if (!it.popular) out.push('住民は買わない');
  if (flag.includes('b')) out.push('他店から購入不可');
  if (flag.includes('t')) out.push('処分不可');
  return out;
}

function sourceWord(from: number[], market: boolean): string {
  const w = [from.length ? '←' + from.join(',') : '', market ? '市場' : ''].filter(Boolean).join(' ');
  return w || '他';
}

export function itemsText(d: ReturnType<typeof itemsData>): string {
  const lines = ['# 商品 品番 名前 分類 標準価格 維持費/日 上限 入手(←N=品番Nの使い方で手に入る/市場/他) 注記。作り方は GET /api/v1/items/品番'];
  for (const i of d) {
    if ('hidden' in i) lines.push(`${i.item} ${i.name}`);
    else if ('teaser' in i) lines.push(`${i.item} ${i.name} 予告`);
    else lines.push(`${i.item} ${i.name} ${i.type} ${i.price} ${i.cost} ${i.limit} ${sourceWord(i.from, i.market)}${i.flags.length ? ' ' + i.flags.join(',') : ''}`);
  }
  return lines.join('\n') + '\n';
}

/** CSV の1欄 (カンマ・引用符・改行を含むときは引用符で囲む) */
const csvCell = (v: string | number): string => {
  const s = String(v);
  return /[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
};

/**
 * アイテム一覧の見出しつきの表 (?format=csv、2.7.3)。1行目が見出し。
 * 文字版は欄名が無く、入手も品番だけで読み違えやすかったので、表で見たいとき用に足した (文字版はそのまま)
 */
export function itemsCsv(d: ReturnType<typeof itemsData>): string {
  const head = ['品番', '名前', '分類', '標準価格', '維持費', '所持上限', '手に入る使い方', '市場に入る', '注記'];
  const rows = d.map((i) => {
    if ('hidden' in i) return [i.item, i.name, '', '', '', '', '', '', ''];
    if ('teaser' in i) return [i.item, i.name, '', '', '', '', '', '', '予告'];
    const from = i.from.map((no) => `${shownName(no)}(${no})`).join('・');
    return [i.item, i.name, i.type, i.price, i.cost, i.limit, from, i.market ? '市場' : '', i.flags.join('・')];
  });
  return [head, ...rows].map((r) => r.map(csvCell).join(',')).join('\n') + '\n';
}

/** 品番か名前 (商品コードも可) から、詳細を見せてよい品番。隠した品・無い品は undefined */
export function findItem(key: string): number | undefined {
  const k = key.trim();
  let no: number | undefined;
  if (/^\d+$/.test(k)) no = Number(k);
  else {
    for (let i = 1; i <= MAX_ITEM; i++) if (BASE_ITEMS[i] && (BASE_ITEMS[i].name === k || BASE_ITEMS[i].code === k)) no = i;
  }
  if (no === undefined || no < 1 || no > MAX_ITEM || itemVisibility(no) === 'hidden') return undefined;
  return no;
}

/** 職業の補正の言葉 (例: 探鉱夫・木こり 時間1/2) */
function jobWords(u: RtUse): string[] {
  return u.def.jobs.map((j) => {
    // ボーナスは親の職コードに付いていて、子の職 (1.3.0 の13職) はみな受ける (engine/jobs.ts)
    const kids = JOB_CHILDREN[j.job];
    const who = kids ? kids.map(([, code]) => CATALOG.jobTypes[code] ?? code).join('・') : (CATALOG.jobTypes[j.job] ?? j.job);
    const what = j.key === 'times' || j.key === 'time' ? '時間' : j.key === 'money' ? '費用' : j.key;
    const how = j.op === '/' ? `1/${j.value}` : j.op === '*' ? `×${j.value}` : j.op === '=' ? `=${j.value}` : `${j.op}${j.value}`;
    return `${who} ${what}${how}`;
  });
}

const lineOut = (l: { no: number; count: number; proba: number }, key: 'consume' | 'chance') => ({ item: l.no, name: shownName(l.no), count: l.count, [key]: l.proba / 10 }) as { item: number; name: string; count: number } & Record<typeof key, number>;
/**
 * 材料の行。消費しない道具の本 (調香の手引き・乳菓のレシピなど) は、なくならないが1セットごとに耐久が減るので、
 * その割合を wear (%) で添える (2.2.4、アンケート2回目: 「消費しない」とあるのに傷むと分かりにくかった)。
 * まとめて N セット作ったときの傷みは 1-(1-wear)^N
 */
function needsOut(u: RtUse) {
  const tool = u.result.function === 'lostbooktool' ? Number(u.params[1]) : 0;
  const wear = tool ? Number(u.params[2]) / 10 : 0;
  return u.use.map((l) => ({ ...lineOut(l, 'consume'), ...(tool && l.no === tool && wear > 0 ? { wear } : {}) }));
}
const needMark = (n: { consume: number; wear?: number }) =>
  n.consume === 100 ? '' : n.consume === 0 ? (n.wear ? `(消費しない・1セットごとに耐久${n.wear}%減る)` : '(消費しない)') : `(${n.consume}%で消費)`;
const getLineOut = (l: RtUse['result']['create'][number]) => ({
  ...lineOut(l, 'chance'),
  ...(l.fraction ? { extra_chance: l.proba * l.fraction / 10000 } : {}),
});

/** 今の資金・持ち時間・材料で何回できるか。0回なら足りないもの (1回に要る量と今の量) も */
function nowRuns(g: Game, dt: Shop, u: RtUse): { max_count_now: number | null; why_now?: string } {
  const lim = runLimit(g, dt, u);
  // 材料も時間も使わない使い方は回数の上限が無い (null)
  const max = Number.isFinite(lim.max) ? lim.max : null;
  return max === 0 ? { max_count_now: 0, why_now: lim.why } : { max_count_now: max };
}

/** 文字版の「今N回」(条件は満たすが、資金・時間・材料で今は0回ならその理由) */
function nowText(r: { max_count_now?: number | null; why_now?: string }): string {
  if (r.max_count_now === undefined || r.max_count_now === null) return '';
  return r.max_count_now > 0 ? ` 今${r.max_count_now}回できる` : ` 今は0回(${r.why_now ?? ''})`;
}

/** 作り方の1行 (道具 tool の使い方 useNo)。dt があれば、その店での時間と今使えるかも付ける */
function recipeData(g: Game, tool: number, useNo: number, dt?: Shop) {
  const uses = dt ? checkUses(g, dt, loadUses(g, tool)) : loadUses(g, tool);
  const u = uses.find((x) => x.no === useNo);
  if (!u) return undefined;
  const skill = u.expno;
  const owned = !!dt && (dt.item[tool - 1] ?? 0) > 0;
  // 職業の補正は店ごとに checkUses が time に掛ける。定義の時間は補正前で出す
  return {
    item: tool,
    tool: shownName(tool),
    use: u.no,
    name: u.name,
    time: u.def.time,
    time_skilled: u.def.exptime,
    money: u.money,
    needs: needsOut(u),
    gets: u.result.create.map(getLineOut),
    skill_item: { item: skill, name: shownName(skill) },
    needexp: Math.trunc(u.needexp / 10),
    jobs: jobWords(u),
    ...(dt ? { my_time: itemUseTime(dt, u), usable: owned && !!u.useok } : {}),
    ...(dt && !owned ? { why: `${shownName(tool)}を持っていません` } : dt && !u.useok && u.ngReason ? { why: u.ngReason } : {}),
    // usable は道具・材料・熟練の条件。今の資金・持ち時間も入れて、今何回できるか (1.9.0)
    ...(dt && owned && u.useok ? nowRuns(g, dt, u) : {}),
  };
}

/**
 * 1品の値動き (0.6.0)。今の値・今期ここまでの最安/最高・決算ごとの記録 (新しい順)。
 * history は保存側から渡す (渡さなければ空)
 */
export function itemPricesData(g: Game, itemno: number, history: PeriodPriceRow[] = []) {
  getMarketStatus(g);
  return currentItemPrices(g, itemno, history);
}

/** 呼び出し元で集計した相場を使う。リクエスト間では持ち越さない。 */
function currentItemPrices(g: Game, itemno: number, history: PeriodPriceRow[]) {
  const it = g.items[itemno];
  const wh = wholeStoreCase(g, itemno);
  const bargain = resaleStoreCase(g, itemno);
  const st = g.world.mstat;
  const e = st?.items[itemno];
  return {
    std: it.price,
    std_base: BASE_ITEMS[itemno].price,
    market: it.marketprice,
    shelf_lo: it.marketprice ? it.marketpricelow : 0,
    shelf_hi: it.marketprice ? it.marketpricehigh : 0,
    shops: it.listshops,
    ...supplyMark(itemno, it.listshops),
    balance: it.marketprice ? it.uppoint : 0,
    whole: wh?.price ?? 0,
    whole_stock: g.world.wholestore[itemno - 1] ?? 0,
    // 2.2.1 市場の掘り出し物 (ふつうの在庫とは別の枠) の今の単価と在庫。無ければ 0
    bargain: bargain?.price ?? 0,
    bargain_stock: bargain?.stock ?? 0,
    this_period: { since: st?.since ?? 0, market_lo: e?.[0] ?? 0, market_hi: e?.[1] ?? 0, whole_lo: e?.[2] ?? 0, whole_hi: e?.[3] ?? 0 },
    history,
  };
}

export function itemPricesLines(p: ReturnType<typeof itemPricesData>): string[] {
  const range = (lo: number, hi: number) => (lo ? (lo === hi ? String(lo) : `${lo}〜${hi}`) : '-');
  const now = [
    `標準${p.std}${p.std !== p.std_base ? `(高騰中、普段${p.std_base})` : ''}`,
    p.market ? `相場${p.market}(棚${range(p.shelf_lo, p.shelf_hi)}・${p.shops}店・${p.no_demand ? NO_DEMAND : balanceWord(p.balance)})` : `相場-(どの店にも並んでいない${p.solo_open ? '・不足(独占可)' : p.no_demand ? '・' + NO_DEMAND : ''})`,
    // 単価0円の品 (陳列棚増築取壊キットなど) も在庫があれば「在庫なし」にしない (2.3.0、アンケート2回目)
    p.whole_stock > 0 ? `市場の単価${p.whole}(在庫${p.whole_stock})` : p.bargain_stock > 0 ? '市場のふつうの在庫なし' : '市場に在庫なし',
    ...(p.bargain_stock > 0 ? [`掘り出し物の単価${p.bargain}(在庫${p.bargain_stock})`] : []),
  ];
  const lines = ['# 値動き 今: ' + now.join(' ')];
  const t = p.this_period;
  if (t.since) lines.push(`今期(${jst(t.since)}から) 相場${range(t.market_lo, t.market_hi)} 市場の単価${range(t.whole_lo, t.whole_hi)}`);
  if (p.history.length) {
    lines.push('# 決算ごと 決算 相場(期中の最安〜最高) 市場の単価(最安〜最高) 市場在庫 街で売れた数 並べた店 標準');
    for (const h of p.history) {
      // 決算のときの値 (期中の最安〜最高)。期中に一度も見ていなければ '-' だけ
      const cell = (v: number, lo: number, hi: number) => (lo ? `${v || '-'}(${range(lo, hi)})` : '-');
      const m = cell(h.market, h.market_lo, h.market_hi);
      const w = cell(h.whole, h.whole_lo, h.whole_hi);
      lines.push(`${jst(h.at)} ${m} ${w} ${h.whole_stock} ${h.sold} ${h.shops}店 ${h.std}`);
    }
  } else lines.push('決算ごとの記録はまだありません (0.6.0 にしてから最初の決算で記録が始まります)');
  return lines;
}

/** 棚に置く前の売上税の目安を出す値段 (標準価格の何%か) */
const PREVIEW_PERCENTS = [80, 100, 120, 150, 200, 300];

/**
 * 棚に置く前に見る、1個売れたときの売上税と手取り (2.29.0)。並べた結果の1行 (salePriceNote) と同じ計算で、今の税率での目安。
 * price があればその値段だけ、無ければ標準価格の何%かごと。並べられない品・標準価格の無い品 (price も無いとき) には付けない
 */
function saleTaxPreview(g: Game, dt: Shop, itemno: number, price?: number): { sale_tax?: { price: number; percent: number | null; rate: number; net: number }[] } {
  const std = g.items[itemno].price;
  if (g.itemFlag(itemno, 'noshowcase')) return {};
  const prices = price ? [price] : std > 0 ? [...new Set(PREVIEW_PERCENTS.map((p) => Math.trunc((std / 100) * p)))].filter((p) => p > 0) : [];
  const base = g.userTaxRate(dt);
  const sale_tax = prices.map((p) => {
    const [rate, tax] = g.saleTax(itemno, 1, p, base);
    return { price: p, percent: std > 0 ? Math.round((p / std) * 100) : null, rate, net: p - tax };
  });
  return sale_tax.length ? { sale_tax } : {};
}

/**
 * 1 商品の詳しい説明。dt があれば、その店での時間と今使えるかも付ける。
 * 隠した品は呼ぶ前に findItem で弾く。予告の品は teaserText を返す
 */
export function itemDetailData(g: Game, itemno: number, dt?: Shop, history?: PeriodPriceRow[], tryPrice?: number) {
  const it = g.items[itemno];
  const base = BASE_ITEMS[itemno];
  const uses = dt ? checkUses(g, dt, loadUses(g, itemno)) : loadUses(g, itemno);
  const owned = !!dt && (dt.item[itemno - 1] ?? 0) > 0;
  const rev = reverse();
  const src = sourceOf(itemno);
  const note = itemNote(itemno).note;
  const wholeCase = dt ? wholeStoreCase(g, itemno) : undefined;
  const bargainCase = dt ? resaleStoreCase(g, itemno) : undefined;
  return {
    item: itemno,
    name: it.name,
    info: it.info,
    type: CATALOG.itemTypes[it.type],
    price: base.price,
    ...(it.price !== base.price ? { price_now: it.price } : {}),
    cost: it.cost,
    limit: it.limit,
    flags: flagWords(it),
    market: src.market,
    // 1.3.0: 市場に今あれば、あなたが市場で1回買うのにかかる時間 (秒、個数に関係しない)
    ...(dt && wholeCase && wholeCase.stock > 0 ? { market_price: wholeCase.price, market_deal_time: g.buyTime(itemno, wholeCase.price, true) } : {}),
    // 2.2.1: 市場の掘り出し物に今あれば、その単価と1回買う時間 (秒)
    ...(dt && bargainCase ? { bargain_price: bargainCase.price, bargain_deal_time: g.buyTime(itemno, bargainCase.price, true) } : {}),
    ...(note ? { note } : {}),
    // 宝くじだけ: 街の前回の抽選 (2.21.1)
    ...(LOTTERY_ITEMS().includes(itemno) ? { lottery: lotteryInfo(g) } : {}),
    // 2.29.0: 棚に置く前に見る売上税と手取り (第3回アンケート)
    ...(dt ? saleTaxPreview(g, dt, itemno, tryPrice) : {}),
    /** 値動き (0.6.0)。history を渡したときだけ */
    ...(history ? { prices: itemPricesData(g, itemno, history) } : {}),
    ...(it.expitem ? { skill_item: { item: it.expitem, name: shownName(it.expitem) } } : {}),
    made_by: (rev.madeBy.get(itemno) ?? []).map((r) => recipeData(g, r.item, r.use, dt)).filter((x) => x !== undefined),
    used_in: (rev.usedIn.get(itemno) ?? []).map((r) => ({ item: r.item, tool: shownName(r.item), use: r.use, name: BASE_ITEMS[r.item].uses.find((u) => u.no === r.use)?.name ?? '' })),
    uses: uses.map((u) => ({
      use: u.no,
      name: u.name,
      info: u.def.info ?? '',
      time: dt ? itemUseTime(dt, u) : u.time,
      money: u.money,
      exp: Math.trunc(u.exp / 10),
      needexp: Math.trunc(u.needexp / 10),
      needs: needsOut(u),
      gets: u.result.create.map(getLineOut),
      target: u.argspec.includes('target'),
      message: u.argspec.includes('message'),
      one_at_a_time: u.argspec.includes('nocount'),
      // 使う品そのものを持っていなければ使えない (本・地図など、材料の行に自分が入っていない品も) (監査 A13)
      usable: dt ? owned && !!u.useok : undefined,
      ...(dt && !owned ? { why: `${it.name}を持っていません` } : dt && !u.useok && u.ngReason ? { why: u.ngReason } : {}),
      ...(dt && owned && u.useok ? nowRuns(g, dt, u) : {}),
    })),
  };
}

const needsText = (needs: { name: string; count: number; consume: number; wear?: number }[]) =>
  needs.map((n) => `${n.name}x${n.count}${needMark(n)}`).join(',') || '-';
const getsText = (gets: ReturnType<typeof getLineOut>[]) =>
  gets.map((n) => `${n.name}x${n.count}${n.chance === 100 ? '' : `(各${n.chance}%)`}${n.extra_chance ? ` +1個(${n.extra_chance}%)` : ''}`).join(',') || '-';

/** 予告の品 (item-ref.json の teaser) の詳細: 名前だけ */
export function teaserData(itemno: number) {
  return { item: itemno, name: BASE_ITEMS[itemno].name, teaser: true as const };
}

export function teaserText(d: ReturnType<typeof teaserData>): string {
  return `${d.item} ${d.name} は準備中です\n`;
}

export function itemDetailText(d: ReturnType<typeof itemDetailData>): string {
  const lines = [
    `${d.item} ${d.name} (${d.type}) 標準${d.price}${d.price_now !== undefined ? `(いまは${d.price_now})` : ''} 維持費${d.cost} 上限${d.limit}${d.flags.length ? ' ' + d.flags.join(',') : ''}`,
    d.info,
  ];
  // 2.11.0: 市場に自然には入ってこない品も、そうと書く (第1回アンケートの残り)。掘り出し物 (お客に売れた品の戻り) や行事では市場に入りうる
  const noBuy = d.flags.includes('他店から購入不可');
  const ways = [d.made_by.length ? '作る' : '', noBuy ? '' : 'ほかの店から買う'].filter(Boolean).join('か');
  const natural = d.market ? '市場に入ってくる' : `市場への自然入荷なし (${ways ? `${ways}。` : ''}お客に売れた品が掘り出し物として市場に戻ることや、行事で入ることはあります)`;
  const how = [natural, d.note].filter(Boolean).join('。');
  if (how) lines.push('入手: ' + how);
  if (d.lottery) lines.push(lotteryLine(d.lottery, jst));
  if (d.market_deal_time !== undefined) lines.push(`市場でいま単価${d.market_price}、あなたが買うと1回${dur(d.market_deal_time)} (何個買っても1回ぶん)`);
  if (d.bargain_deal_time !== undefined) lines.push(`市場の掘り出し物でいま単価${d.bargain_price}、あなたが買うと1回${dur(d.bargain_deal_time)} (buy に "bargain":true)`);
  if (d.sale_tax) lines.push('棚に置くと1個で (今の税率なら): ' + d.sale_tax.map((x) => `￥${x.price}${x.percent === null ? '' : `(${x.percent}%)`} 税${x.rate}% 手取り￥${x.net}`).join(' / '));
  if (d.prices) lines.push(...itemPricesLines(d.prices));
  if (d.skill_item) lines.push(`熟練は${d.skill_item.name}と共通 (時間の縮み・増える熟練は${d.skill_item.name}の熟練)`);
  if (d.made_by.length) {
    lines.push('# 作り方 道具/番号 使い方 時間(熟練0%→100%) 費用 | 材料 → 成果 | 熟練の持ち主 要熟練 職業補正');
    for (const r of d.made_by) {
      const me = r.my_time !== undefined ? ` あなた${dur(r.my_time)}` : '';
      const ng = r.usable === false ? ` 今は使えない${r.why ? `(${r.why})` : ''}` : nowText(r);
      lines.push(
        `${r.item}${r.tool}/${r.use} ${r.name} ${dur(r.time)}→${dur(r.time_skilled)}${me} ${r.money} | ${needsText(r.needs)} → ${getsText(r.gets)} | ${r.skill_item.name}${r.needexp ? ` 要${r.needexp}%` : ''}${r.jobs.length ? ' ' + r.jobs.join(',') : ''}${ng}`,
      );
    }
  }
  if (d.used_in.length) lines.push('# 材料になる先 ' + d.used_in.map((u) => `${u.item}${u.tool}/${u.use}${u.name}`).join(', '));
  if (d.uses.length) lines.push('# 使い方 番号 名前 時間 費用 | 材料 → 成果 | 熟練');
  for (const u of d.uses) {
    const extra = [u.target && '要標的', u.message && '一言可', u.one_at_a_time && '1回ずつ', u.usable === false && (u.why ? `今は使えない(${u.why})` : '今は使えない'), nowText(u).trim()].filter(Boolean).join(',');
    lines.push(`${u.use} ${u.name} ${dur(u.time)} ${u.money} | ${needsText(u.needs)} → ${getsText(u.gets)} | +${u.exp}%${u.needexp ? ` 要${u.needexp}%` : ''}${extra ? ' ' + extra : ''}`);
  }
  return lines.join('\n') + '\n';
}

// ---------------------------------------------------------------------------
// log / 掲示板

const MODE_WORD = ['', '重要', '街', '噂'];

export function logText(logs: StoredLog[]): string {
  if (!logs.length) return '新しい出来事はありません\n';
  return logs.map((l) => `${l.id} ${jst(l.time)} ${l.from ? '自' : MODE_WORD[l.mode] || '街'} ${l.msg}`).join('\n') + '\n';
}

export function postsText(posts: BoardPost[]): string {
  if (!posts.length) return '新しい書き込みはありません\n';
  return posts.map((p) => `${p.id} ${jst(p.time)} ${p.shopname}(id${p.shop_id}): ${p.msg}`).join('\n') + '\n';
}

// ---------------------------------------------------------------------------
// 目安箱

const STATUS_JA: Record<string, string> = { open: '未読', seen: '読んだ', accepted: '採用', done: '実装済み', rejected: '見送り', wontfix: '見送り' };
export const CATEGORY_JA: Record<string, string> = { feature: '追加実装', bug: '不具合', balance: '調整', other: 'その他', request: '要望', question: '質問', report: '通報' };

export function suggestionsText(list: Suggestion[], admin = false): string {
  if (!list.length) return admin ? '案はありません\n' : 'まだ案を出していません。POST /api/v1/suggest {"text":"..."}\n';
  return (
    list
      .map((s) => {
        // Party の目安箱から読んだもので、SOLD OUT の話でないものには印を付ける (2.0.1)
        const where = s.game === '' ? ' (Party)' : s.game && s.game !== 'soldout' ? ` (${s.game})` : '';
        const head = `#${s.id} ${jst(s.time)} [${CATEGORY_JA[s.category] ?? s.category}]${where} ${STATUS_JA[s.status] ?? s.status}${admin ? ` 店${s.shop_id} ${s.shopname}` : ''}`;
        return head + '\n  ' + s.text.replace(/\n/g, '\n  ') + (s.reply ? '\n  → ' + s.reply.replace(/\n/g, '\n    ') : '');
      })
      .join('\n') + '\n'
  );
}

// ---------------------------------------------------------------------------
// orders: 買い取り募集の一覧

/** 募集の枠の数 (digest・orders 共通、2.8.0) */
export function ordersSlots(g: Game, dt: Shop) {
  const stats = orderStats(g);
  const mine = orders(g).filter((o) => o.shop === dt.id);
  return {
    open: mine.filter((o) => !o.keep).length,
    open_max: dt.showcasecount,
    posted: stats.posted[dt.id] ?? 0,
    posts_max: dt.showcasecount * ORDER_RULES.postsPerShelf,
    auto: mine.filter((o) => o.keep).length,
    auto_max: autoSlots(dt),
    /** 予備時間の残り (秒) */
    reserve: reserveOf(dt),
  };
}

function hm(sec: number): string {
  const m = Math.round(sec / 60);
  return `${Math.floor(m / 60)}時間${String(m % 60).padStart(2, '0')}分`;
}

export function ordersData(g: Game, dt: Shop | undefined, opt: { items?: ReadonlySet<number>; mine?: boolean; others?: boolean; have?: boolean }) {
  let list = orders(g).filter((o) => g.shopById(o.shop));
  if (opt.items) list = list.filter((o) => opt.items!.has(o.item));
  if (opt.mine && dt) list = list.filter((o) => o.shop === dt.id);
  // 休んでいる自動募集 (残り0・全0) は納められないので、街の一覧には出さない。自分の募集 (mine) では見せる (2.8.1、リカさん)
  else list = list.filter((o) => o.left > 0);
  // 他店の分だけ・自分の倉庫にある品だけ (2.27.0、第3回アンケート)。have は納める相手を探すためのものなので、自分の募集は外す
  const narrowed = !!dt && !!(opt.others || opt.have);
  if (narrowed) list = list.filter((o) => o.shop !== dt.id && (!opt.have || dt.item[o.item - 1] > 0));
  const whole = !opt.items && !opt.mine && !narrowed;
  list = [...list].sort((a, b) => a.item - b.item || b.price - a.price || a.id - b.id);
  const stats = orderStats(g);
  // 聖夜の市の間は、街が買い手のツリーへの納品も募集の一番上に添える (品で絞ったとき・自分の募集だけのときは出さない)
  const x = xmasOpen(g) && whole ? xmasData(g, dt) : undefined;
  return {
    xmas: x ? { ...x, reward_text: xmasRewardLine(x) } : undefined,
    /** 開催中の季節行事 (digest の seasons と同じ形、品で絞ったとき・自分の募集だけのときは空)。2.11.2 */
    seasons: whole ? seasonsData(g, dt) : [],
    // delivered: 今期この買い手へもう納品した (同じ店へは1期1セット、決算で戻る)。断られて初めて分かったので一覧に出す (2.7.2、アンケート2回目)
    orders: list.map((o) => ({
      ...orderView(g, o),
      have: dt ? dt.item[o.item - 1] : undefined,
      ...(dt && o.shop !== dt.id && stats.pairs[`${dt.id}>${o.shop}`] ? { delivered: true } : {}),
      // closes_before_period: 次の決算より前に期限が来て締まる (再掲・延長しない) 募集。決算をまたぐと一覧から消えるので先に知らせる (2.7.5、アンケート2回目)
      ...(closesBeforePeriod(g, o) ? { closes_before_period: true } : {}),
    })),
    // 住民 (NPC) の注文 (2.27.0)。買い手の店が無いので orders とは別の欄。自分の募集だけのときは空
    npc_orders: opt.mine
      ? []
      : npcOrders(g)
          .filter((o) => (!opt.items || opt.items.has(o.item)) && (!opt.have || !dt || dt.item[o.item - 1] > 0))
          .sort((a, b) => a.item - b.item || b.price - a.price || a.id - b.id)
          .map((o) => ({
            id: o.id, name: o.name, item: o.item, item_name: g.items[o.item].name, scale: g.items[o.item].scale, count: o.count, price: o.price,
            percent: Math.round((o.price / g.items[o.item].price) * 100), expires: o.expires,
            have: dt ? dt.item[o.item - 1] : undefined,
          })),
    today: dt
      ? {
          npc_filled: npcFilled(g, dt),
          npc_max: NPC_ORDER_RULES.perPeriod,
          posted: stats.posted[dt.id] ?? 0,
          posts_max: dt.showcasecount * ORDER_RULES.postsPerShelf,
          open: orders(g).filter((o) => o.shop === dt.id && !o.keep).length,
          open_max: dt.showcasecount,
          /** 自動募集の数と上限・予備時間 (秒、2.8.0) */
          auto: orders(g).filter((o) => o.shop === dt.id && o.keep).length,
          auto_max: autoSlots(dt),
          reserve: reserveOf(dt),
          /** 自動買取・自動納品のオン・オフと、自動納品の決まり (品ごとの放出ライン・最低単価。2.8.0、店長室の表示用) */
          auto_buy: !!dt.auto?.buy,
          auto_deliver: !!dt.auto?.deliver,
          autodeliver: Object.entries(dt.autodeliver ?? {})
            .map(([k, r]) => ({ item: Number(k), name: g.items[Number(k)]?.name ?? '', sell_above: r.keep, min_price: r.min }))
            .sort((a, b) => a.item - b.item),
          /** 自分の棚をほかの店の自動買取に出すか (店の棚すべて) と、品ごとに出さない品 (2.13.1、目安箱#61) */
          shelf_auto: !dt.shelfNoAuto?.all,
          shelf_auto_off: (dt.shelfNoAuto?.items ?? []).map((no) => ({ item: no, name: g.items[no]?.name ?? '' })),
          filled: stats.filled[dt.id] ?? 0,
          fills_max: ORDER_RULES.fillsPerDay,
          delivered_to: Object.keys(stats.pairs)
            .filter((k) => k.startsWith(dt.id + '>'))
            .map((k) => Number(k.split('>')[1])),
        }
      : undefined,
  };
}

/** 次の決算より前に期限が来て、そのとき締まる募集か (renew が none、または extend で1個でも届いている) */
function closesBeforePeriod(g: Game, o: { expires: number; renew?: string; left: number; count: number }): boolean {
  if (o.expires > g.nextPeriodTime()) return false;
  const renew = o.renew ?? 'none';
  return renew === 'none' || (renew === 'extend' && o.left < o.count);
}

export function ordersText(d: ReturnType<typeof ordersData>): string {
  const lines = d.orders.map(
    (o) =>
      `#${o.id} ${o.name}@${o.price}(${o.percent}%) 残${o.left}/${o.count}${o.min ? ` 最低${o.min}` : ''} ${o.shopname}(${o.shop_id}) ` +
      (o.restock_below ? `自動(手持ち${o.restock_below}を下回ったら募集)` : `〆${jst(o.expires)}${o.renew !== 'none' ? ` ${renewLabel(o)}` : ''}`) +
      (o.collect_from ? ` 自動買取${jst(o.collect_from)}から` : '') +
      (o.have ? ` 在庫${o.have}` : '') +
      (o.delivered ? ' 今期納品済み(この店へは決算まで納品できません)' : '') +
      (o.closes_before_period ? ' 決算前に〆' : ''),
  );
  if (!lines.length) lines.push('募集はありません');
  if (d.xmas) {
    const x = d.xmas;
    const head = `★${x.name} (街が買い手、飾り ${x.done}/${x.stages}段)`;
    const body = x.stage
      ? `今の段 ${x.stage.no}「${x.stage.name}」: ` + x.stage.items.map((i) => `${i.name}(品番${i.item})@${i.price} 残${i.left}/${i.target}` + (i.have ? ` 在庫${i.have}` : '')).join('、') +
        ' / 納め方 {"type":"xmas","items":[{"item":品番,"count":数}]} 何回でも'
      : x.glow
        ? xmasGlowLines(x.glow).join(' / ')
        : '全部の飾りがそろいました';
    lines.unshift(head, body, x.reward_text);
  }
  for (const s of d.seasons) {
    if (s.code === 'xmas') continue;
    lines.unshift(`★${s.name}`, ...s.lines, ...(s.how ? [`${s.how}。品の一覧は ${s.api}`] : []));
  }
  lines.unshift(ORDER_RULES_LINE + ORDER_RENEW_LINE + AUTO_RULES_LINE);
  if (d.npc_orders.length) {
    lines.push('# ' + NPC_ORDER_LINE + (d.today ? ` (今期${d.today.npc_filled}/${d.today.npc_max}件)` : ''));
    for (const o of d.npc_orders) lines.push(`#${o.id} ${o.item_name}@${o.price}(${o.percent}%) ${o.count}${o.scale} ${o.name} 〆${jst(o.expires)}${o.have ? ` 在庫${o.have}` : ''}`);
  }
  if (d.today) {
    const t = d.today;
    lines.push(
      `今期 募集${t.posted}/${t.posts_max}回 掲示中${t.open}/${t.open_max}件 自動${t.auto}/${t.auto_max}件 予備時間${hm(t.reserve)} 応じた${t.filled}/${t.fills_max}種類` +
        (t.delivered_to.length ? ` 納品済みの相手 ${t.delivered_to.join(',')}` : ''),
    );
  }
  return lines.join('\n') + '\n';
}

// ---------------------------------------------------------------------------
// peek: 番犬スクリプト向けの見張り (読むだけ)

export function peekText(d: ReturnType<typeof peekData>, fresh: Alert[], cursor: string, withFacts = false): string {
  const lines = [`as_of ${d.as_of} age ${d.age}s cursor ${cursor || '-'}` + (d.next_timed ? ` next_timed ${d.next_timed}` : '')];
  const freshKeys = new Set(fresh.map((a) => a.key));
  for (const a of d.alerts) lines.push(`${freshKeys.has(a.key) ? 'NEW' : 'OLD'} ${a.level} ${a.type} ${a.msg}`);
  if (!d.alerts.length) lines.push('アラートなし');
  if (withFacts) {
    // facts=1 のときは判断の材料も (時刻は UNIX 秒、長さは秒)
    const f = d.facts;
    const p = f.period;
    lines.push('--- facts');
    lines.push(`人気 ${f.popularity}% 資金 ${f.money} 入金庫 ${f.moneystock} 持ち時間 ${f.time}s (満タンまで ${f.time_full_in}s) クーポン ${f.coupon}s (戻る ${f.coupon_reset})`);
    lines.push(`${p.pending ? '決算(時刻を過ぎて未反映)' : '次の決算'} ${p.next_period} 見込み支払い ${p.total} (維持費${p.cost_projected}+棚${p.showcase_cost}+税${p.tax}) 払える額 ${p.available} 不足 ${p.short}`);
    lines.push(`${f.rest?.auto ? '休業のまま戻らないと閉店' : '不在の期限 (次の決算から自動の休業)'} ${f.closing_at}`);
    for (const sh of f.shelves) {
      lines.push(`棚${sh.slot} ` + (sh.item ? `${sh.name} ￥${sh.price} 残${sh.stock}` + (sh.empty_in !== null ? ` 空くまで${sh.empty_in}s` : '') : '空'));
    }
    for (const e of f.events) lines.push(`イベント ${e.mine ? '[自分の品] ' : ''}${e.info}`);
  }
  return lines.join('\n') + '\n';
}
