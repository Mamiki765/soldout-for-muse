// SOLD OUT for Muse — 時間経過の処理 (売上・人気・人口・市場・イベント・決算)。
// 原作 auto/turn.cgi の TurnProc の移植。
// Copyright (C) 2001-2004 MUTOYS (original), SOLD OUT for Muse contributors (port)
// This program is free software under the GNU GPL v2 or later. See LICENSE.

import { rank } from '../home/fixed.js';
import { EVENTS } from '../data/catalog.js';
import type { Game } from './game.js';
import { addItemCost, startTracking } from './costs.js';
import { checkWholeStore, getMarketStatus } from './market.js';
import { addResale, checkResale, closeResalePeriod } from './resale.js';
import { staleAt, sweepOrders } from './orders.js';
import { autoOrdersTick, autoTradeHour } from './autoorders.js';
import { closePeriodPrices, observePrices } from './prices.js';
import { turnPeriod } from './period.js';
import { wakeRested } from './rest.js';
import { EVENT_FUNCS, EVENT_NOW_FUNCS, TURN_FUNCS } from './scripts.js';
import { specialtyOf } from './specialty.js';
import { peopleDownShare } from './population.js';
import { popPoint } from './popularity.js';
import { giveXmasEve, openXmasSeason, startXmasGlow, XMAS_EVENT } from './xmas.js';
import { XMAS_GLOW_EVENT } from './xmas-glow.js';
import { openNewyear } from './newyear.js';
import { NEWYEAR_CUTS, NEWYEAR_EVENT, NEWYEAR_TAX_EVENT } from './newyear-state.js';
import { refillNpcOrders } from './npc-orders.js';
import { noteSoloSale } from './solo-likes.js';

const NEWYEAR_EVENTS: ReadonlySet<string> = new Set([NEWYEAR_EVENT, NEWYEAR_TAX_EVENT]);
/** くじではなく日付などで開くが、終わりの知らせは出すイベント */
const DATED_EVENTS: ReadonlySet<string> = new Set([XMAS_EVENT, XMAS_GLOW_EVENT, ...NEWYEAR_EVENTS]);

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
 * 計算の区間を、決まった時刻 cuts (UNIX秒) でも区切る (2.28.0)。イベントは区間の終わりに切り替わるので、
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

/** 原作 TurnProc */
export function turnProc(g: Game): void {
  const w = g.world;
  const cfg = g.config;
  const D = cfg.oneDayTime;
  const offset = cfg.tzOffset - cfg.dateReviseTime;
  const now = g.now + offset;
  let lasttime = w.lasttime + offset;
  let temptimenow = w.lasttime;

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

  for (const [dateupdate, timespan] of timespans) {
    if (timespan <= 0) continue;

    // 店舗・商品別来客数計算処理
    let dtranksum = 0;
    const temprank = new Map<number, number>();
    for (const dt of g.shops) {
      const bed = rank(dt,'bed');
      if (bed) {
        const end = temptimenow + timespan;
        const start = Math.min(end, Math.max(temptimenow, Number(dt.user._housing_bed_since || 0)));
        const bonus = Math.floor(end * bed / 100) - Math.floor(start * bed / 100);
        dt.time = Math.max(end - cfg.maxStockTime, dt.time - bonus);
      }
      // 専門店判定: 棚の商品がすべて同じ分類なら人気+10%扱い (空の棚は数えない。表示と同じ判定 specialty.ts)
      const tr = dt.rank + (specialtyOf(g, dt).type ? 1000 : 0);
      temprank.set(dt.id, tr);
      dtranksum += tr;
    }

    // アイテム別購入人数算出
    for (const dt of g.shops) {
      for (let cnt = 0; cnt < dt.showcasecount; cnt++) {
        const itemno = dt.showcase[cnt] ?? 0;
        const price = dt.price[cnt] ?? 0;
        if (itemno > 0 && price > 0 && dt.item[itemno - 1]) {
          // 原作では buypeoplebase は 1 回の TurnProc の中で span をまたいで足され続ける
          g.items[itemno].buypeoplebase += (g.items[itemno].price / price) ** (cnt === 0 ? 4 : 3);
        }
      }
    }
    for (let cnt = 1; cnt <= g.maxItem; cnt++) {
      const item = g.items[cnt];
      if (!item.popular) continue;
      item.buypeople = (((w.people * cfg.saleSpeed) / item.popular) * timespan) / 86400;
    }

    // 需要/供給バランス取得
    getMarketStatus(g);

    // 店舗別売上処理ループ
    let peopleup = 0;
    let peopledown = 0;
    const peopleupsalerate = (w.people / 100000) ** 1.5;
    const shopCount = g.shops.length;
    // 2.16.0 店が増えても、街全体の自然減は一定の店数ぶんで止める (engine/population.ts)
    const downShare = peopleDownShare(shopCount);
    for (const dt of g.shops) {
      let rankdown = 0;
      let rankup = 0;
      const showcaseitemno = new Map<number, number>();

      for (let cnt = 0; cnt < dt.showcasecount; cnt++) {
        const itemno = dt.showcase[cnt] ?? 0;
        if (!(itemno && dt.item[itemno - 1])) continue;
        const item = g.items[itemno];
        const price = dt.price[cnt];
        showcaseitemno.set(itemno, (showcaseitemno.get(itemno) ?? 0) + 1); // 維持費計算用

        // 購買客数計算
        let rank = temprank.get(dt.id) ?? 0;
        if (rank < 100) rank = 99;
        const buypeopletemp =
          (item.buypeople * (item.price / price) ** (cnt === 0 ? 4 : 3)) / (item.buypeoplebase + 1);
        let buypeople = (rank / (dtranksum / shopCount)) * buypeopletemp;
        // 全店の人気が 0 だと原作は 0 除算で止まる。この移植では客が来ないものとして続ける
        if (!Number.isFinite(buypeople)) buypeople = 0;

        // 売上数決定
        let sale = 0;
        rank = item.price / price;
        if (rank < 1) rank /= (price - item.price) / 10000;
        if (buypeople > 0) sale = g.rand(buypeople * (rank > 1 ? 1 : rank));
        if (sale < 1 && sale > 0) {
          if (g.rand(1 / sale) < 1) sale = 1;
        }
        sale = Math.trunc(sale);

        if (sale > 0) {
          // 所持数で補正
          if (sale > dt.item[itemno - 1]) sale = dt.item[itemno - 1];

          // 人気UP: 需要供給バランスによる
          const rankupmulti = (10 - dt.rank / 1000) ** 2 / 5;
          let pricerate = item.marketprice / price;
          if (pricerate > 2) pricerate = 2;
          let rankupsale = g.rand((((rankupmulti / item.uppoint) * popPoint(item)) / 10) * sale * pricerate);
          if (rankupsale > timespan / 3) rankupsale = timespan / 3; // 5分間で最大1%上昇のリミット処理
          rankup += rankupsale;

          // 売上処理
          const saleprice = sale * price;
          const [, tax] = g.saleTax(itemno, sale, saleprice, g.userTaxRate(dt));
          dt.moneystock += saleprice - tax;
          dt.saletoday += saleprice;
          dt.lastmobsale = temptimenow + timespan; // 人口の見張り (1.7.0)。まとめて計算するときも、その区切りの時刻で残す
          dt.item[itemno - 1] -= sale;
          dt.itemtoday[itemno] = (dt.itemtoday[itemno] ?? 0) + sale;
          g.recordSaleTax(dt, tax, saleprice);
          // ほかにどの店も並べていない品なら、独占販売のいいねに数える (2.27.0)
          noteSoloSale(g, dt, itemno, sale);
          // 客に売れた素材の一部は市場の掘り出し物へ (1.9.0)
          addResale(g, itemno, sale);

          // 売り切れ時の人気DOWN
          if (dt.item[itemno - 1] === 0) rankdown += (dt.rank / 100) ** 3 / 1000;

          // 人口増加
          const pu1 = price;
          const pu2 = item.price;
          peopleup += (sale * (pu1 < pu2 ? pu1 : pu2)) / peopleupsalerate + sale;
        }
      }

      // 時間経過による無条件人気DOWN
      rankdown +=
        ((Math.sqrt(timespan) * (dt.rank / 1000) ** cfg.popDownRate) / (5 ** cfg.popDownRate * 20)) * dt.showcasecount;
      // 時間経過による無条件人口DOWN
      peopledown += g.rand((((w.people / 10000) * timespan) / 3600) * downShare);

      // rankdown と rankup による人気UP/DOWN処理
      let rankupdown = Math.abs(rankup - rankdown);
      if (rankupdown < 1 && rankdown > 0) {
        if (g.rand(1 / rankupdown) < 1) rankupdown = 1;
      }
      dt.rank += Math.trunc(rankup > rankdown ? rankupdown : -rankupdown);
      if (dt.rank < 0) dt.rank = 0;
      if (dt.rank > 10000) dt.rank = 10000;

      // 維持費計算＆蓄積 (陳列中の商品は1/10)
      // 品物ごとの額は維持費の内訳 (engine/costs.ts) にも同じ値で足す。合計の計算は原作のまま
      if (!dt.costitems) startTracking(dt);
      let costsum = 0;
      for (let idx = 1; idx <= g.maxItem; idx++) {
        if (!dt.item[idx - 1]) continue;
        let c = dt.item[idx - 1];
        const shown = showcaseitemno.get(idx);
        if (shown) c /= 10;
        const ic = g.items[idx].cost;
        costsum += ic * c;
        if (ic) addItemCost(dt, idx, (ic * c * timespan) / 86400, 0, shown ? (ic * (dt.item[idx - 1] - c) * timespan) / 86400 : 0);
      }
      // 買い取り募集で預かり中の品も、受け取る店の倉庫にあるものとして維持費を掛ける (まとめて受け取りで維持費を逃れないように)
      for (const o of w.orders ?? []) {
        if (o.shop === dt.id && o.count > o.left) {
          const ic = g.items[o.item].cost;
          costsum += ic * (o.count - o.left);
          if (ic) addItemCost(dt, o.item, 0, (ic * (o.count - o.left) * timespan) / 86400, 0);
        }
      }
      dt.costtoday += (costsum * timespan) / 86400;
    }

    // peopledown と peopleup による人口UP/DOWN処理
    let peopleupdown = Math.abs(peopleup - peopledown);
    if (peopleupdown < 1 && peopleupdown > 0) {
      if (g.rand(1 / peopleupdown) < 1) peopleupdown = 1;
    }
    w.people += Math.trunc(peopleup > peopledown ? peopleupdown : -peopleupdown);
    if (w.people < 100000) w.people += Math.trunc(g.rand(100000 - w.people));

    // @@ITEM funct 処理 (商品番号順)
    for (const item of g.items) {
      if (!item?.functurn) continue;
      const fn = TURN_FUNCS[item.code];
      if (!fn) throw new Error('未移植の functurn: ' + item.code);
      fn(g, item, g.shops.filter((dt) => dt.item[item.no - 1]), timespan);
    }
    // @@ITEM funcs (売れたときの処理) を持つ商品は原作データには無い

    g.sortShops();

    // 00分の取引と募集の期限切れを時刻順に処理する。同時刻なら期限切れが先。決算までに両方を済ませる
    const end = temptimenow + timespan;
    const tradeAt = autoTradeHour(g, temptimenow, end) ?? end;
    sweepOrders(g, tradeAt);
    autoOrdersTick(g, temptimenow, tradeAt);
    if (tradeAt < end) {
      sweepOrders(g, end);
      autoOrdersTick(g, tradeAt, end);
    }
    // 決算と同じ00分の自動納品・自動買取は売上 (点数) を動かす。順位を決める前に並べ直す (2.16.1、6.2 Ultra 点検)
    if (dateupdate) g.sortShops();

    // 決算処理
    // 全店が改装中 (休業) でも、街の決算 (値動きの記録など) は行う。店ごとの決算と賞は営業中の店だけ (1.1.0)
    if (dateupdate && g.allShops.some((s) => s.status)) {
      turnPeriod(g, temptimenow + timespan);
      closeResalePeriod(g);
    }

    // 市場商品数のUP/DOWN処理
    for (let cnt = 1; cnt <= g.maxItem; cnt++) {
      const item = g.items[cnt];
      if (!item.code) continue;
      let add = 0;
      if (item.plus !== 0) {
        // 原作の $#DT は「店舗数-1」
        add =
          ((timespan / Math.abs(item.plus)) * w.people) /
          (100000 / ((g.marketUsers() + (g.shops.length - 1) - 1) * 0.2 + 1));
        if (add > 0) add = add / 2 + g.rand(add / 2);
        else add = 0;
        if (add < 1 && add > 0) {
          if (g.rand(1 / add) < 1) add = 1;
        }
        add = Math.trunc(add);
        w.wholestore[cnt - 1] += item.plus > 0 ? add : -add;
      }
    }
    // 市場在庫上限下限チェック＆補正
    checkWholeStore(g);
    checkResale(g);
    // 決算をした区間なら、この区間の市場在庫の増減まで済んだ値で値動きを1行にする (0.6.0)
    closePeriodPrices(g);

    // イベント終了処理
    const activeGroups = new Set<string>();
    for (const key of Object.keys(w.events)) {
      const ev = EVENTS.get(key);
      // 原作の %EVENT には自然発生しないイベント (start -1) は入っていない。聖夜の市 (2.3.0) はくじではなく日付で開くが、終わりの知らせは出す
      // 聖夜の輝き (2.11.0) もツリーがそろうと開くので、同じく終わりの知らせを出し、開いている間は組 (祝福の光と同じ) を使う
      const E = ev && (ev.auto_start || DATED_EVENTS.has(ev.code)) ? ev : undefined;
      // お正月の行事は区間を終わりの時刻で区切ってあるので、ちょうどの時刻で終える (ほかは原作どおり、過ぎてから)
      const over = temptimenow + timespan - w.events[key];
      if (over > 0 || (over === 0 && NEWYEAR_EVENTS.has(key))) {
        let ret = 1;
        if (E?.endfunc) {
          const fn = EVENT_FUNCS[E.endfunc] ?? EVENT_FUNCS[`${E.code}:end`];
          if (!fn) throw new Error('未移植の endfunc: ' + E.code);
          const [r, msg] = fn(g, splitParams(E.endfuncparam), timespan);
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

    // 2.3.0 聖夜の市: 期間 (毎年12/1〜12/25 日本時間) に入ったら、くじではなく日付で開く
    if (!activeGroups.has(EVENTS.get(XMAS_EVENT)?.group ?? '')) {
      openXmasSeason(g, temptimenow + timespan);
      if (XMAS_EVENT in w.events) activeGroups.add(EVENTS.get(XMAS_EVENT)?.group ?? '');
    }
    // 2.4.0 イブの贈り物 (毎年12/24、その時の全店に記念のケーキ)
    giveXmasEve(g, temptimenow + timespan);
    // 2.11.0 聖夜の輝き: ツリーの全段がそろっていて、まだ開いていなければ開く (そろった時の納品でも開く。これは版を入れた時にもうそろっていた場合のため)
    if (startXmasGlow(g)) activeGroups.add(EVENTS.get(XMAS_GLOW_EVENT)?.group ?? '');

    // 2.28.0 お正月の納品とお年玉減税: 日付で開く
    openNewyear(g, temptimenow + timespan);

    // イベント開始処理 (原作は Perl のハッシュ順。ここでは定義順)
    for (const E of EVENTS.values()) {
      if (!E.auto_start) continue;
      if (activeGroups.has(E.group)) continue;
      if (g.rand(100000) < (timespan * E.startproba) / 864 || E.startproba === 0) {
        let ret = 1;
        if (E.startfunc) {
          const fn = EVENT_FUNCS[E.startfunc] ?? EVENT_FUNCS[`${E.code}:start`];
          if (!fn) throw new Error('未移植の startfunc: ' + E.code);
          const [r, msg] = fn(g, splitParams(E.startfuncparam), timespan, temptimenow + timespan);
          ret = r;
          if (msg) g.writeLog(2, 0, 0, msg);
        }
        if (ret) {
          if (E.startmsg) g.writeLog(2, 0, 0, E.startmsg);
          if (E.basetime + E.plustime) {
            w.events[E.code] =
              temptimenow + Math.trunc(g.rand(timespan)) + E.basetime + Math.trunc(g.rand(E.plustime));
          }
          activeGroups.add(E.group);
        }
      }
    }

    // 開催中イベントの処理 (event-n)
    for (const key of Object.keys(w.events)) {
      const fn = EVENT_NOW_FUNCS[key];
      if (!fn) continue;
      const E = EVENTS.get(key);
      const [, msg] = fn(g, splitParams(E?.nowfuncparam ?? null), timespan);
      if (msg) g.writeLog(2, 0, 0, msg);
    }

    temptimenow += timespan;
  }
  // 今期の相場・市場の単価の最安・最高を更新する (0.6.0)
  observePrices(g);

  // 期限の来た改装中 (休業) の店を再開する (1.1.0)。売上・決算の計算が済んでから再開するので、
  // 期限から今までの分は休んだまま (間が空いても、休んでいた店がまとめて売れたり決算したりしないように)
  wakeRested(g);

  // 経営者不在処理
  for (const dt of g.shops) {
    if (dt.lastlogin + cfg.expireTime + g.expireTimeExtend(dt) < g.now) {
      g.closeShop(dt.id, '経営者不在');
      g.writeLog(1, 0, 0, dt.shopname + 'が経営者不在により閉店しました');
    }
  }
  g.sortShops();
  // 住民の注文: 期限切れを片付けて、空いた枠に次を入れる (2.27.0)
  refillNpcOrders(g);
}

function splitParams(s: string | null): string[] {
  if (!s) return [];
  return s.split(/[:,]/);
}
