// SOLD OUT for Muse — 1位の記念の飾り家具 (動く絵)。
// 一度もらえばずっと店主のもので、2回目からは増えない。順位で取り上げることはしない。
// This program is free software under the GNU GPL v2 or later. See LICENSE.

import type { Game } from './game.js';
import type { Shop } from './types.js';

export interface Keepsake {
  /** layout.json の家具 id */
  design: string;
  /** これまでに1位になったことがあるか */
  earned: (s: Shop) => boolean;
  /** 届いた店の出来事に書く文 */
  note: string;
}

export const KEEPSAKES: readonly Keepsake[] = [
  { design: 'champion-flag', earned: (s) => s.rankingcount > 0, note: '決算で優勝した記念の、動く飾り家具が部屋の収納に届きました' },
  { design: 'like-wreath', earned: (s) => BigInt(s.likes?.flowers ?? '0') > 0n, note: '納品いいね1位の記念の、動く飾り家具が部屋の収納に届きました' },
];

/**
 * 全店の決算で、優勝回数・花印を足したあとに呼ぶ。今期の1位だけでなく、これまでの1位もまとめて届け先に入れるので、
 * この仕組みより前に1位になった店にも最初の決算で届く。持っている店主は保存側 (g.homeGifts) が飛ばす
 */
export function giveKeepsakes(g: Game): void {
  for (const k of KEEPSAKES) {
    const shops = g.allShops.filter((s) => s.status && k.earned(s)).map((s) => s.id);
    if (shops.length) g.homeGifts.push({ design: k.design, shops, note: k.note });
  }
}
