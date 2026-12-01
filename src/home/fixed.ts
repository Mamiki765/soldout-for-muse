import { BASE_ITEMS, CATALOG, itemNoByName } from '../data/catalog.js';
import type { Shop } from '../engine/types.js';

/** ランクごとの家財の目安 (標準価格の合計)。工賃はこの額の2割。納める品と数は RANK_ITEMS */
export const RANK_COST = [30000, 80000, 200000, 450000, 800000];
/** いま上げられるランクの上限 (2.0.0-beta は様子見で2。中身はランク5まであり、この数を5にすれば全部開く) */
export const HOUSING_OPEN = { rank: 2 };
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
  { id: 'vanity', name: '鏡台', job: '装飾細工屋', effect: '週クーポン', step: 60, unit: '分' },
] as const;
export type FixedId = typeof FIXED[number]['id'];
export type Ranks = Partial<Record<FixedId, number>>;

/** 家財は「指定の品を指定数」納める (リカさん 12/01)。少しずつ納めてよい。[品番, 数]。'catalog' は家具カタログ1〜3のどれでも1冊
 * 合計は標準価格でおよそ RANK_COST。ランク3以降は開けるときに決める (書架だけ先に決まっている) */
export type RankItem = readonly [number | 'catalog', number];
export const RANK_ITEMS: Record<FixedId, readonly (readonly RankItem[])[]> = {
  //            ランク1                       ランク2
  hearth:   [[[146, 15], [5, 18]],           [[147, 15], [6, 12], [146, 18]]],
  bed:      [[[4, 15], [94, 20]],            [[4, 40], [94, 30], [138, 28]]],
  rug:      [[[104, 20], [105, 15]],         [[104, 50], [105, 30], [103, 45]]],
  larder:   [[[36, 2], [114, 5]],            [[111, 2], [110, 5], [35, 5]]],
  coffer:   [[[42, 6], [116, 13]],           [[117, 6], [42, 10]]],
  pendant:  [[[118, 2], [119, 7]],           [[121, 5], [118, 3], [59, 4]]],
  door:     [[[48, 6], [123, 7]],            [[124, 6], [48, 6], [122, 13]]],
  armor:    [[[128, 5], [127, 6]],           [[54, 12], [128, 8], [126, 15]]],
  medicine: [[[106, 10], [31, 35]],          [[108, 3], [106, 12], [33, 15]]],
  books:    [[[10, 6]],                      [[10, 16]],   [['catalog', 2], [10, 8]],   [['catalog', 5], [10, 10]],   [['catalog', 10]]],
  sofa:     [[[80, 22], [101, 15]],          [[85, 2], [101, 23]]],
  desk:     [[[99, 20], [100, 8]],           [[135, 6], [136, 2], [100, 14]]],
  vanity:   [[[102, 8], [150, 5]],           [[86, 2], [102, 8], [150, 6]]],
};
export function rank(shop: Shop | undefined, id: FixedId) { return shop?.housingRanks?.[id] ?? 0; }
export function minimumRank(ranks: Ranks) { return Math.min(...FIXED.map(f => ranks[f.id] ?? 0)); }
/** 鏡台の効き目に使うランク: 13家具の一番低いランク。鏡台を上げていて一番低いのが0なら0.5として数える (リカさん 11/30) */
export function vanityRank(ranks: Ranks) {
  if (!(ranks.vanity ?? 0)) return 0;
  return minimumRank(ranks) || 0.5;
}
export function couponBonus(shop: Shop) {
  return (96 * rank(shop, 'larder') + 60 * vanityRank(shop.housingRanks ?? {})) * 60;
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
export function isJobRecipe(shop: Shop, expno: number) {
  return jobBooks.get(shop.job) === expno;
}
export function doorTime(shop: Shop | undefined, base: number) {
  return Math.trunc(base * (100 - 8 * rank(shop,'door')) / 100);
}
export function harvestJob(job: string) { return ['mine', 'wood', 'peddle', 'cow'].includes(job); }
