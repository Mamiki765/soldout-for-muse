// SOLD OUT for Muse — 1.7.0 採る職の道具 (ツルハシ・オノ)。データは tools/v170-tool-jobs.json の gather_tools。
// 2.23.0 行商人の背負い鞄。データは tools/v2230-peddle-pack.json の effect。
// This program is free software under the GNU GPL v2 or later. See LICENSE.

export interface GatherTool {
  /** この地図 (本) の行き先に効く */
  book: number;
  /** 道具の品番 */
  tool: number;
  /** 取れる確率に足す% (職レベルの出来高と足し算) */
  percent: number;
  /** 1回ごとの傷み (平均の寿命=1) */
  wear: number;
  /** 効かない使い方の名前 (掘らない作業。炭鉱には効く) */
  skip: readonly string[];
}

export const GATHER_TOOLS: readonly GatherTool[] = [
  { book: 9, tool: 142, percent: 10, wear: 0.05, skip: ['研磨宝石を作成する（簡易）'] },
  { book: 12, tool: 143, percent: 10, wear: 0.05, skip: [] },
  { book: 14, tool: 174, percent: 20, wear: 0.05, skip: [] },
];

/** 道具の耐久の行の次に出す一言 (頭に品名が付く)。効き目が1往復ごとに付くので、傷みも地図と違って往復ごとに数える */
export const GATHER_TOOL_WEAR_TIP = 'は、まとめても1往復ごとに傷みます';

/** この使い方に効く道具 (なければ undefined) */
export function gatherToolFor(book: number, useName: string): GatherTool | undefined {
  const t = GATHER_TOOLS.find((x) => x.book === book);
  return t && !t.skip.includes(useName) ? t : undefined;
}
