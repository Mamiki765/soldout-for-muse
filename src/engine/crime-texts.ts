// SOLD OUT for Muse — 街の万引き・強盗の出来事の文 (2.30.0)。効果・軒数・確率は src/engine/scripts.ts にあり、ここは文だけ。
// 1回の出来事で犯人を1組くじで選び、被害・店番ロボット・空振りの文をその犯人のものでそろえる (リカさん 2027-01-01)。
// 犯人を足すときは、ROBBERS か SHOPLIFTERS に1組足すだけでよい (どれも同じ割合で出る)。
// This program is free software under the GNU GPL v2 or later. See LICENSE.

import { createHash } from 'node:crypto';

/** 強盗。店の名前の並びのあとに broken・empty が続く。強盗に入られたロボットは必ず壊れるので、防いだ文は無い */
export interface Robber { intro: string; broken: string; empty: string }

/** 先頭は、2軒以上のときのふだんの文 (1軒だけのふだんの文は原作のまま scripts.ts にある) */
export const ROBBERS: readonly Robber[] = [
  {
    intro: '強盗団が来ました。',
    broken: 'では店番ロボットが破壊されました。',
    empty: 'では何も取られませんでした。',
  },
  {
    intro: '覆面の強盗団が来ました。覆面は全員ネコ型モンスターでした。',
    broken: 'では店番ロボットが、じゃれつかれて壊れました。',
    empty: 'では、なでられて帰りました。',
  },
  {
    intro: '怪盗が予告状どおりに現れました。予告状は誰も読んでいませんでした。',
    broken: 'では店番ロボットが、華麗に分解されました。',
    empty: 'には「また来る」とカードだけが残っていました。',
  },
  {
    intro: '強盗団が来ました。帰りにお茶を飲んでいきました。',
    broken: 'では店番ロボットが、お茶をかけられて壊れました。',
    empty: 'では、お茶だけ飲んで帰りました。',
  },
];

/** 万引き。came は、どの店も被害が無かった回の書き出し (「持って帰りました」と言うと嘘になるため) */
export interface Shoplifter { intro: string; came: string; blocked: string; broken: string; empty: string }

/** ふだんの文 (原作のまま。scripts.ts) のほかの犯人 */
export const SHOPLIFTERS: readonly Shoplifter[] = [
  {
    intro: 'カラスの群れが、光るものをくわえて飛んでいきました。遠くで誰かが口笛を吹いていました。',
    came: 'カラスの群れが来ました。遠くで誰かが口笛を吹いていました。',
    blocked: 'の店番ロボットが、かかしのふりで追い払いました。',
    broken: 'の店番ロボットは、光っていたので持っていかれました。',
    empty: 'では、鳴いただけで帰りました。',
  },
  {
    intro: '「試着です」と言って、そのまま帰った客がいました。',
    came: '「試着です」と言う客が来ました。',
    blocked: 'の店番ロボットが、2時間お説教して返してもらいました。',
    broken: 'の店番ロボットは、試着されて壊れました。',
    empty: 'では、サイズが合わなかったようです。',
  },
  {
    intro: '妖精さんが、自分の店と間違えて持って帰りました。',
    came: '妖精さんが、自分の店と間違えて入ってきました。',
    blocked: 'の店番ロボットが、正しいおうちまで送りました。',
    broken: 'の店番ロボットは、遊びすぎて壊れました。',
    empty: 'では、途中で気づいて帰りました。',
  },
];

/** 被害の無かった万引きの行か (酒場の噂に流さない)。came は被害の無い回だけの書き出し */
export const isQuietShoplift = (msg: string): boolean => SHOPLIFTERS.some((c) => msg.startsWith(c.came));

/**
 * 文をくじで選ぶ。ゲームの乱数 (g.rand) は使わない。使うと、文を足しただけであとの出来事の結果がずれるため。
 * seed (時刻と店の名前など) が同じなら同じ文になる
 */
export function pickText<T>(list: readonly T[], seed: string): T {
  return list[createHash('sha256').update(seed).digest().readUInt32BE(0) % list.length];
}
