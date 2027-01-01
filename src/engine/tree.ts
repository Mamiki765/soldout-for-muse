// SOLD OUT for Muse — ミューズの樹。街みんなが納めた税で育ち、全店に同じバフを配る (2.2.0、リカさんの構想)。
// This program is free software under the GNU GPL v2 or later. See LICENSE.
//
// - 納めた税 1円 = 1 EXP。税のお金はこれまでどおり街から消える (樹はお金を持たない・配らない)。
// - 育つだけで、下がらない・枯れない。レベルの上限はない。
// - 次のレベルまでの EXP は required(L) = ceil(B × (L+1)^1.2)。B は導入直前の前期の街の税収の 10% で、あとから動かさない。
// - バフは節目 (マイルストーン) で増える。各バフは付いたレベルから数え直して、同じソフトキャップ S で伸びる (上限に近づくだけで届かない)。
// - 実 (み) は直近の税の多さで変わる見た目だけ。バフには関係しない。

import type { Game } from './game.js';
import type { Shop, World } from './types.js';

export const TREE_NAME = 'ミューズの樹';
/** 必要 EXP の指数 (リカさん 12/05「標準」) */
export const TREE_EXP_POWER = 1.2;
/** B = 導入直前の前期の街の税収 × この割合 */
export const TREE_BASE_RATE = 0.1;
/** 税の記録がない街 (新しい街・試験) で使う B */
export const TREE_BASE_MIN = 100000;
/** 実の見た目に使う決算の記録 (1店あたりの税) の数。直近 7 決算と、最近 28 決算の中央値を比べる */
export const TREE_HISTORY_KEEP = 28;
export const TREE_FRUIT_WINDOW = 7;

export interface TreeState {
  /** 累計の EXP (= 納めた税の累計。過去の分も含む) */
  exp: number;
  /** 必要 EXP の基礎値 B (円)。導入したときに決め、あとから動かさない */
  base: number;
  /** いまのレベル (exp から決まる。決算でレベルが上がったことを知らせるために持つ) */
  lv: number;
  /** 決算ごとの「1店あたりの税」の記録。古い順、最大 TREE_HISTORY_KEEP 件 */
  history: number[];
  /** 植えた (導入した) 時刻 */
  plantedAt: number;
}

export interface TreeBuff {
  key: 'stock' | 'expdown';
  name: string;
  /** このレベルから付く (節目) */
  from: number;
  /** 漸近上限。stock は秒、expdown は割合 (0.1 = 10%) */
  max: number;
  /** 節目の前に画面で予告する文 (「Lv20 で〜」の〜) */
  soon: string;
}

/** 節目のバフ (リカさん 12/05: 最初は持ち時間、次の節目で熟練)。増やすときは経済の試算をしてから後ろに足す */
export const TREE_BUFFS: readonly TreeBuff[] = Object.freeze([
  { key: 'stock', name: '持ち時間の上限', from: 0, max: 12 * 3600, soon: '持ち時間の上限が上がります' },
  { key: 'expdown', name: '熟練の減り', from: 20, max: 0.1, soon: '熟練の減りが遅くなります' },
]);

/** 見た目の段 (名前は仮。絵はあとで Muse に) */
export const TREE_STAGES: readonly { lv: number; name: string }[] = Object.freeze([
  { lv: 0, name: '種' },
  { lv: 1, name: '芽吹き' },
  { lv: 5, name: '若木' },
  { lv: 10, name: '成長' },
  { lv: 20, name: '繁茂' },
  { lv: 50, name: '開花' },
  { lv: 100, name: '大樹' },
]);

/** 次のレベルへ (L → L+1) に要る EXP */
export function treeRequired(lv: number, base: number): number {
  return Math.ceil(base * (lv + 1) ** TREE_EXP_POWER);
}

/** 累計 EXP からレベルと、いまのレベルの中での進み */
export function treeLevel(exp: number, base: number): { lv: number; into: number; need: number } {
  let lv = 0;
  let rest = Math.max(0, exp);
  for (;;) {
    const need = treeRequired(lv, base);
    if (rest < need) return { lv, into: rest, need };
    rest -= need;
    lv++;
  }
}

/** ソフトキャップ。付いてからのレベル n で、上限の何割か (0〜1 未満) */
export function treeCapRatio(n: number): number {
  if (n <= 0) return 0;
  let s: number;
  if (n <= 10) s = n;
  else if (n <= 20) s = 10 + 0.5 * (n - 10);
  else if (n <= 50) s = 15 + 0.25 * (n - 20);
  else if (n <= 100) s = 22.5 + 0.1 * (n - 50);
  else s = 30 - 2.5 / (1 + (n - 100) / 50);
  return s / 30;
}

/** そのバフのいまの効き目 (stock は秒、expdown は割合)。節目の前は 0 */
export function treeBuffValue(buff: TreeBuff, lv: number): number {
  return buff.max * treeCapRatio(lv - buff.from);
}

function buffOf(key: TreeBuff['key']): TreeBuff {
  return TREE_BUFFS.find((b) => b.key === key)!;
}

/** 持ち時間の上限に足す秒 (樹がまだ無い街は 0) */
export function treeStockBonus(world: World): number {
  return world.tree ? Math.trunc(treeBuffValue(buffOf('stock'), world.tree.lv)) : 0;
}

/** 熟練の自然減少を減らす割合 (0〜0.1) */
export function treeExpDownCut(world: World): number {
  return world.tree ? treeBuffValue(buffOf('expdown'), world.tree.lv) : 0;
}

/** 植える。pastTax は記録してある過去の納税の合計、lastPeriodTax は導入直前の前期の街の税収 */
export function plantTree(pastTax: number, lastPeriodTax: number, at: number): TreeState {
  const base = Math.max(TREE_BASE_MIN, Math.ceil(lastPeriodTax * TREE_BASE_RATE));
  const exp = Math.max(0, Math.trunc(pastTax));
  return { exp, base, lv: treeLevel(exp, base).lv, history: [], plantedAt: at };
}

/** 実の数 0〜3: 直近 7 決算の1店あたりの税が、最近 28 決算の中央値の何割か。記録が少ないうちは 0 */
export function treeFruit(history: readonly number[]): number {
  if (history.length < 2) return 0;
  const sorted = [...history].sort((a, b) => a - b);
  const mid = sorted.length % 2 ? sorted[(sorted.length - 1) / 2] : (sorted[sorted.length / 2 - 1] + sorted[sorted.length / 2]) / 2;
  if (mid <= 0) return 0;
  const recent = history.slice(-TREE_FRUIT_WINDOW);
  const ratio = recent.reduce((a, b) => a + b, 0) / recent.length / mid;
  if (ratio < 0.7) return 0;
  if (ratio < 0.9) return 1;
  if (ratio < 1.1) return 2;
  return 3;
}

export function treeStage(lv: number): string {
  let name = TREE_STAGES[0].name;
  for (const s of TREE_STAGES) if (lv >= s.lv) name = s.name;
  return name;
}

/**
 * 決算で、街が納めた税と通常宝くじの黒字を樹に足す。
 * 樹がまだ無い街 (試験など) では、ここで過去の分なしで植える。
 */
export function settleTree(g: Game, at: number): void {
  const shops = g.shops;
  // 前の決算のあとに納められた税 (払われたときに Game.recordTax で数えたもの。閉店・改装した店のぶんも入る)
  const tax = Math.max(0, g.world.treetax ?? 0);
  const lottery = Math.max(0, g.world.treeLotteryYen ?? 0);
  delete g.world.treetax;
  delete g.world.treeLotteryYen;
  const tree = (g.world.tree ??= plantTree(0, tax, at));
  const before = tree.lv;
  // 円も経験値も JS の数 (倍精度)。整数として正確なのは約9千兆まで。届くことはまず無いが、超えたら止める (壊れた値にしない)
  tree.exp = Math.min(Number.MAX_SAFE_INTEGER, tree.exp + tax + lottery);
  tree.lv = treeLevel(tree.exp, tree.base).lv;
  tree.history = [...tree.history, shops.length ? tax / shops.length : 0].slice(-TREE_HISTORY_KEEP);
  if (tree.lv > before) {
    g.writeLog(1, 0, 0, `${TREE_NAME}がLv${tree.lv}に育ちました (${treeStage(tree.lv)})`);
    for (const b of TREE_BUFFS) {
      if (b.from > before && b.from <= tree.lv) g.writeLog(1, 0, 0, `${TREE_NAME}の節目: 「${b.name}」の恵みが全店に付きました`);
    }
  }
}

/** API・画面用 */
export function treeData(world: World) {
  const tree = world.tree;
  if (!tree) return null;
  const { lv, into, need } = treeLevel(tree.exp, tree.base);
  return {
    name: TREE_NAME,
    lv,
    stage: treeStage(lv),
    exp: tree.exp,
    next: { into, need },
    fruit: treeFruit(tree.history),
    buffs: TREE_BUFFS.map((b) => {
      const active = lv >= b.from;
      const value = b.key === 'stock' ? Math.trunc(treeBuffValue(b, lv)) : Math.round(treeBuffValue(b, lv) * 1000) / 10;
      return {
        key: b.key,
        name: b.name,
        from: b.from,
        active,
        ratio: Math.round(treeCapRatio(lv - b.from) * 1000) / 10,
        value,
        unit: b.key === 'stock' ? '秒' : '%',
        // 画面にそのまま出せる1行 (2.2.0)。付いていれば今の効き目、まだなら予告
        label: active ? `${b.name} ${b.key === 'stock' ? `+${(value / 3600).toFixed(1)}時間` : `−${value.toFixed(1)}%`}` : `Lv${b.from} で${b.soon}`,
      };
    }),
  };
}

export function treeText(d: NonNullable<ReturnType<typeof treeData>>): string {
  const pct = d.next.need ? Math.trunc((d.next.into / d.next.need) * 100) : 0;
  const buffs = d.buffs.map((b) => b.active
    ? `${b.name} ${b.key === 'stock' ? `+${(b.value / 3600).toFixed(1)}時間` : `-${b.value}%`}`
    : `${b.name} (Lv${b.from}から)`).join('・');
  return `${d.name} Lv${d.lv} ${d.stage} (次のLvまで${pct}%) 実${d.fruit}つ 恵み: ${buffs}`;
}

export interface TaxRankRow { rank: number; shop_id: number; shop: string; tax: number }

/**
 * 「前期の高額納税者」の行: 前の決算 (lastSettle) で納めた税に、そのあと抽選された通常くじの期待黒字 (lottery) を足す。/tree の表示と、納税1位の記念品で共通。
 * 改装中の店の taxyesterday は休み始めた期のまま残る。その期より後の決算が済んだら、前期の納税は 0 (2.6.2、Codex 総点検)
 */
export function periodTaxRows(shops: readonly Shop[], lastSettle: number, lottery: (shopId: number) => number): { shop_id: number; shop: string; tax: number }[] {
  return shops.map((s) => ({
    shop_id: s.id, shop: s.shopname,
    tax: Math.min(Number.MAX_SAFE_INTEGER, (s.rest && lastSettle > s.rest.min ? 0 : s.taxyesterday) + lottery(s.id)),
  }));
}

/**
 * 高額納税者の順位 (2.2.0、リカさん: 金額を出す・上位10と自分の順位まで)。同額は同じ順位。
 * 0円の店は順位に入れない (自分が0円なら me は null)
 */
export function taxRanking(rows: { shop_id: number; shop: string; tax: number }[], myId: number, top = 10): { top: TaxRankRow[]; me: TaxRankRow | null; count: number } {
  const sorted = rows.filter((r) => r.tax > 0).sort((a, b) => b.tax - a.tax || a.shop_id - b.shop_id);
  const ranked: TaxRankRow[] = [];
  sorted.forEach((r, i) => ranked.push({ rank: i > 0 && r.tax === sorted[i - 1].tax ? ranked[i - 1].rank : i + 1, ...r }));
  return { top: ranked.slice(0, top), me: ranked.find((r) => r.shop_id === myId) ?? null, count: ranked.length };
}

export function taxRankingText(title: string, r: ReturnType<typeof taxRanking>): string {
  const lines = [`# ${title} (納めた店${r.count})`, ...r.top.map((x) => `${x.rank} ${x.shop} ￥${x.tax}`)];
  lines.push(r.me ? `あなた: ${r.me.rank}位 ￥${r.me.tax}` : 'あなた: まだ納めていません');
  return lines.join('\n');
}
