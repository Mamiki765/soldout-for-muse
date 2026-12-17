// SOLD OUT for Muse — 人口の自然減を街の大きさで止める (2.16.0)
// This program is free software under the GNU GPL v2 or later. See LICENSE.

import { CATALOG } from '../data/catalog.js';

/**
 * 1軒ごとの人口の自然減に掛ける割合。
 * 原作は50店までで、自然減は営業中の店1軒ごとに掛かる。上限を外したこの街では、店が増えるたびに減る側だけが増え、
 * まだ売れていない新しい店が来るだけで街全体の人口が下がっていた。
 * 店数が peopledownshops を超えたら peopledownshops ÷ 店数 を掛け、街全体の自然減を peopledownshops 店ぶんで止める。
 * それ以下なら 1 (今までと同じ。店が減っていくときの動きは変えない)。
 */
export function peopleDownShare(shopCount: number, limit = CATALOG.peopleDownShops): number {
  if (!(limit > 0) || shopCount <= limit) return 1;
  return limit / shopCount;
}
