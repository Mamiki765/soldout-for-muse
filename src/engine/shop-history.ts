// SOLD OUT for Muse — 店の決算記録 (原作にない追加。2.1.0)。
// 調べもの用。決算のたびに全店1行ずつ、その期の締めの姿 (順位・資金・売上・売れた品・棚など) を残す。
// 保存側が shop_history 表に書いて SHOP_HISTORY_KEEP 期で古いほうから消す。
// 2.20.0 から、自分の店の分は GET /api/v1/me/history で読める (ほかの店の分は出さない)。
// 街の店の JSON (world_shops) は今の姿だけなので、前の期と比べたいときはこちらを読む。
// This program is free software under the GNU GPL v2 or later. See LICENSE.

import type { Game } from './game.js';
import type { Shop } from './types.js';

/** 何期ぶん残すか (値動きの記録と同じ約34日) */
export const SHOP_HISTORY_KEEP = 30;

/** 決算1回・1店ぶんの記録 */
export interface ShopPeriodRow {
  /** 決算の時刻 */
  at: number;
  shop: number;
  shopname: string;
  job: string;
  /** 'open' 決算を越えた / 'rest' 改装中で決算しなかった / 'closed' この決算で閉じた */
  state: 'open' | 'rest' | 'closed';
  /** この期の順位・点数 (rest は前に決算したときのまま) */
  ranking: number;
  point: number;
  /** 決算で引いたあとの資金・入金庫 */
  money: number;
  moneystock: number;
  sale: number;
  pay: number;
  cost: number;
  tax: number;
  profitstock: number;
  /** 人気 (0〜10000) */
  pop: number;
  showcasecount: number;
  /** 棚 [品番, 値段] (空き棚は除く) */
  shelf: [number, number][];
  /** この期に売れた品 (品番 → 数) */
  sold: Record<number, number>;
  /** 倉庫にある品の種類の数と、熟練の合計 */
  stockkinds: number;
  expsum: number;
  merchantpt: number;
  joblvpt: Record<number, number>;
  lastlogin: number;
  foundation: number;
}

/** 1店の今の姿を1行にする */
export function shopPeriodRow(dt: Shop, at: number, state: ShopPeriodRow['state']): ShopPeriodRow {
  const shelf: [number, number][] = [];
  for (let i = 0; i < dt.showcasecount; i++) if (dt.showcase[i]) shelf.push([dt.showcase[i], dt.price[i] ?? 0]);
  let expsum = 0;
  for (const v of Object.values(dt.exp)) expsum += v;
  return {
    at,
    shop: dt.id,
    shopname: dt.shopname,
    job: dt.job,
    state,
    ranking: dt.rankingyesterday,
    point: dt.pointyesterday,
    money: dt.money,
    moneystock: dt.moneystock,
    sale: dt.saleyesterday,
    pay: dt.payyesterday,
    cost: dt.costyesterday,
    tax: dt.taxyesterday,
    profitstock: dt.profitstock,
    pop: dt.rank,
    showcasecount: dt.showcasecount,
    shelf,
    sold: { ...dt.itemyesterday },
    stockkinds: dt.item.filter((n) => n > 0).length,
    expsum,
    merchantpt: dt.merchantpt ?? 0,
    joblvpt: { ...(dt.joblvpt ?? {}) },
    lastlogin: dt.lastlogin,
    foundation: dt.foundation,
  };
}

/**
 * turnPeriod の終わりに呼ぶ。決算を始めたときに開いていた店 (この決算で閉じた店も) を1行ずつ g.newShopRows に足す。
 * この決算で倒れた店は並べ直しで街の店の一覧から外れるので、始めたときの一覧を受け取る
 */
export function closePeriodShops(g: Game, at: number, openAtStart: readonly Shop[]): void {
  for (const dt of openAtStart) {
    if (!dt.status) {
      // この決算で閉じた店。売上・維持費などは決算で移したあとの店から、資金・人気は 0 にされる前の写しから書く (足りなかった額が見える)
      const copy = g.closedShops.findLast((s) => s.id === dt.id);
      g.newShopRows.push({ ...shopPeriodRow(dt, at, 'closed'), ...(copy && { money: copy.money, moneystock: copy.moneystock, pop: copy.rank }) });
      continue;
    }
    const row = shopPeriodRow(dt, at, dt.rest ? 'rest' : 'open');
    // 改装中の店は店ごとの決算をしないので、前期の売上・税などは休み始めた期の値のまま残る。
    // それを書くのは休み始めた期の決算 (rest.min) の1回だけ。そのあとの期は実績なしとして書く (2.6.2、Codex 総点検)
    if (dt.rest && at > dt.rest.min) Object.assign(row, { sale: 0, pay: 0, cost: 0, tax: 0, sold: {} });
    g.newShopRows.push(row);
  }
}
