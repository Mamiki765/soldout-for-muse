// SOLD OUT for Muse — 街の保存を分けた形 (2.0.1)。
// 前は街 (World) をまるごと JSON 1 行 (world 表) にして、保存のたびに書き直していた。
// いまは「部品ごとに 1 行」「店ごとに 1 行」「店の決算の明細ごとに 1 行」「募集ごとに 1 行」に分け、
// 前に書いた中身と違う行だけを書く。メモリの World の形とゲームの計算は変えない。
// This program is free software under the GNU GPL v2 or later. See LICENSE.

import type { DatabaseSync } from 'node:sqlite';
import type { BuyOrder, CostReport, Shop, World } from './engine/types.js';

/** 分けた形で保存しているかの印 (settings) */
export const WORLD_FORMAT_SETTING = 'world_format';
export const WORLD_FORMAT_SPLIT = 'split';

/** head 以外に 1 行ずつ持つ街の部品 (どれも大きいか、よく変わるもの) */
const PART_KEYS = ['wholestore', 'mstat', 'periodLog', 'resale'] as const;
/** World にあって head に入れないもの */
const NOT_HEAD = new Set<string>(['shops', 'orders', ...PART_KEYS]);
/** 店の JSON に入れないもの (保存しない値と、別の表に持つ値) */
const NOT_SHOP = new Set<string>(['housingRanks', 'likes', 'point', 'status', 'costreports']);
/** head に置く「募集の一覧があった」印。空の一覧と、一覧が無いのを区別する */
const HAS_ORDERS = '_orders';

export const WORLD_SPLIT_SCHEMA = `
  CREATE TABLE IF NOT EXISTS world_parts (key TEXT PRIMARY KEY, json TEXT NOT NULL, saved_at INTEGER NOT NULL);
  CREATE TABLE IF NOT EXISTS world_shops (id INTEGER PRIMARY KEY, pos INTEGER NOT NULL, json TEXT NOT NULL, saved_at INTEGER NOT NULL);
  CREATE TABLE IF NOT EXISTS world_shop_reports (shop_id INTEGER PRIMARY KEY, json TEXT NOT NULL, saved_at INTEGER NOT NULL);
  CREATE TABLE IF NOT EXISTS world_orders (id INTEGER PRIMARY KEY, shop_id INTEGER NOT NULL, json TEXT NOT NULL, saved_at INTEGER NOT NULL);
  CREATE INDEX IF NOT EXISTS world_orders_shop ON world_orders(shop_id);
  DROP VIEW IF EXISTS world_json;
  -- 確認スクリプト用。前と同じ JSON 1 行に組み立てて返す (書き込みはしない)
  CREATE VIEW world_json AS SELECT json_set(
    json_remove((SELECT json FROM world_parts WHERE key = 'head'), '$._orders'),
    '$.shops', json((SELECT json_group_array(json(j)) FROM (
                SELECT CASE WHEN r.json IS NULL THEN s.json ELSE json_set(s.json, '$.costreports', json(r.json)) END AS j
                FROM world_shops s LEFT JOIN world_shop_reports r ON r.shop_id = s.id ORDER BY s.pos))),
    '$.orders', json((SELECT json_group_array(json(json)) FROM (SELECT json FROM world_orders ORDER BY id))),
    '$.wholestore', json((SELECT json FROM world_parts WHERE key = 'wholestore')),
    '$.mstat', json((SELECT json FROM world_parts WHERE key = 'mstat')),
    '$.periodLog', json((SELECT json FROM world_parts WHERE key = 'periodLog')),
    '$.resale', json((SELECT json FROM world_parts WHERE key = 'resale'))
  ) AS json;
`;

/** 行の鍵 → 書いた中身。店は並び順も比べるので "pos\\njson" */
type Rows = Map<string, string>;

const shopJson = (s: Shop) => JSON.stringify(s, (k, v) => (NOT_SHOP.has(k) ? undefined : v));

/** メモリの街を行に分ける (営業中の店だけ。閉店処理済みの店は書かない) */
export function splitWorld(w: World): Rows {
  const rows: Rows = new Map();
  const head: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(w)) if (!NOT_HEAD.has(k)) head[k] = v;
  if (Array.isArray(w.orders)) head[HAS_ORDERS] = true;
  rows.set('p:head', JSON.stringify(head));
  for (const k of PART_KEYS) if (w[k] !== undefined) rows.set('p:' + k, JSON.stringify(w[k]));
  let pos = 0;
  for (const s of w.shops) {
    if (!s.status) continue;
    rows.set('s:' + s.id, pos++ + '\n' + shopJson(s));
    if (s.costreports !== undefined) rows.set('r:' + s.id, JSON.stringify(s.costreports));
  }
  for (const o of w.orders ?? []) rows.set('o:' + o.id, o.shop + '\n' + JSON.stringify(o));
  return rows;
}

/**
 * 前に書いた行 (written) と比べて、違う行だけ書き、無くなった行を消す。
 * トランザクションの中で呼ぶ。書いた結果 (次の比べる相手) を返す。written は変えない (失敗したら前のまま使う)
 */
export function writeWorldRows(db: DatabaseSync, w: World, written: Rows, now: number): Rows {
  const rows = splitWorld(w);
  const put = {
    p: db.prepare('INSERT INTO world_parts(key,json,saved_at) VALUES(?,?,?) ON CONFLICT(key) DO UPDATE SET json=excluded.json, saved_at=excluded.saved_at'),
    s: db.prepare('INSERT INTO world_shops(id,pos,json,saved_at) VALUES(?,?,?,?) ON CONFLICT(id) DO UPDATE SET pos=excluded.pos, json=excluded.json, saved_at=excluded.saved_at'),
    r: db.prepare('INSERT INTO world_shop_reports(shop_id,json,saved_at) VALUES(?,?,?) ON CONFLICT(shop_id) DO UPDATE SET json=excluded.json, saved_at=excluded.saved_at'),
    o: db.prepare('INSERT INTO world_orders(id,shop_id,json,saved_at) VALUES(?,?,?,?) ON CONFLICT(id) DO UPDATE SET shop_id=excluded.shop_id, json=excluded.json, saved_at=excluded.saved_at'),
  };
  const del = {
    p: db.prepare('DELETE FROM world_parts WHERE key = ?'),
    s: db.prepare('DELETE FROM world_shops WHERE id = ?'),
    r: db.prepare('DELETE FROM world_shop_reports WHERE shop_id = ?'),
    o: db.prepare('DELETE FROM world_orders WHERE id = ?'),
  };
  for (const [key, value] of rows) {
    if (written.get(key) === value) continue;
    const kind = key[0] as 'p' | 's' | 'r' | 'o';
    const id = key.slice(2);
    if (kind === 'p') put.p.run(id, value, now);
    else if (kind === 'r') put.r.run(Number(id), value, now);
    else {
      const cut = value.indexOf('\n');
      const lead = Number(value.slice(0, cut));
      const json = value.slice(cut + 1);
      if (kind === 's') put.s.run(Number(id), lead, json, now);
      else put.o.run(Number(id), lead, json, now);
    }
  }
  for (const key of written.keys()) {
    if (rows.has(key)) continue;
    const kind = key[0] as 'p' | 's' | 'r' | 'o';
    const id = key.slice(2);
    del[kind].run(kind === 'p' ? id : Number(id));
  }
  return rows;
}

/** 保存してある行を読んで街に組み立てる。行がひとつも無ければ undefined。rows には読んだ中身 (次の比べる相手) を入れる */
export function readWorldRows(db: DatabaseSync, rows: Rows): World | undefined {
  rows.clear();
  const parts = db.prepare('SELECT key, json FROM world_parts').all() as { key: string; json: string }[];
  const head = parts.find((p) => p.key === 'head');
  if (!head) return undefined;
  const w = JSON.parse(head.json) as World & { [HAS_ORDERS]?: boolean };
  const hasOrders = !!w[HAS_ORDERS];
  delete w[HAS_ORDERS];
  for (const p of parts) {
    rows.set('p:' + p.key, p.json);
    if (p.key !== 'head') (w as unknown as Record<string, unknown>)[p.key] = JSON.parse(p.json);
  }
  const reports = new Map<number, string>();
  for (const r of db.prepare('SELECT shop_id, json FROM world_shop_reports').all() as { shop_id: number; json: string }[]) {
    reports.set(r.shop_id, r.json);
    rows.set('r:' + r.shop_id, r.json);
  }
  w.shops = [];
  for (const s of db.prepare('SELECT id, pos, json FROM world_shops ORDER BY pos, id').all() as { id: number; pos: number; json: string }[]) {
    rows.set('s:' + s.id, s.pos + '\n' + s.json);
    const shop = JSON.parse(s.json) as Shop;
    const r = reports.get(s.id);
    if (r !== undefined) shop.costreports = JSON.parse(r) as CostReport[];
    w.shops.push(shop);
  }
  const orders: BuyOrder[] = [];
  for (const o of db.prepare('SELECT id, shop_id, json FROM world_orders ORDER BY id').all() as { id: number; shop_id: number; json: string }[]) {
    rows.set('o:' + o.id, o.shop_id + '\n' + o.json);
    orders.push(JSON.parse(o.json) as BuyOrder);
  }
  if (hasOrders || orders.length) w.orders = orders;
  return w;
}

/** 前の形 (world 表の JSON 1 行) を読む。表か行が無ければ undefined */
export function readLegacyWorldJson(db: DatabaseSync, table = 'world'): string | undefined {
  const t = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?").get(table);
  if (!t) return undefined;
  const row = db.prepare(`SELECT json FROM ${table} WHERE id = 1`).get() as { json: string } | undefined;
  return row?.json;
}
