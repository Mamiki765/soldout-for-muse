import { BASE_ITEMS, CATALOG, itemNoByName } from '../data/catalog.js';
import type { Shop } from '../engine/types.js';

/** betaの家財。閾値は追加額、工賃はこの額の2割。 */
export const RANK_COST = [30000, 80000, 200000, 450000, 800000];
/** いま上げられるランクの上限 (2.0.0-beta は様子見で2。中身はランク5まであり、この数を5にすれば全部開く) */
export const HOUSING_OPEN = { rank: 2 };
export const FIXED = [
  { id: 'hearth', name: '暖炉', job: '探鉱夫', accepts: [5, 6, 7, 8, 139, 146, 147], effect: '本業出来高', step: 2.4, unit: '%（採取職）' },
  { id: 'bed', name: '寝台', job: '木こり', accepts: [4, 94, 138], effect: '時間蓄積', step: 1, unit: '%' },
  { id: 'rug', name: '絨毯', job: '行商人', accepts: [103, 104, 105], effect: '棚維持費', step: -1, unit: '%' },
  { id: 'larder', name: '食料棚', job: '酪農家', accepts: [26, 35, 36, 110, 111, 114], effect: '週クーポン', step: 96, unit: '分' },
  { id: 'coffer', name: '出金箱', job: '剣屋', accepts: [41, 42, 116, 117], effect: '免税上限加算', step: 200000, unit: '円' },
  { id: 'pendant', name: '吊り灯', job: '杖屋', accepts: [58, 59, 118, 119, 121], effect: '棚替え時間', step: -16, unit: '%' },
  { id: 'door', name: '入口の扉', job: '盾屋', accepts: [47, 48, 122, 123, 124], effect: '品物取引時間', step: -8, unit: '%' },
  { id: 'armor', name: '鎧立て', job: '鎧屋', accepts: [53, 54, 126, 127, 128], effect: '道具の傷み', step: -5, unit: '%' },
  { id: 'medicine', name: '薬棚', job: '薬屋', accepts: [30, 31, 106, 108], effect: 'ハッカ味回復時間加算', step: 6, unit: '分' },
  { id: 'books', name: '書架', job: '本屋', accepts: [10], effect: '本業作業時間', step: -0.6, unit: '%' },
  { id: 'sofa', name: 'ソファ', job: '革細工屋', accepts: [80, 85, 101], effect: '他店棚購入時間', step: -8, unit: '%' },
  { id: 'desk', name: '帳簿机', job: '木工細工屋', accepts: [99, 100, 135, 136], effect: '出金時間', step: -8, unit: '%' },
  { id: 'vanity', name: '鏡台', job: '装飾細工屋', accepts: [67, 68, 86, 102], effect: '週クーポン', step: 60, unit: '分' },
] as const;
export type FixedId = typeof FIXED[number]['id'];
export type Ranks = Partial<Record<FixedId, number>>;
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
