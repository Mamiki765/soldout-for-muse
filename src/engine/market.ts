// SOLD OUT for Muse — 市場 (卸) と相場。原作 auto/market.cgi, auto/whole.cgi の移植。
// Copyright (C) 2001-2004 MUTOYS (original), SOLD OUT for Muse contributors (port)
// This program is free software under the GNU GPL v2 or later. See LICENSE.

import { isPublicItem } from '../data/catalog.js';
import type { Game } from './game.js';
import { GATHER_TOOLS } from './gather-tools.js';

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

/** 原作は最大50店を前提にした在庫・価格。大きな街では pricebase/pricehalf を店数÷50 倍にする。 */
export function marketScale(g: Game): number {
  return g.marketUsers() / g.config.marketUserBase;
}

/** 通常・掘り出し物で共通の卸値。割増と端数処理は呼び出し側で行う。 */
export function stockPrice(g: Game, itemno: number, stock: number, scale?: number): number {
  const item = g.items[itemno];
  if (!item.pricehalf) return item.price;
  const k = scale ?? marketScale(g);
  return item.price / ((stock - item.pricebase * k) / (item.pricehalf * k) + 1);
}

/** 品番指定の照会。全品の値段や棚順を組み立てず、今の在庫から同じ1行を返す。 */
export function wholeStoreCase(g: Game, itemno: number, scale?: number): WholeStoreCase | undefined {
  const stock = g.world.wholestore[itemno - 1];
  if (!stock || !Number.isInteger(itemno) || itemno < 1 || itemno > g.maxItem || !isPublicItem(itemno)) return;
  const item = g.items[itemno];
  let price = item.price;
  if (item.pricehalf) {
    price = Math.trunc(stockPrice(g, itemno, stock, scale));
    if (price <= 0 && item.price) price = 1;
  }
  return { itemno, price, stock };
}

/** 原作 GetWholeStore: 棚番号を使う入口のために全品を表示順で返す。店数は一覧ごとに1回だけ数える。 */
export function getWholeStore(g: Game): WholeStoreCase[] {
  const scale = marketScale(g);
  const cases: WholeStoreCase[] = [];
  for (let no = 1; no <= g.maxItem; no++) {
    const row = wholeStoreCase(g, no, scale);
    if (row) cases.push(row);
  }
  return cases.sort((a, b) => g.items[a.itemno].sort - g.items[b.itemno].sort);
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

/**
 * 2.9.0 仕事の道具: 持っているだけで何度も使い、傷んで壊れる品 (本・地図・牛・飼い葉桶・ツルハシ・オノ)。
 * 本・地図は使い方に lostbook / lostbooktool がある品と、lostbooktool で一緒に傷む本 (params[1])。
 * 牛 (25) と飼い葉桶 (131) は搾乳・干し草搾りで傷む (scripts.ts)。ツルハシ・オノは gather-tools.ts
 */
const workToolCache = new WeakMap<object, Set<number>>();
export function workTools(g: Game): Set<number> {
  let set = workToolCache.get(g.items);
  if (set) return set;
  // 25 ミノタウロス♀・131 飼い葉桶・採る道具。62 広告パックは 2.10.0 から: 人気が落ちたときの保険に1個持つ店が多く、それだけで天井が埋まっていた
  set = new Set<number>([25, 131, 62, ...GATHER_TOOLS.map((t) => t.tool)]);
  for (const item of g.items) {
    for (const u of item?.uses ?? []) {
      if (u.func === 'lostbook' || u.func === 'lostbooktool') set.add(item.no);
      if (u.func === 'lostbooktool' && Number(u.params[1]) > 0) set.add(Number(u.params[1]));
    }
  }
  workToolCache.set(g.items, set);
  return set;
}

/**
 * 2.16.1 仕事の道具ごとに、各店が天井に数えずに持てる数: レシピで道具 (proba 0) として要る数の最大、少なくとも1。
 * ミノタウロス♀はヘビー発酵・ミノクリームで10頭要るので10頭、本・地図などは1つ。数は品データのレシピから読む
 */
const toolFreeCache = new WeakMap<object, Map<number, number>>();
export function workToolFree(g: Game, no: number): number {
  if (!workTools(g).has(no)) return 0;
  let map = toolFreeCache.get(g.items);
  if (!map) {
    map = new Map();
    for (const item of g.items) {
      for (const u of item?.uses ?? []) {
        for (const line of u.use ?? []) {
          if (line.proba === 0 && line.count > (map.get(line.item_no) ?? 1)) map.set(line.item_no, line.count);
        }
      }
    }
    toolFreeCache.set(g.items, map);
  }
  return map.get(no) ?? 1;
}

/**
 * 市場の天井 (wslimit) に数える「街の持ち分」: 各店の手持ち＋買い取り募集で預かり中の品。
 * 2.9.0: 仕事の道具は、各店が仕事に使っている1つ (1冊・1頭) を数えない。予備として持つ2つ目からは数える
 * (店が増えると、使っている1冊だけで天井が埋まり、市場に本が出なくなっていた。剣の鍛え方・薬調合入門など、2026-12-11 実測)
 * 2.16.1: 数えない数は workToolFree (ミノタウロス♀は10頭)。酪農家がチーズ・クリームに要る10頭で天井が埋まり、
 * 市場にミノが出なくなっていた (2026-12-19 実測: 279店で天井558頭を手持ちがちょうど埋めていた)
 */
export function heldInTown(g: Game, no: number): number {
  const free = workToolFree(g, no);
  let held = 0;
  for (const dt of g.shops) {
    const c = dt.item[no - 1] ?? 0;
    held += Math.max(0, c - free);
  }
  for (const o of g.world.orders ?? []) if (o.item === no) held += o.count - o.left;
  return held;
}

/** 市場の天井の基準 (wslimit×店数、負なら固定の数) */
export function wholeLimit(g: Game, no: number): number {
  const item = g.items[no];
  return item.wslimit < 0 ? -item.wslimit : Math.trunc(item.wslimit * (g.shops.length || 1) + 0.99);
}

/** 原作 CheckWholeStore: 市場在庫を上限 (wslimit×店舗数 − 各店の所持数) に収める。所持数の数え方は heldInTown (2.9.0) */
export function checkWholeStore(g: Game): void {
  for (let cnt = 1; cnt <= g.maxItem; cnt++) {
    const item = g.items[cnt];
    if (!item?.code) continue;
    // 原作は郵便で送付中の商品も数える。この移植では郵便は未実装で、代わりに買い取り募集で預かり中の品を数える
    let limit = heldInTown(g, cnt);
    const limitcount = wholeLimit(g, cnt);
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
    const held = heldInTown(g, no);
    const limitcount = wholeLimit(g, no);
    const after = Math.max(before, Math.min(before + add, limitcount - held, marketStockCap(g, no)));
    w.wholestore[no - 1] = after;
    return { no, name: item.name, before, add: after - before, after };
  });
}
