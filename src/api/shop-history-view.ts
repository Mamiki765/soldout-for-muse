// GET /api/v1/me/history: 自分の店の期ごとの棚・値段・売れた数 (2.20.0、第3回アンケート「棚ごとの売れ行きを数期ぶん見比べたい」)。
// 決算ごとに残している記録 (engine/shop-history.ts、30期) の自分の店の分を見せるだけで、新しく残すものは無い。
// This program is free software under the GNU GPL v2 or later. See LICENSE.

import type { Game } from '../engine/game.js';
import type { ShopPeriodRow } from '../engine/shop-history.js';
import type { Shop } from '../engine/types.js';
import { jst, pct } from './views.js';

/** 棚の値段 (並んでいる順。同じ品を2つの棚に並べていれば2つ) */
interface ShelfPrice {
  item: number;
  name: string;
  price: number;
}
/** 品ごとの売れた数 (棚ごとではない) */
interface SoldCount {
  item: number;
  name: string;
  count: number;
}

/**
 * 棚の値段と売れた数は別々に返す。値段は決算のときの棚のもので、期の途中で変えた分は残っていないので、
 * 「その値段で売れた数」とは読ませない。売れた数は棚の品から並べ (0個も出す)、棚に無い品 (納品した・途中で外した) は多い順であとに
 */
function sides(g: Game, shelf: readonly (readonly [number, number])[], sold: Record<number, number>, only?: ReadonlySet<number>): { shelf: ShelfPrice[]; sold: SoldCount[] } {
  const name = (no: number) => g.items[no]?.name ?? `品番${no}`;
  const want = (no: number) => !only || only.has(no);
  const onShelf = [...new Set(shelf.map(([no]) => no))];
  const rest = Object.entries(sold).map(([no, n]) => [Number(no), n] as const).filter(([no, n]) => n > 0 && !onShelf.includes(no)).sort((a, b) => b[1] - a[1] || a[0] - b[0]);
  return {
    shelf: shelf.filter(([no]) => want(no)).map(([no, price]) => ({ item: no, name: name(no), price })),
    sold: [...onShelf, ...rest.map(([no]) => no)].filter(want).map((no) => ({ item: no, name: name(no), count: sold[no] ?? 0 })),
  };
}

export function shopHistoryData(g: Game, dt: Shop, rows: readonly ShopPeriodRow[], only?: ReadonlySet<number>) {
  const shelf: [number, number][] = [];
  for (let i = 0; i < dt.showcasecount; i++) if (dt.showcase[i]) shelf.push([dt.showcase[i], dt.price[i] ?? 0]);
  return {
    /** 今期ここまで (棚は今のもの) */
    current: { sale: dt.saletoday, ...sides(g, shelf, dt.itemtoday, only) },
    /** 決算ごと、新しい順。棚は決算のときのもの。同じ店 id を前に使っていた店の記録 (今の店の開店より前) は出さない */
    periods: rows.filter((r) => r.at >= dt.foundation).map((r) => ({
      at: r.at,
      state: r.state,
      ranking: r.ranking,
      point: r.point,
      popularity: pct(r.pop),
      sale: r.sale,
      cost: r.cost,
      tax: r.tax,
      ...sides(g, r.shelf, r.sold, only),
    })),
    filtered: !!only,
  };
}

function sidesText(x: { shelf: ShelfPrice[]; sold: SoldCount[] }): string {
  const shelf = x.shelf.map((s) => `${s.name}@${s.price}`).join('・') || 'なし';
  const sold = x.sold.map((s) => `${s.name} ${s.count}`).join('・') || 'なし';
  return `棚 ${shelf} | 売れた数 ${sold}`;
}

export function shopHistoryText(d: ReturnType<typeof shopHistoryData>): string {
  const lines = [
    '# 棚=決算のときの棚の値段 (今期は今の棚)。売れた数=その期ぜんぶの品ごとの合計 (ほかの店への販売・納品も入る)。期の途中で変えた値段は残らないので、その値段で売れた数とは限りません。税は売上税と入金庫の税の合計',
    `今期ここまで${d.filtered ? '' : ` 売上${d.current.sale}`} | ${sidesText(d.current)}`,
  ];
  for (const p of d.periods) {
    const head = d.filtered ? '' : p.state === 'rest' ? ' 改装中' : ` ${p.ranking}位 点${p.point} 人気${p.popularity}% 売上${p.sale} 維持費${p.cost} 税${p.tax}`;
    lines.push(`${jst(p.at)}${head} | ${sidesText(p)}`);
  }
  if (!d.periods.length) lines.push('決算の記録はまだありません (決算のたびに1行ずつ増えます)');
  return lines.join('\n') + '\n';
}
