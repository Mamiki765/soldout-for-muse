// SOLD OUT for Muse — 賞品を渡す (2.21.1、目安箱#78)。納品いいねと点数ランキングの賞品で共用する。
// This program is free software under the GNU GPL v2 or later. See LICENSE.

import { itemNoByName } from '../data/catalog.js';
import type { Game } from './game.js';
import type { Shop } from './types.js';

/** 受け取れなかった賞品の代わりに渡す品 */
export const PRIZE_SUBSTITUTE = itemNoByName('タイムシガレット（ハッカ味）');

/**
 * 賞品を1つ渡し、店の出来事に残す。所持上限で入らない分があれば、賞品1つにつき PRIZE_SUBSTITUTE を1本に替える。
 * 替える数は入らなかった個数によらない (わざと上限にして替えるほうが得、にしないため。12/24 リカさん)
 */
export function givePrize(g: Game, dt: Shop, head: string, itemno: number, count: number): void {
  const item = g.items[itemno];
  const got = g.addItem(dt, itemno, count);
  const lost = count - got;
  let msg = got > 0 ? `${head}賞品として${item.name}を${got}${item.scale}獲得しました` : `${head}賞品は${item.name}${count}${item.scale}でした`;
  if (lost > 0) {
    const sub = g.items[PRIZE_SUBSTITUTE];
    msg += `。所持上限で受け取れない${lost}${item.scale}は、` +
      (g.addItem(dt, PRIZE_SUBSTITUTE, 1) > 0 ? `代わりに${sub.name}1${sub.scale}になりました` : `代わりの${sub.name}も上限のため破棄しました`);
  }
  g.writeLog(0, dt.id, 0, msg);
}
