// SOLD OUT for Muse — 店主が品番ごとに付ける「大事なもの」印。
// This program is free software under the GNU GPL v2 or later. See LICENSE.

import { isPublicItem } from '../data/catalog.js';
import { GameError, type Game } from './game.js';
import type { Shop } from './types.js';

export function isKept(dt: Shop, item: number): boolean {
  return dt.keep?.includes(item) ?? false;
}

export function assertNotKept(g: Game, dt: Shop, item: number, action: string): void {
  if (isKept(dt, item)) {
    throw new GameError(`${g.items[item].name}は大事なもの (★) です。${action}には先に {"type":"unkeep","item":${item}} で外してください`);
  }
}

export function keepList(g: Game, dt: Shop): { item: number; name: string }[] {
  return (dt.keep ?? []).map((item) => ({ item, name: g.items[item].name }));
}

/** itemno 0 なら一覧を返す。棚に並べている品は確認してから下ろす。 */
export function editKeep(g: Game, dt: Shop, itemno: number, remove: boolean, confirm = false): string {
  const messages: string[] = [];
  if (itemno) {
    if (!g.items[itemno] || !isPublicItem(itemno)) throw new GameError('そんなアイテムはないです。');
    const kept = new Set(dt.keep ?? []);
    const name = g.items[itemno].name;
    if (remove) {
      messages.push(kept.delete(itemno) ? `${name}の★を外しました` : `${name}に★は付いていません`);
    } else {
      const slots: number[] = [];
      for (let slot = 0; slot < dt.showcasecount; slot++) {
        if (dt.showcase[slot] === itemno) slots.push(slot);
      }
      const shelf = slots.length ? '棚' + slots.map((slot) => slot + 1).join('・') : '';
      if (shelf && !confirm) {
        throw new GameError(`確認: ${name}が${shelf}に並んでいます。棚から下ろして★を付けますか？`);
      }

      messages.push(kept.has(itemno) ? `${name}にはもう★が付いています` : `${name}に★を付けました`);
      kept.add(itemno);
      for (const slot of slots) {
        dt.showcase[slot] = 0;
        dt.price[slot] = 0;
      }
      if (shelf) messages.push(`${shelf}から${name}を下ろしました`);
    }
    if (kept.size) dt.keep = [...kept].sort((a, b) => a - b);
    else delete dt.keep;
  }
  const list = keepList(g, dt);
  messages.push(list.length ? '大事なもの ' + list.map(({ name }) => '★' + name).join(' / ') : '大事なものはありません');
  return messages.join('。');
}
