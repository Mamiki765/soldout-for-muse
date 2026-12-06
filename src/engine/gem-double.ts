// SOLD OUT for Muse — 2.5.0 研磨宝石の出来高を倍にしたときに、もう持っている研磨宝石も倍にする (リカさん 12/07)。
// 装飾細工入門で研磨宝石を使う品の必要数も倍にしたので、前に磨いた分を倍にしないと、作れる数が半分に減ってしまう。
// 店の倉庫 (棚に並べている分も含む)・買い取り募集に届いている分・市場の在庫・掘り出し物の在庫を倍にする。所持上限は超えない (上限も倍にしたので超えない)。
// 街に印 (upgrades) を付けて1回だけ。起動のたびに呼んでよい。
// This program is free software under the GNU GPL v2 or later. See LICENSE.

import { BASE_ITEMS, itemNoByName } from '../data/catalog.js';
import type { Game } from './game.js';

export const GEM_DOUBLE_MARK = 'gem-x2:2.5.0';

/** 倍にした店の数を返す。もう済んでいれば何もしないで -1 */
export function doubleGems(g: Game): number {
  const w = g.world;
  if (w.upgrades?.includes(GEM_DOUBLE_MARK)) return -1;
  const no = itemNoByName('研磨宝石');
  const item = BASE_ITEMS[no];
  let shops = 0;
  for (const shop of w.shops) {
    const have = shop.item[no - 1] ?? 0;
    if (have <= 0) continue;
    const after = Math.min(have * 2, item.limit);
    shop.item[no - 1] = after;
    shops++;
    if (shop.status) {
      g.writeLog(0, shop.id, 0, `研磨宝石の出来高を倍にしたので (2.5.0)、持っていた研磨宝石${have}${item.scale}を${after}${item.scale}にしました`);
    }
  }
  // 買い取り募集に届いている分 (count - left) も店のもの。まだ届いていない数 (left) と預り金はそのまま (Codex 指摘)
  for (const o of w.orders ?? []) {
    if (o.item !== no) continue;
    const got = o.count - o.left;
    if (got > 0) o.count += got;
  }
  if (w.wholestore[no - 1] > 0) w.wholestore[no - 1] *= 2;
  if (w.resale?.stock[no] && w.resale.stock[no] > 0) w.resale.stock[no] *= 2;
  (w.upgrades ??= []).push(GEM_DOUBLE_MARK);
  return shops;
}
