// 1.3.0 13職を職コードごとに分ける。
// 原作の職コードは9つ (道具屋・武器屋・防具屋・山師が転職先をまとめていた) で、転職先は熟練のいちばん高い本・地図で見分けていた。
// 1.3.0 から転職先そのものを職コード (子) にする。職ボーナスは今までどおり親の職コードに付けたままで、
// 子の職は親のボーナスを全部受ける＝分ける前と遊び方は何も変わらない (剣屋にも杖屋にも武器屋のボーナスが全部付く)。
// This program is free software under the GNU GPL v2 or later. See LICENSE.
import type { Shop } from './types.js';

/** 店のお金が動いた時点の職で補正する。親職のままの山師は木こりと同じ値。 */
export const MERCHANT_JOB_MULTIPLIER: Readonly<Record<string, number>> = {
  mine: 2, wood: 1.9, peddle: 1.7, cow: 1.4,
  leather: 1.3, woodwork: 1.3, deco: 1.3,
  book: 1, drug: 1, sword: 1, staff: 1, shield: 1, mail: 1,
  '': 1, material: 1.9, tool: 1.3, weapon: 1, armor: 1,
  handy: 1.3,
};

/** 基本の売上税率の目盛り (原作どおり): ならした利益がこの額ごとに1%。お年玉減税の間は newyear.json の額の率と比べて軽いほうになる (game.ts の userTaxRate) */
export const SALE_TAX_YEN_PER_PERCENT = 20000;

/**
 * 2.23.0 基本の売上税率 (最近の利益で上がる分) に掛ける%。載っていない職は100。売れた時点の職で決まる。
 * 行商人だけ軽くして、仕入れて売る商いの個性にする (リカさん 2026-12-26)。標準より高く並べた分の税には掛けない。
 * 下げすぎると、ほかの職が看板だけ行商人に替えて同じ品を作るほうが得になる (試算 soldout/tools/job-balance-v222/tax3.py)
 */
export const SALE_TAX_BASE_PERCENT: Readonly<Record<string, number>> = { peddle: 75 };

/** 2.0.0 14番目の職「なんでも屋」。13職の職ボーナスは付かず、職ボーナスのあるレシピ全部が少し速くなる */
export const HANDY = 'handy';
/** 熟練の合計がこれ以下なら、なんでも屋の熟練の減りが軽くなる (技術書を失う線と同じ) */
export const HANDY_EXP_SUM_MAX = 4000;

/** なんでも屋の作業として速くなるレシピか (どれかの職にボーナスが付いているレシピ) */
export function isHandyRecipe(dt: Shop, jobs: readonly { job: string }[]): boolean {
  return dt.job === HANDY && jobs.length > 0;
}

/** 子の職コード → 親の職コード (職ボーナスはこちらに付いている) */
export const JOB_PARENT: Record<string, string> = {
  mine: 'material',
  wood: 'material',
  leather: 'tool',
  woodwork: 'tool',
  deco: 'tool',
  sword: 'weapon',
  staff: 'weapon',
  shield: 'armor',
  mail: 'armor',
};

/** 親の職コード → [熟練を集める本・地図, 子の職コード] (転職のススメの並び) */
export const JOB_CHILDREN: Record<string, [number, string][]> = {
  material: [[9, 'mine'], [12, 'wood']],
  tool: [[16, 'leather'], [17, 'woodwork'], [66, 'deco']],
  weapon: [[20, 'sword'], [23, 'staff']],
  armor: [[21, 'shield'], [22, 'mail']],
};

/** その店に職ボーナス jobCode (データ上の職コード) が付くか。子の職は親のボーナスも受ける */
export function hasJobBonus(dt: Shop, jobCode: string): boolean {
  return jobCode === dt.job || JOB_PARENT[dt.job] === jobCode;
}

/**
 * 保存データの親の職コードを子に分ける (読み込みのたびに呼んでよい)。
 * 熟練のいちばん高い本・地図の職にする (1.2.x までの「道具屋(革細工)」の括弧と同じ決め方)。
 * いちばん高いものが並ぶ (どれも0を含む) 店は分けられないので親のまま (ボーナスは同じ)
 */
export function splitJob(dt: Shop): void {
  const children = JOB_CHILDREN[dt.job];
  if (!children) return;
  let best = '';
  let bestExp = 0;
  let tie = false;
  for (const [itemno, code] of children) {
    const exp = dt.exp[itemno] ?? 0;
    if (exp > bestExp) {
      best = code;
      bestExp = exp;
      tie = false;
    } else if (exp === bestExp) {
      tie = true;
    }
  }
  if (best && !tie) dt.job = best;
}

/** 熟練の合計 (1000 が 100%) */
export function expTotal(dt: Pick<Shop, 'exp'>): number {
  return Object.values(dt.exp).reduce((a, b) => a + b, 0);
}
