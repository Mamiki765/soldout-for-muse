// SOLD OUT for Muse — 1個売れたときの人気の上がり方 (2.10.0)
// This program is free software under the GNU GPL v2 or later. See LICENSE.

import { CATALOG } from '../data/catalog.js';

/**
 * 品の point (原作の人気の上がり方) に、値段の補正を掛けた値。
 * 原作の式は売れた個数だけで人気が上がり、値段が入っていないので、高い品を少し売る店 (本屋など) が上がりにくかった。
 * (標準価格 ÷ poppricebase)^(poppriceexp/1000) を掛ける。ただし1より小さくはしない (下げない形)。
 * poppricebase 以下の品は今までと同じ、それより高い品ほど多く上がる。安い品をたくさん売る店 (木こりなど) を下げないため、
 * 全体の量を保つ形 (安い品を下げる) にはしなかった。試算 soldout/warehouse/2026-12-11-pop-point.md。
 */
export function popPoint(item: { point: number; price: number }): number {
  const base = CATALOG.popPriceBase;
  const exp = CATALOG.popPriceExp / 1000;
  if (!base || !exp || !(item.price > 0)) return item.point;
  return item.point * Math.max(1, (item.price / base) ** exp);
}
