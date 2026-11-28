// SOLD OUT for Muse — 市場 (卸) と相場。原作 auto/market.cgi, auto/whole.cgi の移植。
// Copyright (C) 2001-2004 MUTOYS (original), SOLD OUT for Muse contributors (port)
// This program is free software under the GNU GPL v2 or later. See LICENSE.

import { isPublicItem } from '../data/catalog.js';
import type { Game } from './game.js';

/** 原作 GetMarketStatus: 陳列在庫・相場・需要供給バランス(uppoint)を計算して @ITEM に書き込む */
export function getMarketStatus(g: Game): void {
  const listed = new Set<number>();
  for (const item of g.items) {
    if (!item) continue;
    item.todaystock = 0;
    item.todayprice = 0;
    item.todaysale = 0;
    item.yesterdaysale = 0;
    item.marketprice = 0;
    // 棚の最安・最高と出品店数も毎回数え直す (1回のリクエストで2回計算しても前の値が残らないように。0.6.0)
    item.marketpricelow = 0;
    item.marketpricehigh = 0;
    item.listshops = 0;
    item.uppoint = 0;
  }
  for (const dt of g.shops) {
    const counted = new Set<number>();
    for (let caseno = 0; caseno < dt.showcasecount; caseno++) {
      const no = dt.showcase[caseno] ?? 0;
      const stock = no ? dt.item[no - 1] : 0;
      if (!no || !stock) continue;
      const item = g.items[no];
      item.todaystock += stock; // 陳列在庫トータル
      const price = dt.price[caseno] ?? 0;
      item.todayprice += price * stock; // 陳列金額トータル
      if (item.marketpricelow > price || !item.marketpricelow) item.marketpricelow = price; // 最安値
      if (item.marketpricehigh < price) item.marketpricehigh = price; // 最高値
      if (!counted.has(no)) {
        counted.add(no);
        item.listshops++; // 並べている店の数 (0.6.0)
      }
      listed.add(no);
    }
    for (const [key, value] of Object.entries(dt.itemtoday)) {
      const item = g.items[Number(key)];
      item.todaysale += value; // 今期売上数
      listed.add(Number(key));
    }
    for (const [key, value] of Object.entries(dt.itemyesterday)) {
      const item = g.items[Number(key)];
      item.yesterdaysale += value; // 前期売上数
      listed.add(Number(key));
    }
  }
  const seed = (g.world.people * g.config.saleSpeed) / 3 / 50;
  for (const no of listed) {
    const item = g.items[no];
    const stock = item.todaystock;
    const popular = item.popular;
    let uppoint = !popular ? 100 : Math.trunc((stock / seed) * popular);
    if (uppoint < 10) uppoint = 10;
    if (uppoint > 1000) uppoint = 1000;
    if (stock) item.marketprice = Math.trunc(item.todayprice / stock);
    item.uppoint = uppoint;
  }
}

/** 市場の棚 1 つ分 */
export interface WholeStoreCase {
  itemno: number;
  price: number;
  stock: number;
}

/** 原作 GetWholeStore: 市場を「店」の形にしたもの。在庫が多いほど安くなる */
export function getWholeStore(g: Game): WholeStoreCase[] {
  const list: number[] = [];
  // 隠した品 (item-ref.json) は市場に並べない (見えない・買えない)
  for (let i = 0; i < g.maxItem; i++) if (g.world.wholestore[i] && isPublicItem(i + 1)) list.push(i);
  list.sort((a, b) => g.items[a + 1].sort - g.items[b + 1].sort);
  const cases: WholeStoreCase[] = [];
  for (const i of list) {
    const stock = g.world.wholestore[i];
    if (!stock) continue;
    const itemno = i + 1;
    const item = g.items[itemno];
    let price = item.price;
    if (item.pricehalf) {
      // 1.0.2: 原作は最大50店 ($MAX_USER) の街を前提に pricebase/pricehalf を決めている。
      // 在庫の上限と湧く量は店が増えるほど大きくなるので、pricebase/pricehalf も 店数÷50 倍に伸ばす
      // (1.0.4 から段差なしの比例。115店なら2.3倍。50店までは1倍で原作どおり)
      const k = g.marketUsers() / g.config.marketUserBase;
      price = Math.trunc(price / ((stock - item.pricebase * k) / (item.pricehalf * k) + 1));
      if (price <= 0 && item.price) price = 1;
    }
    cases.push({ itemno, price, stock });
  }
  return cases;
}

/**
 * 1.11.0 市場の在庫だけの天井 (wsmarket×店数)。店の手持ちは数えない。wsmarket のない品は上限なし (Infinity)。
 * 手持ち込みの天井 (wslimit) と両方効く。湧く量が多すぎて値崩れする品 (干し草) にだけ付ける
 */
export function marketStockCap(g: Game, no: number): number {
  const cap = g.items[no]?.wsmarket;
  if (!(cap && cap > 0)) return Infinity;
  return Math.trunc(cap * (g.shops.length || 1) + 0.99);
}

/** 原作 CheckWholeStore: 市場在庫を上限 (wslimit×店舗数 − 各店の所持数) に収める */
export function checkWholeStore(g: Game): void {
  const shopcount = g.shops.length || 1;
  for (let cnt = 1; cnt <= g.maxItem; cnt++) {
    const item = g.items[cnt];
    if (!item?.code) continue;
    let limit = 0;
    for (const dt of g.shops) limit += dt.item[cnt - 1];
    // 原作は郵便で送付中の商品も数える。この移植では郵便は未実装で、代わりに買い取り募集で預かり中の品を数える
    for (const o of g.world.orders ?? []) if (o.item === cnt) limit += o.count - o.left;
    const limitcount = item.wslimit < 0 ? -item.wslimit : Math.trunc(item.wslimit * shopcount + 0.99);
    if (limit + g.world.wholestore[cnt - 1] > limitcount) {
      if (limitcount < limit) limit = limitcount;
      g.world.wholestore[cnt - 1] = limitcount - limit;
    }
    const mcap = marketStockCap(g, cnt);
    if (g.world.wholestore[cnt - 1] > mcap) g.world.wholestore[cnt - 1] = mcap;
    if (g.world.wholestore[cnt - 1] < 0) g.world.wholestore[cnt - 1] = 0;
  }
}

/**
 * 初期投入数を持つ品はその数を足す。自然入荷する素材は turn.ts と同じ式 (乱数部分は期待値) で hours 時間ぶん足す。
 * 時間・イベント・お店には触れず、対象品の市場在庫だけを変える。上限 (wslimit) は通常どおり効く。
 */
export function seedWholeStore(g: Game, itemNos: number[], hours: number) {
  const w = g.world;
  const shopcount = g.shops.length || 1;
  return itemNos.map((no) => {
    const item = g.items[no];
    const before = w.wholestore[no - 1];
    let add = item.seedmarket ?? 0;
    if (item.seedmarket === undefined && item.plus > 0) {
      add = Math.trunc(0.75 *
        ((hours * 3600 / Math.abs(item.plus)) * w.people) /
          (100000 / ((g.marketUsers() + (g.shops.length - 1) - 1) * 0.2 + 1)),
      );
    }
    let held = 0;
    for (const dt of g.shops) held += dt.item[no - 1];
    const limitcount = item.wslimit < 0 ? -item.wslimit : Math.trunc(item.wslimit * shopcount + 0.99);
    const after = Math.max(before, Math.min(before + add, limitcount - held, marketStockCap(g, no)));
    w.wholestore[no - 1] = after;
    return { no, name: item.name, before, add: after - before, after };
  });
}
