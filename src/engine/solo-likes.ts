// SOLD OUT for Muse — 独占販売のいいね (原作にない追加、2.27.0)。
// 街でその品を並べている店が自分だけのとき、客 (NPC) に売れたぶんの標準価格の一部をいいねで受け取る (リカさん 2026-12-29)。
// 店どうしの売買と納品は数えない (仲間内で買い合って稼げないように)。棚の穴を見つける遊びで、いいねの柱は納品のまま。
// This program is free software under the GNU GPL v2 or later. See LICENSE.

import { BASE_ITEMS, itemNoByName } from '../data/catalog.js';
import type { Game } from './game.js';
import { addBonusLikes } from './likes.js';
import type { Shop } from './types.js';
import { XMAS_ITEMS } from './xmas.js';

export const SOLO_RULES = {
  /** 標準価格×売れた数の何% か */
  percent: 5,
  /** 1店主が1期に受け取れる上限 */
  perPeriod: 10_000,
};

/** 13職の仕事道具 (本・地図・キット・牛) */
const TOOLS = [
  '近くの鉱山への地図', '本執筆キット', '近くの山への地図', '剣市への地図', '薬調合入門', '革細工入門', '木工細工入門',
  '剣の鍛え方', '盾の作り方', '鎧の作り方', '杖の作り方', 'ミノタウロス♀', 'ミノ牛乳', '装飾細工入門',
].map(itemNoByName);

/** 対象の品: 13職の道具で手に入る品。賞品・行事の品・店に売れない品・お客が買わない品 (需要 popular が 0) は外す */
export const SOLO_ITEMS: ReadonlySet<number> = new Set(
  [itemNoByName('ミノ牛乳'), ...TOOLS.flatMap((no) => BASE_ITEMS[no].uses.flatMap((u) => u.get.map((l) => l.item_no)))]
    .filter((no) => BASE_ITEMS[no]?.price && BASE_ITEMS[no].popular > 0 && !(BASE_ITEMS[no].flag ?? '').includes('s') && !XMAS_ITEMS.includes(no)),
);

/** いま、どの店も並べていない対象の品か (表示用)。shops は並べている店の数 (getMarketStatus の listshops) */
export function soloOpen(itemno: number, shops: number): boolean {
  return shops === 0 && SOLO_ITEMS.has(itemno);
}

/**
 * 客に売れたとき (turn.ts の売上処理から)。その区切りの売上を計算する前に数えた店の数で決めるので、
 * 店を計算する順番や、途中で売り切れた店の影響を受けない。いいねにするのは決算で1回だけ
 */
export function noteSoloSale(g: Game, dt: Shop, itemno: number, sold: number): void {
  const item = g.items[itemno];
  if (item.listshops !== 1 || !SOLO_ITEMS.has(itemno)) return;
  dt.soloSales = (dt.soloSales ?? 0) + item.price * sold;
}

/**
 * 決算で (改装に入るときはその場で)、たまったぶんをいいねにする。閉店した店のぶんは消える。
 * 上限は店主×期で数える。改装で受け取ったあと閉店して建て直しても、続きから (carry.ts が soloPaid を移す)
 */
export function settleSolo(g: Game, dt: Shop, at: number): void {
  const std = dt.soloSales;
  delete dt.soloSales;
  if (!std || !dt.status) return;
  // 決算ちょうどの時刻は次の期の頭なので、1秒前の期 (いま終わる期) で数える
  const period = g.periodAt(at - 1);
  const paid = dt.soloPaid?.period === period ? dt.soloPaid.likes : 0;
  const likes = Math.min(SOLO_RULES.perPeriod - paid, Math.floor((std * SOLO_RULES.percent) / 100));
  if (likes > 0 && addBonusLikes(g, dt, BigInt(likes), at)) {
    dt.soloPaid = { period, likes: paid + likes };
    g.writeLog(0, dt.id, 0, `独占販売で＋${likes}いいね (ほかにどの店も並べていない品の、お客への売上から)`, false, true);
  }
}
