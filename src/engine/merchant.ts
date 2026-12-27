// SOLD OUT for Muse — 商いで育つ商人レベル。
// This program is free software under the GNU GPL v2 or later. See LICENSE.

import { createHash } from 'node:crypto';
import { BASE_ITEMS, type ItemDef } from '../data/catalog.js';
import { progressAt } from './joblv.js';
import { GATHER_TOOLS, type GatherTool } from './gather-tools.js';
import { JOB_PARENT, MERCHANT_JOB_MULTIPLIER, SALE_TAX_BASE_PERCENT } from './jobs.js';
import type { Shop } from './types.js';

export const MERCHANT_YEN_PER_POINT = 1000;
export const MERCHANT_CAP_PER_PERIOD = 2000;
export const MERCHANT_BALANCE_FINGERPRINT = '2b747ebd4724f82e9391d0bdca1d6101847dad920e89317e78b3c51b7e57b9cd';

/**
 * 計算に使う職バランスの数値。説明文や翻訳の更新では変わらない。
 * 2.23.0 から、レシピの外にある職の強さ (採る職の道具・職ごとの売上税の割引) も含める
 */
export function merchantBalanceFingerprint(
  items: readonly ItemDef[] = BASE_ITEMS,
  { gatherTools = GATHER_TOOLS, saleTaxPercent = SALE_TAX_BASE_PERCENT }: { gatherTools?: readonly GatherTool[]; saleTaxPercent?: Readonly<Record<string, number>> } = {},
): string {
  const recipes = items.map((it) => [
    it.no, it.expitem, it.price, it.popular, it.limit, it.cost,
    it.uses.map((u) => [
      u.no, u.time, u.exptime, u.exp, u.needexp, u.money, u.func, u.func_before, u.params,
      u.get.map(({ item_no, count, proba, fraction }) => [item_no, count, proba, fraction ?? 0]),
      u.use.map(({ item_no, count, proba }) => [item_no, count, proba]),
      u.jobs.map(({ job, key, op, value }) => [job, key, op, value]),
    ]),
  ]);
  const tools = gatherTools.map(({ book, tool, percent, wear, skip }) => [book, tool, percent, wear, skip]);
  return createHash('sha256').update(JSON.stringify([recipes, JOB_PARENT, MERCHANT_CAP_PER_PERIOD, MERCHANT_JOB_MULTIPLIER, tools, saleTaxPercent])).digest('hex');
}

export function merchantData(dt: Shop) {
  return { ...progressAt(dt.merchantpt ?? 0), cap: MERCHANT_CAP_PER_PERIOD };
}

/** 取引時の職で補正する。期中の端数はまとめ、枠を超えた分は捨てる。 */
export function addMerchantYen(dt: Shop, amount: number): void {
  if (amount <= 0) return;
  const multiplier = Object.hasOwn(MERCHANT_JOB_MULTIPLIER, dt.job) ? MERCHANT_JOB_MULTIPLIER[dt.job] : 1;
  const weightedTenths = Math.round(amount * multiplier * 10);
  const accumulatedTenths = Math.round((dt.merchantYen ?? 0) * 10) + weightedTenths;
  dt.merchantYen = Math.min(accumulatedTenths, MERCHANT_CAP_PER_PERIOD * MERCHANT_YEN_PER_POINT * 10) / 10;
}

export function settleMerchant(dt: Shop, at: number): void {
  const before = merchantData(dt);
  const gain = Math.floor((dt.merchantYen ?? 0) / MERCHANT_YEN_PER_POINT);
  if (gain) dt.merchantpt = before.point + gain;
  delete dt.merchantYen;
  const after = merchantData(dt);
  dt.merchantNotice = after.lv > before.lv ? { at, lv: after.lv } : undefined;
}

export function merchantTime(seconds: number, dt: Shop | undefined): number {
  const lv = dt ? merchantData(dt).lv : 0;
  return Math.trunc(seconds * 0.95 ** lv);
}
