// SOLD OUT for Muse — 開催中の季節行事 (聖夜の市など) を、行事の種類によらない同じ形で出す。原作にない追加機能。
// digest・募集の一覧の seasons に入れ、スペースのキットはこれだけ読めば行事の欄を出せる (2.11.2、リカさん 12/13:
// 「バレンタインとかでも似たようなイベントやるから、今後やりやすいように」)。新しい行事は seasonsData に1件足す。
// This program is free software under the GNU GPL v2 or later. See LICENSE.

import type { Game } from './game.js';
import { NEWYEAR_HOW, newyearData, newyearLine, newyearOpen, newyearReward, newyearTaxLine, newyearTaxOpen, newyearTeaseLine } from './newyear.js';
import type { Shop } from './types.js';
import { xmasData, xmasGlowLines, xmasOpen, xmasRewardLine } from './xmas.js';

export interface SeasonView {
  /** 行事の印 (イベントの code と同じ。例 'xmas') */
  code: string;
  /** 行事の名前 (例 '聖夜の市') */
  name: string;
  /** 行事の終わる時刻 (日付で決まっていて、始まったときに告知している行事だけ。くじで始まるイベントの終わりは出さない) */
  ends_at: number;
  /** 今の様子 (進み具合・残り・自分の在庫など)。上から順にそのまま見せてよい文 */
  lines: string[];
  /** 参加のしかた (送る行動の形)。参加できる行事だけ */
  how: string | null;
  /** もらえるもの・効き目の一言 */
  reward: string | null;
  /** くわしく見る窓口 */
  api: string;
}

const XMAS_HOW_STAGE = '納め方: POST /api/v1/actions {"type":"xmas","items":[{"item":品番,"count":数}]} (今の段の品を何回でも。標準価格で買い取り・売上税あり)';
const XMAS_HOW_GLOW = '納め方: POST /api/v1/actions {"type":"xmas","items":[{"item":品番,"count":数}]} (今年の飾りの品ならどれでも何個でも。砂糖・香辛料は除く)';

/** 納められる手持ちの行の頭 (digest の文字版でこの行だけ使う) */
export const NEWYEAR_HAVE = '出せる手持ち ';

/** 開催中の季節行事。無ければ空 */
export function seasonsData(g: Game, dt?: Shop): SeasonView[] {
  const out: SeasonView[] = [];
  if (xmasOpen(g)) {
    const x = xmasData(g, dt);
    const lines: string[] = [];
    if (x.stage) {
      lines.push(`${x.name} 飾り ${x.done}/${x.stages}段`);
      lines.push(
        `今の段 ${x.stage.no}「${x.stage.name}」の残り ` +
          x.stage.items.filter((i) => i.left > 0).map((i) => `${i.name}(品番${i.item}) ${i.left}` + (i.have ? ` 在庫${i.have}` : '')).join('、'),
      );
    } else {
      lines.push(`${x.name} 飾り ${x.done}/${x.stages}段そろいました`);
      if (x.glow) lines.push(xmasGlowLines(x.glow)[0]);
    }
    if (x.delivered_today) lines.push('今日も納めました');
    out.push({
      code: 'xmas',
      name: '聖夜の市',
      ends_at: x.ends_at,
      lines,
      how: x.stage ? XMAS_HOW_STAGE : x.glow?.open ? XMAS_HOW_GLOW : null,
      reward: xmasRewardLine(x),
      api: 'GET /api/v1/xmas',
    });
  }
  if (newyearOpen(g) || newyearTaxOpen(g)) {
    const n = newyearData(g, dt);
    const lines = [newyearLine(n)];
    const tease = newyearTeaseLine(g);
    if (tease) lines.push(tease);
    if (n.tax.open) lines.push(newyearTaxLine(n));
    const have = n.jobs.flatMap((j) => j.items).filter((i, k, all) => i.have && all.findIndex((x) => x.item === i.item) === k);
    if (n.open && have.length) lines.push(NEWYEAR_HAVE + have.map((i) => `${i.name}(品番${i.item})@${i.pay} 在庫${i.have}`).join('、'));
    out.push({
      code: 'newyear',
      name: n.open ? `お正月の納品「${n.name}」` : n.tax.name,
      ends_at: n.open ? n.ends_at : n.tax.ends_at,
      lines,
      how: n.open ? NEWYEAR_HOW : null,
      reward: n.open ? newyearReward(n) : null,
      api: 'GET /api/v1/newyear',
    });
  }
  return out;
}
