// SOLD OUT for Muse — お正月の行事の日付・状態・税の目盛り (2.28.0、リカさん 2026-12-29)。
// This program is free software under the GNU GPL v2 or later. See LICENSE.
//
// 数字は src/data/newyear.json に置く。このファイルは Game を読まない (game.ts の税率とイベント欄からも使うため)。

import raw from '../data/newyear.json' with { type: 'json' };
import { SALE_TAX_YEN_PER_PERCENT } from './jobs.js';

interface NewyearFile {
  name: string;
  starts_on: string;
  days: number;
  pay_percent: number;
  target_yen: number;
  point_yen: number;
  /** 目標を達成したあとに匂わせる、街のポイントの合計 (円ではない) */
  tease_points: number;
  tax: { name: string; yen_per_percent: number; days_cleared: number };
  jobs: Record<string, number[]>;
}
export const NEWYEAR: Readonly<NewyearFile> = Object.freeze(raw as unknown as NewyearFile);
/** 納品のイベント / 減税のイベント */
export const NEWYEAR_EVENT = 'newyear';
export const NEWYEAR_TAX_EVENT = 'newyear-tax';
/** 納められる品ぜんぶ (重ねない、品番順) */
export const NEWYEAR_ITEMS: readonly number[] = Object.freeze([...new Set(Object.values(NEWYEAR.jobs).flat())].sort((a, b) => a - b));

export interface NewyearState {
  /** どの回の行事か (NEWYEAR.starts_on) */
  start: string;
  /** 納めた額 (ふだんの標準価格×数) の街全体の合計 */
  total: number;
  /** 店id → 納めた額。自分の店のポイント用 (順位は出さない) */
  by: Record<number, number>;
  /** 目標に届いた時刻。まだなら無い */
  cleared?: number;
}
/** 街のセーブのうち、この行事が読む欄 */
export interface NewyearWorld {
  events: Record<string, number>;
  newyear?: NewyearState;
}

const DAY = 86400;
/** 始まり・納品の終わり・減税の終わり (達成していないとき / したとき)。UNIX秒 */
export const NEWYEAR_TIMES = (() => {
  const start = Date.parse(`${NEWYEAR.starts_on}T00:00:00+09:00`) / 1000;
  const end = start + NEWYEAR.days * DAY;
  return Object.freeze({ start, end, taxEnd: end, taxEndCleared: start + NEWYEAR.tax.days_cleared * DAY });
})();

/** 街の計算の区間を分ける時刻 (始まり・納品の終わり・達成したときの減税の終わり)。小さい順 */
export const NEWYEAR_CUTS: readonly number[] = Object.freeze([...new Set(Object.values(NEWYEAR_TIMES))].sort((a, b) => a - b));

/** この回の状態。まだ始まっていない・前の回のものなら undefined */
export function newyearState(w: NewyearWorld): NewyearState | undefined {
  return w.newyear?.start === NEWYEAR.starts_on ? w.newyear : undefined;
}

export function newyearTaxEnd(w: NewyearWorld): number {
  return newyearState(w)?.cleared !== undefined ? NEWYEAR_TIMES.taxEndCleared : NEWYEAR_TIMES.taxEnd;
}

/** お年玉減税の目盛り: ならした利益 何円ごとに1%か。減税の間でなければ undefined */
export function newyearTaxStep(w: NewyearWorld): number | undefined {
  return NEWYEAR_TAX_EVENT in w.events ? NEWYEAR.tax.yen_per_percent : undefined;
}

export function newyearPoints(yen: number): number {
  return Math.floor(yen / NEWYEAR.point_yen);
}

/** 「1/3」。end はその日の24時なので、1秒前の日付で読む */
export function lastDay(end: number): string {
  const x = new Date((end - 1 + 9 * 3600) * 1000);
  return `${x.getUTCMonth() + 1}/${x.getUTCDate()}`;
}

/** 減税の一言 (「利益3万円ごとに1%」) */
export function taxStepWords(yen: number): string {
  return `利益${yen / 10000}万円につき1%`;
}

/** 目標を達成したあとの匂わせ (リカさん 2027-01-02)。中身は書かない。達成前は undefined */
export function newyearTease(w: NewyearWorld): string | undefined {
  const st = newyearState(w);
  if (st?.cleared === undefined) return undefined;
  const goal = `合計${NEWYEAR.tease_points / 10000}万pt`;
  return newyearPoints(st.total) < NEWYEAR.tease_points ? `${goal}に届くと、更に……？` : `${goal}に到達！ 何が起きたかは、更新履歴の v2.31.0 をどうぞ (GET /api/v1/updates)`;
}

/** イベント欄の一言。この行事のイベントでなければ undefined */
export function newyearInfo(code: string, w: NewyearWorld): string | undefined {
  if (code === NEWYEAR_EVENT) {
    const st = newyearState(w);
    const pt = newyearPoints(st?.total ?? 0).toLocaleString('en-US');
    const target = newyearPoints(NEWYEAR.target_yen).toLocaleString('en-US');
    return `お正月の納品「${NEWYEAR.name}」(${lastDay(NEWYEAR_TIMES.end)}まで): どの職の品もふだんの標準価格の${NEWYEAR.pay_percent / 100}倍で買い取り、街のポイント${pt}/${target}pt${st?.cleared !== undefined ? ` 達成。${newyearTease(w)}` : ''} (GET /api/v1/newyear)`;
  }
  if (code === NEWYEAR_TAX_EVENT) {
    return `${NEWYEAR.tax.name} (${lastDay(newyearTaxEnd(w))}まで): 基本の売上税率が${taxStepWords(NEWYEAR.tax.yen_per_percent)} (いつもは${SALE_TAX_YEN_PER_PERCENT / 10000}万円につき1%)`;
  }
  return undefined;
}
