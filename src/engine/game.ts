// SOLD OUT for Muse — 1 回のリクエスト処理で使う「場」。
// 原作ではリクエストごとに data.cgi と商品データを読み込み、グローバル変数 ($DT, @DT, @ITEM ...)
// で処理していた。この移植ではそれを Game オブジェクトにまとめる。
// Copyright (C) 2001-2004 MUTOYS (original), SOLD OUT for Muse contributors (port)
// This program is free software under the GNU GPL v2 or later. See LICENSE.

import { afterRoomTaxCut, couponBonus, doorTime, rank } from '../home/fixed.js';
import { BASE_ITEMS, CATALOG, EVENTS, MAX_ITEM, type EventParam, type ItemDef } from '../data/catalog.js';
import type { GameConfig } from '../config.js';
import type { BuyOrder, LogEntry, Shop, World } from './types.js';
import type { Rng } from './rng.js';
import type { ShopPeriodRow } from './shop-history.js';
import type { PeriodPriceRow } from './prices.js';
import { SALE_TAX_BASE_PERCENT, SALE_TAX_YEN_PER_PERCENT } from './jobs.js';
import { addMerchantYen, merchantTime } from './merchant.js';
import { treeStockBonus } from './tree.js';
import { newyearInfo, newyearTaxStep } from './newyear-state.js';
import { XMAS_GLOW_EVENT, glowInfo } from './xmas-glow.js';

/** 時間クーポンの保存先 (Shop.user)。配られた週の開始時刻と残り秒 */
export const COUPON_WEEK = '_coupon_week';
/** 原作 GetTodayTax: 入金庫のこの額を超えた分に、決算で税が掛かる */
export const TAX_FREE_MONEYSTOCK = 1000000;
export const SALE_TAX_MAX_RATE = 99;
export const COUPON_LEFT = '_coupon_left';
/** '1' ならクーポンから先に使う */
export const COUPON_FIRST = '_coupon_first';

/** リクエスト中の商品。原作の @ITEM の要素。イベントでパラメータが変わり、計算用の一時値も持つ。 */
export interface RtItem extends ItemDef {
  // 以下は売上計算や相場計算の一時値 (原作でも保存しない)
  buypeoplebase: number;
  buypeople: number;
  todaystock: number;
  todayprice: number;
  todaysale: number;
  yesterdaysale: number;
  marketprice: number;
  marketpricelow: number;
  marketpricehigh: number;
  /** 棚に並べている店の数 (0.6.0) */
  listshops: number;
  uppoint: number;
}

/** 行動の失敗。原作の OutError に相当する。 */
export class GameError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'GameError';
  }
}

export class Game {
  readonly world: World;
  /** 渡された設定そのもの (ミューズの樹の恵みを足す前) */
  readonly baseConfig: GameConfig;
  private treeConfig?: { bonus: number; config: GameConfig };
  readonly rng: Rng;
  /** 現在時刻 ($NOW_TIME) */
  readonly now: number;
  /** 商品 (@ITEM)。index 0 はダミー */
  readonly items: RtItem[];
  /** 開催中イベントの説明 (@EVENTMSG) */
  readonly eventMessages: string[] = [];

  /** 操作中の店 ($DT)。行動しない処理では undefined */
  dt: Shop | undefined;
  /** 仕入時間。店や職業で変わる ($TIME_SEND_ITEM) */
  timeSendItem: number = CATALOG.timeSendItem;
  /** 決算処理中かどうか ($PERIOD_MODE) */
  periodMode = false;
  /** このリクエストで増えた最近の出来事。保存側がまとめて書き込む */
  readonly newLogs: LogEntry[] = [];
  /** この処理で発生した税額。保存側で店idをsomに解決して街と一緒に確定する */
  readonly newTaxes = new Map<number, { sales: bigint; deposit: bigint }>();
  /** 保存してある、その期の通常くじの期待黒字 (店id → 円)。まだ保存していない分は newLotteryRanks。App が DB につなぐ */
  savedLottery: (period: number) => ReadonlyMap<number, { recent: number }> = () => new Map();
  /** 宝くじの樹ランキングだけに使う加算。税・資金とは別に保存する。 */
  readonly newLotteryRanks = new Map<number, { period: number; recent: bigint; total: bigint }>();
  /** この処理で変わった店主のいいねだけを、街とまとめて書く。 */
  readonly changedLikes = new Map<number, import('./likes.js').LikeAccount>();
  readonly closingLikes = new Map<number, { period: number; earned: string }>();
  /** このリクエストの決算で記録した値動き (1期1行)。保存側が market_history に書く (engine/prices.ts) */
  readonly newPriceRows: PeriodPriceRow[] = [];
  /** このリクエストの決算で記録した店ごとの締め (1期1店1行、2.1.0)。保存側が shop_history に書く (engine/shop-history.ts) */
  readonly newShopRows: ShopPeriodRow[] = [];
  /** 決算で数えた今期の売れ数。同じ区間の市場在庫の増減のあとで1行にする (engine/prices.ts) */
  pendingPrices: { at: number; sold: Map<number, number> } | undefined;
  /** 街の保存と同じトランザクションで書くもの (街の地図の引っ越し・色など。1.2.0) */
  readonly pendingWrites: (() => void)[] = [];
  /** 店主の家に届ける飾り家具 (2.4.0 聖夜の市)。保存側が、街の保存と同じトランザクションで、持っていない店主にだけ置く。note は、届いた店だけの出来事に書く文 */
  readonly homeGifts: { design: string; shops: number[]; note?: string }[] = [];
  /** この計算で閉じた店の、閉じる直前の写し (2.0.2)。保存と同じトランザクションで closed_shops 表に残す */
  readonly closedShops: Shop[] = [];

  constructor(world: World, config: GameConfig, rng: Rng, now: number) {
    this.world = world;
    this.baseConfig = config;
    this.rng = rng;
    this.now = now;
    this.items = BASE_ITEMS.map((it) => (it ? newRtItem(it) : (undefined as unknown as RtItem)));
    // 原作 DataRead: 開催中イベントのファイルを require して商品パラメータを書き換える
    for (const code of Object.keys(world.events)) this.applyEvent(code);
  }

  /**
   * 2.2.0 ミューズの樹の恵み: 持ち時間の上限が延びる (樹は下がらないので、上限も縮まない)。
   * 決算で樹が育ったら、同じ時間の計算の残りの区間からすぐ新しい上限を使う
   */
  get config(): GameConfig {
    const bonus = treeStockBonus(this.world);
    if (!bonus) return this.baseConfig;
    if (this.treeConfig?.bonus !== bonus) {
      this.treeConfig = { bonus, config: { ...this.baseConfig, maxStockTime: this.baseConfig.maxStockTime + bonus } };
    }
    return this.treeConfig.config;
  }

  get maxItem(): number {
    return MAX_ITEM;
  }

  get maxMoney(): number {
    return CATALOG.maxMoney;
  }

  /** 原作 data/item/event/<code>.cgi の処理 */
  private applyEvent(code: string): void {
    const ev = EVENTS.get(code);
    if (!ev) return;
    // 聖夜の輝き (2.11.0) はいまの強さを添える
    if (ev.info) this.eventMessages.push(code === XMAS_GLOW_EVENT ? glowInfo(ev.info, this.world.xmas) : newyearInfo(code, this.world) ?? ev.info);
    for (const p of ev.params) {
      const item = this.items[p.item_no] as unknown as Record<string, number>;
      if (!item) continue;
      applyParam(item, p);
    }
  }

  /** Perl の rand(n) */
  rand(n = 1): number {
    return this.rng.next() * n;
  }

  /**
   * 営業中の店 (@DT)。改装中 (休業) の店は入らない (1.1.0)。
   * 売上・人口・市場・決算・ランキング・賞はすべてこの一覧で回るので、改装中の店はそこから自然に外れる
   */
  get shops(): Shop[] {
    return this.world.shops.filter((s) => !s.rest);
  }

  /** 改装中も含めた全部の店 (名前の重複確認・配布など) */
  get allShops(): Shop[] {
    return this.world.shops;
  }

  /** 店を id で探す。改装中の店も返す (店主の認証・郵便などは休業中も使えるように) */
  shopById(id: number): Shop | undefined {
    return this.world.shops.find((s) => s.id === id && s.status);
  }

  /** 店の順位 (0 始まり)。原作の $id2idx{$id}。改装中の店は -1 (順位なし) */
  shopIndex(id: number): number {
    return this.shops.findIndex((s) => s.id === id);
  }

  /**
   * 原作 WriteLog($mode,$from,$to,$msg) (最近の出来事)。
   * own: その店だけの出来事。決算中でも街みんなが読む「前回の決算」(periodLog) には載せない (2.1.0、決算の明細の1行)
   */
  writeLog(mode: number, from: number, to: number, msg: string, news?: boolean, own?: boolean): void {
    const entry: LogEntry = { time: this.now, mode, from, to, msg };
    if (news) entry.news = true;
    if (this.periodMode && !own) this.world.periodLog.push(entry);
    this.newLogs.push(entry);
  }

  /** 原作 GetDTPoint */
  getPoint(dt: Shop): number {
    return Math.trunc(
      dt.rank *
        ((dt.profitstock * 2 + dt.saletoday - dt.taxtoday + dt.saleyesterday - dt.taxyesterday) / 400000 + 1),
    );
  }

  /** 原作 SortDT: 閉店した店を除き、前期順位のある店を先に、点数の高い順に並べる */
  sortShops(): void {
    const all = this.world.shops.filter((s) => s.status);
    const shops = all.filter((s) => !s.rest);
    // 改装中の店は 0点で、営業中の店のうしろに休み始めた順で並べる (1.1.0)
    const resting = all.filter((s) => s.rest).sort((a, b) => (a.rest?.since ?? 0) - (b.rest?.since ?? 0));
    for (const s of resting) s.point = 0;
    for (const s of shops) s.point = this.getPoint(s);
    // Perl の sort は安定ソート (5.8 以降は mergesort)
    shops.sort((a, b) => {
      const na = a.rankingyesterday ? 0 : 1;
      const nb = b.rankingyesterday ? 0 : 1;
      if (na !== nb) return na - nb;
      return b.point - a.point;
    });
    this.world.shops = [...shops, ...resting];
  }

  /**
   * 原作 CloseShop。郵便の処理はこの移植では未実装。
   * 2.0.2: 閉じる直前の店をまるごと写して closedShops に残す (消さずに closed_shops 表へ。救済や次の店への引き継ぎに使う)
   */
  closeShop(id: number, mode: string, at = this.now): void {
    const dt = this.world.shops.find((s) => s.id === id);
    if (!dt || !dt.status) return;
    // at: 閉じた街の時刻。決算の倒産は、まとめて時間を進めたときでもその決算の時刻 (戻すときの計算の起点になる)
    const copy: Shop = { ...structuredClone(dt), closed: { at, reason: mode } };
    // 出したままの募集は、閉じたあと街に消える。写しには預かり金と届いていた品を戻しておく (戻すときに失わないように)
    returnOrders(copy, (this.world.orders ?? []).filter((o) => o.shop === id), this.items);
    this.closedShops.push(copy);
    // 期の途中で閉じた店がそれまでに売った数も、街の値動きの記録 (決算で書く) に残す (改装中に入るときと同じ。2.6.2、Codex 総点検)。
    // 決算の中の倒産は、その決算がもう数えたあとなので足さない
    if (!this.periodMode && !dt.rest) {
      const rs = (this.world.restsold ??= {});
      for (const [k, v] of Object.entries(dt.itemtoday)) rs[Number(k)] = (rs[Number(k)] ?? 0) + v;
    }
    dt.status = 0;
    dt.money = 0;
    dt.rank = 0;
  }

  /**
   * 原作 UseTime: 持ち時間を tm 秒使う。
   * この移植では週1の時間クーポンも使える。ふだんは持ち時間から先に使い、足りない分をクーポンから使う
   * (持ち時間がマイナスの待ち中でも、クーポンが残っていれば動ける)。
   * 店ごとの切り替え (couponFirst) を入れていれば、クーポンから先に使う (案: リカさん・ミュートより 0.3.1)。
   * 戻り値はクーポンから使った秒数。
   */
  useTime(tm: number, user = true): number {
    const dt = this.dt;
    if (!dt || !dt.status) return 0;
    const tmp = this.now - dt.time;
    if (tmp > this.config.maxStockTime) dt.time = this.now - this.config.maxStockTime;
    // 時間が増える使い方 (タイムシガレット): 待ち中でも使える。上限は useItem で抑える
    if (tm < 0) {
      dt.time += tm;
      return 0;
    }
    const coupon = this.couponTime(dt);
    if (tmp < 0 && user && coupon <= 0) throw new GameError('時間待ちでしょ？ (持ち時間が足りません。時間は実際の時間と同じ速さで回復します)');
    const stock = Math.max(0, this.now - dt.time);
    const want = this.couponFirst(dt) ? tm : tm - stock;
    const fromCoupon = Math.max(0, Math.min(coupon, want));
    // クーポンから実際に払ったときだけ残りを書く。持ち時間だけで払ったときにも書くと、その週はそのときの上限が残りとして固まり、
    // あとで鏡台などを強化して上限が増えても、クーポンを使っていないのに来週まで増えなかった (2.6.2)
    if (this.config.couponTime > 0 && fromCoupon > 0) {
      dt.user[COUPON_WEEK] = String(this.couponWeekStart());
      dt.user[COUPON_LEFT] = String(coupon - fromCoupon);
    }
    dt.time += tm - fromCoupon;
    this.addTimeUsed(dt, tm);
    return fromCoupon;
  }

  /**
   * 使った時間の合計 (digest の time_used、2.3.0) に tm 秒を足す (戻すときは負)。at は時間を使った時刻。
   * 合計がどの期を数えているかは店の決算の時刻 (timesince) で決める。街の時刻 (lasttime) で決めると、
   * 決算ちょうどに期限切れの募集を戻すとき (決算の計算より先に戻す) に、まだ前の期を数えている合計を取り違える (2.3.1)
   */
  addTimeUsed(dt: Shop, tm: number, at = this.now): void {
    // 合計の期の次の決算の時刻を過ぎて使った (戻した) 分は、まだ決算の計算が済んでいない次の期のもの。
    // 決算ちょうどの自動再掲などで、決算の計算より先に使うときに起きる。決算で今期の合計へ移す (settleShop)
    const periodLength = this.config.oneDayTime;
    const start = dt.timesince ?? (this.nextPeriodTime() - periodLength);
    const next = this.periodAfter(start);
    if (dt.timesince !== undefined && at >= next) {
      dt.timepending = (dt.timepending ?? 0) + tm;
      return;
    }
    if (at >= start) dt.timetoday = Math.max(0, (dt.timetoday ?? 0) + tm);
    else if (at >= (dt.timesinceprev ?? (next - 2 * periodLength))) dt.timeyesterday = Math.max(0, (dt.timeyesterday ?? 0) + tm);
  }

  /**
   * 使った時間を戻す (買い取り募集の取り下げなど)。
   * クーポンから払った分 coupon は、払った週 week が今週ならクーポンへ戻し、週が変わっていれば捨てる。残りは持ち時間へ。
   */
  refundTime(dt: Shop, tm: number, coupon = 0, week = 0, paidAt = this.now): void {
    const c = Math.max(0, Math.min(coupon, tm));
    dt.time -= tm - c;
    // 使った時間の合計 (2.3.0) は、払った期のほうから引く (決算をまたいで戻すときに今期の別の行動の分を消さないように)
    this.addTimeUsed(dt, -tm, paidAt);
    if (c > 0 && this.config.couponTime > 0 && week === this.couponWeekStart()) {
      dt.user[COUPON_WEEK] = String(week);
      dt.user[COUPON_LEFT] = String(Math.min(this.couponMax(dt), this.couponTime(dt) + c));
    }
  }

  /** クーポンから先に使う設定か (店ごと。既定は持ち時間から先) */
  couponFirst(dt: Shop): boolean {
    return dt.user[COUPON_FIRST] === '1';
  }

  setCouponFirst(dt: Shop, on: boolean): void {
    if (on) dt.user[COUPON_FIRST] = '1';
    else delete dt.user[COUPON_FIRST];
  }

  /** 原作 GetStockTime: 持ち時間 (秒)。クーポンは含まない */
  stockTime(dt: Shop): number {
    const tmp = this.now - dt.time;
    return tmp > this.config.maxStockTime ? this.config.maxStockTime : tmp;
  }

  couponMax(dt: Shop): number {
    return this.config.couponTime > 0 ? this.config.couponTime + couponBonus(dt) : 0;
  }

  /** 今週の時間クーポンの残り (秒)。週が変わっていれば満タン (新しい店も満タンから) */
  couponTime(dt: Shop): number {
    const max = this.couponMax(dt);
    if (max <= 0) return 0;
    if (Number(dt.user[COUPON_WEEK] ?? 0) !== this.couponWeekStart()) return max;
    const left = Number(dt.user[COUPON_LEFT] ?? 0);
    return Number.isFinite(left) && left > 0 ? Math.min(left, max) : 0;
  }

  /**
   * 行動に使える時間 = クーポン残り + 持ち時間 (秒)。
   * 持ち時間がマイナス (待ち中) のときは 0 として数える。useTime は待ち中ならクーポンから払うので、
   * 待ち中でもクーポンの分は使える (マイナス分がクーポンを食うことはない)。
   */
  usableTime(dt: Shop): number {
    return this.couponTime(dt) + Math.max(0, this.stockTime(dt));
  }

  /** 今週のクーポンが配られた時刻 (直近の couponWeekday 曜 couponHour 時) */
  couponWeekStart(now = this.now): number {
    const shift = this.config.tzOffset - this.config.couponHour * 3600;
    const days = Math.floor((now + shift) / 86400);
    // 1970-01-01 は木曜 (4)
    const back = (((days + 4 - this.config.couponWeekday) % 7) + 7) % 7;
    return (days - back) * 86400 - shift;
  }

  /** 次にクーポンが戻る時刻 */
  nextCouponTime(): number {
    return this.couponWeekStart() + 7 * 86400;
  }

  /** 原作 CheckItemFlag */
  itemFlag(itemno: number, flag: 'noshowcase' | 'nosend' | 'notradeout' | 'notradein' | 'notrash' | 'nobuy'): boolean {
    if (itemno < 0 || itemno > this.maxItem) return false;
    const letter = { noshowcase: 's', nosend: 'm', notradeout: 'e', notradein: 'i', notrash: 't', nobuy: 'b' }[flag];
    return (this.items[itemno]?.flag ?? '').includes(letter);
  }

  /** 原作 AddItem($DT,$itemno,$count): 上限まで追加し、追加できた数を返す */
  addItem(dt: Shop, itemno: number, count: number): number {
    const limit = this.items[itemno].limit;
    if (dt.item[itemno - 1] + count > limit) count = limit - dt.item[itemno - 1];
    dt.item[itemno - 1] += count;
    return count;
  }

  /**
   * 原作 GetUserTaxRate。職ごとの割引 (行商人、2.23.0) と部屋の割引 (固定家具の合計ランク、2.31.0) を掛けて、最後に小数を切り捨てる。
   * お年玉減税の間 (2.28.0) は、部屋の割引とは重ねず、軽いほうの率にする
   */
  userTaxRate(dt: Shop): number {
    const job = SALE_TAX_BASE_PERCENT[dt.job] ?? 100;
    const base = (step: number) => Math.min(50, Math.max(0, Math.trunc(dt.profitstock / step))) * job;
    const room = Math.trunc(afterRoomTaxCut(base(SALE_TAX_YEN_PER_PERCENT), dt.housingRanks) / 100);
    const cut = newyearTaxStep(this.world);
    return cut === undefined ? room : Math.min(room, Math.trunc(base(cut) / 100));
  }

  /** 原作 GetSaleTax。[税率, 税額] */
  saleTax(itemno: number, itemcnt: number, price: number, plustaxrate: number): [number, number] {
    const std = this.items[itemno].price;
    let taxrate = std && itemcnt ? price / itemcnt / std - 1 : 0;
    if (taxrate > 0) taxrate = taxrate ** 2 * 5;
    let taxratedown = 1;
    // 原作は「$taxratedown=$taxrate+1,$raxrate=0」(変数名の書き間違いで taxrate は 0 にならない)。そのまま再現する
    if (taxrate < 0) taxratedown = taxrate + 1;
    taxrate = Math.trunc((taxrate + plustaxrate) * taxratedown);
    if (taxrate > SALE_TAX_MAX_RATE) taxrate = SALE_TAX_MAX_RATE;
    const tax = Math.trunc((price * taxrate) / 100);
    return [taxrate, tax];
  }

  /**
   * 店 dt の品が売れたときの帳簿を1か所でつける: 倉庫から出す・売上税・代金を入金庫へ・今期の売上と売れた数。引いた税を返す。
   * 客・ほかの店・募集・街への納品の、どの売れ方でも同じ。棚の売り切れの人気や記録の文は、売れ方ごとに呼び手で行う
   */
  bookSale(dt: Shop, itemno: number, num: number, gross: number): number {
    const [, tax] = this.saleTax(itemno, num, gross, this.userTaxRate(dt));
    dt.item[itemno - 1] -= num;
    dt.itemtoday[itemno] = (dt.itemtoday[itemno] ?? 0) + num;
    dt.moneystock += gross - tax;
    dt.saletoday += gross;
    this.recordSaleTax(dt, tax, gross);
    return tax;
  }

  /** 売上から差し引いたときに記録し、期の集計は従来どおり更新する */
  recordSaleTax(dt: Shop, tax: number, gross: number): void {
    dt.taxtoday += tax;
    addMerchantYen(dt, gross + Math.max(0, tax));
    this.recordTax(dt.id, 'sales', tax);
  }

  /** 通常決算と休業開始の精算で、実際に計上した入金庫税を記録する */
  recordDepositTax(dt: Shop, tax: number): void {
    addMerchantYen(dt, tax);
    this.recordTax(dt.id, 'deposit', tax);
  }

  private recordTax(shopId: number, kind: 'sales' | 'deposit', tax: number): void {
    // ミューズの樹 (2.2.0): 払われたときに数えるので、そのあと閉店・改装した店の税も落ちない
    if (tax > 0) this.world.treetax = (this.world.treetax ?? 0) + tax;
    if (this.world.taxTrackingStartedAt === undefined || !tax) return;
    if (!Number.isSafeInteger(tax)) throw new RangeError('納税額が安全に扱える整数の範囲外です');
    const totals = this.newTaxes.get(shopId) ?? { sales: 0n, deposit: 0n };
    totals[kind] += BigInt(tax);
    this.newTaxes.set(shopId, totals);
  }

  taxFreeLimit(dt: Shop): number {
    return TAX_FREE_MONEYSTOCK + 200000 * rank(dt,'coffer');
  }

  /** 原作 GetTaxToday: 入金庫の残高にかかる税。[税額, 税率] */
  taxToday(dt: Shop): [number, number] {
    let tax = dt.moneystock - this.taxFreeLimit(dt);
    let taxrate = 0;
    if (tax < 0) tax = 0;
    if (tax) {
      taxrate = 10 + Math.trunc(tax / 1000000);
      if (taxrate > 80) taxrate = 80;
      tax = Math.trunc((tax * taxrate) / 100);
    }
    return [tax, taxrate];
  }

  /** 原作 GetTimeDeal: 取引にかかる時間 */
  timeDeal(price: number, itemno?: number, itemcount?: number, dt = this.dt): number {
    if (!itemno) {
      if (!price) return 0;
      const extra = CATALOG.timeSendMoneyPlus ? Math.trunc((CATALOG.timeSendMoney * price) / CATALOG.timeSendMoneyPlus) : 0;
      return merchantTime(Math.trunc((CATALOG.timeSendMoney + extra) * (100 - 8 * rank(dt,'desk')) / 100), dt);
    }
    // 品の取引 (買い取り募集) は「棚で買うのと同じ時間」。式は buyTime の1か所
    return itemcount ? this.buyTime(itemno, price / itemcount, false, dt) : 0;
  }

  /**
   * 入金庫から引き出すときの時間の目安 (2.1.1)。式は timeDeal (お金) と同じ:
   * 基本 fixed 秒 + 5万円ごとに per_50000 秒 (比例。帳簿机と商人レベルで短くなる)。
   * all は今引き出せる全額 (入金庫の残高と資金の上限まで) all_amount を一度に引き出す時間
   */
  depositTime(dt: Shop): { fixed: number; per_50000: number; all: number; all_amount: number } {
    const fixed = this.timeDeal(1, undefined, undefined, dt);
    const all_amount = Math.max(0, Math.min(dt.moneystock, this.maxMoney - dt.money));
    return {
      fixed,
      per_50000: this.timeDeal(50001, undefined, undefined, dt) - fixed,
      all: all_amount > 0 ? this.timeDeal(all_amount, undefined, undefined, dt) : 0,
      all_amount,
    };
  }

  /**
   * 1回の仕入れ (buy) にかかる時間 (1.3.0)。buy と同じ式: 取引の基本時間 × (標準価格 ÷ 単価)、倍率は最大20倍。
   * 市場からは基本時間が半分。個数には関係しない (何個買っても1回ぶん)。
   * 基本時間 timeSendItem は enterShop で店ごとに決まる (行商人1/2・目利きの真髄3/4)。
   */
  buyTime(itemno: number, unitPrice: number, market: boolean, dt = this.dt): number {
    const base = market ? Math.trunc(this.timeSendItem / 2) : this.timeSendItem;
    const std = this.items[itemno].price;
    let mul = 1;
    if (unitPrice && std) mul = std / unitPrice;
    if ((!unitPrice && std) || mul > 20) mul = 20;
    const door = doorTime(dt, Math.trunc(base * mul));
    const time = market ? door : Math.trunc(door * (100 - 8 * rank(dt, 'sofa')) / 100);
    return merchantTime(time, dt);
  }

  /**
   * 市場の入荷量の式に入れる店舗数 (原作の $MAX_USER の位置)。50店までは50、それを超えたら店数そのもの。
   * 1.0.4: 50の倍数への切り上げをやめた (150→151店で湧く量が約17%、値段の倍率が3→4に跳ねていたため)
   */
  marketUsers(): number {
    return Math.max(this.config.marketUserBase, this.shops.length);
  }

  /** 原作 GetExpireTimeExtend */
  expireTimeExtend(dt: Shop): number {
    // 改装中 (休業) だった日数は営業日数に数えない (1.1.0)
    let ex = Math.trunc((dt.lastlogin - dt.foundation - (dt.resttotal ?? 0)) / 86400) * this.config.expireExTime;
    if (ex > this.config.expireMaxTime) ex = this.config.expireMaxTime;
    return ex;
  }

  /** 街の時計で「月/日 時:分」 (01/02 09:05) */
  clock(t: number): string {
    const d = new Date((t + this.config.tzOffset) * 1000);
    const p = (n: number) => String(n).padStart(2, '0');
    return `${p(d.getUTCMonth() + 1)}/${p(d.getUTCDate())} ${p(d.getUTCHours())}:${p(d.getUTCMinutes())}`;
  }

  /** 買い取り募集・いいね共通の期番号。境界ちょうどは新しい期。 */
  periodAt(t: number): number {
    const cfg = this.config;
    return Math.floor((t + cfg.tzOffset - cfg.dateReviseTime) / cfg.oneDayTime);
  }

  /** 時刻 t のあとに来る決算の時刻 */
  periodAfter(t: number): number {
    const offset = this.config.tzOffset - this.config.dateReviseTime;
    const x = t + offset;
    return x + this.config.oneDayTime - (x % this.config.oneDayTime) - offset;
  }

  nextPeriodTime(): number {
    const offset = this.config.tzOffset - this.config.dateReviseTime;
    const now = this.world.lasttime + offset;
    const next = now + this.config.oneDayTime - (now % this.config.oneDayTime);
    return next - offset;
  }
}

/** イベントの定義の1行を品に当てる。目録 (events-view.ts) も同じ計算を使う */
export function applyParam(item: Record<string, number>, p: EventParam): void {
  const cur = Number(item[p.key] ?? 0);
  switch (p.op) {
    case '+': item[p.key] = cur + p.value; break;
    case '-': item[p.key] = cur - p.value; break;
    case '*': item[p.key] = cur * p.value; break;
    case '/': item[p.key] = Math.trunc(cur / p.value); break;
    case '=': item[p.key] = p.value; break;
    default: throw new Error('未知のイベント演算子: ' + p.op);
  }
}

function newRtItem(def: ItemDef): RtItem {
  return {
    ...def,
    buypeoplebase: 0,
    buypeople: 0,
    todaystock: 0,
    todayprice: 0,
    todaysale: 0,
    yesterdaysale: 0,
    marketprice: 0,
    marketpricelow: 0,
    marketpricehigh: 0,
    listshops: 0,
    uppoint: 0,
  };
}

/**
 * 募集の預かり金と届いていた品を店 (写し) に戻す (閉じた店の写し・バックアップから戻す店。2.0.2)。
 * 品は所持上限まで。お金は資金の上限を超える分を入金庫へ。戻した額と品の数を返す
 */
export function returnOrders(dt: Shop, list: readonly BuyOrder[], items: readonly ItemDef[]): { yen: number; items: number } {
  let yen = 0;
  let got = 0;
  for (const o of list) {
    yen += o.escrow;
    const n = Math.max(0, Math.min(o.count - o.left, (items[o.item]?.limit ?? 0) - dt.item[o.item - 1]));
    dt.item[o.item - 1] += n;
    got += n;
  }
  refundMoney(dt, yen);
  return { yen, items: got };
}

/** 預かり金を資金へ戻す (資金の上限を超える分は入金庫へ)。入金庫へ回した額を返す */
export function refundMoney(dt: Shop, yen: number): number {
  const toStock = Math.max(0, dt.money + yen - CATALOG.maxMoney);
  dt.money += yen - toStock;
  dt.moneystock += toStock;
  return toStock;
}
