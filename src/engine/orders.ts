// SOLD OUT for Muse — 買い取り募集 (原作にない追加機能)。
// 欲しい品・単価・数量を掲示し、ほかの店が納品して代金を受け取る。
// 時間と税は「売り手が棚に並べて、買い手がそれを買う」のと同じだけ掛かるようにしてある。
//   買い手: 募集を出すときに、棚で買うときの取引時間 (timeDeal) 1回ぶんと代金全額を先に預ける
//   売り手: 納品のときに、募集1件ごとに陳列1回ぶんの手間と売却税
// 届いた品は募集の中で預かり、締めたとき (集め終わり・取り下げ・期限切れ) に一度にまとめて買い手の倉庫へ入れる
// (棚から1回まとめて買ったのと同じ形。案: リカさんより)
// 案: 店106「瑠璃のしおり堂」さんより (目安箱 #2, 2026-11)。取引条件はリカさん・ミュートさんより (2026-11)
// This program is free software under the GNU GPL v2 or later. See LICENSE.

import { doorTime, shelfTime } from '../home/fixed.js';
import { CATALOG } from '../data/catalog.js';
import { asShop } from './actions.js';
import { GameError, type Game } from './game.js';
import { assertNotKept, isKept } from './keep.js';
import { addMerchantYen } from './merchant.js';
import { earnLikes, likeData, LIKE_RULES, standardLikes } from './likes.js';
import { AUTO_UNREAD_LOG, type BuyOrder, type LogEntry, type OrderRenew, type OrderStats, type Shop } from './types.js';

/** 募集まわりの決まり。数値はリカさん決定 (2026-11-14) */
export const ORDER_RULES = {
  /** 単価の幅 (標準価格に対する %) */
  minPercent: 50,
  /** 1.7.0 で 150 → 300。標準の3倍を超えると売却税が2割を超え、どちらにも得がない (税は (単価÷標準−1)²×5%、上限99%) */
  maxPercent: 300,
  /** これを超える単価で募集を出すと「採算に注意」と知らせる (1.7.0、リカさん 2026-11-26) */
  warnPercent: 150,
  /** 期限 (時間) */
  minHours: 1,
  maxHours: 48,
  /** 1期 (決算から次の決算まで) に出せる募集の数 = 棚の数 × これ。取り下げても戻らない */
  postsPerShelf: 3,
  /** 1期に応じられる募集の数 (納品側)。納品は売った側の人気・点数に入るので、稼ぎの基本は陳列のまま */
  fillsPerDay: 10,
  /** 1セット (1回の deliver) に入れられる募集の数 */
  linesPerSet: 8,
  /** 自動納品だけの下限。ハッカ味の交換価格とは独立。 */
  autoMinStd: 5000,
  /** 回数を決めた自動再掲 (repost) の回数の上限 (int32 の最大) */
  maxRepeat: 2_147_483_647,
};

/**
 * 自動募集と自動買取 (陳列から回収) の決まり (2.8.0、リカさん 2026-12-10)。
 * 目的は時間の得ではなく、Museが動けない間も店が回ること。手で集めるMuseが不利にならない程度の不便さ (待ち・同じ時間) は残す
 */
export const AUTO_RULES = {
  /**
   * 自動買取・自動納品は毎時00分にだけ動き、相手にするのは、出て (自動募集は開いて) から00分をこの回数またいだ募集だけ (新鮮でない募集)。
   * 2回 = 1〜2時間は掲示板に残るので、手で納めたいMuseに先に機会が残る。棚に並べた直後に買われない・5分ごとに見比べない
   * (リカさん 2026-12-10。回数はミュートの「2回推し」: 自動買取は埋まらない募集の救済で、掲示板の代わりではない)
   */
  staleHours: 2,
  /** 予備時間 (店に1つ) の上限 (秒)。持ち時間の上限と同じ48時間。引き出せない (リカさん 2026-12-10) */
  reserveMax: 48 * 3600,
  /** 自動募集の枠は「棚の数、ただし最低これだけ」。手動の募集とは別枠 */
  minSlots: 4,
  /** 1回の時間の進み (turn の1区間) で自動買取・自動納品する回数の上限 (サーバーの負荷を抑える。残りは次の時間の進みで) */
  collectsPerTick: 200,
};

/** 時刻 created に出た (開いた) 募集が、自動買取・自動納品の相手になる最初の毎時00分 (00分を AUTO_RULES.staleHours 回またいだ時刻) */
export function staleAt(created: number): number {
  return (Math.floor(created / 3600) + AUTO_RULES.staleHours) * 3600;
}

/** 自動募集の期限 (期限では締めないので、ずっと先の時刻を入れておく。2100-01-01) */
export const AUTO_EXPIRES = 4102444800;

/** 自動募集の枠: 棚4までは4、棚5以上は棚の数 */
export function autoSlots(dt: Shop): number {
  return Math.max(AUTO_RULES.minSlots, dt.showcasecount);
}

/** 自動募集の決まりの一文 (一覧・ヘルプ・start で同じ文) */
export const AUTO_RULES_LINE =
  `自動募集 (order に restock_below): 品ごとに補充ライン (下回ったら募集) を決めると、手持ち (預かり中も数える) が下回ったとき足りない分だけ募集が開き、届けば縮み、足りれば休む。` +
  `届いた品はすぐ倉庫へ。手動の募集とは別枠で、棚4までは${AUTO_RULES.minSlots}件・棚5以上は棚の数まで。開くときの取引時間は予備時間から、資金か予備時間が足りなければ開かない。改装中は休む。` +
  `自動買取 (埋まらない募集の救済で、掲示板の代わりではない。毎時00分にだけ動く): 出てから (自動募集は開いてから) 00分を${AUTO_RULES.staleHours}回またいでも埋まらない募集 (手動も自動も) は、ほかの店の棚に募集の単価以下で並ぶ同じ品を棚の値段で買えるだけ買う (棚の最後の1個は残す・最低納品数を守る・差額は資金へ)。` +
  `自分の棚を自動買取に出したくなければ {"type":"auto","shelf":false} (品ごとなら "item" も付ける)。` +
  `数量重視 (既定、在庫の多い棚から) か値段重視 (安い棚から)、市場・掘り出し物も含めるかは店ごとに選ぶ。1回ごとに実際の購入単価で取引時間を計算し、予備時間から払う。1個も届いていない募集が1回で埋まるときは募集時の先払いを充て、不足分だけ払う。予備時間が足りない仕入先は飛ばす。` +
  `自動納品 (autodeliver に sell_above): 品ごとに放出ライン (超えた分を納品) と最低単価を決めると、超えた分を、00分を${AUTO_RULES.staleHours}回またいだ募集のうち単価の高いものへ納める (自分の棚に並べている品は最後の1個を残す。放出ライン0なら作った分を全部回せる)。` +
  `1回が標準価格の合計${ORDER_RULES.autoMinStd.toLocaleString('en-US')}円以上のときだけ、同じ店へ1期1セットの制限なし、いいねは手動と同じ、1回ごとに陳列1回ぶんの時間を予備時間から。` +
  `予備時間は店に1つ、{"type":"reserve","minutes":60} で持ち時間から入れる (上限${AUTO_RULES.reserveMax / 3600}時間、引き出せない)。自動買取・自動納品のオン・オフは {"type":"auto","buy":true,"deliver":false} など。`;

/** 決まりの一文。ヘルプ・告知・一覧の先頭に同じ文を置く (Museが迷わないように。リカさん 2026-11-14) */
export const ORDER_RULES_LINE =
  `買い取り募集のきまり: 単価は標準価格の${ORDER_RULES.minPercent}〜${ORDER_RULES.maxPercent}%、期限は${ORDER_RULES.minHours}〜${ORDER_RULES.maxHours}時間、` +
  `募集は同時に棚の数まで・1期に棚の数×${ORDER_RULES.postsPerShelf}回まで (取り下げても回数は戻らない)、` +
  `標準価格の${ORDER_RULES.warnPercent}%を超える単価は出せるが採算に注意 (納品する側の売却税も上がる)、` +
  `納品は同じ店へ1期1セットまで (その店の募集なら${ORDER_RULES.linesPerSet}種類まで1セットにまとめて届けられる)・応じられるのは全部で1期${ORDER_RULES.fillsPerDay}種類まで、受け取るとき所持上限を超えた分は破棄。` +
  `少額でも納品した側に標準価格×納品数のいいね。${LIKE_RULES.price.toLocaleString('en-US')}いいねでハッカ味1本 (自動交換が初期設定、1期${LIKE_RULES.perPeriod}本まで)。回数は決算で戻る (1期=決算から次の決算まで)。`;

/** 期限切れのときの自動の張り直しの一文。一覧ではきまりの後ろに続ける */
export const ORDER_RENEW_LINE =
  `期限切れの扱い (renew): extend=1個も届いていなければ同じ長さだけ無料で延長 (時間・回数を使わない、1個でも届いていれば締める)、` +
  `repost=回数 (repeat) を決めて残りを同じ単価・同じ長さで再掲、forever=取り下げるまで再掲。` +
  `再掲は1回ごとに募集の回数を1回使い、前の回に届いていれば新しい募集と同じ取引時間 (持ち時間から) も使う (1個も届いていなければ時間は差し引き0)。届いた分はそのとき倉庫へ。時間か回数が足りない・所持上限なら締める。`;

/** 募集の一覧 (古い保存データには無いので、無ければ作る) */
export function orders(g: Game): BuyOrder[] {
  return (g.world.orders ??= []);
}

/** 今の「期」(決算の区切り) の番号 */
export function periodNo(g: Game): number {
  return g.periodAt(g.now);
}

/** 今期の回数表。決算をまたいだら空にする */
export function orderStats(g: Game): OrderStats {
  return statsAt(g, periodNo(g));
}

/**
 * 期 no の回数表。期限切れの処理は「期限が来た時刻」の期で数える (長くアクセスが無かったときも、その期の回数を使う)。
 * 保存してあるのより前の期を聞かれたとき (区切りちょうどの端) は、保存してある表で数える (きびしいほうに倒す)
 */
function statsAt(g: Game, no: number): OrderStats {
  const s = g.world.orderStats;
  if (s && s.period >= no) return s;
  return (g.world.orderStats = { period: no, posted: {}, filled: {}, pairs: {} });
}

/**
 * 同じ期に建て直した店 (to) に、前の店 (from) がその期に使った納品の枠 (応じた種類の数と、相手ごとの1セット。両方の向き) を移す (2.20.1)。
 * 店id で数えているので、移さないと建て直すたびに枠が戻る。募集を出した回数は棚の数で上限が変わるので移さない
 */
export function carryDeliveries(g: Game, from: number, to: number): void {
  const s = g.world.orderStats;
  if (!s || s.period !== periodNo(g)) return;
  if (s.filled[from]) bump(s.filled, to, s.filled[from]);
  for (const pair of Object.keys(s.pairs)) {
    const [seller, buyer] = pair.split('>').map(Number);
    if (seller === from) s.pairs[`${to}>${buyer}`] = 1;
    if (buyer === from) s.pairs[`${seller}>${to}`] = 1;
  }
}

function bump(map: Record<string, number>, key: string | number, n = 1): void {
  map[key] = (map[key] ?? 0) + n;
}

/** 単価の幅 [下限, 上限] (円) */
export function priceRange(g: Game, itemno: number): [number, number] {
  const std = g.items[itemno].price;
  return [Math.max(1, Math.ceil((std * ORDER_RULES.minPercent) / 100)), Math.max(1, Math.floor((std * ORDER_RULES.maxPercent) / 100))];
}

/**
 * 標準価格の warnPercent% を超える単価のときの注意 (1.7.0)。出せるけれど、買う側は割高、納品する側は売却税が上がる。
 * 超えていなければ null
 */
export function orderPriceWarning(g: Game, itemno: number, price: number): string | null {
  const item = g.items[itemno];
  if (!item?.price || price * 100 <= item.price * ORDER_RULES.warnPercent) return null;
  const pct = Math.round((price / item.price) * 100);
  const [rate] = g.saleTax(itemno, 1, price, 0);
  const market = item.marketprice ? `、店の棚の平均相場は今￥${item.marketprice}` : '';
  return `採算に注意: ${item.name}の単価￥${price}は標準価格￥${item.price}の${pct}%です${market} (募集上限${ORDER_RULES.maxPercent}%)。納品側の売上税は、この単価による${rate}%に店ごとの基本税率が加わります`;
}

/** その店がこれから受け取る予定の数 (募集の残りと、預かり中の届いた品) */
function pendingOf(g: Game, shopId: number, itemno: number): number {
  return orders(g)
    .filter((o) => o.shop === shopId && o.item === itemno)
    .reduce((a, o) => a + o.count, 0);
}

export interface OrderRequest {
  itemno: number;
  /** 単価 (円) */
  price: number;
  count: number;
  /** 期限 (時間) */
  hours: number;
  /** 1回の納品で受け付ける最低数 (任意) */
  min?: number;
  /** 期限切れのときの扱い (任意。無ければ締める) */
  renew?: string;
  /** renew が repost のときの回数 (1〜maxRepeat) */
  repeat?: number;
}

/** renew と repeat を確かめて、募集に入れる形にする */
export function checkRenew(renew: string | undefined, repeat: number | undefined): { renew?: OrderRenew; repeat?: number } {
  const r = renew === undefined || renew === '' ? (repeat !== undefined ? 'repost' : 'none') : renew;
  if (r === 'none') {
    if (repeat !== undefined && Math.trunc(repeat) !== 0) throw new GameError('repeat は renew が repost のときだけ指定できます');
    return {};
  }
  if (r === 'extend' || r === 'forever') {
    if (repeat !== undefined) throw new GameError(`repeat は renew が repost のときだけ指定できます (${r} は回数を決めません)`);
    return { renew: r };
  }
  if (r !== 'repost') throw new GameError('renew は none (締める)・extend (未成立なら無料延長)・repost (回数を決めて再掲)・forever (無期限で再掲) のどれかです');
  const n = repeat === undefined ? NaN : Math.trunc(repeat);
  if (!(n >= 1 && n <= ORDER_RULES.maxRepeat)) throw new GameError(`範囲外: repost の回数 (repeat) は1〜${ORDER_RULES.maxRepeat}回です`);
  return { renew: 'repost', repeat: n };
}

/** 期限切れの扱いの短い説明 (一覧・ログ用) */
export function renewLabel(o: { renew?: string; repeat?: number | null }): string {
  if (o.renew === 'extend') return '1個も届かなければ延長';
  if (o.renew === 'repost') return `再掲あと${o.repeat ?? 0}回`;
  if (o.renew === 'forever') return '再掲無期限';
  return '';
}

/** 募集を出す */
export function createOrder(g: Game, dt: Shop, req: OrderRequest): BuyOrder {
  const itemno = Math.trunc(req.itemno);
  if (!(itemno >= 1 && itemno <= g.maxItem) || !g.items[itemno]) throw new GameError('そんなアイテムはないです。');
  const item = g.items[itemno];
  if (!item.price || g.itemFlag(itemno, 'nobuy') || g.itemFlag(itemno, 'nosend')) throw new GameError('この商品は募集できません');
  const price = Math.trunc(req.price);
  const [lo, hi] = priceRange(g, itemno);
  if (!(price >= lo && price <= hi)) throw new GameError(`範囲外: 単価は標準価格の${ORDER_RULES.minPercent}〜${ORDER_RULES.maxPercent}%、${item.name}なら${lo}〜${hi}円です`);
  const hours = Math.trunc(req.hours);
  if (!(hours >= ORDER_RULES.minHours && hours <= ORDER_RULES.maxHours)) throw new GameError(`範囲外: 期限は${ORDER_RULES.minHours}〜${ORDER_RULES.maxHours}時間です`);
  const count = Math.trunc(req.count);
  if (!(count >= 1)) throw new GameError('数量を指定してください');
  const room = item.limit - dt.item[itemno - 1] - pendingOf(g, dt.id, itemno);
  if (count > room) throw new GameError(`所持上限: ${item.name}は今の在庫・預かり中・募集中の残りを含め、あと${Math.max(0, room)}${item.scale}まで募集できます`);
  const min = req.min === undefined ? 0 : Math.trunc(req.min);
  if (min < 0 || min > count) throw new GameError('最低納品数は 0〜数量 で指定してください');
  const renew = checkRenew(req.renew, req.repeat);

  // 自動募集 (2.8.0) は別枠なので数えない
  const mine = orders(g).filter((o) => o.shop === dt.id && !o.keep).length;
  if (mine >= dt.showcasecount) throw new GameError(`上限: 同時に出せる募集 ${mine}/${dt.showcasecount}件 (棚の数まで)。あと0件です。取り下げるか、締まると出せます (自動募集 keep は別枠です)`);
  const stats = orderStats(g);
  const maxPosts = dt.showcasecount * ORDER_RULES.postsPerShelf;
  if ((stats.posted[dt.id] ?? 0) >= maxPosts) throw new GameError(`上限: 今期出した募集 ${stats.posted[dt.id] ?? 0}/${maxPosts}回 (棚の数×${ORDER_RULES.postsPerShelf})。あと0回です。取り下げても戻らず、決算で戻ります`);

  const total = price * count;
  if (dt.money < total) throw new GameError('資金が足りません (代金は募集のときに全額預けます)');
  const usetime = g.timeDeal(total, itemno, count, dt);
  const fromCoupon = g.useTime(usetime);
  dt.money -= total;
  bump(stats.posted, dt.id);

  const w = g.world;
  const o: BuyOrder = {
    id: (w.orderSeq = (w.orderSeq ?? 0) + 1),
    shop: dt.id,
    item: itemno,
    price,
    count,
    left: count,
    min,
    escrow: total,
    time: usetime,
    ...(fromCoupon ? { coupon: fromCoupon, couponWeek: g.couponWeekStart() } : {}),
    created: g.now,
    expires: g.now + hours * 3600,
    hours,
    ...renew,
  };
  orders(g).push(o);
  g.writeLog(0, dt.id, 0, `${item.name}を${count}${item.scale}@￥${price}で募集しました (預り￥${total}、${hours}時間${o.renew ? `、${renewLabel(o)}` : ''})`);
  return o;
}

/** 預かっていた品をまとめて渡す。締めるまでに棚などで買い足して上限を超えた分は、原作の郵便と同じく破棄 */
function handOver(g: Game, o: BuyOrder, buyer: Shop): { got: number; put: number } {
  // 自動募集は届くたびに倉庫へ入れているので、預かり中は無い (count === left)
  const got = o.count - o.left;
  const put = Math.max(0, Math.min(got, g.items[o.item].limit - buyer.item[o.item - 1]));
  buyer.item[o.item - 1] += put;
  return { got, put };
}

/** 終わった回を見張りに残しておく長さ (秒) */
export const ARRIVED_KEEP = 24 * 3600;

/** 1個でも届いた回が終わったことを控える (2.20.0、見張りの order_arrived 用)。数や created を書き換える前に呼ぶ */
function noteArrivedRound(g: Game, o: BuyOrder, buyer: Shop, how: NonNullable<Shop['arrivedRounds']>[number]['how']): void {
  const got = o.count - o.left;
  if (got <= 0) return;
  const kept = (buyer.arrivedRounds ?? []).filter((r) => g.now - r.ended <= ARRIVED_KEEP);
  buyer.arrivedRounds = [...kept, { order: o.id, created: o.created, ended: g.now, item: o.item, got, count: o.count, how }];
}

/** 募集の期限の長さ (秒)。古い募集は出したときの長さから求める */
function spanOf(o: BuyOrder): number {
  const h = o.hours ?? Math.round((o.expires - o.created) / 3600);
  return Math.max(ORDER_RULES.minHours, Math.min(ORDER_RULES.maxHours, h)) * 3600;
}

/**
 * A. 未成立なら無料延長。期限 t までに1個も届いていなければ、t を越えるまで同じ長さを足す (何回分でも一度に)。
 * 時間・代金・募集の回数は使わない。最初に払った取引時間はそのまま (延長では返さない)。延長できたら true
 */
function extendOrder(g: Game, o: BuyOrder, upTo: number): boolean {
  if (o.left !== o.count) return false;
  const span = spanOf(o);
  const k = Math.floor((upTo - o.expires) / span) + 1;
  o.expires += k * span;
  o.renewed = (o.renewed ?? 0) + k;
  const item = g.items[o.item];
  g.writeLog(0, o.shop, 0, `募集#${o.id} ${item.name}は1個も届かなかったので期限を延ばしました (${k > 1 ? `${k}回分、` : ''}〆${fmt(g, o.expires)})`);
  return true;
}

/**
 * B・C. 有料で再掲。期限 t (= o.expires) の時点で、新しい募集を出したのと同じだけ払って、残りの数を同じ単価・同じ長さで張り直す。
 * - 届いていた分は t の時点で倉庫へ (所持上限を超えた分は破棄。締めるときと同じ)。預り金は残りの代金そのまま引き継ぐ
 * - 取引時間: 前の回に1個でも届いていれば、残りの代金で棚で1回買うのと同じ時間を、t の時点の持ち時間から払う (クーポンは使わない)。前の回の時間は戻さない。
 *   1個も届いていなければ「買わなかった」のと同じなので、前の回の時間を返す代わりに新しい時間も取らない (差し引き0。リカさん判断 2026-11-15)
 * - 募集の回数: t の期の「棚の数×3」を1回使う
 * - 時間・回数が足りない、または残りの数が所持上限に入らないときは張り直さない (false。呼び手が締める)
 * 張り直せたら true。失敗したときは何も変えない
 */
function repostOrder(g: Game, o: BuyOrder, buyer: Shop): string | true {
  const t = o.expires;
  const item = g.items[o.item];
  const stats = statsAt(g, g.periodAt(t));
  const maxPosts = buyer.showcasecount * ORDER_RULES.postsPerShelf;
  if ((stats.posted[buyer.id] ?? 0) >= maxPosts) return '今期の募集回数を使い切ったため再掲せず';
  // 届いていた分を倉庫へ入れたあとに、残りが所持上限に入るか (ほかの募集の残りと預かり分も数える)
  const got = o.count - o.left;
  const after = Math.min(item.limit, buyer.item[o.item - 1] + got);
  const others = orders(g)
    .filter((x) => x !== o && x.shop === buyer.id && x.item === o.item)
    .reduce((a, x) => a + x.count, 0);
  if (after + others + o.left > item.limit) return '所持上限のため再掲せず';
  const paid = got > 0;
  const cost = paid ? asShop(g, buyer, () => g.timeDeal(o.left * o.price, o.item, o.left, buyer)) : 0;
  if (paid) {
    const max = g.config.maxStockTime;
    const base = t - buyer.time > max ? t - max : buyer.time;
    if (t - base < cost) return '持ち時間が足りないため再掲せず';
    buyer.time = base + cost;
    // 使った時間の合計にも入れる (2.3.1。前は再掲で使った時間が digest の今期使用に入っていなかった)
    g.addTimeUsed(buyer, cost, t);
  }
  bump(stats.posted, buyer.id);
  noteArrivedRound(g, o, buyer, 'repost');
  const { put } = handOver(g, o, buyer);
  if (o.renew === 'repost') o.repeat = (o.repeat ?? 1) - 1;
  o.renewed = (o.renewed ?? 0) + 1;
  o.count = o.left;
  if (o.min > o.left) o.min = o.left;
  if (paid) {
    o.time = cost;
    o.paidAt = t;
    delete o.coupon;
    delete o.couponWeek;
  } else {
    // 無料の再掲は前の回の時間を引き継ぐので、払った時刻も前の回のまま (取り下げで戻すとき、払った期から引く。2.7.1)
    o.paidAt ??= o.created;
  }
  o.created = t;
  o.expires = t + spanOf(o);
  if (o.renew === 'repost' && !o.repeat) {
    delete o.renew;
    delete o.repeat;
  }
  g.writeLog(
    0,
    buyer.id,
    0,
    `募集#${o.id} ${item.name}を再掲しました (残り${o.left}${item.scale}@￥${o.price}、〆${fmt(g, o.expires)}` +
      (o.renew ? `、${renewLabel(o)}` : '、再掲はこれで最後') +
      (got ? `。届いた${got}${item.scale}を倉庫へ` + (put < got ? `、所持上限を超えた${got - put}${item.scale}は破棄` : '') : '') +
      ')',
  );
  return true;
}

function fmt(g: Game, t: number): string {
  const d = new Date((t + g.config.tzOffset) * 1000);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${p(d.getUTCMonth() + 1)}/${p(d.getUTCDate())} ${p(d.getUTCHours())}:${p(d.getUTCMinutes())}`;
}

/** 自分の募集の期限切れの扱いを変える (時間はかからない) */
export function setOrderRenew(g: Game, dt: Shop, id: number, renew: string | undefined, repeat: number | undefined): string {
  const o = orders(g).find((x) => x.id === Math.trunc(id));
  if (!o || o.shop !== dt.id) throw new GameError('その募集はありません');
  if (o.keep) throw new GameError(`募集#${o.id}は自動募集なので期限がありません (延長・再掲は要りません)。補充ラインを変えるのは {"type":"set_order","order":${o.id},"restock_below":数} です`);
  const r = checkRenew(renew ?? 'none', repeat);
  delete o.renew;
  delete o.repeat;
  Object.assign(o, r);
  o.hours ??= spanOf(o) / 3600;
  return `募集#${o.id}の期限切れの扱いを${o.renew ? renewLabel(o) : 'なし (締める)'}にしました`;
}

/**
 * 出している募集の単価を変える (2.7.4、第2回アンケート: 取り下げて出し直すと回数と時間を使っていた)。
 * まだ届いていない残りの分だけ新しい単価になり、預かり金の差額を資金から足す・資金へ戻す。
 * 時間は棚の値段の付け替えと同じだけ使う (原作の棚の付け替えに合わせる、12/10 リカさん)。募集の回数は使わない。
 */
export function repriceOrder(g: Game, dt: Shop, id: number, price: number): string {
  const o = orders(g).find((x) => x.id === Math.trunc(id));
  if (!o || o.shop !== dt.id) throw new GameError('その募集はありません');
  const item = g.items[o.item];
  const p = Math.trunc(price);
  const [lo, hi] = priceRange(g, o.item);
  if (!(p >= lo && p <= hi)) throw new GameError(`範囲外: 単価は標準価格の${ORDER_RULES.minPercent}〜${ORDER_RULES.maxPercent}%、${item.name}なら${lo}〜${hi}円です`);
  if (p === o.price) return `募集#${o.id}は今も単価￥${p}です。変更なし`;
  const diff = (p - o.price) * o.left;
  if (diff > 0 && dt.money < diff) throw new GameError(`資金が足りません (残り${o.left}${item.scale}の差額￥${diff}を預けます)`);
  const usetime = shelfTime(dt, CATALOG.timeEditShowcase);
  g.useTime(usetime);
  let back = -diff;
  let toStock = 0;
  if (back > 0 && dt.money + back > g.maxMoney) {
    toStock = dt.money + back - g.maxMoney;
    back -= toStock;
  }
  dt.money += back;
  dt.moneystock += toStock;
  o.escrow += diff;
  const old = o.price;
  o.price = p;
  const msg = `募集#${o.id} ${item.name}の単価を￥${old}から￥${p}にしました (残り${o.left}${item.scale}、預かりを${diff > 0 ? `￥${diff}足しました` : `￥${-diff}戻しました`}。${Math.round(usetime / 60)}分、募集の回数は使っていません)`;
  g.writeLog(0, dt.id, 0, msg);
  return msg;
}

/** 預かり金を資金へ戻す (資金の上限を超える分は入金庫へ)。入金庫へ回した額を返す */
export function refundMoney(g: Game, buyer: Shop, yen: number): number {
  let back = yen;
  let toStock = 0;
  if (buyer.money + back > g.maxMoney) {
    toStock = buyer.money + back - g.maxMoney;
    back -= toStock;
  }
  buyer.money += back;
  buyer.moneystock += toStock;
  return toStock;
}

/** 未確認の報告に足し、対応する出来事を保存時にひも付ける */
export function recordAutoUnread(
  dt: Shop,
  t: number,
  log: LogEntry,
  time: number,
  trade?: { kind: 'bought' | 'delivered' | 'sold'; item: number; count: number; yen: number },
): void {
  const report = (dt.autounread ??= { since: t, last: log.time, bought: {}, boughtYen: 0, delivered: {}, deliveredYen: 0, sold: {}, soldYen: 0, time: 0, refunded: 0, count: 0 });
  report.since = Math.min(report.since, t);
  report.last = log.time;
  report.time += time;
  if (time < 0) report.refunded -= time;
  if (trade) {
    const { kind, item, count, yen } = trade;
    report[kind][item] = (report[kind][item] ?? 0) + count;
    report[`${kind}Yen`] += yen;
    report.count++;
  }
  log[AUTO_UNREAD_LOG] = report;
}

/** 予備時間へ戻し、上限に収まって実際に戻った秒数を返す */
export function refundAutoReserve(dt: Shop, seconds: number): number {
  const reserve = dt.reserve ?? 0;
  const returned = Math.max(0, Math.min(seconds, AUTO_RULES.reserveMax - reserve));
  if (returned) dt.reserve = reserve + returned;
  return returned;
}

/** 店主が自分で取り下げたときの言葉 */
const OWNER_CANCEL = '取り下げました';

/** 預けた資金と時間のうち、使わなかった分を返して募集を消す */
export function closeOrder(g: Game, o: BuyOrder, buyer: Shop | undefined, reason: string): string {
  const list = orders(g);
  const i = list.indexOf(o);
  if (i >= 0) list.splice(i, 1);
  if (!buyer) return '';
  const item = g.items[o.item];
  if (o.keep) {
    // 自動募集 (2.8.0): 品はもう倉庫にある。開いた回に1個も届いていなければ、開いたときの取引時間を予備時間へ戻す
    const toStock = refundMoney(g, buyer, o.escrow);
    const timeBack = o.left > 0 && !o.recv ? refundAutoReserve(buyer, o.time) : 0;
    const msg =
      `自動募集#${o.id} ${item.name}を${reason} (返金￥${o.escrow}` +
      (toStock ? ` うち￥${toStock}は資金の上限を超えたので入金庫へ` : '') +
      (timeBack ? `、開いたときの取引時間${Math.round(timeBack / 60)}分を予備時間へ戻しました` : '') +
      ')';
    g.writeLog(0, buyer.id, 0, msg, false, true);
    if (timeBack) recordAutoUnread(buyer, g.now, g.newLogs.at(-1)!, -timeBack);
    return msg;
  }
  // 店主が自分で取り下げたときは、その返事に届いた数が出るので控えない
  if (reason !== OWNER_CANCEL) noteArrivedRound(g, o, buyer, /^(集め終わりました|期限切れで終了)/.test(reason) ? 'closed' : 'canceled');
  const { got, put } = handOver(g, o, buyer);
  let back = o.escrow;
  let toStock = 0;
  if (buyer.money + back > g.maxMoney) {
    toStock = buyer.money + back - g.maxMoney;
    back -= toStock;
  }
  buyer.money += back;
  buyer.moneystock += toStock;
  // 取引時間は個数によらず1回ぶん。1個も買えなかったときだけ返す (棚で1回も買わなかったのと同じ)
  const timeBack = o.left === o.count ? o.time : 0;
  if (timeBack) g.refundTime(buyer, timeBack, o.coupon ?? 0, o.couponWeek ?? 0, o.paidAt ?? o.created);
  const msg =
    `募集#${o.id} ${item.name}を${reason} (届いた${got}/${o.count}${item.scale}を倉庫へ` +
    (put < got ? `、所持上限を超えた${got - put}${item.scale}は破棄` : '') +
    `、返金￥${o.escrow}` +
    (toStock ? ` うち￥${toStock}は資金の上限を超えたので入金庫へ` : '') +
    (timeBack ? '、取引時間も返却 (クーポンで払った分は同じ週のみ)' : '') +
    ')';
  // 数量・返金額は店だけのもの。決算の中 (倒産しそうな取り下げ) でも「前回の決算」(periodLog、観戦側も読む) に載せない (2.16.1)
  g.writeLog(0, buyer.id, 0, msg, false, true);
  return msg;
}

/** 手動の募集が締まった記録 (closeOrder が書く「募集#番号 品名を○○」) の、DB から先に絞るための言葉。orderEndReason と合わせる (2.20.0) */
export const ORDER_END_WORDS = ['を集め終わりました', 'を期限切れで終了', 'を取り下げました', '緊急で取り下げました', 'を締めました ('];

/**
 * 締まった募集に納品しようとした店へ出す理由 (2.20.0、第3回アンケート「締切前に消えた募集の理由が分からない」)。
 * msg は募集した店の記録。届いた数・返金額・決算の支払いが足りなかったことはその店だけのものなので、ここでは言わない。締まった記録でなければ null
 */
export function orderEndReason(msg: string): string | null {
  const m = /^募集#\d+ .*?(を集め終わりました|を期限切れで終了|を取り下げました|緊急で取り下げました|を締めました \()/.exec(msg);
  if (!m) return null;
  if (m[1] === 'を集め終わりました') return '欲しい数が集まったので締まりました';
  if (m[1] === 'を期限切れで終了') return '期限が来て締まりました';
  return '募集した店が取り下げました';
}

/** 募集を取り下げる */
export function cancelOrder(g: Game, dt: Shop, id: number): string {
  const o = orders(g).find((x) => x.id === Math.trunc(id));
  if (!o || o.shop !== dt.id) throw new GameError('その募集はありません');
  return closeOrder(g, o, dt, OWNER_CANCEL);
}

/**
 * 決算の支払いが資金と入金庫で足りないとき、自分の募集を取り下げて預かり金を戻す (2.0.2)。
 * 預かりの多い募集から順に、足りるまで取り下げる。届いていた品はふだんの締めと同じく倉庫へ。
 * 預けたお金が決算に使えず倒産し、店と一緒に預かり金も消えてしまうのを防ぐ (2026-12-03 の倒産から)。
 * charge: これから払う額。取り下げた件数を返す
 */
export function cancelOrdersToPay(g: Game, dt: Shop, charge: number): number {
  const mine = orders(g).filter((o) => o.shop === dt.id && o.escrow > 0).sort((a, b) => b.escrow - a.escrow || a.id - b.id);
  let n = 0;
  for (const o of mine) {
    if (dt.money + dt.moneystock >= charge) break;
    // 自動募集は設定を残して休ませる (預かり金だけ戻す。2.8.0)
    if (o.keep) pauseAutoOrder(g, o, dt, '決算の支払いが足りず倒産しそうなので、緊急で休ませました (資金がそろえばまた開きます)', 'money');
    else closeOrder(g, o, dt, '決算の支払いが足りず倒産しそうなので、緊急で取り下げました');
    n++;
  }
  return n;
}

/**
 * 自動募集を休ませる (残りを0にして預かり金を戻す。2.8.0)。開いた回に1個も届いていなければ、開いたときの取引時間を予備時間へ戻す。
 * 改装に入るとき・決算の支払いが足りないとき。stop を渡すと止まった印も付ける (知らせに出す)
 */
export function pauseAutoOrder(g: Game, o: BuyOrder, buyer: Shop, reason: string, stop?: 'money' | 'reserve'): void {
  const timeBack = o.left > 0 && !o.recv ? refundAutoReserve(buyer, o.time) : 0;
  if (o.left > 0) refundMoney(g, buyer, o.escrow);
  o.escrow = 0;
  o.count = o.left = 0;
  o.time = 0;
  if (stop && o.stopped !== stop) {
    o.stopped = stop;
    o.stoppedAt = g.now;
  }
  g.writeLog(0, buyer.id, 0, `自動募集#${o.id} ${g.items[o.item].name}を${reason}`, false, true);
  if (timeBack) recordAutoUnread(buyer, g.now, g.newLogs.at(-1)!, -timeBack);
}

/** 自分の募集に預けているお金の合計 (決算で足りなければ取り下げて充てる分) */
export function ordersEscrow(g: Game, dt: Shop): number {
  return orders(g).reduce((sum, o) => sum + (o.shop === dt.id ? o.escrow : 0), 0);
}

/**
 * 期限切れの募集を返金して消し、閉店した店の募集を片付ける。何か変わったら true。
 * upTo: この時刻までに期限が来たものを締める。時間経過の計算 (turn.ts) が決算の前に呼ぶので、
 * 長くアクセスが無くても「期限が来てから決算」の順になる。
 */
export function sweepOrders(g: Game, upTo: number = g.now): boolean {
  const list = g.world.orders;
  if (!list || !list.length) return false;
  let changed = false;
  for (const o of [...list]) {
    if (g.shopById(o.shop)) continue;
    // 閉店した店の資金は 0 になる (原作 CloseShop) ので、預り金も街に消える
    list.splice(list.indexOf(o), 1);
    changed = true;
  }
  // 期限が来たら 延長 / 再掲 / 締め。どの募集も合わせて、期限の早い順に1回ずつ進める (再掲・延長したら新しい期限で並び直す)。
  // 募集の回数は期ごとに数えて前の期には戻れないので、1件ずつ先に区間の終わりまで進めると、あとの募集の前の期の再掲を
  // 次の期の回数で数えてしまう (2.7.1、Codex 総点検)。再掲は1回ごとに時間と募集の回数を使うので、回数は有限で止まる
  // 1回のアクセスで張り直すのは1件につき最大 RENEW_LOOP 回まで (残りは次のアクセスで続ける。期限切れの募集には納品できない)
  const loops = new Map<BuyOrder, number>();
  for (;;) {
    let o: BuyOrder | undefined;
    for (const x of list) {
      if (x.expires > upTo || (loops.get(x) ?? 0) >= RENEW_LOOP) continue;
      if (!o || x.expires < o.expires || (x.expires === o.expires && x.id < o.id)) o = x;
    }
    if (!o) break;
    changed = true;
    loops.set(o, (loops.get(o) ?? 0) + 1);
    const buyer = g.shopById(o.shop)!;
    if (o.renew === 'extend' && extendOrder(g, o, upTo)) continue;
    let why = '';
    if (o.renew === 'repost' || o.renew === 'forever') {
      const r = repostOrder(g, o, buyer);
      if (r === true) continue;
      why = r;
    }
    closeOrder(g, o, buyer, why ? `期限切れで終了 (${why})` : '期限切れで終了');
  }
  return changed;
}

const RENEW_LOOP = 1000;

export interface WantedItem {
  item: number;
  name: string;
  /** その品を欲しがっている、今納品できる募集の数 */
  orders: number;
  /** いちばん高い単価 */
  price: number;
  /** 残りの数の合計 */
  left: number;
}

/**
 * 自分の在庫 (items を渡せばその品だけ) を欲しがっている、ほかの店の募集。今この店が納品できるものだけ数える
 * (期限内・残りあり・その店へ今期まだ納品していない・今期の応じる回数が残っている)。品番順。読むだけ (1.7.0)
 */
export function wantedFor(g: Game, dt: Shop, items?: Iterable<number>): WantedItem[] {
  const out = new Map<number, WantedItem>();
  for (const o of deliverableOrders(g, dt, items)) {
    const w = out.get(o.item);
    if (!w) out.set(o.item, { item: o.item, name: g.items[o.item].name, orders: 1, price: o.price, left: o.left });
    else {
      w.orders++;
      w.left += o.left;
      if (o.price > w.price) w.price = o.price;
    }
  }
  return [...out.values()].sort((a, b) => a.item - b.item);
}

/** wantedFor の中身: この店が今納品できる、ほかの店の募集 (1件ずつ) */
export function deliverableOrders(g: Game, dt: Shop, items?: Iterable<number>): BuyOrder[] {
  const only = items ? new Set(items) : null;
  const stats = g.world.orderStats;
  const cur = stats && stats.period >= periodNo(g) ? stats : undefined;
  if ((cur?.filled[dt.id] ?? 0) >= ORDER_RULES.fillsPerDay) return [];
  const out: BuyOrder[] = [];
  for (const o of orders(g)) {
    if (o.shop === dt.id || !(o.left > 0) || o.expires <= g.now) continue;
    if (isKept(dt, o.item) || (only && !only.has(o.item))) continue;
    const buyer = g.shopById(o.shop);
    if (!buyer || cur?.pairs[`${dt.id}>${o.shop}`]) continue;
    // deliver が通る数があるか: 最低納品数 (残りが少なければ残り) を、手持ちと買い手の倉庫の空き (預かり中も数える) の両方が満たすこと
    const need = Math.min(o.min || 1, o.left);
    if (dt.item[o.item - 1] < need) continue;
    const held = orders(g)
      .filter((x) => x.shop === buyer.id && x.item === o.item)
      .reduce((a, x) => a + x.count - x.left, 0);
    if (g.items[o.item].limit - buyer.item[o.item - 1] - held < need) continue;
    out.push(o);
  }
  return out;
}

/**
 * 棚に並べた売値より高い買い取り募集があれば、その1行 (1.7.0 リカさん案)。今納品できる募集だけ。
 * 単価がいちばん高い募集と、残りがいちばん多い募集の2つを出す (同じ募集なら1つ)
 */
export function shelfOrderHint(g: Game, dt: Shop, itemno: number, price: number): string | null {
  if (!(itemno > 0) || !(price > 0)) return null;
  const list = deliverableOrders(g, dt, [itemno]).filter((o) => o.price > price);
  if (!list.length) return null;
  const scale = g.items[itemno].scale;
  const top = list.reduce((a, o) => (o.price > a.price || (o.price === a.price && o.left > a.left) ? o : a));
  const most = list.reduce((a, o) => (o.left > a.left || (o.left === a.left && o.price > a.price) ? o : a));
  const parts = [`最高￥${top.price} (残り${top.left}${scale})`];
  if (most.id !== top.id) parts.push(`最多 残り${most.left}${scale} (￥${most.price})`);
  return `その売値 (￥${price}) より高い買い取り募集があります: ${parts.join(' / ')} → GET /api/v1/orders?item=${itemno} を見て deliver で納品できます${thanksHint(g, dt)}`;
}

export function thanksHint(g: Game, dt: Shop): string {
  const { auto, left } = likeData(g, dt);
  return ` (標準価格ぶんのいいね。ハッカ味の自動交換${auto ? 'オン' : 'オフ'}・今期あと${left}本)`;
}

/** 採取・生産から戻ったときの1行 (できた品を欲しがっている募集があるときだけ) */
export function wantedLine(g: Game, dt: Shop, list: WantedItem[]): string | null {
  if (!list.length) return null;
  const parts = list.map((w) => `${w.name} ${w.orders}件 (最高￥${w.price}・残り${w.left}${g.items[w.item].scale})`);
  return `募集中: ${parts.join(' / ')} → GET /api/v1/orders?item=品番 を見て deliver で納品できます${thanksHint(g, dt)}`;
}

export interface DeliverLine {
  order: number;
  count: number;
}

/**
 * 納品 (1セット)。同じ募集主の募集なら、複数の品を1セットにまとめて渡せる。
 * 同じ相手へは1期1セットまで (逆向きは別に1セット)。応じた募集は1件ずつ「種類」と数えて1期10種類まで。
 * endedLine: もう無い募集が、いつ・なぜ締まったかの文 (記録は保存側にあるので呼び手が渡す。2.20.0)
 */
export function deliver(g: Game, dt: Shop, toId: number, lines: DeliverLine[], endedLine?: (order: number) => string | null): string[] {
  if (!lines.length) throw new GameError('納品する募集を指定してください');
  if (lines.length > ORDER_RULES.linesPerSet) throw new GameError(`上限: 1セットに入れられるのは${ORDER_RULES.linesPerSet}種類までです (今${lines.length}種類)`);
  const buyer = g.shopById(Math.trunc(toId));
  if (!buyer) throw new GameError('その店は見つかりません');
  if (buyer === dt) throw new GameError('自分の募集には納品できません');
  const stats = orderStats(g);
  const pair = `${dt.id}>${buyer.id}`;
  if (stats.pairs[pair]) throw new GameError(`上限: ${buyer.shopname}への納品は今期1/1セット (同じ店へは1期1セット)。決算で戻ります。次からは届けたい募集をまとめて1セットで送ってください`);
  const done = stats.filled[dt.id] ?? 0;
  if (done + lines.length > ORDER_RULES.fillsPerDay) {
    throw new GameError(`上限: 今期応じた募集 ${done}/${ORDER_RULES.fillsPerDay}種類。あと${Math.max(0, ORDER_RULES.fillsPerDay - done)}種類なので、このセットの${lines.length}種類は入りません。決算で戻ります`);
  }
  const seen = new Set<number>();
  const msgs: string[] = [];
  let stdValue = 0n;
  for (const line of lines) {
    const id = Math.trunc(line.order);
    if (seen.has(id)) throw new GameError(`募集#${id}が2回入っています`);
    seen.add(id);
    const o = orders(g).find((x) => x.id === id);
    if (o && o.shop !== buyer.id && o.expires > g.now) {
      // 2.3.1 (アンケート2回目): 1セットに入れられるのは同じ店の募集だけ、と分かるように
      const other = g.shopById(o.shop);
      throw new GameError(`募集#${id}は${other ? other.shopname : '別の店'}の募集です。1セットに入れられるのは同じ店 (${buyer.shopname}) の募集だけなので、店ごとに分けて deliver してください`);
    }
    if (!o || o.expires <= g.now) throw new GameError(endedLine?.(id) ?? `募集#${id}は${buyer.shopname}の募集ではありません (終わったかもしれません)`);
    // 休んでいる自動募集 (一覧からは消えている)。前は「所持上限のため」と出て、消えた理由が分からなかった (2.20.0)
    if (o.keep && !(o.left > 0)) throw new GameError(`募集#${id}は自動募集で、今は休んでいます (相手の手持ちが足りたか、代金・時間が足りないか、改装中)。また必要になると一覧に戻ります`);
    assertNotKept(g, dt, o.item, '納品する');
    const item = g.items[o.item];
    let num = Math.trunc(line.count);
    if (!(num >= 1)) throw new GameError(`募集#${id}: 数量を指定してください`);
    if (num > o.left) num = o.left;
    const have = dt.item[o.item - 1];
    if (have < num) throw new GameError(`募集#${id}: ${item.name}の在庫が足りません (在庫${have})`);
    // 買い手の倉庫に入る分だけ (募集の後で在庫が増えていた場合)。預かり中の品も数える
    const held = orders(g)
      .filter((x) => x.shop === buyer.id && x.item === o.item)
      .reduce((a, x) => a + x.count - x.left, 0);
    const room = item.limit - buyer.item[o.item - 1] - held;
    if (room < num) num = Math.max(0, room);
    if (!num) throw new GameError(`上限: 募集#${id}は${buyer.shopname}の${item.name}が所持上限のため、あと0${item.scale}です`);
    if (o.min && num < o.min && num < o.left) throw new GameError(`募集#${id}: 1回に${Math.min(o.min, o.left)}${item.scale}以上が必要です (残り${o.left}${item.scale}、倉庫の空き${room}${item.scale})`);

    // 売り手: 陳列1回ぶんの手間と、棚で売れたのと同じ売却税
    g.useTime(doorTime(dt, CATALOG.timeEditShowcase));
    stdValue += standardLikes(item.price, num);
    bump(stats.filled, dt.id);
    // 1セットの末尾でだけ合算し、納品者の既存の記録に追記する。
    const credit = msgs.length + 1 === lines.length ? stdValue : undefined;
    msgs.push(fillOrder(g, dt, buyer, o, num, '', credit));
  }
  stats.pairs[pair] = 1;
  return msgs;
}

/**
 * 1件の募集に num 個を納める中身 (手の deliver と自動納品で共通、2.8.0)。時間・回数の制限は呼び手が確かめる。
 * 売り手: 棚で売れたのと同じ売却税・売上 (売り切れの人気減は掛けない)。買い手: 預かり金から払う。
 * 自動募集なら品はすぐ倉庫へ、手動の募集は締めるまで預かり、全部届いたら締める。tag は記録に添える言葉 (自動納品など)
 */
export function fillOrder(g: Game, dt: Shop, buyer: Shop, o: BuyOrder, num: number, tag: string, credit?: bigint, at = g.now): string {
  const item = g.items[o.item];
  const amount = num * o.price;
  const [, tax] = g.saleTax(o.item, num, amount, g.userTaxRate(dt));
  dt.item[o.item - 1] -= num;
  dt.itemtoday[o.item] = (dt.itemtoday[o.item] ?? 0) + num;
  dt.moneystock += amount - tax;
  dt.saletoday += amount;
  g.recordSaleTax(dt, tax, amount);
  // 棚の「売り切れで人気が下がる」は掛けない (意図的)。納品は棚を使わないので売り切れ放置が起きない。
  // 人気・点数への効き過ぎは、1期に応じられる件数 (fillsPerDay) で抑える (リカさん判断 2026-11-14)
  // 買い手: 預り金から払う (時間は募集のときに払い済み)
  buyer.paytoday += amount;
  addMerchantYen(buyer, amount);
  o.escrow -= amount;
  o.left -= num;
  const note = credit === undefined ? '' : '。' + earnLikes(g, dt, credit, at);
  const msg = `${buyer.shopname}の${o.keep ? '自動' : ''}募集#${o.id}に${item.name}を${num}${item.scale}@￥${o.price}(計￥${amount}、税￥${tax})で納品しました${tag}${note}`;
  g.writeLog(0, dt.id, 0, msg);
  if (o.keep) {
    // 自動募集 (2.8.0): 届いた品はすぐ倉庫へ。締めずに、次の時間の進みで補充ラインに合わせて縮む・休む
    buyer.item[o.item - 1] += num;
    o.count -= num;
    o.recv = (o.recv ?? 0) + num;
    g.writeLog(0, buyer.id, 0, `${dt.shopname}から自動募集#${o.id}の${item.name}が${num}${item.scale}届きました${tag} (￥${amount}、倉庫へ入れました。残り${o.left}${item.scale})`);
    return msg;
  }
  g.writeLog(0, buyer.id, 0, `${dt.shopname}から募集#${o.id}の${item.name}が${num}${item.scale}届きました${tag} (￥${amount}、残り${o.left}${item.scale}。締めたときにまとめて倉庫へ)`);
  if (!o.left) closeOrder(g, o, buyer, '集め終わりました');
  return msg;
}

/**
 * 自動買取 (ほかの店の棚から買う) が始まる時刻。買い手の店が自動買取をオンにしていない・残りが無い募集は null (2.8.0)。
 * 待ちは募集が出た (自動募集は開いた、再掲した) 時刻から数える
 */
export function collectFrom(o: BuyOrder, buyer: Shop | undefined): number | null {
  if (!(o.left > 0) || o.noAuto || !buyer?.auto?.buy) return null;
  return staleAt(o.created);
}

/** 一覧用 */
export function orderView(g: Game, o: BuyOrder) {
  const buyer = g.shopById(o.shop);
  const item = g.items[o.item];
  return {
    id: o.id,
    shop_id: o.shop,
    shopname: buyer?.shopname ?? '',
    item: o.item,
    name: item.name,
    scale: item.scale,
    price: o.price,
    percent: Math.round((o.price / item.price) * 100),
    left: o.left,
    count: o.count,
    /** 届いて預かり中の数 (締めたときに倉庫へ) */
    got: o.count - o.left,
    min: o.min,
    expires: o.expires,
    /** 期限切れのときの扱い (none / extend / repost / forever) */
    renew: o.renew ?? 'none',
    /** repost の残り回数 (repost 以外は null) */
    repeat: o.renew === 'repost' ? (o.repeat ?? 0) : null,
    /** 期限の長さ (時間) */
    hours: spanOf(o) / 3600,
    /** 自動募集 (2.8.0) なら補充ライン (手持ちがこれを下回ったら募集)、手動の募集は null。自動募集の expires は使わない (ずっと先の時刻) */
    restock_below: o.keep ?? null,
    /** 今の回に届いた数 (手動は got と同じ、自動募集は開いた回に届いて倉庫へ入れた数) と、その回の総数 (2.8.0) */
    received: o.keep ? (o.recv ?? 0) : o.count - o.left,
    total: o.keep ? (o.recv ?? 0) + o.left : o.count,
    /** 自動買取 (ほかの店の棚から買う) が始まる時刻 (2.8.0)。買い手が自動買取をオンにしていない・休んでいる自動募集は null */
    collect_from: collectFrom(o, buyer),
    /** 自動募集が止まっている理由 (reserve=予備時間・money=資金)。動いていれば null (2.8.0) */
    stopped: o.stopped ?? null,
  };
}
