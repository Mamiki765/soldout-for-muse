// SOLD OUT for Muse — 2.13.0 家具カタログの中身の並べ替えに合わせた、引換券への置き換え (リカさん 2026-12-14)。
// 並べ替えの日に店が持っていたカタログを、冊ごとに1冊まで家具カタログ引換券に替える。引換券1枚で好きなカタログ1冊と引き換えられる
// (時間0)。2冊目以降はそのまま残す (冊の品番は変わらないので、新しい中身のカタログとして使える)。
// 棚に並べている冊は、替えると棚が売り切れになる最後の1冊は替えない (リカさん 12/14「売り切れ判定はさせないこと」。売り物として残す)。
// 1店1回 (CATALOG_SWAP_KEY に流した日時)。カタログの買取募集は、中身が変わって出した店の思っていた品ではなくなるので、締めて預かり金を返す。
// This program is free software under the GNU GPL v2 or later. See LICENSE.

import type { Game } from '../engine/game.js';
import { closeOrder, orders } from '../engine/orders.js';
import type { Shop } from '../engine/types.js';
import { CATALOG_ITEMS, CATALOG_TICKET } from './furniture.js';

/** 置き換えた印 (店の user に流した日時の ISO 文字列) */
export const CATALOG_SWAP_KEY = '_catalog_swap';

export interface CatalogSwapRow {
  shop: number;
  shopname: string;
  /** 引換券に替えたカタログの品番 (冊ごとに1冊) */
  catalogs: number[];
  /** 渡した引換券の枚数 (= catalogs の数) */
  tickets: number;
  /** 棚に並べていて最後の1冊なので替えなかったカタログの品番 */
  on_shelf: number[];
}

export interface CatalogSwapResult {
  shops: CatalogSwapRow[];
  /** 締めたカタログの買取募集 */
  orders: { id: number; shop: number; item: number }[];
}

const isCatalog = (no: number) => (CATALOG_ITEMS as readonly number[]).includes(no);

/** 持っている間ずっと出す一言 (digest の注意・GET /api/v1/home)。持っていなければ null */
export function catalogTicketNote(g: Game, dt: Shop): string | null {
  const n = dt.item[CATALOG_TICKET - 1] ?? 0;
  if (n <= 0) return null;
  return `${g.items[CATALOG_TICKET].name}が${n}${g.items[CATALOG_TICKET].scale}あります。1${g.items[CATALOG_TICKET].scale}で好きな家具カタログ1冊と引き換えられます (時間0、使い方は GET /api/v1/items/${CATALOG_TICKET})。` +
    '家具を作るときにその家具のカタログが無ければ、引換券が自動でそのカタログに替わります';
}

/** 棚に並べている品か */
const onShelf = (dt: Shop, no: number) => dt.showcase.some((x, i) => i < dt.showcasecount && x === no);
/** 引換券に替えてよい冊: 持っていて、棚に並べているなら替えたあとも1冊残る (棚を売り切れにしない) */
const swappable = (dt: Shop, no: number) => (dt.item[no - 1] ?? 0) > (onShelf(dt, no) ? 1 : 0);

/** 置き換えの相手: 営業中 (改装中も含む)・まだ置き換えていない・カタログを1冊でも持っている店 */
function targets(g: Game): Shop[] {
  return g.allShops.filter((dt) => dt.status && !dt.user[CATALOG_SWAP_KEY] && CATALOG_ITEMS.some((no) => (dt.item[no - 1] ?? 0) > 0));
}

/**
 * 店が持っているカタログを、冊ごとに1冊まで引換券に替える。dryRun なら相手だけ返して何も変えない。
 * 先にカタログの買取募集を締める (届いていた分は倉庫に入るので、そのあとで数える)
 */
export function swapCatalogs(g: Game, dryRun = false): CatalogSwapResult {
  const closing = orders(g).filter((o) => isCatalog(o.item));
  const closed = closing.map((o) => ({ id: o.id, shop: o.shop, item: o.item }));
  if (!dryRun) {
    for (const o of closing) closeOrder(g, o, g.shopById(o.shop), '締めました (家具カタログの中身を並べ替えたため。預かり金はお返しします)');
  }
  const rows: CatalogSwapRow[] = [];
  for (const dt of targets(g)) {
    const catalogs = CATALOG_ITEMS.filter((no) => swappable(dt, no));
    const kept = CATALOG_ITEMS.filter((no) => (dt.item[no - 1] ?? 0) > 0 && !swappable(dt, no));
    if (!dryRun) {
      for (const no of catalogs) dt.item[no - 1]--;
      dt.item[CATALOG_TICKET - 1] = (dt.item[CATALOG_TICKET - 1] ?? 0) + catalogs.length;
      dt.user[CATALOG_SWAP_KEY] = new Date(g.now * 1000).toISOString();
      if (!catalogs.length) {
        g.writeLog(1, dt.id, 0, `家具カタログの中身を並べ替えました。棚に並べている${kept.map((no) => g.items[no].name).join('・')}は売り物なので、そのまま残しています (新しい中身のカタログとして使えます)。もう作った家具はそのままです`);
        rows.push({ shop: dt.id, shopname: dt.shopname, catalogs, tickets: 0, on_shelf: kept });
        continue;
      }
      const names = catalogs.map((no) => g.items[no].name).join('・');
      g.writeLog(1, dt.id, 0,
        `家具カタログの中身を並べ替えました。持っていた${names}を、冊ごとに1冊ずつ${g.items[CATALOG_TICKET].name}${catalogs.length}${g.items[CATALOG_TICKET].scale}に替えました。` +
          `1${g.items[CATALOG_TICKET].scale}で好きなカタログ1冊と引き換えられます (時間0、期限なし、GET /api/v1/items/${CATALOG_TICKET})。元の冊のままがよければ同じ冊と引き換えれば元どおりです。` +
          '家具を作るときにカタログが無ければ、引換券が自動で替わります。もう作った家具はそのままです' +
          (kept.length ? ` (棚に並べている${kept.map((no) => g.items[no].name).join('・')}は売り物なので、そのまま残しています)` : ''));
    }
    rows.push({ shop: dt.id, shopname: dt.shopname, catalogs, tickets: catalogs.length, on_shelf: kept });
  }
  return { shops: rows, orders: closed };
}
