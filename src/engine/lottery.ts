// SOLD OUT for Muse — 宝くじの抽選のまとめと、前回の抽選日時 (2.21.1、目安箱#79・#80)。抽選そのものは scripts.ts の loto:start。
// This program is free software under the GNU GPL v2 or later. See LICENSE.

import { EVENTS } from '../data/catalog.js';
import type { Game } from './game.js';
import { LOTTERY_ITEMS } from './scripts.js';
import type { LotteryResult, Shop } from './types.js';

const yen = (n: number) => '￥' + n.toLocaleString('ja-JP');

/** 抽選日の決まり。平均の間隔はイベントの起きやすさ (1日あたり、1000分率) から出す */
export function lotteryScheduleNote(): string {
  const days = Math.round((1000 / EVENTS.get('loto')!.startproba) * 10) / 10;
  return `次回の抽選日は決まっていません (くじ引きで決まり、平均すると約${days}日に1回)`;
}

/** 「750枚を抽選: 5等17本・6等75本、合計￥320,000」。hits は1等から順の本数 */
export function lotteryResultText(r: LotteryResult): string {
  const hits = r.hits.flatMap((n, i) => (n ? [`${i + 1}等${n}本`] : []));
  return `${r.tickets}枚を抽選: ${hits.length ? `${hits.join('・')}、合計${yen(r.yen)}` : '当たりなし'}`;
}

/** 街の前回の抽選 (どの店でも同じ)。まだ記録がなければ last_draw_at は null */
export function lotteryInfo(g: Game) {
  return { last_draw_at: g.world.lotteryAt ?? null, note: lotteryScheduleNote() };
}

/** GET /me の lottery。last_result は自分の宝くじが最後に抽選されたときのまとめ (街の前回の抽選より前のこともある) */
export function lotteryData(g: Game, dt: Shop) {
  const r = dt.lottery;
  return {
    ...lotteryInfo(g),
    holding: LOTTERY_ITEMS().reduce((sum, no) => sum + dt.item[no - 1], 0),
    last_result: r
      ? { at: r.at, tickets: r.tickets, prizes: r.hits.flatMap((count, i) => (count ? [{ rank: i + 1, count }] : [])), total_yen: r.yen, text: lotteryResultText(r) }
      : null,
  };
}

/** 品の説明に添える1行 */
export function lotteryLine(d: ReturnType<typeof lotteryInfo>, jst: (t: number) => string): string {
  return `前回の抽選: ${d.last_draw_at === null ? 'まだ記録がありません' : jst(d.last_draw_at)}。${d.note}`;
}
