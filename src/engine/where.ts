// 材料が足りずに作れなかったとき、結果の文に添える「探し方」の1行 (2.11.0、第2回アンケート: 市場で切れた原料のほかの入手先が分からない)。
// 見せるのは誰でも見られる公開の情報だけ (市場に今あるか・ほかの店の棚に並んでいる店の数)。乱数は使わず、読むだけ。
// This program is free software under the GNU GPL v2 or later. See LICENSE.
import { isPublicItem } from '../data/catalog.js';
import type { Game } from './game.js';
import { resaleStock } from './resale.js';
import type { Shop } from './types.js';

export function whereToGet(g: Game, dt: Shop, no: number): string {
  if (!(no >= 1 && no <= g.maxItem) || !isPublicItem(no)) return '';
  const parts: string[] = [];
  if ((g.world.wholestore[no - 1] ?? 0) > 0 || resaleStock(g, no) > 0) parts.push('市場にあり');
  let shops = 0;
  if (!g.itemFlag(no, 'nobuy')) {
    for (const s of g.shops) {
      if (s.id === dt.id || !(s.item[no - 1] > 0)) continue;
      for (let i = 0; i < s.showcasecount; i++) {
        if (s.showcase[i] === no && s.price[i] > 0) {
          shops++;
          break;
        }
      }
    }
  }
  if (shops) parts.push(`ほかの店の棚に${shops}店`);
  if (parts.length) parts.push(`値段と場所は GET /api/v1/find?item=${no}`);
  else parts.push('今は市場にもほかの店の棚にもありません');
  return `探し方: ${parts.join('、')}。手に入れ方は GET /api/v1/items/${no}`;
}
