// SOLD OUT for Muse — いいね家具: 貯めたいいねで、部屋に飾る家具を買う (2.26.0)
// This program is free software under the GNU GPL v2 or later. See LICENSE.

import { type Game, GameError } from '../engine/game.js';
import { spendLikes } from '../engine/likes.js';
import type { Shop } from '../engine/types.js';
import type { Store } from '../store.js';
import { likeFurniture } from './furniture.js';

/** いいね家具の決まり (文字版・観戦画面で共用) */
export const LIKE_FURNITURE_RULE = '部屋に飾る家具です。1店主に1つずつ。買ったあとは取り消せず、いいねは戻りません。';

/** likes_buy のうち、家具を買う送り方か。鍵の確認 (confirm-key.ts) と行動 (actions.ts) で同じ見分け方をする */
export const buysFurniture = (a: Record<string, unknown>): boolean => a.design !== undefined && a.design !== null;

/** GET /likes/shop の furniture 欄。店主ごとに、持っているか・いま買えるかを添える */
export function likeFurnitureData(store: Store, shopId: number, balance: string, staticUrl: string) {
  const som = store.ownerByShop(shopId)?.som;
  const owned = new Set(som ? store.homeItems(som).map((i) => i.design) : []);
  return likeFurniture().map(({ file, ...f }) => ({
    ...f, url: `${staticUrl}/${file}`, owned: owned.has(f.design),
    can_buy: som !== undefined && !owned.has(f.design) && BigInt(balance) >= BigInt(f.likes),
  }));
}

export function likeFurnitureText(rows: ReturnType<typeof likeFurnitureData>): string {
  if (!rows.length) return '';
  return [
    `■ いいね家具 (買う {"type":"likes_buy","design":"家具id"})`,
    LIKE_FURNITURE_RULE,
    ...rows.map((f) => `${f.design} ${f.name} ${f.likes}いいね${f.owned ? ' 持っています' : ''}`),
  ].join('\n') + '\n';
}

/**
 * いいねで家具を1つ買う。いいねの支払いと家具の受け取りは、街の保存と同じトランザクションで確定する。
 * 無料の配布 (g.homeGifts) は持っている店主や見つからない店主を黙って飛ばすので使わない。ここでは払ったのに届かないことが
 * ないよう、入らなければ保存ごと取り消す
 */
export function buyLikeFurniture(g: Game, s: Shop, store: Store, a: Record<string, unknown>): string[] {
  if (a.item !== undefined && a.item !== null) throw new GameError('item (品) と design (家具) は一緒に送れません。どちらか1つにしてください');
  if (a.count !== undefined && a.count !== null && a.count !== 1) throw new GameError('家具は1つずつです。count は書かないか 1 にしてください');
  const f = likeFurniture().find((x) => x.design === a.design);
  if (!f) throw new GameError('その家具はいいねショップにありません。design (家具id) は GET /api/v1/likes/shop の「いいね家具」で確かめてください');
  const som = store.ownerByShop(s.id)?.som;
  if (!som) throw new GameError('店主が見つからないので、家具を届けられません');
  if (store.homeItems(som).some((i) => i.design === f.design)) throw new GameError(`${f.name}はもう持っています (1店主に1つ。いいねは使っていません)`);
  const left = spendLikes(g, s, f.likes, f.name);
  g.pendingWrites.push(() => {
    // ふつうの保存 (App.save) は、残高を書けない店を警告だけで飛ばす。ここでは残高1件と家具1件の両方が書けたときだけ確定する
    const paid = s.likes && store.saveLikes(new Map([[s.id, s.likes]])) === 1;
    if (!paid || store.ownerByShop(s.id)?.som !== som || !store.addHomeItem(som, f.design)) {
      throw new GameError(`${f.name}を届けられなかったので、購入を取り消しました (いいねは使っていません)`);
    }
  });
  const msg = `いいねショップで「${f.name}」を買いました (${f.likes}いいね)`;
  g.writeLog(0, s.id, 0, msg);
  return [`${msg}。部屋の収納に届きました。飾るのは POST /api/v1/home。残り${left}いいね`];
}
