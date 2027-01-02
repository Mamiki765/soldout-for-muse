import { BASE_ITEMS, CATALOG, itemNoByName } from '../data/catalog.js';
import type { Shop } from '../engine/types.js';

/** ランクごとの家財の目安 (標準価格の合計)。工賃はこの額の2割。納める品と数は RANK_ITEMS */
export const RANK_COST = [30000, 80000, 200000, 450000, 800000];
/** いま上げられるランクの上限 (2.0.0-beta は様子見で2、2.0.0 でランク5まで開いた) */
export const HOUSING_OPEN = { rank: 5 };
export const FIXED = [
  { id: 'hearth', name: '暖炉', job: '探鉱夫', effect: '本業出来高', step: 2.4, unit: '%（採取職）' },
  { id: 'bed', name: '寝台', job: '木こり', effect: '時間蓄積', step: 1, unit: '%' },
  { id: 'rug', name: '絨毯', job: '行商人', effect: '棚維持費', step: -1, unit: '%' },
  { id: 'larder', name: '食料棚', job: '酪農家', effect: '週クーポン', step: 96, unit: '分' },
  { id: 'coffer', name: '出金箱', job: '剣屋', effect: '免税上限加算', step: 200000, unit: '円' },
  { id: 'pendant', name: '吊り灯', job: '杖屋', effect: '棚替え時間', step: -16, unit: '%' },
  { id: 'door', name: '入口の扉', job: '盾屋', effect: '品物取引時間', step: -8, unit: '%' },
  { id: 'armor', name: '鎧立て', job: '鎧屋', effect: '道具の傷み', step: -5, unit: '%' },
  { id: 'medicine', name: '薬棚', job: '薬屋', effect: 'ハッカ味回復時間加算', step: 6, unit: '分' },
  { id: 'books', name: '書架', job: '本屋', effect: '本業作業時間', step: -0.6, unit: '%' },
  { id: 'sofa', name: 'ソファ', job: '革細工屋', effect: '他店棚購入時間', step: -8, unit: '%' },
  { id: 'desk', name: '帳簿机', job: '木工細工屋', effect: '出金時間', step: -8, unit: '%' },
  { id: 'vanity', name: '鏡台', job: '装飾細工屋', effect: '週クーポン', step: 30, unit: '分' },
] as const;
export type FixedId = typeof FIXED[number]['id'];
export type Ranks = Partial<Record<FixedId, number>>;

/** 家財は「指定の品を指定数」納める (リカさん 12/01)。少しずつ納めてよい。[品番, 数]。'catalog' は家具カタログ1〜5のどれでも1冊
 * 合計は標準価格でおよそ RANK_COST。上のランクほど良い品か多い数。その家具の職の品を使う (2.0.0 でランク5まで決定) */
export type RankItem = readonly [number | 'catalog', number];
export const RANK_ITEMS: Record<FixedId, readonly (readonly RankItem[])[]> = {
  // ランク1, ランク2 (1行目)、ランク3〜5 (2行目から)。2.0.0 の表 soldout/v200-housing/2026-12-01-fixed-rank3-5.md
  // 2.1.0: 3次以上の完成品の値上げ (tools/v203-finished.json) に合わせて、その品の数を 旧値÷新値 で減らした (四捨五入・最低1)。
  // 多く納めていた店は src/home/recount.ts で直す (起動時と建て直し時) (そろえばランクアップ、余りは引き継ぎか返品)
  hearth:   [[[146, 15], [5, 18]], [[147, 15], [6, 12], [146, 18]],
             [[147, 30], [7, 15], [6, 20]],
             [[147, 70], [7, 40], [140, 50]],
             [[147, 120], [7, 80], [140, 75]]],
  bed:      [[[4, 15], [94, 20]], [[4, 40], [94, 30], [138, 28]],
             [[151, 20], [4, 40], [94, 50]],
             [[151, 50], [4, 60], [138, 150]],
             [[151, 100], [4, 100], [94, 130]]],
  rug:      [[[104, 20], [105, 15]], [[104, 50], [105, 30], [103, 45]],
             [[152, 15], [104, 100]],
             [[152, 40], [105, 140]],
             [[152, 70], [104, 200], [105, 90]]],
  larder:   [[[36, 2], [114, 5]], [[111, 2], [110, 5], [35, 5]],
             [[111, 5], [36, 6], [110, 9]],
             [[111, 12], [36, 15], [114, 28]],
             [[111, 25], [36, 25], [35, 25]]],
  coffer:   [[[42, 6], [116, 9]], [[117, 5], [42, 10]],
             [[43, 12], [117, 11]],
             [[44, 15], [43, 15], [117, 11]],
             [[44, 40], [117, 21]]],
  pendant:  [[[118, 2], [119, 7]], [[121, 5], [118, 3], [59, 4]],
             [[121, 10], [118, 15]],
             [[60, 20], [121, 15], [118, 15]],
             [[61, 25], [121, 20], [118, 16]]],
  door:     [[[48, 6], [123, 5]], [[124, 5], [48, 6], [122, 9]],
             [[125, 12], [124, 10]],
             [[49, 20], [50, 12], [124, 16]],
             [[50, 40], [125, 36]]],
  armor:    [[[128, 4], [127, 4]], [[54, 12], [128, 6], [126, 10]],
             [[129, 10], [55, 11]],
             [[56, 12], [129, 21]],
             [[56, 28], [55, 27]]],
  medicine: [[[106, 10], [31, 35]], [[108, 3], [106, 12], [33, 15]],
             [[109, 4], [108, 5]],
             [[109, 10], [108, 10]],
             [[109, 20], [108, 13]]],
  books:    [[[10, 6]],                      [[10, 16]],   [['catalog', 2], [10, 8]],   [['catalog', 5], [10, 10]],   [['catalog', 10]]],
  sofa:     [[[80, 22], [101, 15]], [[85, 2], [101, 23]],
             [[85, 4], [82, 3], [101, 6]],
             [[85, 9], [83, 4], [82, 5], [101, 6]],
             [[85, 17], [81, 8], [82, 9]]],
  desk:     [[[99, 20], [100, 8]], [[135, 5], [136, 2], [100, 14]],
             [[135, 14], [137, 7]],
             [[87, 7], [137, 11], [136, 10]],
             [[87, 15], [137, 18], [136, 16]]],
  vanity:   [[[102, 8], [150, 5]], [[86, 2], [102, 8], [150, 6]],
             [[86, 4], [150, 40]],
             [[84, 10], [86, 7], [141, 8]],
             [[70, 5], [86, 10], [141, 9]]],
};
/**
 * 代わりに納められる品 (2.30.0、リカさん 2027-01-01)。want 1個ぶんを、item を per 個でも納められる。
 * ナユタの首飾りは他店から買えず募集も出せないので、自分で作らなくても鏡台を上げられる道を足した。want そのものと混ぜてよい。
 * per 個ずつ受け取り、納めた数は want の個数で数える (保存する形は前のまま。半端な数は受け取らないので損が出ない)
 */
export const RANK_ALTS: readonly { design: FixedId; want: number; item: number; per: number }[] = [
  { design: 'vanity', want: 70, item: 84, per: 6 },
];
export const rankAlt = (design: FixedId, want: number | 'catalog') => RANK_ALTS.find(a => a.design === design && a.want === want);
export function rank(shop: Shop | undefined, id: FixedId) { return shop?.housingRanks?.[id] ?? 0; }
export function minimumRank(ranks: Ranks) { return Math.min(...FIXED.map(f => ranks[f.id] ?? 0)); }
/** 鏡台の週クーポン (分): (ほかの12家具の平均ランク＋鏡台自身のランク)×30分。鏡台が0なら効かない。
 * 全部同じランクなら前の「13家具の最低ランク×60分」と同じ値で、前より減る店はない (リカさん 12/13。
 * 前の式は1つでもランク0があると鏡台を上げても30分のままで分かりにくかった) */
export const VANITY_STEP = 30;
export function othersAverage(ranks: Ranks) {
  const others = FIXED.filter(f => f.id !== 'vanity');
  return others.reduce((a,f) => a + (ranks[f.id] ?? 0), 0) / others.length;
}
export function vanityMinutes(ranks: Ranks) {
  const own = ranks.vanity ?? 0;
  if (!own) return 0;
  return (othersAverage(ranks) + own) * VANITY_STEP;
}
/** 2.11.2 より前の鏡台の式 (分)。新しい式がこれを下回らないことをテストで確かめる */
export function vanityMinutesBefore(ranks: Ranks) {
  if (!(ranks.vanity ?? 0)) return 0;
  return (Math.min(...FIXED.map(f => ranks[f.id] ?? 0)) || 0.5) * 60;
}
/** 固定家具13個の合計ランクの上限 (13×5) */
export const RANK_TOTAL_MAX = FIXED.length * RANK_COST.length;
/**
 * 部屋の割引 (2.31.0、リカさん 2027-01-02「部屋ランクの効果で基本税率カット、65でカンスト-33%（2/3）」)。
 * 基本の売上税率を、合計ランクに比例して引く。上限の合計ランクで 1/ROOM_TAX_CUT_DIV (3分の1) 引き
 */
export const ROOM_TAX_CUT_DIV = 3;
export function rankTotal(ranks: Ranks | undefined) {
  return FIXED.reduce((a, f) => a + (ranks?.[f.id] ?? 0), 0);
}
/** 基本の売上税率 percent から部屋の割引を引いた率。小数は切り捨てない (整数どうしの掛け算を先にして誤差を避ける) */
export function afterRoomTaxCut(percent: number, ranks: Ranks | undefined) {
  const full = RANK_TOTAL_MAX * ROOM_TAX_CUT_DIV;
  return (percent * (full - rankTotal(ranks))) / full;
}
/** 見せる用の割引: 合計ランク・今の割引%・次のランクでの割引% (小数1桁)。上限なら next は null */
export function roomTaxData(ranks: Ranks | undefined) {
  const total = rankTotal(ranks);
  const pct = (n: number) => Math.round((n * 1000) / (RANK_TOTAL_MAX * ROOM_TAX_CUT_DIV)) / 10;
  return { rank_total: total, rank_max: RANK_TOTAL_MAX, cut_percent: pct(total), next_cut_percent: total < RANK_TOTAL_MAX ? pct(total + 1) : null };
}
/** 「固定家具の合計ランク12/65で、基本の売上税率が6.2%軽くなっています (次のランクで6.7%)」 */
export function roomTaxWords(d: ReturnType<typeof roomTaxData>) {
  return `固定家具の合計ランク${d.rank_total}/${d.rank_max}で、${d.rank_total ? `基本の売上税率が${d.cut_percent}%軽くなっています` : '基本の売上税率の割引はまだありません'}${d.next_cut_percent === null ? ' (上限)' : ` (次のランクで${d.next_cut_percent}%)`}`;
}
export function couponBonus(shop: Shop) {
  return Math.round((96 * rank(shop, 'larder') + vanityMinutes(shop.housingRanks ?? {})) * 60);
}
export function shelfCost(shop: Shop, base: number) {
  return Math.floor(base * (100 - rank(shop, 'rug')) / 100);
}
export function shelfTime(shop: Shop, base: number) {
  return Math.floor(base * (100 - 16 * rank(shop, 'pendant')) / 100);
}
const jobBooks = new Map(BASE_ITEMS[itemNoByName('転職のススメ')].uses
  .filter(u => Number(u.params[0]) > 0 && u.params[3] && CATALOG.jobTypes[u.params[3]])
  .map(u => [u.params[3]!, Number(u.params[0])]));
/** 本業のレシピか (暖炉・書架が効く)。なんでも屋は職ボーナスのあるレシピ全部が本業 (2.0.0) */
export function isJobRecipe(shop: Shop, expno: number, jobs: readonly { job: string }[] = []) {
  if (shop.job === 'handy') return jobs.length > 0;
  return jobBooks.get(shop.job) === expno;
}
export function doorTime(shop: Shop | undefined, base: number) {
  return Math.trunc(base * (100 - 8 * rank(shop,'door')) / 100);
}
export function harvestJob(job: string) { return ['mine', 'wood', 'peddle', 'cow'].includes(job); }
/** 暖炉で採る職の率を使うか。なんでも屋は作業したレシピに採る職 (親の山師を含む) のボーナスが付いているかで決める (2.0.0) */
export function harvestRecipe(shop: Shop, jobs: readonly { job: string }[]) {
  if (shop.job === 'handy') return jobs.some((j) => harvestJob(j.job) || j.job === 'material');
  return harvestJob(shop.job);
}
