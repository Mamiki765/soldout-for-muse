// SOLD OUT for Muse — 閉じた店から、同じ店主の次の店へ引き継ぐもの (2.0.2)。
// 倒産・不在閉店・店じまいのどれでも、妖精さん (商人レベル) と職レベルは店主の積み上げとして次の店に持っていく。
// 建て直しは1期に1回まで。店主1人に1回の贈り物の印と、その期に使った納品の枠・商人の上限も引き継ぐ (2.20.1、リカさん 2026-12-24)。
// 熟練・お金・在庫・棚・職業は引き継がない (店ごとのもの。リカさん 2026-12-03「熟練はリセ」)。
// This program is free software under the GNU GPL v2 or later. See LICENSE.

import { FREE_JOB_ITEM, FREE_JOB_KEY, JOB_GIFT_KEY } from './campaign.js';
import type { Game } from './game.js';
import { joblvName, joblvProgress } from './joblv.js';
import { merchantData, MERCHANT_YEN_PER_POINT } from './merchant.js';
import { carryNpcFilled } from './npc-orders.js';
import { carryDeliveries } from './orders.js';
import type { Shop } from './types.js';

/** この店が、今期に建て直した店か (閉じると、次の決算まで開き直せない) */
export function rebuiltThisPeriod(g: Game, dt: Shop | undefined): boolean {
  return !!dt?.carriedFrom && g.periodAt(dt.carriedFrom.at) === g.periodAt(g.now);
}

/** 転職のススメ（無料版）を開店の品に入れるか。前の店で受け取っていれば入れない。使わずに持ったまま閉じていれば、もう一度入れる */
export function freeJobDue(from: Shop | undefined): boolean {
  return !from?.user[FREE_JOB_KEY] || from.item[FREE_JOB_ITEM - 1] > 0;
}

/**
 * 前の店 (from) の商人ポイント・職レベルのポイント・1回きりの印・今期の枠を、開いたばかりの店 (dt) に移す。
 * 前の店が最後の決算を迎えずに閉じたときの商人の円 (merchantYen) は、閉じたのが今の期なら円のまま移して1期の上限を続きから数え、
 * もう終わった期のものならポイントにして足す (店は閉じると決算の妖精さんの集計から外れるので、ここで取りこぼさないようにする)。
 * ポイントを引き継いだら店の出来事に1行残して true。引き継ぐポイントが無ければ false
 */
export function carryOver(g: Game, dt: Shop, from: Shop | undefined): boolean {
  if (!from) return false;
  dt.carriedFrom = { shop: from.id, at: g.now };
  for (const key of [JOB_GIFT_KEY, FREE_JOB_KEY]) if (from.user[key]) dt.user[key] = from.user[key];
  carryDeliveries(g, from.id, dt.id);
  carryNpcFilled(g, from.id, dt.id);
  if (from.soloPaid) dt.soloPaid = { ...from.soloPaid };
  const yen = Math.max(0, from.merchantYen ?? 0);
  // 倒産は決算の中で起きるので、閉じた時刻 (決算ちょうど) は新しい期でも、円は終わった期のもの
  const open = yen > 0 && !!from.closed && from.closed.reason !== '資金不足倒産' && g.periodAt(from.closed.at) === g.periodAt(g.now);
  if (open) dt.merchantYen = yen;
  const merchant = Math.max(0, Math.trunc(from.merchantpt ?? 0)) + (open ? 0 : Math.floor(yen / MERCHANT_YEN_PER_POINT));
  const joblv = Object.entries(from.joblvpt ?? {}).filter(([, v]) => v > 0);
  // 1.4.0 より前の働きの上乗せ (fairy-backfill) は1人1回きり。新しい店にもう一度足さない
  if (from.fairyBackfilledAt !== undefined) dt.fairyBackfilledAt = from.fairyBackfilledAt;
  if (!merchant && !joblv.length) return false;
  dt.merchantpt = (dt.merchantpt ?? 0) + merchant;
  dt.joblvpt ??= {};
  for (const [no, v] of joblv) dt.joblvpt[Number(no)] = (dt.joblvpt[Number(no)] ?? 0) + v;
  // 届いた職レベルも写す (決算で「上がった」と二度知らせないように)
  if (from.joblvReached) dt.joblvReached = { ...from.joblvReached, ...(dt.joblvReached ?? {}) };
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
