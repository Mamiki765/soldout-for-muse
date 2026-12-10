import type { Game } from '../engine/game.js';
import type { Shop } from '../engine/types.js';
import { emptySupplies, type AdvChar, type Supplies, type Stock } from './types.js';

export const supplyKinds = ['potion', 'ether', 'food'] as const;

export function returnStock(g: Game, dt: Shop, c: AdvChar, stock: Stock): void {
  for (const [key, count] of Object.entries(stock)) {
    const no = +key;
    if (!count) continue;
    const room = Math.max(0, g.items[no].limit - dt.item[no - 1]);
    const add = Math.min(room, count);
    dt.item[no - 1] += add;
    if (add < count) c.carried[no] = (c.carried[no] ?? 0) + count - add;
  }
}

export function packSupplies(g: Game, dt: Shop, c: AdvChar): Supplies {
  const held = c.carried;
  c.carried = {};
  returnStock(g, dt, c, held);
  const packed = emptySupplies();
  for (const kind of supplyKinds) {
    for (const [key, n] of Object.entries(c.supplies[kind])) {
      const no = +key;
      const count = Math.min(n, dt.item[no - 1]);
      dt.item[no - 1] -= count;
      if (count) packed[kind][no] = count;
    }
  }
  return packed;
}
