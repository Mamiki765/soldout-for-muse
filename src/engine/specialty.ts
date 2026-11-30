// 専門店 (原作 TurnProc の「棚の商品がすべて同じ分類なら人気+10%扱い」)。
// お客の取り合いの計算 (turn.ts) と、店主に見せる表示 (棚に並べたとき・GET /api/v1/me) を同じ判定にする (2.0.0-alpha.1、目安箱 SOLD OUT #14)。
// 空の棚は判定に入れない (原作の TurnProc どおり)。ランキングの札 (views.ts specialtyType) は原作 inc-html-ranking.cgi どおり空の棚があると出ない。
import { CATALOG } from '../data/catalog.js';
import type { Game } from './game.js';
import type { Shop } from './types.js';

export interface Specialty {
  /** 専門店の分類 (item.type)。専門店でなければ 0 */
  type: number;
  /** いちばん多い分類 (並んだら棚番号の若い方)。品が1つもなければ 0 */
  main: number;
  /** main と違う分類の品を置いている棚 (1始まり) */
  off: number[];
  /** 空の棚があるか (ランキングの札は出ない) */
  empty: boolean;
}

export function specialtyOf(g: Game, dt: Shop): Specialty {
  const count = new Map<number, number>();
  const types: number[] = [];
  let empty = false;
  for (let i = 0; i < dt.showcasecount; i++) {
    const no = dt.showcase[i] ?? 0;
    const t = no ? g.items[no]?.type ?? 0 : 0;
    types.push(t);
    if (!t) {
      empty = true;
      continue;
    }
    count.set(t, (count.get(t) ?? 0) + 1);
  }
  let main = 0;
  for (const t of types) if (t && (!main || (count.get(t) ?? 0) > (count.get(main) ?? 0))) main = t;
  const off: number[] = [];
  types.forEach((t, i) => {
    if (t && t !== main) off.push(i + 1);
  });
  return { type: main && !off.length ? main : 0, main, off, empty };
}

const typeName = (t: number): string => CATALOG.itemTypes[t] ?? '';

/** 外している棚の書き方: 「棚3 香油 (原料)」 */
function offText(g: Game, dt: Shop, sp: Specialty): string {
  return sp.off.map((slot) => {
    const it = g.items[dt.showcase[slot - 1]];
    return `棚${slot} ${it.name} (${typeName(it.type)})`;
  }).join('、');
}

/** GET /api/v1/me の棚の見出しに添える1行。品が1つもなければ '' */
export function specialtyLine(g: Game, dt: Shop, sp: Specialty = specialtyOf(g, dt)): string {
  if (!sp.main) return '';
  if (sp.type) {
    return `${typeName(sp.type)}専門店 (お客から人気+10%扱い)` + (sp.empty ? '。空の棚があるので、ランキングの札は出ません' : '');
  }
  return `専門店でない (${typeName(sp.main)}以外の棚: ${offText(g, dt, sp)})。棚が全部同じ分類なら専門店になり、お客から人気+10%扱い`;
}

/** 棚を変えたときに専門店でなくなった・なったことを知らせる1行。変わらなければ null */
export function specialtyChange(g: Game, dt: Shop, before: Specialty): string | null {
  const after = specialtyOf(g, dt);
  if (after.type === before.type) return null;
  if (after.type) return `${typeName(after.type)}専門店になりました (お客から人気+10%扱い)`;
  if (!after.main) return `棚が空になり、${typeName(before.type)}専門店でなくなりました`;
  return `${typeName(before.type)}専門店でなくなりました (${typeName(after.main)}以外の棚: ${offText(g, dt, after)})。棚が全部同じ分類なら専門店に戻ります`;
}
