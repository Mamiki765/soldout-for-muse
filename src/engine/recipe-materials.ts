// SOLD OUT for Muse — 店が今使える作り方の材料をたどる。
// 「足りない材料がほかの店の棚にある」(onshelf.ts)・「倉庫にある」(surplus.ts)・「残りわずか」(watch.ts) の3つが、
// 同じ見方 (どの作り方を数えるか) で材料を見るための共通部品。どの材料を知らせるかの線引きは、それぞれの側で決める。
// 乱数は使わず、読むだけ (peek からも呼ぶ)。
// This program is free software under the GNU GPL v2 or later. See LICENSE.

import { isPublicItem } from '../data/catalog.js';
import type { Game } from './game.js';
import { scaleUseMaterials } from './scripts.js';
import type { Shop } from './types.js';
import { loadUses } from './use.js';

export interface RecipeMaterial {
  /** 作り方を持つ本・地図・道具の品番 */
  tool: number;
  /** 材料の品番 */
  item: number;
  /** 1回に使う数 (干し草を与えて搾る使い方は、牛の頭数ぶんに直したあと。0 のものは出さない) */
  count: number;
  /** 使って減る確率。0 は減らない道具 (本執筆キットの入門書など) */
  proba: number;
  /** 今の倉庫の数 */
  stock: number;
}

/**
 * 倉庫にある本・地図・道具のうち、一度でも使ったことがあり (熟練 > 0)、今の熟練で使える作り方の材料を1つずつ。
 * 使ったことのない本まで入れるとうるさいので入れない。同じ材料が何度も出ることがある (作り方ごとに1つ)
 */
export function recipeMaterials(g: Game, dt: Shop): RecipeMaterial[] {
  const out: RecipeMaterial[] = [];
  for (let tool = 1; tool <= g.maxItem; tool++) {
    if (!(dt.item[tool - 1] > 0) || !g.items[tool]?.uses?.length) continue;
    for (const u of loadUses(g, tool)) {
      const exp = dt.exp[u.expno] ?? 0;
      if (!(exp > 0) || exp < u.needexp) continue;
      scaleUseMaterials(dt, u);
      for (const l of u.use) {
        if (l.count > 0) out.push({ tool, item: l.no, count: l.count, proba: l.proba, stock: dt.item[l.no - 1] ?? 0 });
      }
    }
  }
  return out;
}

/** 買える品か (隠し品・購入不可・無い品番を除く) */
export function buyable(g: Game, no: number): boolean {
  return no >= 1 && no <= g.maxItem && isPublicItem(no) && !g.itemFlag(no, 'nobuy');
}
