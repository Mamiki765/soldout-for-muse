// SOLD OUT for Muse — 送られてきた品番・品名の読み方
// This program is free software under the GNU GPL v2 or later. See LICENSE.

import { BASE_ITEMS, isPublicItem, itemVisibility, MAX_ITEM } from '../data/catalog.js';
import { GameError } from '../engine/game.js';
import { FIND_MAX_ITEMS } from './find.js';
import { HttpError } from './http.js';
import * as v from './views.js';

/** API の入力で受け付ける旧商品名。商品一覧には正式名だけを出す。 */
export const LEGACY_ITEM_NAMES = new Map([
  ['タイムシガレット', 'タイムシガレット（ココア味）'],
  ['『調香の手引き』', '調香の手引き'],
  ['『乳菓のレシピ』', '乳菓のレシピ'],
]);

/**
 * 名前の変わった使い方の旧名 → 今の名前 (品番ごと)。旧名で保存している Muse のために、行動 use の入口で1回だけ読み替える。
 * 2.30.0: 本職より出来高の少ない作り方に（簡易）を付けた
 */
export const LEGACY_USE_NAMES: Readonly<Record<number, Readonly<Record<string, string>>>> = {
  21: { '精鋼板を作成する': '精鋼板を作成する（簡易）' },
  22: { '精鋼板を作成する': '精鋼板を作成する（簡易）' },
  66: { 'ミスリル線を作成する': 'ミスリル線を作成する（簡易）' },
};

/** 商品名 (または商品コード) から品番 */
export function itemByName(nameIn: string): number {
  // 倉庫の表示から名前を写すと「★」(大事なもの) が付いてくることがあるので外して読む (2.0.0)
  const name = nameIn.replace(/^[★☆]\s*/, '');
  const canonicalName = LEGACY_ITEM_NAMES.get(name) ?? name;
  for (let no = 1; no <= MAX_ITEM; no++) {
    const it = BASE_ITEMS[no];
    if (it && (it.name === canonicalName || it.code === name) && isPublicItem(no)) return no;
  }
  throw new GameError(`「${name}」という商品はありません。品番か、GET /api/v1/items の名前で書いてください`);
}

/** 行動の欄に書かれた値が、品番 (数字) ではなく品名か */
export function isItemName(x: unknown): x is string {
  return typeof x === 'string' && x.trim() !== '' && !Number.isFinite(Number(x));
}

/** 行動の欄の「品番か品名」を品番に。小数は切り捨て、数として読めなければ NaN */
export function itemRef(x: unknown): number {
  return isItemName(x) ? itemByName(x.trim()) : Math.trunc(Number(x));
}

/**
 * 一覧を品で絞る item の読み方: 品番か品名、カンマで何品でも (2.18.0)。書いていなければ undefined (絞らない)。
 * 前は品番1つしか読めず、品名や「1,2」だと黙って全部を返していた。品番の数字は、無い品でも前と同じく「0件」にする
 */
export function itemFilter(raw: string | null): ReadonlySet<number> | undefined {
  const keys = (raw ?? '').split(',').map((x) => x.trim()).filter(Boolean);
  if (!keys.length || keys.every((k) => k === '0')) return undefined;
  return new Set(keys.map((k) => (/^\d+$/.test(k) ? Number(k) : knownItem(k))));
}

/** 品番か品名から品番。無い品・まだ出ていない品は 404 */
export function knownItem(key: string): number {
  const no = v.findItem(key);
  if (no === undefined || itemVisibility(no) === 'teaser') throw new HttpError(404, `そんなアイテムはないです。(${key})`);
  return no;
}

/** /find の item: 「品番か品名」か「品番か品名:買う数」をカンマで。同じ品は1つにまとめ、数は足す */
export function findAsks(raw: string | null): { item: number; want?: number }[] {
  const keys = (raw ?? '').split(/[,、]/).map((x) => x.trim()).filter(Boolean);
  if (!keys.length) throw new HttpError(400, 'item に品番か品名を書いてください。例 ?item=31,45 (買える所を全部)、?item=31:50 (50個そろう所まで)、?for=home (固定家具に足りない品)');
  const asks = new Map<number, number | undefined>();
  for (const key of keys) {
    const [name, count, ...more] = key.split(/[:：]/).map((x) => x.trim());
    const item = knownItem(name);
    if (count === undefined) {
      if (!asks.has(item)) asks.set(item, undefined);
      continue;
    }
    const want = /^\d{1,9}$/.test(count) ? Number(count) : 0;
    if (more.length || !want) throw new HttpError(400, `買う数は1以上の数字で書いてください (${key})。例 ?item=31:50`);
    asks.set(item, (asks.get(item) ?? 0) + want);
  }
  if (asks.size > FIND_MAX_ITEMS) throw new HttpError(400, `item は${FIND_MAX_ITEMS}品までです`);
  return [...asks].map(([item, want]) => ({ item, ...(want === undefined ? {} : { want }) }));
}
