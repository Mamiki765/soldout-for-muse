// SOLD OUT for Muse — 1個売れたときの人気の上がり方 (2.10.0)
// This program is free software under the GNU GPL v2 or later. See LICENSE.

import { CATALOG } from '../data/catalog.js';

/**
 * 品の point (原作の人気の上がり方) に、値段の補正を掛けた値。
 * 原作の式は売れた個数だけで人気が上がり、値段が入っていないので、高い品を少し売る店 (本屋など) が上がりにくかった。
 * (標準価格 ÷ poppricebase)^(poppriceexp/1000) を掛ける。poppricebase の値段の品は今までと同じ、高い品ほど多く・安い品ほど少なく上がる。
 * poppricebase は、本番の売れ方で街全体の上がり方の合計が補正の前と同じになる値段にしてある (soldout/warehouse/2026-12-11-pop-point.md)。
 */
export function popPoint(item: { point: number; price: number }): number {
  const base = CATALOG.popPriceBase;
  const exp = CATALOG.popPriceExp / 1000;
  if (!base || !exp || !(item.price > 0)) return item.point;
  return item.point * (item.price / base) ** exp;
}
