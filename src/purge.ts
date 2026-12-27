// SOLD OUT for Muse — 退会した店主のデータを実際に消す (運営の操作、2026-12-15)。
// 2026-12-15、Party の目安箱で「表示されなくなるだけでなく、実際に削除してほしい」という依頼があった。
// 店じまい・倒産は救済と引き継ぎのために写し (closed_shops) や店主の行を残す作りなので、消すための操作を別に用意する。
// サーバーを止めて実行する。--go が無ければ、消すものの数と残るものを出すだけ (何も書かない)。
// This program is free software under the GNU GPL v2 or later. See LICENSE.

import { existsSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import type { GameConfig } from './config.js';
import { Game, GameError } from './engine/game.js';
import type { World } from './engine/types.js';
import type { Store } from './store.js';
import { readLegacyWorldJson } from './world-split.js';

/** 他の人の文に残る、この店主の店名・名前の置き換え先 */
export const PURGED_SHOP_LABEL = '退会したお店';
export const PURGED_OWNER_LABEL = '退会した店主';
/** 店主の行は番号 (som) を使い回さないために残し、中身だけ空にする。そのときの表示名 */
export const PURGED_OWNER_NAME = '（退会済み）';

export interface PurgeResult {
  som: string;
  shopId: number | null;
  shopname: string | null;
  /** 営業中だった店を、この操作で閉じたか */
  closedNow: boolean;
  /** 表ごとに消した行の数 (dry なら消す見込みの数) */
  deleted: Record<string, number>;
  /** 他の人の文の中で、店名・名前を置き換えた数 */
  rewritten: Record<string, number>;
  /** 消した画像のファイル */
  files: string[];
  /** 消さずに残るもの (返信に書くため) */
  kept: string[];
}

function hasTable(store: Store, name: string): boolean {
  return !!store.db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(name);
}

function count(store: Store, sql: string, ...args: (string | number)[]): number {
  return Number((store.db.prepare(sql).get(...args) as { n: number }).n);
}

/**
 * 店主 som の店とデータを消す。サーバーを止めて実行する。dry なら書かずに見込みだけ返す。
 * - 店が営業中なら、まず閉じる (店じまいと同じ。出していた募集は街から消える)
 * - 店主の行は番号を使い回さないために残し、名前・Party とのつながり・画像の欄を空にする
 * - 他の人の明細・手紙に出てくる店名・名前は「退会したお店」「退会した店主」に置き換える (他の人の文そのものは消さない)
 * - 街全体の集計 (ミューズの樹の育ち・市場の値動き・他店の売上) は切り分けられないので残る
 */
export function purgeOwner(store: Store, config: GameConfig, som: string, now: number, opts: { dry?: boolean; assetsDir?: string } = {}): PurgeResult {
  const owner = store.ownerBySom(som);
  if (!owner) throw new GameError(`店主 ${som} がいません`);
  if (owner.display_name === PURGED_OWNER_NAME && owner.party_owner_id === null && owner.shop_id === null) {
    throw new GameError(`店主 ${som} はもう消してあります`);
  }
  const world = store.loadWorld(now);
  const open = owner.shop_id !== null ? world.shops.find((s) => s.id === owner.shop_id) : undefined;
  // 閉じた店の id と店名 (今の店と、前に閉じた店の写しのぶん全部)
  const archived = store.db.prepare('SELECT shop_id, json FROM closed_shops WHERE som = ?').all(som) as { shop_id: number; json: string }[];
  const shopIds = new Set<number>(archived.map((r) => r.shop_id));
  if (owner.shop_id !== null) shopIds.add(owner.shop_id);
  for (const r of store.db.prepare('SELECT DISTINCT shop_id FROM shop_history WHERE som = ?').all(som) as { shop_id: number }[]) shopIds.add(r.shop_id);
  const names = new Set<string>();
  if (open) names.add(open.shopname);
  for (const r of archived) {
    const s = JSON.parse(r.json) as { shopname?: string };
    if (s.shopname) names.add(s.shopname);
  }
  // 前の店名：決算記録の写し (shop_history) と、街の出来事の改名の行「前が「後」へ改名しました」をさかのぼる
  for (const r of store.db.prepare(`SELECT DISTINCT json_extract(json, '$.shopname') AS n FROM shop_history WHERE som = ? OR shop_id IN (${[...shopIds].join(',') || '-1'})`).all(som) as { n: string | null }[]) {
    if (r.n) names.add(r.n);
  }
  const renameRows = (name: string) => [
    ...(store.db.prepare("SELECT msg FROM logs WHERE msg LIKE '%へ改名しました' AND substr(msg, -length(?1)) = ?1").all(`が「${name}」へ改名しました`) as { msg: string }[]),
    ...(store.db.prepare("SELECT msg FROM logs_archive WHERE msg LIKE '%へ改名しました' AND substr(msg, -length(?1)) = ?1").all(`が「${name}」へ改名しました`) as { msg: string }[]),
  ];
  for (const n of [...names]) {
    const queue = [n];
    while (queue.length) {
      const cur = queue.shift()!;
      for (const r of renameRows(cur)) {
        const before = r.msg.slice(0, r.msg.length - `が「${cur}」へ改名しました`.length);
        if (before && !names.has(before)) {
          names.add(before);
          queue.push(before);
        }
      }
    }
  }
  // 店名が短すぎると他の文の普通の言葉まで置き換えてしまうので、4文字以上の店名だけ置き換える (店名は全角2文字以上の決まり)
  const shopnames = [...names].filter((n) => n.length >= 4);
  const ownerName = owner.display_name && owner.display_name.length >= 2 ? owner.display_name : undefined;

  const ids = [...shopIds];
  const idList = ids.length ? ids.join(',') : '-1';
  const deleted: Record<string, number> = {};
  const rewritten: Record<string, number> = {};
  const files: string[] = [];
  const del: { table: string; where: string; args: (string | number)[] }[] = [];
  const add = (table: string, where: string, ...args: (string | number)[]) => {
    if (!hasTable(store, table)) return;
    del.push({ table, where, args });
    deleted[table] = (deleted[table] ?? 0) + count(store, `SELECT COUNT(*) AS n FROM ${table} WHERE ${where}`, ...args);
  };

  // 店ごとのもの (店id)
  add('closed_shops', `som = ? OR shop_id IN (${idList})`, som);
  add('shop_history', `som = ? OR shop_id IN (${idList})`, som);
  add('logs', `from_id IN (${idList}) OR to_id IN (${idList})`);
  add('logs_archive', `from_id IN (${idList}) OR to_id IN (${idList})`);
  add('world_shop_reports', `shop_id IN (${idList})`);
  add('world_orders', `shop_id IN (${idList})`);
  add('party_links', `shop_id IN (${idList})`);
  add('view_links', `shop_id IN (${idList})`);
  add('tokens', `shop_id IN (${idList})`);
  add('posts', `shop_id IN (${idList})`);
  add('suggestions', `shop_id IN (${idList})`);
  // Party で確かめた鍵の記録 (鍵のハッシュと名前)
  if (owner.party_owner_id) add('party_seen_keys', 'owner_id = ?', owner.party_owner_id);
  // 店主ごとのもの (som)
  add('owner_tax_totals', 'som = ?', som);
  add('owner_lottery_ranks', 'som = ?', som);
  add('owner_likes', 'som = ?', som);
  add('survey_answers', 'som = ?', som);
  add('home_items', 'som = ?', som);
  add('home_fixed', 'som = ?', som);
  add('home_rooms', 'som = ?', som);
  add('home_layouts', 'som = ?', som);
  add('home_visits', 'host = ? OR guest = ?', som, som);
  add('home_visit_seen', 'som = ?', som);
  add('town_homes', 'som = ?', som);
  add('mail', 'from_som = ?', som);
  add('mail_keeps', 'som = ?', som);
  add('mail_blocks', 'som = ? OR blocked = ?', som, som);
  // 画像 (アイコン・許可証・立ち絵など)。ファイルも消す
  // 画像の行は消さず「消えた」印を付ける (スペースが差分 /assets?since= で手元の画像を消せるように)。ファイルは消す
  const assetRows = hasTable(store, 'assets') ? (store.db.prepare('SELECT file FROM assets WHERE som = ?').all(som) as { file: string }[]) : [];
  if (assetRows.length) deleted.assets = assetRows.length;
  for (const f of [owner.icon_file, owner.card_file, owner.fairy_file, owner.chara_file, owner.partner_file, ...assetRows.map((a) => a.file)]) {
    if (f && !files.includes(f)) files.push(f);
  }

  // 他の人の文の中の店名・名前 (明細の「〇〇から買った」、相手の手紙など)
  // 自分の行は消すので数えない (消したあとに置き換えるので、書くときは条件なしでよい)
  const rewrites: { table: string; col: string; from: string; to: string }[] = [];
  const addRewrite = (table: string, col: string, from: string, to: string, others: string, ...args: (string | number)[]) => {
    if (!hasTable(store, table)) return;
    rewrites.push({ table, col, from, to });
    rewritten[table] = (rewritten[table] ?? 0) + count(store, `SELECT COUNT(*) AS n FROM ${table} WHERE instr(${col}, ?) > 0 AND ${others}`, from, ...args);
  };
  const otherLogs = `from_id NOT IN (${idList}) AND to_id NOT IN (${idList})`;
  for (const n of shopnames) {
    addRewrite('logs', 'msg', n, PURGED_SHOP_LABEL, otherLogs);
    addRewrite('logs_archive', 'msg', n, PURGED_SHOP_LABEL, otherLogs);
    addRewrite('mail', 'body', n, PURGED_SHOP_LABEL, 'from_som <> ?', som);
  }
  if (ownerName) addRewrite('mail', 'body', ownerName, PURGED_OWNER_LABEL, 'from_som <> ?', som);
  // 相手の手紙が残る会話の件名 (自分の手紙しか無い会話は消える)
  for (const n of shopnames) addRewrite('mail_threads', 'subject', n, PURGED_SHOP_LABEL, '1 = 1');
  if (ownerName) addRewrite('mail_threads', 'subject', ownerName, PURGED_OWNER_LABEL, '1 = 1');

  // 文字列の中の店名・名前を置き換える
  const pairs: [string, string][] = [...shopnames.map((n): [string, string] => [n, PURGED_SHOP_LABEL]), ...(ownerName ? [[ownerName, PURGED_OWNER_LABEL] as [string, string]] : [])];
  const scrub = (text: string) => {
    let t = text;
    for (const [from, to] of pairs) t = t.split(from).join(to);
    return t;
  };
  // 街の「前回の決算」の知らせ (world.periodLog)。この店のものは外し、他の店のものは名前を置き換える
  const periodHits = world.periodLog.filter((l) => shopIds.has(l.from) || shopIds.has(l.to) || scrub(l.msg) !== l.msg).length;
  if (periodHits) rewritten.periodLog = periodHits;
  // 2.0.1 の移し替え前の街 (world_legacy、export-world で戻すための写し)。この店を外し、名前を置き換える
  const legacyJson = readLegacyWorldJson(store.db, 'world_legacy');
  let legacyOut: string | undefined;
  if (legacyJson !== undefined) {
    const lw = JSON.parse(legacyJson) as World;
    lw.shops = lw.shops.filter((x) => !shopIds.has(x.id));
    if (lw.orders) lw.orders = lw.orders.filter((o) => !shopIds.has(o.shop));
    if (lw.periodLog) lw.periodLog = lw.periodLog.filter((l) => !shopIds.has(l.from) && !shopIds.has(l.to));
    // 鍵 (欄の名前) は変えず、文字の値だけを置き換える (名前が "id" のような人でも形を壊さない)
    const walk = (v: unknown): unknown => {
      if (typeof v === 'string') return scrub(v);
      if (Array.isArray(v)) return v.map(walk);
      if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, walk(x)]));
      return v;
    };
    legacyOut = JSON.stringify(walk(lw));
    if (legacyOut !== JSON.stringify(JSON.parse(legacyJson))) rewritten.world_legacy = 1;
    else legacyOut = undefined;
  }
  // 手紙のやりとりのうち、この店主の手紙しか無かったもの
  const threadWhere = `(a_som = ? OR b_som = ?) AND id NOT IN (SELECT thread_id FROM mail WHERE from_som <> ?)`;
  if (hasTable(store, 'mail_threads')) deleted.mail_threads = count(store, `SELECT COUNT(*) AS n FROM mail_threads WHERE ${threadWhere}`, som, som, som);

  const kept = [
    'ミューズの樹の育ち・市場の値動き・他のお店の売上 (街全体の集計に溶けていて、1店ぶんを切り分けられない)',
    `店主番号 ${som} (ほかの人に使い回さないため。名前・画像・Party とのつながりは空にする)`,
    `他の人の明細・手紙に出てくる店名と名前 (他の人の記録なので消さずに「${PURGED_SHOP_LABEL}」「${PURGED_OWNER_LABEL}」に置き換える)`,
    '相手が書いた手紙 (相手の記録。こちらの手紙は消す)',
    '画像の「消えた」印 (ファイル名と店主番号だけ。ほかのスペースが手元の画像を消すため。画像そのものは消す)',
    'サーバーのバックアップと決算前の写し (古いものから順に消える。手で消すものはデプロイ前のバックアップ)',
  ];
  const result: PurgeResult = { som, shopId: owner.shop_id, shopname: open?.shopname ?? [...names][0] ?? null, closedNow: !!open, deleted, rewritten, files, kept };
  if (opts.dry) return result;

  // 営業中なら閉じる (店じまいと同じ)。閉じた写しは残さない。街の出来事にも閉店の行は書かない (店名が残るので)
  let g: Game | undefined;
  if (open) {
    g = new Game(world, config, { next: () => 0.5 }, world.lasttime);
    g.closeShop(open.id, '退会');
    g.closedShops.length = 0;
    world.orders = (world.orders ?? []).filter((o) => o.shop !== open.id);
  }
  world.periodLog = world.periodLog
    .filter((l) => !shopIds.has(l.from) && !shopIds.has(l.to))
    .map((l) => ({ ...l, msg: scrub(l.msg) }));
  store.saveWorld(world, [], now, config.logExpireTime * 2, () => {
    if (legacyOut !== undefined) store.db.prepare('UPDATE world_legacy SET json = ? WHERE id = 1').run(legacyOut);
    for (const d of del) store.db.prepare(`DELETE FROM ${d.table} WHERE ${d.where}`).run(...d.args);
    for (const a of assetRows) store.removeAsset(a.file, now);
    for (const r of rewrites) {
      store.db.prepare(`UPDATE ${r.table} SET ${r.col} = replace(${r.col}, ?, ?) WHERE instr(${r.col}, ?) > 0`).run(r.from, r.to, r.from);
    }
    // 店に付けていた管理の許可も外す
    const admins = (store.getSetting('admin_shops') ?? '').split(',').filter(Boolean).map(Number);
    if (admins.some((x) => shopIds.has(x))) store.setSetting('admin_shops', admins.filter((x) => !shopIds.has(x)).join(',') || undefined);
    if (hasTable(store, 'mail_threads')) store.db.prepare(`DELETE FROM mail_threads WHERE ${threadWhere}`).run(som, som, som);
    store.db.prepare(`UPDATE owners SET party_owner_id = NULL, shop_id = NULL, display_name = ?, name_source = 'local',
      icon_file = NULL, card_file = NULL, card_json = NULL, fairy_name = NULL, fairy_file = NULL,
      chara_file = NULL, chara_seed = NULL, partner_file = NULL, partner_seed = NULL, partner_name = NULL WHERE som = ?`).run(PURGED_OWNER_NAME, som);
    store.touchOwner(som, now);
  });
  // 消した行が DB ファイルの空きページに残らないように詰める
  // 詰めるときの一時ファイルは /tmp (コンテナでは小さい tmpfs) に作られて足りなくなるので、メモリで行う。
  // 消すのはもう確定しているので、詰めるのに失敗しても消した結果は返す (詰めるのは vacuum でやり直せる)
  try {
    vacuumStore(store);
  } catch (e) {
    result.kept.push(`DB を詰めるのに失敗しました (消すのは済んでいます。止めて vacuum を流し直してください): ${e instanceof Error ? e.message : String(e)}`);
  }
  if (opts.assetsDir) {
    for (const f of files) {
      const p = join(opts.assetsDir, f);
      if (existsSync(p)) rmSync(p);
    }
  }
  return result;
}

/** 消した行がファイルの空きページに残らないように詰める。サーバーを止めて行う */
export function vacuumStore(store: Store): void {
  store.db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
  store.db.exec('PRAGMA temp_store = MEMORY');
  store.db.exec('VACUUM');
  store.db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
}
