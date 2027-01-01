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
  { design: 'tax-plaque', earned: (s) => (s.taxwins ?? 0) > 0, note: '「貴店は多額の納税により街の財政に大きく貢献されました。なお、還付はありません。」前期の納税1位の記念の、動く飾り家具が部屋の収納に届きました' },
];

/**
 * この決算で納めた税 (売上税＋入金庫の税) が一番多かった店に、納税1位の回数を足す。決算のすぐあとに出る「前期の高額納税者」の1位と同じ店。
 * 同額なら同じ1位、だれも納めていなければ無し。金額は店の決算記録 (closePeriodShops の行) を使う。改装中の店の古い税は、そこで 0 になっている
 */
export function countTaxWinner(g: Game, at: number, openAtStart: readonly Shop[]): void {
  const rows = g.newShopRows.filter((r) => r.at === at);
  const top = rows.reduce((max, r) => Math.max(max, r.tax), 0);
  if (top <= 0) return;
  const winners = new Set(rows.filter((r) => r.tax === top).map((r) => r.shop));
  for (const s of openAtStart) if (winners.has(s.id)) s.taxwins = (s.taxwins ?? 0) + 1;
}

/**
 * 全店の決算で、優勝回数・花印・納税1位の回数を足したあとに呼ぶ。今期の1位だけでなく、これまでの1位もまとめて届け先に入れるので、
 * この仕組みより前に1位になった店にも最初の決算で届く。持っている店主は保存側 (g.homeGifts) が飛ばす。
 * openAtStart は決算を始めたときに開いていた店。この決算で閉じた店の店主にも、家具は残る
 */
export function giveKeepsakes(g: Game, openAtStart: readonly Shop[]): void {
  for (const k of KEEPSAKES) {
    const shops = openAtStart.filter(k.earned).map((s) => s.id);
    if (shops.length) g.homeGifts.push({ design: k.design, shops, note: k.note });
  }
}
