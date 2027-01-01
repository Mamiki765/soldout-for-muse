// SOLD OUT for Muse — お部屋めぐりと「あしあと」(2.22.0)。
// ほかの店の部屋を1軒開くと、店の名前があしあととして残る。部屋の主と、そのマスターだけが見られる。
// 同じ部屋には1期に1回。軒数の上限は無い (飾った部屋だけの一覧があるので、空の部屋まで回らなくて済む。12/24 リカさん)。
// ごほうびは付けない (見るためでなく稼ぐために回ることになるため)。お返しも要らない。感想は郵便で送る (一言の欄は作らない)。
// This program is free software under the GNU GPL v2 or later. See LICENSE.

import type { Game } from '../engine/game.js';
import type { Owner, Store } from '../store.js';
import { displayedFurniture } from './furniture.js';
import { readSaved } from './free-layout.js';

/** あしあとが残る長さ (秒)。郵便箱の手紙と同じ30日 */
export const VISIT_KEEP_SECONDS = 30 * 86400;
/** 自分の部屋に出す件数 (新しい順) */
export const VISITORS_SHOWN = 10;
/** お部屋めぐりの1ページの店の数と、1店に出す家具の名前の数 */
export const ROOMS_PER_PAGE = 10;
export const ROOM_NAMES_SHOWN = 3;

export interface Footprint {
  /** 今回の訪問で新しく残したか (同じ部屋には1期に1回なので、2回目からは false) */
  left: boolean;
}

export interface Visitor {
  som: string;
  owner_name: string;
  /** 今の店名 (閉店中なら null) */
  shop: string | null;
  at: number;
}

export type RoomSort = 'count' | 'new';

export class Visits {
  constructor(private readonly store: Store) {
    store.db.exec(`
      CREATE TABLE IF NOT EXISTS home_visits (
        host TEXT NOT NULL, guest TEXT NOT NULL, period INTEGER NOT NULL, at INTEGER NOT NULL,
        PRIMARY KEY (host, guest, period)
      );
      CREATE INDEX IF NOT EXISTS home_visits_at ON home_visits(at);
      CREATE TABLE IF NOT EXISTS home_visit_seen (som TEXT PRIMARY KEY, period INTEGER NOT NULL);
    `);
  }

  private get db() {
    return this.store.db;
  }

  /** guest が host の部屋を開いた。自分の部屋と閉店中の店には付けない (null) */
  visit(g: Game, host: Owner, guest: Owner): Footprint | null {
    if (host.som === guest.som || host.shop_id === null || !g.shopById(host.shop_id)) return null;
    this.db.prepare('DELETE FROM home_visits WHERE at < ?').run(g.now - VISIT_KEEP_SECONDS);
    const r = this.db.prepare('INSERT OR IGNORE INTO home_visits(host, guest, period, at) VALUES(?,?,?,?)').run(host.som, guest.som, g.periodAt(g.now), g.now);
    return { left: Number(r.changes) > 0 };
  }

  /** 部屋に来た店 (新しい順)。手紙の受け取りを止めた相手は出さない */
  visitors(g: Game, som: string): Visitor[] {
    const rows = this.db.prepare(`SELECT v.guest, v.at FROM home_visits v
      WHERE v.host = ? AND v.at >= ? AND v.guest NOT IN (SELECT blocked FROM mail_blocks WHERE som = ?)
      ORDER BY v.at DESC, v.guest LIMIT ?`).all(som, g.now - VISIT_KEEP_SECONDS, som, VISITORS_SHOWN) as { guest: string; at: number }[];
    return rows.flatMap((r) => {
      const ow = this.store.ownerBySom(r.guest);
      if (!ow) return [];
      return [{ som: ow.som, owner_name: ow.display_name, shop: (ow.shop_id !== null && g.shopById(ow.shop_id)?.shopname) || null, at: r.at }];
    });
  }

  /** 前の期に来た店の数 (digest の1行)。今期に自分の部屋を開いていたら 0 */
  newVisitors(g: Game, som: string): number {
    const period = g.periodAt(g.now);
    const seen = this.db.prepare('SELECT period FROM home_visit_seen WHERE som = ?').get(som) as { period: number } | undefined;
    if (seen && seen.period >= period) return 0;
    return (this.db.prepare(`SELECT COUNT(*) AS n FROM home_visits
      WHERE host = ? AND period = ? AND guest NOT IN (SELECT blocked FROM mail_blocks WHERE som = ?)`).get(som, period - 1, som) as { n: number }).n;
  }

  /** 自分の部屋を開いた (digest の1行を消す)。出ていないときは何も書かない */
  markSeen(g: Game, som: string): void {
    if (!this.newVisitors(g, som)) return;
    this.db.prepare('INSERT INTO home_visit_seen(som, period) VALUES(?,?) ON CONFLICT(som) DO UPDATE SET period = excluded.period').run(som, g.periodAt(g.now));
  }

  /** 陳列中の家具だけを店主別に集める。自由配置では、配置図にあるだけでなく、完成・所持していることも必要。 */
  private shownDesigns(now: number, freeLayout: boolean): Map<string, string[]> {
    const free = new Map<string, Set<string>>();
    if (freeLayout) {
      const layouts = this.db.prepare("SELECT som, json FROM home_layouts WHERE mode = 'free'").all() as { som: string; json: string }[];
      for (const r of layouts) free.set(r.som, new Set(Object.keys(readSaved(r.json).places)));
    }
    // 標準の枠に無い家具は、自由配置を使っている店の分だけ候補にする。収納を街じゅうから読み出さない。
    const alsoFree = free.size ? " OR som IN (SELECT som FROM home_layouts WHERE mode = 'free')" : '';
    const items = this.db.prepare(`SELECT som, design FROM home_items WHERE ready_at <= ? AND (slot IS NOT NULL${alsoFree})`).all(now) as { som: string; design: string }[];
    const shown = new Map<string, string[]>();
    for (const r of items) {
      const places = free.get(r.som);
      if (places && !places.has(r.design)) continue;
      const list = shown.get(r.som);
      if (list) list.push(r.design);
      else shown.set(r.som, [r.design]);
    }
    return shown;
  }

  /**
   * お部屋めぐりの一覧。部屋に出ている自由家具を、家具 (作ったもの・いいね家具) と配布品に分けて数え、両方0の店と閉店中の店は載せない。
   * 並び (12/24 リカさん): 家具の多い順 → 模様替えの新しい順 → 配布品の多い順。
   * 模様替えは日にちで比べる (秒で比べると同じになることがほぼ無く、配布品の数が効かないため)。
   */
  rooms(g: Game, o: { sort: RoomSort; page: number; freeLayout: boolean }) {
    const day = (t: number) => Math.floor((t + g.config.tzOffset) / 86400);
    const shown = this.shownDesigns(g.now, o.freeLayout);
    // 家具を出した店だけ。店主が多くても、毎回一軒ずつプロフィールを取りに行かない。
    const owners = this.db.prepare(`SELECT o.som, o.display_name, o.shop_id, r.decorated_at
      FROM owners o LEFT JOIN home_rooms r ON r.som = o.som
      WHERE o.som IN (SELECT value FROM json_each(?)) AND o.shop_id IS NOT NULL`).all(JSON.stringify([...shown.keys()])) as {
        som: string; display_name: string; shop_id: number; decorated_at: number | null;
      }[];
    const all = owners.flatMap((ow) => {
      const designs = shown.get(ow.som);
      if (!designs) return [];
      const shop = g.shopById(ow.shop_id);
      if (!shop) return [];
      const { made, gifts } = displayedFurniture(designs);
      if (!made.length && !gifts.length) return [];
      return [{
        som: ow.som, owner_name: ow.display_name, shop: shop.shopname, made: made.length, gifts: gifts.length,
        items: [...made, ...gifts].slice(0, ROOM_NAMES_SHOWN),
        /** 最後に家具を置いた・動かした・しまった時刻。記録が無ければ null */
        decorated_at: ow.decorated_at || null,
      }];
    });
    const at = (r: (typeof all)[number]) => r.decorated_at ?? 0;
    const tie = (a: (typeof all)[number], b: (typeof all)[number]) => at(b) - at(a) || (a.som < b.som ? -1 : 1);
    all.sort(o.sort === 'new' ? tie : (a, b) => b.made - a.made || day(at(b)) - day(at(a)) || b.gifts - a.gifts || tie(a, b));
    const pages = Math.max(1, Math.ceil(all.length / ROOMS_PER_PAGE));
    const page = Math.min(o.page, pages);
    return { total: all.length, page, pages, sort: o.sort, rooms: all.slice((page - 1) * ROOMS_PER_PAGE, page * ROOMS_PER_PAGE) };
  }
}

export type RoomsData = ReturnType<Visits['rooms']>;

const md = (t: number) => {
  const d = new Date((t + 9 * 3600) * 1000);
  return `${d.getUTCMonth() + 1}/${d.getUTCDate()}`;
};

export function roomsText(d: RoomsData): string {
  const head = `お部屋めぐり ${d.total}店 (${d.sort === 'new' ? '模様替えの新しい順' : '家具の多い順'}) ${d.page}/${d.pages}ページ`;
  if (!d.total) return head + '\n自由家具を飾っている部屋は、まだありません\n';
  const more = d.page < d.pages ? ` 続き ?${d.sort === 'new' ? 'sort=new&' : ''}page=${d.page + 1}` : '';
  return [
    head,
    ...d.rooms.map((r) => `${r.som} ${r.shop} 家具${r.made}・配布品${r.gifts} ${r.items.join('・')}${r.made + r.gifts > r.items.length ? ' ほか' : ''}${r.decorated_at ? ` ${md(r.decorated_at)}模様替え` : ''}`),
    `部屋を見る: GET /api/v1/home/${d.rooms[0].som} (あしあとが残ります。お返しは要りません)${more}`,
  ].join('\n') + '\n';
}

/** ほかの店の部屋の返事に添える1行 */
export function footprintLine(f: Footprint): string {
  return f.left
    ? 'あしあとを残しました。気に入ったら、郵便で感想を送ると喜ばれます (POST /api/v1/mail)'
    : '今期のあしあとは、もう残してあります';
}

/** 自分の部屋の返事に添える行。来た店が無ければ出さない */
export function visitorsLine(list: Visitor[]): string | null {
  if (!list.length) return null;
  return `部屋に来た店 (新しい順、お返しは要りません): ${list.map((x) => `${md(x.at)} ${x.som} ${x.shop ?? '(閉店中)'}`).join(' / ')}`;
}
