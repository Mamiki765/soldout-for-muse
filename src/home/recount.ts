// SOLD OUT for Muse — 固定家具の家財の数を見直したときに、納め途中の店を直す (2.0.3)。
// 2.0.3 で3次以上の完成品を値上げし、家財の数を減らした (src/home/fixed.ts)。新しい数より多く納めていた店について (リカさん 12/03):
// - 納め済みの品で次のランクの家財が全部そろうなら、ランクアップ扱いにする (工賃はふだんどおり入金庫から。足りなければ納め終わりの状態で待つ)
// - 余った品は、上がった先のランクの家財に同じ品があればそちらへ引き継ぐ。それ以外は倉庫へ返品 (所持上限を超えた分は破棄)
// - どれも店の出来事に書く
// 起動時に一度だけ (settings の FIXED_RECOUNT_KEY)。
// This program is free software under the GNU GPL v2 or later. See LICENSE.

import { BASE_ITEMS } from '../data/catalog.js';
import type { Game } from '../engine/game.js';
import { addItemSub } from '../engine/scripts.js';
import type { Shop } from '../engine/types.js';
import { FIXED, HOUSING_OPEN, RANK_COST, RANK_ITEMS, type FixedId, type RankItem } from './fixed.js';

export const FIXED_RECOUNT_KEY = 'fixed_recount:2.0.3';

export interface FixedRow { som: string; design: string; rank: number; progress: number; delivered: string }
export interface FixedFix { som: string; design: FixedId; rank: number; progress: number; delivered: string }

const valueOf = (list: readonly RankItem[], delivered: Record<string, number>) =>
  list.reduce((a, [want, count]) => a + (want === 'catalog' ? 0 : BASE_ITEMS[want].price * Math.min(count, delivered[String(want)] ?? 0)), 0);

/** 直す行と、その店の在庫・入金庫・出来事の変更 (g と shop を書き換える)。書き込むのは呼び出し側 */
export function recountFixed(g: Game, rows: FixedRow[], shopOf: (som: string) => Shop | undefined, now: number): FixedFix[] {
  const out: FixedFix[] = [];
  for (const row of rows) {
    const f = FIXED.find((x) => x.id === row.design);
    if (!f) continue;
    const level = row.rank;
    const list = RANK_ITEMS[f.id][level];
    if (!list || level >= HOUSING_OPEN.rank) continue;
    const delivered: Record<string, number> = row.delivered ? JSON.parse(row.delivered) : {};
    // 今の数を超えて納めている分 (カタログの行は数を変えていないので対象外)
    const excess = new Map<number, number>();
    for (const [key, n] of Object.entries(delivered)) {
      if (key === 'catalog') continue;
      const want = list.find(([w]) => String(w) === key);
      const over = n - (want ? want[1] : 0);
      if (over > 0) excess.set(Number(key), over);
    }
    if (!excess.size) continue;
    const shop = shopOf(row.som);
    if (!shop) continue;
    const complete = list.every(([want, count]) => (delivered[String(want)] ?? 0) >= count);
    const fee = (RANK_COST[level] ?? 0) / 5;
    const lines: string[] = [];
    let next: Record<string, number> = {};
    let rank = level;
    let nextList = list;
    if (complete && shop.moneystock >= fee) {
      shop.moneystock -= fee;
      if (f.id === 'bed') shop.user._housing_bed_since = String(now);
      rank = level + 1;
      nextList = RANK_ITEMS[f.id][rank] ?? [];
      lines.push(`固定家具「${f.name}」の家財の数を見直したので (2.0.3)、納め済みの品でランク${rank}に上げました (工賃￥${fee}を入金庫から)`);
      // 余りは、上がった先のランクに同じ品があれば引き継ぐ
      for (const [no, over] of [...excess]) {
        const want = rank < HOUSING_OPEN.rank ? nextList.find(([w]) => w === no) : undefined;
        if (!want) continue;
        const carry = Math.min(over, want[1]);
        next[String(no)] = carry;
        lines.push(`余った${BASE_ITEMS[no].name}${carry}${BASE_ITEMS[no].scale}は、ランク${rank + 1}の家財に回しました`);
        if (over > carry) excess.set(no, over - carry);
        else excess.delete(no);
      }
    } else {
      // 上がらないときは、今のランクの数まで残して余りを返す
      next = { ...delivered };
      for (const [no] of excess) next[String(no)] -= excess.get(no)!;
      if (complete) lines.push(`固定家具「${f.name}」の家財の数を見直したので (2.0.3)、家財は納め終わりました。工賃￥${fee}が入金庫にあれば強化できます`);
      else lines.push(`固定家具「${f.name}」の家財の数を見直しました (2.0.3)`);
    }
    for (const [no, over] of excess) {
      const back = addItemSub(g, shop, no, over);
      const item = BASE_ITEMS[no];
      lines.push(back > 0 ? `余った${item.name}${back}${item.scale}を倉庫に戻しました` : '');
      if (over > back) lines.push(`${item.name}${over - back}${item.scale}は所持上限を超えるので破棄しました`);
    }
    g.writeLog(0, shop.id, 0, lines.filter(Boolean).join('。'));
    out.push({ som: row.som, design: f.id, rank, progress: valueOf(nextList, next), delivered: JSON.stringify(next) });
  }
  return out;
}
