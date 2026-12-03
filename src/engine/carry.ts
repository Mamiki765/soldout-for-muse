// SOLD OUT for Muse — 閉じた店から、同じ店主の次の店へ引き継ぐもの (2.0.2)。
// 倒産・不在閉店・店じまいのどれでも、妖精さん (商人レベル) と職レベルは店主の積み上げとして次の店に持っていく。
// 熟練・お金・在庫・棚・職業は引き継がない (店ごとのもの。リカさん 2026-12-03「熟練はリセ」)。
// This program is free software under the GNU GPL v2 or later. See LICENSE.

import type { Game } from './game.js';
import { joblvName, joblvProgress } from './joblv.js';
import { merchantData, MERCHANT_YEN_PER_POINT } from './merchant.js';
import type { Shop } from './types.js';

/**
 * 前の店 (from) の商人ポイント・職レベルのポイントを、開いたばかりの店 (dt) に移す。
 * 前の店が最後の決算を迎えずに閉じたときの、その期の商人の円 (merchantYen) もポイントにして足す
 * (店は閉じると決算の妖精さんの集計から外れるので、ここで取りこぼさないようにする)。
 * 引き継いだら店の出来事に1行残して true。引き継ぐものが無ければ false
 */
export function carryOver(g: Game, dt: Shop, from: Shop | undefined): boolean {
  if (!from) return false;
  const merchant = Math.max(0, Math.trunc(from.merchantpt ?? 0)) + Math.floor(Math.max(0, from.merchantYen ?? 0) / MERCHANT_YEN_PER_POINT);
  const joblv = Object.entries(from.joblvpt ?? {}).filter(([, v]) => v > 0);
  if (!merchant && !joblv.length) return false;
  dt.merchantpt = (dt.merchantpt ?? 0) + merchant;
  dt.joblvpt ??= {};
  for (const [no, v] of joblv) dt.joblvpt[Number(no)] = (dt.joblvpt[Number(no)] ?? 0) + v;
  // 届いた職レベルも写す (決算で「上がった」と二度知らせないように)
  if (from.joblvReached) dt.joblvReached = { ...from.joblvReached, ...(dt.joblvReached ?? {}) };
  // 1.4.0 より前の働きの上乗せ (fairy-backfill) は1人1回きり。新しい店にもう一度足さない
  if (from.fairyBackfilledAt !== undefined) dt.fairyBackfilledAt = from.fairyBackfilledAt;
  dt.carriedFrom = { shop: from.id, at: g.now };
  const lvs = joblv
    .map(([no]) => [Number(no), joblvProgress(dt, Number(no)).lv] as const)
    .filter(([, lv]) => lv > 0)
    .sort((a, b) => b[1] - a[1])
    .map(([no, lv]) => `${joblvName(no)} Lv${lv}`);
  g.writeLog(
    0, dt.id, 0,
    `前の店「${from.shopname}」から、妖精さん (商人 Lv${merchantData(dt).lv}) と職のレベル${lvs.length ? ` (${lvs.join('、')})` : ''}を引き継ぎました。熟練・お金・在庫は引き継ぎません`,
  );
  return true;
}
