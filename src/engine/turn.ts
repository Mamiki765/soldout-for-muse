// SOLD OUT for Muse — 時間経過の処理 (売上・人気・人口・市場・イベント・決算)。
// 原作 auto/turn.cgi の TurnProc の移植。
// Copyright (C) 2001-2004 MUTOYS (original), SOLD OUT for Muse contributors (port)
// This program is free software under the GNU GPL v2 or later. See LICENSE.

import { rank } from '../home/fixed.js';
import { EVENTS, type ItemDef } from '../data/catalog.js';
import type { GameConfig } from '../config.js';
import type { Game } from './game.js';
import { addItemCost, startTracking } from './costs.js';
import { checkWholeStore, getMarketStatus } from './market.js';
import { addResale, checkResale, closeResalePeriod } from './resale.js';
import { staleAt, sweepOrders } from './orders.js';
import { autoOrdersTick, autoTradeHour } from './autoorders.js';
import { closePeriodPrices, observePrices } from './prices.js';
import { turnPeriod } from './period.js';
import { startAbsentRest, wakeRested } from './rest.js';
import { EVENT_FUNCS, EVENT_NOW_FUNCS, TURN_FUNCS } from './scripts.js';
import { specialtyOf } from './specialty.js';
import { peopleDownShare } from './population.js';
import { popPoint } from './popularity.js';
import { giveXmasEve, openXmasSeason, startXmasGlow, XMAS_EVENT } from './xmas.js';
import { XMAS_GLOW_EVENT } from './xmas-glow.js';
import { switchNewyear } from './newyear.js';
import { NEWYEAR_CUTS, NEWYEAR_EVENT, NEWYEAR_TAX_EVENT } from './newyear-state.js';
import { refillNpcOrders } from './npc-orders.js';
import { noteSoloSale } from './solo-likes.js';
import type { Shop } from './types.js';

/** くじではなく日付などで開くが、終わりの知らせは出すイベント */
const DATED_EVENTS: ReadonlySet<string> = new Set([XMAS_EVENT, XMAS_GLOW_EVENT, NEWYEAR_EVENT, NEWYEAR_TAX_EVENT]);

/**
 * 原作 Turn: 前回の計算から updateTime 秒以上たっていれば TurnProc を行う。
 * この移植では、決算の時刻をまたいだときも (5分たっていなくても) 計算する。
 * 決算のあとの行動 (入金庫からの引き出しなど) が、前の期の決算に混ざらないように (監査 A02)
 */
export function turn(g: Game): boolean {
  if (!g.world.lasttime) return false;
  if (g.now - g.world.lasttime <= g.config.updateTime && g.now < g.nextPeriodTime()) {
    // 通常の計算を待つ間も API は期限切れを片付ける。00分に取引できた募集が締まるなら先に計算する
    const hour = autoTradeHour(g, g.world.lasttime, g.now);
    if (hour === null || !g.world.orders?.some((o) => o.left > 0 && staleAt(o.created) <= hour && o.expires > hour && o.expires <= g.now)) return false;
  }
  turnProc(g);
  return true;
}

/**
 * 計算の区間を、決まった時刻 cuts (UNIX秒) でも区切る (2.28.0)。お年玉減税は区間の終わりに切り替わるので、
 * 街の計算が長く止まって日付の境目をまたいでも、境目の前後の売上にそれぞれの税率が掛かるようにする
 */
function splitSpans(spans: [boolean, number][], start: number, cuts: readonly number[]): void {
  let from = start;
  for (let i = 0; i < spans.length; i++) {
    const [period, span] = spans[i];
    const cut = cuts.find((t) => t > from && t < from + span);
    if (cut !== undefined) spans.splice(i, 1, [false, cut - from], [period, from + span - cut]);
    from += spans[i][1];
  }
}

/** 街の計算の1区間 (決算とお正月の境目で区切ったもの)。period なら、この区間の終わりに決算をする */
interface Span {
  from: number;
  to: number;
  seconds: number;
  period: boolean;
  /** この回の計算を始めたときの設定。g.config は、途中の決算で樹が育つと持ち時間の上限が変わる。ベッドの分は、始めたときの上限で頭打ちにする */
  cfg: GameConfig;
}

/** 原作 TurnProc */
export function turnProc(g: Game): void {
  const w = g.world;
  const cfg = g.config;
  const D = cfg.oneDayTime;
  const offset = cfg.tzOffset - cfg.dateReviseTime;
  const now = g.now + offset;
  let lasttime = w.lasttime + offset;
  let from = w.lasttime;

  // 1 span ごとに処理を繰り返すための準備 (決算の境目で区切る)
  const timespans: [boolean, number][] = [];
  while (Math.floor(lasttime / D) < Math.floor(now / D)) {
    timespans.push([true, D - (lasttime % D)]);
    lasttime += D - (lasttime % D);
  }
  timespans.push([false, now - lasttime]);
  splitSpans(timespans, w.lasttime, NEWYEAR_CUTS);
  // 決算の時刻がない旧セーブは、街の時計が進む前の期から数える。
  const usagePeriodStart = g.nextPeriodTime() - D;
  for (const shop of g.shops) shop.timesince ??= usagePeriodStart;
  w.lasttime = g.now;
  w.mobsaleSince ??= g.now;

  for (const [period, seconds] of timespans) {
    if (seconds <= 0) continue;
    turnSpan(g, { from, to: from + seconds, seconds, period, cfg });
    from += seconds;
  }
  // 今期の相場・市場の単価の最安・最高を更新する (0.6.0)
  observePrices(g);

  // 期限の来た改装中 (休業) の店を再開する (1.1.0)。売上・決算の計算が済んでから再開するので、
  // 期限から今までの分は休んだまま (間が空いても、休んでいた店がまとめて売れたり決算したりしないように)
  wakeRested(g);

  // 経営者不在処理。2.31.0 から、すぐ閉店せずに自動で休業に入れる (休業の期限が来たら wakeRested で閉店)
  for (const dt of g.shops) {
    // 休業の期限で今閉じた店は、並べ直すまで一覧に残っている
    if (!dt.status) continue;
    if (dt.lastlogin + cfg.expireTime + g.expireTimeExtend(dt) < g.now) startAbsentRest(g, dt);
  }
  g.sortShops();
  // 住民の注文: 期限切れを片付けて、空いた枠に次を入れる (2.27.0)
  refillNpcOrders(g);
}

/**
 * 1区間ぶんの街の進み。段の順番と、段の中で乱数を引く順番は原作の TurnProc のとおり (入れ替えると結果が変わる)。
 * 客への売上 → 商品ごとの処理 → 募集・自動取引 → 決算 → 市場の在庫 → イベント
 */
function turnSpan(g: Game, span: Span): void {
  const crowd = countVisitors(g, span);
  spreadDemand(g, span);
  // 需要/供給バランス取得
  getMarketStatus(g);
  sellToVisitors(g, span, crowd);
  runItemTurns(g, span);
  g.sortShops();
  tradeOrders(g, span);
  // 決算と同じ00分の自動納品・自動買取は売上 (点数) を動かす。順位を決める前に並べ直す (2.16.1、6.2 Ultra 点検)
  if (span.period) g.sortShops();
  // 決算処理
  // 全店が改装中 (休業) でも、街の決算 (値動きの記録など) は行う。店ごとの決算と賞は営業中の店だけ (1.1.0)
  if (span.period && g.allShops.some((s) => s.status)) {
    turnPeriod(g, span.to);
    closeResalePeriod(g);
  }
  restockMarket(g, span);
  // 市場在庫上限下限チェック＆補正
  checkWholeStore(g);
  checkResale(g);
  // 決算をした区間なら、この区間の市場在庫の増減まで済んだ値で値動きを1行にする (0.6.0)
  closePeriodPrices(g);
  const activeGroups = endEvents(g, span);
  openSeasons(g, span, activeGroups);
  startEvents(g, span, activeGroups);
  runEvents(g, span);
}

/** 1未満の端数は、その割合の確率で1にする (それ以外はそのまま。整数にするのは呼び手) */
function roundByChance(g: Game, x: number): number {
  return x < 1 && x > 0 && g.rand(1 / x) < 1 ? 1 : x;
}

/** 棚の値段で客がどれだけ寄るか (標準より安いほど多い)。いちばん上の棚は4乗、ほかは3乗 */
function shelfPull(item: ItemDef, price: number, slot: number): number {
  return (item.price / price) ** (slot === 0 ? 4 : 3);
}

/** 客の集まり方: 店ごとの人気 (専門店の上乗せ込み) と、その街全体の合計 */
interface Crowd {
  rankOf: ReadonlyMap<number, number>;
  rankSum: number;
}

/** 店舗・商品別来客数計算処理。ベッドの分の持ち時間もここで足す */
function countVisitors(g: Game, span: Span): Crowd {
  const rankOf = new Map<number, number>();
  let rankSum = 0;
  for (const dt of g.shops) {
    const bed = rank(dt, 'bed');
    if (bed) {
      const start = Math.min(span.to, Math.max(span.from, Number(dt.user._housing_bed_since || 0)));
      const bonus = Math.floor(span.to * bed / 100) - Math.floor(start * bed / 100);
      dt.time = Math.max(span.to - span.cfg.maxStockTime, dt.time - bonus);
    }
    // 専門店判定: 棚の商品がすべて同じ分類なら人気+10%扱い (空の棚は数えない。表示と同じ判定 specialty.ts)
    const tr = dt.rank + (specialtyOf(g, dt).type ? 1000 : 0);
    rankOf.set(dt.id, tr);
    rankSum += tr;
  }
  return { rankOf, rankSum };
}

/** アイテム別購入人数算出 */
function spreadDemand(g: Game, span: Span): void {
  for (const dt of g.shops) {
    for (let cnt = 0; cnt < dt.showcasecount; cnt++) {
      const itemno = dt.showcase[cnt] ?? 0;
      const price = dt.price[cnt] ?? 0;
      if (itemno > 0 && price > 0 && dt.item[itemno - 1]) {
        // 原作では buypeoplebase は 1 回の TurnProc の中で span をまたいで足され続ける
        g.items[itemno].buypeoplebase += shelfPull(g.items[itemno], price, cnt);
      }
    }
  }
  for (let cnt = 1; cnt <= g.maxItem; cnt++) {
    const item = g.items[cnt];
    if (!item.popular) continue;
    item.buypeople = (((g.world.people * span.cfg.saleSpeed) / item.popular) * span.seconds) / 86400;
  }
}

/** 1区間の売上の計算で、全部の店をまたいで使う数 */
interface TownSales extends Crowd {
  shopCount: number;
  /** 売上の額を人口の増えに直すときの割り算 */
  upRate: number;
  /** 2.16.0 店が増えても、街全体の自然減は一定の店数ぶんで止める (engine/population.ts) */
  downShare: number;
  peopleUp: number;
  peopleDown: number;
}

/** 店舗別売上処理。売れた数で店の人気と街の人口が動き、並べた品・しまった品の維持費がたまる */
function sellToVisitors(g: Game, span: Span, crowd: Crowd): void {
  const w = g.world;
  const shopCount = g.shops.length;
  const town: TownSales = { ...crowd, shopCount, upRate: (w.people / 100000) ** 1.5, downShare: peopleDownShare(shopCount), peopleUp: 0, peopleDown: 0 };
  for (const dt of g.shops) {
    const fame = { up: 0, down: 0 };
    const shown = new Set<number>();
    for (let slot = 0; slot < dt.showcasecount; slot++) {
      const itemno = dt.showcase[slot] ?? 0;
      if (!(itemno && dt.item[itemno - 1])) continue;
      shown.add(itemno);
      sellShelf(g, span, town, dt, slot, itemno, fame);
    }
    settleFame(g, span, town, dt, fame);
    addStorageCost(g, span, dt, shown);
  }
  // 人口UP/DOWN処理
  const change = roundByChance(g, Math.abs(town.peopleUp - town.peopleDown));
  w.people += Math.trunc(town.peopleUp > town.peopleDown ? change : -change);
  if (w.people < 100000) w.people += Math.trunc(g.rand(100000 - w.people));
}

/** 1つの棚に来た客への売上。店の人気の上がり下がりは fame に、街の人口の増えは town にためる */
function sellShelf(g: Game, span: Span, town: TownSales, dt: Shop, slot: number, itemno: number, fame: { up: number; down: number }): void {
  const item = g.items[itemno];
  const price = dt.price[slot];

  // 購買客数計算
  let rank = town.rankOf.get(dt.id) ?? 0;
  if (rank < 100) rank = 99;
  const buypeopletemp = (item.buypeople * shelfPull(item, price, slot)) / (item.buypeoplebase + 1);
  let buypeople = (rank / (town.rankSum / town.shopCount)) * buypeopletemp;
  // 全店の人気が 0 だと原作は 0 除算で止まる。この移植では客が来ないものとして続ける
  if (!Number.isFinite(buypeople)) buypeople = 0;

  // 売上数決定
  let sale = 0;
  rank = item.price / price;
  if (rank < 1) rank /= (price - item.price) / 10000;
  if (buypeople > 0) sale = g.rand(buypeople * (rank > 1 ? 1 : rank));
  sale = Math.trunc(roundByChance(g, sale));
  if (!(sale > 0)) return;

  // 所持数で補正
  if (sale > dt.item[itemno - 1]) sale = dt.item[itemno - 1];

  // 人気UP: 需要供給バランスによる
  const rankupmulti = (10 - dt.rank / 1000) ** 2 / 5;
  let pricerate = item.marketprice / price;
  if (pricerate > 2) pricerate = 2;
  let rankupsale = g.rand((((rankupmulti / item.uppoint) * popPoint(item)) / 10) * sale * pricerate);
  if (rankupsale > span.seconds / 3) rankupsale = span.seconds / 3; // 5分間で最大1%上昇のリミット処理
  fame.up += rankupsale;

  // 売上処理
  const saleprice = sale * price;
  g.bookSale(dt, itemno, sale, saleprice);
  dt.lastmobsale = span.to; // 人口の見張り (1.7.0)。まとめて計算するときも、その区切りの時刻で残す
  // ほかにどの店も並べていない品なら、独占販売のいいねに数える (2.27.0)
  noteSoloSale(g, dt, itemno, sale);
  // 客に売れた素材の一部は市場の掘り出し物へ (1.9.0)
  addResale(g, itemno, sale);

  // 売り切れ時の人気DOWN
  if (dt.item[itemno - 1] === 0) fame.down += (dt.rank / 100) ** 3 / 1000;

  // 人口増加
  town.peopleUp += (sale * Math.min(price, item.price)) / town.upRate + sale;
}

/** 時間で下がる分も合わせて店の人気を動かし、街の人口の自然減をためる */
function settleFame(g: Game, span: Span, town: TownSales, dt: Shop, fame: { up: number; down: number }): void {
  const { popDownRate } = span.cfg;
  // 時間経過による無条件人気DOWN
  fame.down +=
    ((Math.sqrt(span.seconds) * (dt.rank / 1000) ** popDownRate) / (5 ** popDownRate * 20)) * dt.showcasecount;
  // 時間経過による無条件人口DOWN
  town.peopleDown += g.rand((((g.world.people / 10000) * span.seconds) / 3600) * town.downShare);

  // 上がりと下がりの差で人気を動かす
  let rankupdown = Math.abs(fame.up - fame.down);
  // 差がちょうど0でも乱数を引く (原作のまま。roundByChance とは条件が違う)
  if (rankupdown < 1 && fame.down > 0) {
    if (g.rand(1 / rankupdown) < 1) rankupdown = 1;
  }
  dt.rank += Math.trunc(fame.up > fame.down ? rankupdown : -rankupdown);
  if (dt.rank < 0) dt.rank = 0;
  if (dt.rank > 10000) dt.rank = 10000;
}

/** 維持費計算＆蓄積 (陳列中の商品 shown は1/10) */
function addStorageCost(g: Game, span: Span, dt: Shop, shown: ReadonlySet<number>): void {
  // 品物ごとの額は維持費の内訳 (engine/costs.ts) にも同じ値で足す。合計の計算は原作のまま
  if (!dt.costitems) startTracking(dt);
  let costsum = 0;
  for (let idx = 1; idx <= g.maxItem; idx++) {
    if (!dt.item[idx - 1]) continue;
    let c = dt.item[idx - 1];
    const onShelf = shown.has(idx);
    if (onShelf) c /= 10;
    const ic = g.items[idx].cost;
    costsum += ic * c;
    if (ic) addItemCost(dt, idx, (ic * c * span.seconds) / 86400, 0, onShelf ? (ic * (dt.item[idx - 1] - c) * span.seconds) / 86400 : 0);
  }
  // 買い取り募集で預かり中の品も、受け取る店の倉庫にあるものとして維持費を掛ける (まとめて受け取りで維持費を逃れないように)
  for (const o of g.world.orders ?? []) {
    if (o.shop === dt.id && o.count > o.left) {
      const ic = g.items[o.item].cost;
      costsum += ic * (o.count - o.left);
      if (ic) addItemCost(dt, o.item, 0, (ic * (o.count - o.left) * span.seconds) / 86400, 0);
    }
  }
  dt.costtoday += (costsum * span.seconds) / 86400;
}

/** @@ITEM funct 処理 (商品番号順)。@@ITEM funcs (売れたときの処理) を持つ商品は原作データには無い */
function runItemTurns(g: Game, span: Span): void {
  for (const item of g.items) {
    if (!item?.functurn) continue;
    const fn = TURN_FUNCS[item.code];
    if (!fn) throw new Error('未移植の functurn: ' + item.code);
    fn(g, item, g.shops.filter((dt) => dt.item[item.no - 1]), span.seconds);
  }
}

/** 00分の取引と募集の期限切れを時刻順に処理する。同時刻なら期限切れが先。決算までに両方を済ませる */
function tradeOrders(g: Game, span: Span): void {
  const tradeAt = autoTradeHour(g, span.from, span.to) ?? span.to;
  // 2.28.0 お正月の納品とお年玉減税は日付で開け閉めする。境目ちょうどの00分の取引には切り替えた後の税率が掛かるように、客への売上のあと・取引の前に行う
  switchNewyear(g, span.to);
  sweepOrders(g, tradeAt);
  autoOrdersTick(g, span.from, tradeAt);
  if (tradeAt < span.to) {
    sweepOrders(g, span.to);
    autoOrdersTick(g, tradeAt, span.to);
  }
}

/** 市場商品数のUP/DOWN処理 */
function restockMarket(g: Game, span: Span): void {
  const w = g.world;
  for (let cnt = 1; cnt <= g.maxItem; cnt++) {
    const item = g.items[cnt];
    if (!item.code || item.plus === 0) continue;
    // 原作の $#DT は「店舗数-1」
    let add =
      ((span.seconds / Math.abs(item.plus)) * w.people) /
      (100000 / ((g.marketUsers() + (g.shops.length - 1) - 1) * 0.2 + 1));
    add = add > 0 ? add / 2 + g.rand(add / 2) : 0;
    add = Math.trunc(roundByChance(g, add));
    w.wholestore[cnt - 1] += item.plus > 0 ? add : -add;
  }
}

/** イベント終了処理。まだ続いているイベントの組を返す (同じ組のイベントは重ねて始めない) */
function endEvents(g: Game, span: Span): Set<string> {
  const w = g.world;
  const activeGroups = new Set<string>();
  for (const key of Object.keys(w.events)) {
    const ev = EVENTS.get(key);
    // 原作の %EVENT には自然発生しないイベント (start -1) は入っていない。聖夜の市 (2.3.0) はくじではなく日付で開くが、終わりの知らせは出す
    // 聖夜の輝き (2.11.0) もツリーがそろうと開くので、同じく終わりの知らせを出し、開いている間は組 (祝福の光と同じ) を使う
    const E = ev && (ev.auto_start || DATED_EVENTS.has(ev.code)) ? ev : undefined;
    if (w.events[key] < span.to) {
      let ret = 1;
      if (E?.endfunc) {
        const fn = EVENT_FUNCS[E.endfunc] ?? EVENT_FUNCS[`${E.code}:end`];
        if (!fn) throw new Error('未移植の endfunc: ' + E.code);
        const [r, msg] = fn(g, splitParams(E.endfuncparam), span.seconds);
        ret = r;
        if (msg) g.writeLog(2, 0, 0, msg);
      }
      if (ret) {
        delete w.events[key];
        if (E?.endmsg) g.writeLog(2, 0, 0, E.endmsg);
      } else {
        activeGroups.add(E?.group ?? '');
      }
    } else {
      activeGroups.add(E?.group ?? '');
    }
  }
  return activeGroups;
}

/** くじではなく日付や街の様子で開く行事 */
function openSeasons(g: Game, span: Span, activeGroups: Set<string>): void {
  // 2.3.0 聖夜の市: 期間 (毎年12/1〜12/25 日本時間) に入ったら、くじではなく日付で開く
  if (!activeGroups.has(EVENTS.get(XMAS_EVENT)?.group ?? '')) {
    openXmasSeason(g, span.to);
    if (XMAS_EVENT in g.world.events) activeGroups.add(EVENTS.get(XMAS_EVENT)?.group ?? '');
  }
  // 2.4.0 イブの贈り物 (毎年12/24、その時の全店に記念のケーキ)
  giveXmasEve(g, span.to);
  // 2.11.0 聖夜の輝き: ツリーの全段がそろっていて、まだ開いていなければ開く (そろった時の納品でも開く。これは版を入れた時にもうそろっていた場合のため)
  if (startXmasGlow(g)) activeGroups.add(EVENTS.get(XMAS_GLOW_EVENT)?.group ?? '');
}

/** イベント開始処理 (原作は Perl のハッシュ順。ここでは定義順) */
function startEvents(g: Game, span: Span, activeGroups: Set<string>): void {
  for (const E of EVENTS.values()) {
    if (!E.auto_start) continue;
    if (activeGroups.has(E.group)) continue;
    if (g.rand(100000) < (span.seconds * E.startproba) / 864 || E.startproba === 0) {
      let ret = 1;
      if (E.startfunc) {
        const fn = EVENT_FUNCS[E.startfunc] ?? EVENT_FUNCS[`${E.code}:start`];
        if (!fn) throw new Error('未移植の startfunc: ' + E.code);
        const [r, msg] = fn(g, splitParams(E.startfuncparam), span.seconds, span.to);
        ret = r;
        if (msg) g.writeLog(2, 0, 0, msg);
      }
      if (ret) {
        if (E.startmsg) g.writeLog(2, 0, 0, E.startmsg);
        if (E.basetime + E.plustime) {
          g.world.events[E.code] =
            span.from + Math.trunc(g.rand(span.seconds)) + E.basetime + Math.trunc(g.rand(E.plustime));
        }
        activeGroups.add(E.group);
      }
    }
  }
}

/** 開催中イベントの処理 (event-n) */
function runEvents(g: Game, span: Span): void {
  for (const key of Object.keys(g.world.events)) {
    const fn = EVENT_NOW_FUNCS[key];
    if (!fn) continue;
    const E = EVENTS.get(key);
    const [, msg] = fn(g, splitParams(E?.nowfuncparam ?? null), span.seconds);
    if (msg) g.writeLog(2, 0, 0, msg);
  }
}

function splitParams(s: string | null): string[] {
  if (!s) return [];
  return s.split(/[:,]/);
}
