// SOLD OUT for Muse — やり直せない操作の前に、鍵がいまも正しいかを Muse Party に確かめる (2.24.0)
// This program is free software under the GNU GPL v2 or later. See LICENSE.
//
// 盗まれた鍵で、元に戻せないことをされないため。ふだんの商売 (売買・陳列・作業・納品) は対象にしない。
// ここに足すのは「やり直せない」操作だけ。募集・陳列・部屋・店名・休業・棚の数などは、あとで戻せるので入れない。

import { MAX_ITEM } from '../data/catalog.js';
import type { Game } from '../engine/game.js';
import type { Shop } from '../engine/types.js';
import { loadUses } from '../engine/use.js';
import { buysFurniture } from '../home/like-furniture.js';
import type { Owner } from '../store.js';
import { HttpError, isYes, scalarNumber } from './http.js';
import { itemByName } from './item-input.js';

/** 捨てるときに確かめる線 (標準価格、円)。1個がこれ以上の品か、1回の送信で捨てる合計がこれ以上になるとき。いらない素材の処分には当たらない額 */
export const TRASH_CONFIRM_PRICE = 10_000;
export const TRASH_CONFIRM_TOTAL = 300_000;

/** 熟練が消える使い方 (転職のススメ・ミュートハンマー)。キーは USE_FUNCS と同じ */
const LOSES_SKILL: ReadonlySet<string> = new Set(['port-exp:_local_1', 'mute-hammer:_local_1']);

/** 品番 (品名でも)。行動の側 (doAction) と同じ読み方。読めなければ 0 (行動そのものが断るので、ここでは確かめない) */
function itemNo(x: unknown): number {
  if (typeof x !== 'string' && typeof x !== 'number' && typeof x !== 'boolean') return 0;
  try {
    const no = typeof x === 'string' && x.trim() !== '' && !Number.isFinite(Number(x)) ? itemByName(x.trim()) : Math.trunc(Number(x));
    return no >= 1 && no <= MAX_ITEM ? no : 0;
  } catch {
    return 0;
  }
}

const isAll = (count: unknown): boolean => count === 'max' || count === 'all';

/** この行動で捨てる分の標準価格の合計 (円)。いまの手持ちで、実際に捨てる数だけ数える */
export function trashValue(g: Game, dt: Shop, type: string, a: Record<string, unknown>): number {
  const no = type === 'trash' ? itemNo(a.item) : 0;
  if (!no) return 0;
  const have = dt.item[no - 1] ?? 0;
  return g.items[no].price * (isAll(a.count) ? have : Math.max(0, Math.min(have, Math.trunc(scalarNumber(a.count)) || 0)));
}

/**
 * やり直せない行動か。その行動をする直前の店の様子で見る。type は別名 (discard など) を直したあとの名前。
 * 見込みを返すだけの送り方 (confirm なし) は入れない。trashed は、同じ送信の中でここまでに捨てた分の合計 (分けて並べても線を抜けないように)
 */
export function needsKeyConfirm(g: Game, dt: Shop, type: string, a: Record<string, unknown>, trashed = 0): boolean {
  switch (type) {
    case 'close':
      return a.confirm === 'closeshop';
    case 'move':
      return true;
    case 'unkeep':
      return itemNo(a.item) > 0;
    case 'likes_buy':
      // いいね家具は値段が大きく、買うと戻せない (2.26.0)。ふだんの買い物 (item) は確かめない
      return buysFurniture(a);
    case 'trash': {
      const value = trashValue(g, dt, type, a);
      return value > 0 && (g.items[itemNo(a.item)].price >= TRASH_CONFIRM_PRICE || trashed + value >= TRASH_CONFIRM_TOTAL);
    }
    case 'use':
      return isYes(a.confirm) && loadUses(g, itemNo(a.item)).some((u) => LOSES_SKILL.has(`${u.itemcode}:${u.result.function}`));
    default:
      return false;
  }
}

/**
 * 送られた行動の一覧に、鍵の確認が要るかもしれないか。始める前に1回だけ聞くための下見なので、多めに見る。
 * 捨てる数は手持ちで切らずに足し、「全部」は、前にほかの行動 (仕入れ・作業など) があれば増えるかもしれないので要るとみなす
 */
export function mayNeedKeyConfirm(g: Game, dt: Shop, list: readonly { type: string; a: Record<string, unknown> }[]): boolean {
  let trashed = 0;
  return list.some(({ type, a }, i) => {
    if (type !== 'trash') return needsKeyConfirm(g, dt, type, a);
    const no = itemNo(a.item);
    if (!no) return false;
    if (isAll(a.count) && list.slice(0, i).some((x) => x.type !== 'trash')) return true;
    trashed += isAll(a.count) ? trashValue(g, dt, type, a) : g.items[no].price * Math.max(0, Math.trunc(scalarNumber(a.count)) || 0);
    return trashed > 0 && (g.items[no].price >= TRASH_CONFIRM_PRICE || trashed >= TRASH_CONFIRM_TOTAL);
  });
}

/** 確かめられなかったので、その操作だけをしなかった、という断り */
export function keyUnconfirmed(wait: number): HttpError {
  return new HttpError(503, `やり直せない操作なので、鍵がいまも正しいかを Muse Party に確かめてから行いますが、いま確かめられませんでした。この操作はまだしていません。${wait}秒以上待ってから、もう一度送ってください`, wait, { error: 'key_unconfirmed', message: 'この操作はまだしていません' });
}

/** 店主の画像の種類と、いまの画像の欄 */
const IMAGE_FIELD = { icon: 'icon_file', card: 'card_file', fairy: 'fairy_file', chara: 'chara_file', partner: 'partner_file' } as const;

/** /profile/… で、いまある画像を差し替える・外すか (前の画像は1日ほどで消え、店の側からは戻せない)。初めての登録は入れない */
export function losesImage(ow: Owner, path: string, body?: Record<string, unknown>): boolean {
  const kind = path.slice('/profile/'.length);
  if (!Object.hasOwn(IMAGE_FIELD, kind) || (body && body.image_base64 === undefined)) return false;
  return !!ow[IMAGE_FIELD[kind as keyof typeof IMAGE_FIELD]];
}
