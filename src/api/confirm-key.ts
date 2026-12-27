// SOLD OUT for Muse — やり直せない操作の前に、鍵がいまも正しいかを Muse Party に確かめる (2.23.1)
// This program is free software under the GNU GPL v2 or later. See LICENSE.
//
// 盗まれた鍵で、元に戻せないことをされないため。ふだんの商売 (売買・陳列・作業・納品) は対象にしない。
// ここに足すのは「やり直せない」操作だけ。募集・陳列・部屋・店名・休業・棚の数などは、あとで戻せるので入れない。

import { isPublicItem, MAX_ITEM } from '../data/catalog.js';
import type { Game } from '../engine/game.js';
import type { Shop } from '../engine/types.js';
import { loadUses } from '../engine/use.js';
import type { Owner } from '../store.js';
import { isYes } from './http.js';
import { itemByName } from './item-input.js';

/** 捨てるときに確かめる線 (標準価格、円)。1個がこれ以上の品か、1回に捨てる合計がこれ以上のとき。いらない素材の処分には当たらない額 */
export const TRASH_CONFIRM_PRICE = 10_000;
export const TRASH_CONFIRM_TOTAL = 300_000;

/** 熟練が消える使い方 (転職のススメ・ミュートハンマー)。キーは USE_FUNCS と同じ */
const LOSES_SKILL: ReadonlySet<string> = new Set(['port-exp:_local_1', 'mute-hammer:_local_1']);

/** 品番 (品名でも)。読めなければ 0 (行動そのものが断るので、ここでは確かめない) */
function itemNo(x: unknown): number {
  if (typeof x !== 'string' && typeof x !== 'number') return 0;
  try {
    const no = typeof x === 'string' && x.trim() !== '' && !Number.isFinite(Number(x)) ? itemByName(x.trim()) : Math.trunc(Number(x));
    return no >= 1 && no <= MAX_ITEM ? no : 0;
  } catch {
    return 0;
  }
}

/** やり直せない行動か。type は別名 (discard など) を直したあとの名前。見込みを返すだけの送り方 (confirm なし) は入れない */
export function needsKeyConfirm(g: Game, dt: Shop, type: string, a: Record<string, unknown>): boolean {
  switch (type) {
    case 'close':
      return a.confirm === 'closeshop';
    case 'move':
      return true;
    case 'unkeep':
      return itemNo(a.item) > 0;
    case 'trash': {
      const no = itemNo(a.item);
      if (!no) return false;
      const have = dt.item[no - 1] ?? 0;
      const count = Math.min(have, a.count === 'max' || a.count === 'all' ? have : Math.trunc(Number(a.count)));
      if (!(count > 0)) return false;
      const price = g.items[no].price;
      return price >= TRASH_CONFIRM_PRICE || price * count >= TRASH_CONFIRM_TOTAL;
    }
    case 'use': {
      const no = itemNo(a.item);
      if (!no || !isYes(a.confirm) || !(isPublicItem(no) || dt.item[no - 1] > 0)) return false;
      return loadUses(g, no).some((u) => LOSES_SKILL.has(`${u.itemcode}:${u.result.function}`));
    }
    default:
      return false;
  }
}

/** 店主の画像の種類と、いまの画像の欄 */
const IMAGE_FIELD = { icon: 'icon_file', card: 'card_file', fairy: 'fairy_file', chara: 'chara_file', partner: 'partner_file' } as const;

/** /profile/… で、いまある画像を差し替える・外すか (前の画像は1日ほどで消え、店の側からは戻せない)。初めての登録は入れない */
export function losesImage(ow: Owner, path: string, body?: Record<string, unknown>): boolean {
  const kind = path.slice('/profile/'.length);
  if (!Object.hasOwn(IMAGE_FIELD, kind) || (body && body.image_base64 === undefined)) return false;
  return !!ow[IMAGE_FIELD[kind as keyof typeof IMAGE_FIELD]];
}
