// SOLD OUT for Muse — 街の万引き・強盗の出来事の文 (2.30.0)。効果・軒数・確率は src/engine/scripts.ts にあり、ここは文だけ。
// 文を足すときは、下の3つの表に1行足すだけでよい (どれも同じ割合で出る)。
// This program is free software under the GNU GPL v2 or later. See LICENSE.

import { createHash } from 'node:crypto';

/** 被害のあった強盗の書き出し。このあとに「〇〇で￥〇〇、〇〇で￥〇〇の被害が出ました。」が続く。先頭は2軒以上のときのふだんの文 */
export const ROBBERY_INTROS = [
  '強盗団が来ました。',
  '覆面の強盗団が来ました。覆面は全員ネコでした。',
  '怪盗が予告状どおりに現れました。予告状は誰も読んでいませんでした。',
  '強盗団が来ました。帰りにお茶を飲んでいきました。',
];

/** 被害のあった万引きの書き出し。このあとに「〇〇で￥〇〇の万引き被害が出ました。」が続く。ふだんの文 (「〇〇が総額￥〇〇の万引き被害に遭いました」) はこのほかにある */
export const SHOPLIFT_INTROS = [
  'カラスの群れが、光るものをくわえて飛んでいきました。',
  '「試着です」と言って、そのまま帰った客がいました。',
  '妖精さんが、自分の店と間違えて持って帰りました。',
];

/** 店番ロボットが万引きを防いだときの、店の名前に続く文。被害が無いので酒場の噂には流さない (tavern-news.ts が文の終わりで見分ける) */
export const BLOCKED_ENDS = ['へ万引きが入りましたが阻止されました', 'のロボットが2時間お説教して、追い返しました。'];

/**
 * 文をくじで選ぶ。ゲームの乱数 (g.rand) は使わない。使うと、文を足しただけであとの出来事の結果がずれるため。
 * seed (時刻と店の名前など) が同じなら同じ文になる
 */
export function pickText<T>(list: readonly T[], seed: string): T {
  return list[createHash('sha256').update(seed).digest().readUInt32BE(0) % list.length];
}
