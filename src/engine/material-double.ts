// SOLD OUT for Muse — 2.5.0 研磨宝石・精鋼板の出来高を倍にしたときに、もう持っている分も倍にする (リカさん 12/07)。
// 作れる職の中でそれを使う品の必要数も倍にしたので、前に作った分を倍にしないと、作れる数が半分に減ってしまう。
// 店の倉庫 (棚に並べている分も含む)・買い取り募集に届いている分・市場の在庫・掘り出し物の在庫を倍にする。
// 所持上限は超えない (上限も倍にしたので超えない)。街に印 (upgrades) を付けて1回だけ。起動のたびに呼んでよい。
// This program is free software under the GNU GPL v2 or later. See LICENSE.

import { BASE_ITEMS, itemNoByName } from '../data/catalog.js';
import type { Game } from './game.js';

export const MATERIAL_DOUBLE_MARK = 'material-x2:2.5.0';
/** 2.5.0 で出来高を倍にした品 */
export const DOUBLED_MATERIALS = ['研磨宝石', '精鋼板'] as const;

/** 倍にした店の数 (品ごとに数える) を返す。もう済んでいれば何もしないで -1 */
export function doubleMaterials(g: Game): number {
  const w = g.world;
  if (w.upgrades?.includes(MATERIAL_DOUBLE_MARK)) return -1;
  const logs = new Map<number, string[]>();
  let count = 0;
  for (const name of DOUBLED_MATERIALS) {
    const no = itemNoByName(name);
    const item = BASE_ITEMS[no];
    for (const shop of w.shops) {
      const have = shop.item[no - 1] ?? 0;
      if (have <= 0) continue;
      const after = Math.min(have * 2, item.limit);
      shop.item[no - 1] = after;
      count++;
      if (shop.status) {
        const list = logs.get(shop.id) ?? [];
        list.push(`${item.name}${have}${item.scale}を${after}${item.scale}に`);
        logs.set(shop.id, list);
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
  }
  for (const [id, list] of logs) {
    g.writeLog(0, id, 0, `${DOUBLED_MATERIALS.join('・')}の出来高を倍にしたので (2.5.0)、持っていた${list.join('、')}しました`);
  }
  (w.upgrades ??= []).push(MATERIAL_DOUBLE_MARK);
  return count;
}
