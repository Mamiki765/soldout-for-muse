// GET /api/v1/me/history: 自分の店の期ごとの棚・値段・売れた数 (2.20.0、第3回アンケート「棚ごとの売れ行きを数期ぶん見比べたい」)。
// 決算ごとに残している記録 (engine/shop-history.ts、30期) の自分の店の分を見せるだけで、新しく残すものは無い。
// This program is free software under the GNU GPL v2 or later. See LICENSE.

import type { Game } from '../engine/game.js';
import type { ShopPeriodRow } from '../engine/shop-history.js';
import type { Shop } from '../engine/types.js';
import { jst, pct } from './views.js';

interface HistoryItem {
  item: number;
  name: string;
  /** 棚の値段 (同じ品を2つの棚に並べていれば2つ)。棚に無ければ空 */
  prices: number[];
  sold: number;
}

/** 棚の品 (並んでいる順) のあとに、棚に無いのに売れた品 (納品した・途中で棚から外した) を多い順で並べる */
function itemsOf(g: Game, shelf: readonly (readonly [number, number])[], sold: Record<number, number>, only?: ReadonlySet<number>): HistoryItem[] {
  const out = new Map<number, HistoryItem>();
  const add = (no: number): HistoryItem => {
    let x = out.get(no);
    if (!x) out.set(no, (x = { item: no, name: g.items[no]?.name ?? `品番${no}`, prices: [], sold: sold[no] ?? 0 }));
    return x;
  };
  for (const [no, price] of shelf) add(no).prices.push(price);
  const rest = Object.entries(sold).filter(([no, n]) => n > 0 && !out.has(Number(no)));
  for (const [no] of rest.sort((a, b) => b[1] - a[1] || Number(a[0]) - Number(b[0]))) add(Number(no));
  return [...out.values()].filter((x) => !only || only.has(x.item));
}

export function shopHistoryData(g: Game, dt: Shop, rows: readonly ShopPeriodRow[], only?: ReadonlySet<number>) {
  const shelf: [number, number][] = [];
  for (let i = 0; i < dt.showcasecount; i++) if (dt.showcase[i]) shelf.push([dt.showcase[i], dt.price[i] ?? 0]);
  return {
    /** 今期ここまで (棚は今のもの) */
    current: { sale: dt.saletoday, items: itemsOf(g, shelf, dt.itemtoday, only) },
    /** 決算ごと、新しい順。棚と値段は決算のときのもの */
    periods: rows.map((r) => ({
      at: r.at,
      state: r.state,
      ranking: r.ranking,
      point: r.point,
      popularity: pct(r.pop),
      sale: r.sale,
      cost: r.cost,
      tax: r.tax,
      items: itemsOf(g, r.shelf, r.sold, only),
    })),
    filtered: !!only,
  };
}

function itemsText(items: HistoryItem[]): string {
  return items.map((x) => `${x.name}${x.prices.length ? '@' + x.prices.join('・') : '(棚になし)'} ${x.sold}`).join(' / ') || 'なし';
}

export function shopHistoryText(d: ReturnType<typeof shopHistoryData>): string {
  const lines = [
    '# 品名@値段 売れた数。値段は決算のときの棚 (今期は今の棚)。売れた数は品ごとの合計で、ほかの店への販売・納品も入る。税は売上税と入金庫の税の合計',
    `今期ここまで${d.filtered ? '' : ` 売上${d.current.sale}`} | ${itemsText(d.current.items)}`,
  ];
  for (const p of d.periods) {
    const head = d.filtered ? '' : p.state === 'rest' ? ' 改装中' : ` ${p.ranking}位 点${p.point} 人気${p.popularity}% 売上${p.sale} 維持費${p.cost} 税${p.tax}`;
    lines.push(`${jst(p.at)}${head} | ${itemsText(p.items)}`);
  }
  if (!d.periods.length) lines.push('決算の記録はまだありません (決算のたびに1行ずつ増えます)');
  return lines.join('\n') + '\n';
}
