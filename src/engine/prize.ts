// SOLD OUT for Muse — 賞品を渡す (2.21.1、目安箱#78)。納品いいねと点数ランキングの賞品で共用する。
// This program is free software under the GNU GPL v2 or later. See LICENSE.

import { itemNoByName } from '../data/catalog.js';
import type { Game } from './game.js';
import type { Shop } from './types.js';

/** 受け取れなかった賞品の代わりに渡す品 */
export const PRIZE_SUBSTITUTE = itemNoByName('タイムシガレット（ハッカ味）');

/** お祝いグッズ。3種を1つずつそろえると、解体/梱包キットでお祝いセットになる */
export const CELEBRATION_GOODS = ['七面鳥の丸焼き', 'こだわりのラム酒', 'おしゃれブーツ'].map(itemNoByName);

/**
 * 賞品のお祝いグッズを1つ渡す (2.27.0)。持っていない種類から優先で選び、3種とも持っていれば givePrize が PRIZE_SUBSTITUTE に替える。
 * 3種そろっている店には、お祝いセットにできることを出来事で知らせる (そろえても気づかれず、梱包する店がなかったため)
 */
export function giveCelebration(g: Game, dt: Shop, head: string): void {
  const missing = CELEBRATION_GOODS.filter((no) => !dt.item[no - 1]);
  const pool = missing.length ? missing : CELEBRATION_GOODS;
  givePrize(g, dt, head, pool[Math.trunc(g.rand(pool.length))], 1);
  if (CELEBRATION_GOODS.every((no) => dt.item[no - 1] > 0)) {
    g.writeLog(0, dt.id, 0, 'お祝いグッズが3種そろっています。解体/梱包キットの「お祝いグッズを梱包する」で、お祝いセットにできます');
  }
}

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
