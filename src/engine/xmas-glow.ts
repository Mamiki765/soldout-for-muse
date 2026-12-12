// SOLD OUT for Muse — 聖夜の市のオーバーラン「聖夜の輝き」の強さ (2.11.0、リカさん 2026-12-13)。
// This program is free software under the GNU GPL v2 or later. See LICENSE.
//
// - ツリーの全段がそろうと、行事の終わりまでイベント xmas-glow が開く。効き方は祝福の光 (happy) と同じで、上がる量に強さを掛ける。
// - そのあとも今年の段に出てきた品ぜんぶを納められる。品ごとの目標はない (1品が足りなくても止まらない)。
// - 強さ = 1 + (max-1) × (1 - 0.5^(数えた額 ÷ H))。H = half_per_shop × 輝きが始まったときの営業中の店の数。
//   納めるほど強くなり、強くなるほど伸びはゆっくりになる (max には届かない)。
// - 1品で H × item_share を超えた分は半分だけ数える (作りやすい品・高い品だけで埋まらないように)。
// 数字は src/data/xmas.json の glow に置く。このファイルは Game を読まない (game.ts のイベント欄からも使うため)。

import xmasRaw from '../data/xmas.json' with { type: 'json' };

interface GlowConfig {
  event: string;
  max: number;
  half_per_shop: number;
  item_share: number;
  exclude: number[];
}
interface XmasFileGlow {
  glow: GlowConfig;
  stages: { name: string; items: [number, number][] }[];
}
const DATA = xmasRaw as unknown as XmasFileGlow;

export const XMAS_GLOW = Object.freeze({ ...DATA.glow });
export const XMAS_GLOW_EVENT = DATA.glow.event;
/** オーバーランで納められる品: 今年の段に出てきた品ぜんぶから exclude (交易船で市場にあふれる砂糖・香辛料) を除く (重ねない、品番順) */
export const XMAS_GLOW_ITEMS: readonly number[] = Object.freeze(
  [...new Set(DATA.stages.flatMap((s) => s.items.map(([no]) => no)))].filter((no) => !DATA.glow.exclude.includes(no)).sort((a, b) => a - b),
);

/** 強さの計算に要る状態 (XmasState の一部) */
export interface GlowState {
  /** H (半分まで伸びる額)。輝きが始まったときに決める */
  glowBase?: number;
  /** 品番 → オーバーランで納めた額 (標準価格×数の合計) */
  glow?: Record<number, number>;
}

/** 1品の数えた額: H × item_share までは全部、超えた分は半分 */
export function glowCounted(base: number, given: number): number {
  const cap = base * XMAS_GLOW.item_share;
  return given <= cap ? given : cap + (given - cap) / 2;
}

/** 数えた額の合計 */
export function glowTotal(st: GlowState | undefined): number {
  if (!st?.glow || !st.glowBase) return 0;
  let sum = 0;
  for (const v of Object.values(st.glow)) sum += glowCounted(st.glowBase, v);
  return sum;
}

/** いまの強さ (1 から始まり、max には届かない)。輝きが始まっていなければ 1 */
export function glowStrength(st: GlowState | undefined): number {
  if (!st?.glowBase) return 1;
  return 1 + (XMAS_GLOW.max - 1) * (1 - 0.5 ** (glowTotal(st) / st.glowBase));
}

/** 表示用 (小数2桁、切り捨て。上限と同じ数は出さない) */
export function glowShown(st: GlowState | undefined): number {
  return Math.floor(glowStrength(st) * 100) / 100;
}

/** イベント欄の一言 (強さつき) */
export function glowInfo(info: string, st: GlowState | undefined): string {
  return `${info.replace(/\)$/, '')}、強さ×${glowShown(st).toFixed(2)}、納め方は GET /api/v1/xmas)`;
}
