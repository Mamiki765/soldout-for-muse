import type { FixedId, Ranks } from './home/fixed.js';
// SOLD OUT for Muse — 保存 (SQLite)。原作の data.cgi / log-s*.cgi / bbslog / chatlog に相当する。
// 街の状態は部品・店・募集ごとの行に分けて保存し (world-split.ts)、出来事・掲示板・井戸端は通し番号付きの表に追記する。
// This program is free software under the GNU GPL v2 or later. See LICENSE.

import { DatabaseSync } from 'node:sqlite';
import { existsSync, mkdirSync, readdirSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { createHash, randomBytes } from 'node:crypto';
import { MAX_ITEM } from './data/catalog.js';
import { DEFAULT_CONFIG } from './config.js';
import { AUTO_UNREAD_LOG, newWorld, type LogEntry, type Shop, type World } from './engine/types.js';
import type { LikeAccount } from './engine/likes.js';
import type { PeriodPriceRow } from './engine/prices.js';
import type { ShopPeriodRow } from './engine/shop-history.js';
import { splitJob } from './engine/jobs.js';
import { isTownEpoch, townPeriodAt } from './town-calendar.js';
import { WORLD_FORMAT_SETTING, WORLD_FORMAT_SPLIT, WORLD_SPLIT_SCHEMA, readLegacyWorldJson, readWorldRows, writeWorldRows } from './world-split.js';

// CAST で int64 を10進文字列のまま読む。安全整数を超えた値を Number に通さない。
const LIKES_SELECT = `
  SELECT o.shop_id, CAST(l.total AS TEXT) AS total, CAST(l.balance AS TEXT) AS balance,
    l.period, CAST(l.period_earned AS TEXT) AS periodEarned, l.exchanged,
    l.month, CAST(l.month_earned AS TEXT) AS monthEarned, l.auto, CAST(l.flowers AS TEXT) AS flowers, l.bought
  FROM owners o JOIN owner_likes l ON l.som = o.som`;
type LikeRow = Omit<LikeAccount, 'auto' | 'bought'> & { shop_id: number | null; auto: number; bought: string };
function readLikes({ shop_id, auto, bought, ...a }: LikeRow): LikeAccount {
  const b = JSON.parse(bought || '{}') as Partial<LikeAccount['bought']>;
  return { ...a, auto: !!auto, bought: { p: b.p ?? {}, m: b.m ?? {} } };
}

const TOWN_EPOCH_SETTING = 'town_epoch';

export interface StoredLog extends LogEntry {
  id: number;
}

/** 目安箱の案 */
export interface Suggestion {
  id: number;
  time: number;
  shop_id: number;
  shopname: string;
  /** feature=追加実装 / bug=不具合 / balance=調整 / other=その他 */
  category: string;
  text: string;
  /** open=未読 / seen=読んだ / accepted=採用 / done=実装済み / rejected=見送り */
  status: string;
  reply: string;
  updated_at: number;
  /** どのゲームの話か (Party の目安箱から読んだときだけ。soldout / 空は Party のこと) */
  game?: string;
}

export const SUGGESTION_STATUS = ['open', 'seen', 'accepted', 'done', 'rejected'] as const;
export const SUGGESTION_CATEGORY = ['feature', 'bug', 'balance', 'other'] as const;

/** 決算前の写しを残す数 (2.0.2、リカさん 2026-12-03「10回分」) */
export const SNAPSHOT_KEEP = 10;
/** 期限の来た出来事を、調べもの用の控え (logs_archive) に残す長さ (秒)。2.1.0 */
export const LOG_ARCHIVE_KEEP_SECONDS = 14 * 24 * 3600;

/** 店主 (人ごと)。som は表向きの番号で、閉店・建て直しでも変わらない */
export interface Owner {
  som: string;
  num: number;
  party_owner_id: string | null;
  /** 今の店 (閉店中は null) */
  shop_id: number | null;
  display_name: string;
  /** party = Party の名前を写す / local = SOLD OUT で決める (Party を通さない店) */
  name_source: string;
  icon_file: string | null;
  card_file: string | null;
  /** Muse が書いた分 (通り名・枠・alt) と、描いたときの値 (drawn) */
  card_json: string | null;
  fairy_name: string | null;
  fairy_file: string | null;
  /** 店主のドット絵 96×96 (本人が投稿したもの。2.0.0-alpha) */
  chara_file: string | null;
  /** 初期配置のドット絵 (ロット 000000。本人の投稿が無いときに使う。掃除で消さない) */
  chara_seed: string | null;
  /** 相棒 (妖精・ペット 48×48 か 双子など 96×96) のドット絵 */
  partner_file: string | null;
  partner_seed: string | null;
  /** 相棒の名前 (無ければ妖精の名前を使う) */
  partner_name: string | null;
  rev: number;
  /** som を渡した時刻 = 許可年月日 */
  created_at: number;
  updated_at: number;
}

/** updateOwner で書き換えてよい列 */
export type OwnerField = 'shop_id' | 'display_name' | 'name_source' | 'icon_file' | 'card_file' | 'card_json' | 'fairy_name' | 'fairy_file'
  | 'chara_file' | 'chara_seed' | 'partner_file' | 'partner_seed' | 'partner_name';

/** 部屋 (2.0.0-alpha) */
export interface HomeRoom {
  som: string;
  bg: string;
  chara_spot: number;
  partner_spot: number | null;
  /** 店主の立ち絵をどれにするか: own (本人の投稿) / seed (集合絵のドット) / default (Jolly)。NULL＝あるものから自動 */
  chara_pick: string | null;
  /** 相棒: own / seed / none (出さない)。NULL＝自動 */
  partner_pick: string | null;
  rev: number;
  updated_at: number;
}

export interface StoredAsset {
  seq: number;
  file: string;
  som: string;
  kind: 'icon' | 'card' | 'fairy' | 'chara' | 'partner';
  w: number;
  h: number;
  bytes: number;
  created_at: number;
  replaced_at: number | null;
  removed_at: number | null;
}

/** 'som0001'。1万人目からは自然に5桁 */
export function somId(num: number): string {
  return 'som' + String(num).padStart(4, '0');
}

/** 掲示板・井戸端の書き込み */
export interface BoardPost {
  id: number;
  board: 'bbs' | 'chat';
  time: number;
  shop_id: number;
  shopname: string;
  msg: string;
}

export function sha256(s: string): string {
  return createHash('sha256').update(s).digest('hex');
}

export function newToken(prefix: string): string {
  return prefix + randomBytes(24).toString('base64url');
}

/** 店主アンケートの答え (1店主1行)。answers は JSON */
export interface SurveyAnswerRow {
  survey_id: string;
  som: string;
  shop_id: number;
  shopname: string;
  job: string;
  answers: string;
  first_at: number;
  updated_at: number;
}

/** 覚えておく問い合わせ文の数の上限。文の種類は決まっていて (100あまり) 届かないが、番号入りの文を書いてしまったときに増え続けないように */
const STATEMENTS_MAX = 500;

/**
 * 同じ SQL の prepare は1回だけにして、組み立てた文を使い回す (読むたびに組み立て直すのは、街の地図では時間の大半だった)。
 * 文に付けた設定 (setReadBigInts) も残るので、同じ SQL を違う設定で使わないこと。iterate の途中で同じ SQL をもう一度使うのも不可
 */
function reuseStatements(db: DatabaseSync): DatabaseSync {
  const prepare = db.prepare.bind(db);
  const made = new Map<string, ReturnType<DatabaseSync['prepare']>>();
  db.prepare = (sql) => {
    let q = made.get(sql);
    if (!q) {
      if (made.size >= STATEMENTS_MAX) made.clear();
      made.set(sql, (q = prepare(sql)));
    }
    return q;
  };
  return db;
}

export class Store {
  readonly db: DatabaseSync;
  /** 街の行ごとに、最後に読んだ・書いた中身 (保存のとき、違う行だけ書くための比べる相手) */
  private worldRows = new Map<string, string>();

  /** DB のファイル (メモリの DB なら ':memory:') */
  readonly path: string;

  constructor(path: string) {
    this.path = path;
    this.db = reuseStatements(new DatabaseSync(path));
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA synchronous = NORMAL;
      CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS tokens (
        token_hash TEXT PRIMARY KEY, shop_id INTEGER NOT NULL, hint TEXT NOT NULL, created_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS tokens_shop ON tokens(shop_id);
      CREATE TABLE IF NOT EXISTS logs (
        id INTEGER PRIMARY KEY AUTOINCREMENT, time INTEGER NOT NULL, mode INTEGER NOT NULL,
        from_id INTEGER NOT NULL, to_id INTEGER NOT NULL, msg TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS logs_from ON logs(from_id, id);
      CREATE TABLE IF NOT EXISTS posts (
        id INTEGER PRIMARY KEY AUTOINCREMENT, board TEXT NOT NULL, time INTEGER NOT NULL,
        shop_id INTEGER NOT NULL, shopname TEXT NOT NULL, msg TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS posts_board ON posts(board, id);
      CREATE TABLE IF NOT EXISTS suggestions (
        id INTEGER PRIMARY KEY AUTOINCREMENT, time INTEGER NOT NULL, shop_id INTEGER NOT NULL, shopname TEXT NOT NULL,
        category TEXT NOT NULL DEFAULT 'other',
        text TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'open', reply TEXT NOT NULL DEFAULT '', updated_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS suggestions_shop ON suggestions(shop_id, id);
      CREATE TABLE IF NOT EXISTS party_links (
        owner_id TEXT PRIMARY KEY, shop_id INTEGER NOT NULL UNIQUE, created_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS view_links (
        key_hash TEXT PRIMARY KEY, shop_id INTEGER NOT NULL, expires_at INTEGER NOT NULL, kind TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS owners (
        som TEXT PRIMARY KEY, num INTEGER NOT NULL UNIQUE, party_owner_id TEXT UNIQUE, shop_id INTEGER,
        display_name TEXT NOT NULL DEFAULT '', name_source TEXT NOT NULL DEFAULT 'local',
        icon_file TEXT, card_file TEXT, card_json TEXT, fairy_name TEXT, fairy_file TEXT,
        rev INTEGER NOT NULL DEFAULT 0,
        created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS owners_shop ON owners(shop_id);
      CREATE INDEX IF NOT EXISTS owners_rev ON owners(rev);
      CREATE TABLE IF NOT EXISTS owner_tax_totals (
        som TEXT PRIMARY KEY REFERENCES owners(som),
        sales INTEGER NOT NULL CHECK (typeof(sales) = 'integer'),
        deposit INTEGER NOT NULL CHECK (typeof(deposit) = 'integer')
      );
      CREATE TABLE IF NOT EXISTS owner_lottery_ranks (
        som TEXT PRIMARY KEY REFERENCES owners(som),
        period INTEGER NOT NULL, recent INTEGER NOT NULL, total INTEGER NOT NULL
      ) STRICT;
      CREATE TABLE IF NOT EXISTS owner_likes (
        som TEXT PRIMARY KEY REFERENCES owners(som),
        total INTEGER NOT NULL CHECK(total >= 0),
        balance INTEGER NOT NULL CHECK(balance BETWEEN 0 AND total),
        period INTEGER NOT NULL, period_earned INTEGER NOT NULL CHECK(period_earned BETWEEN 0 AND total),
        exchanged INTEGER NOT NULL CHECK(exchanged >= 0),
        month TEXT NOT NULL, month_earned INTEGER NOT NULL CHECK(month_earned BETWEEN 0 AND total),
        auto INTEGER NOT NULL CHECK(auto IN (0,1)), flowers INTEGER NOT NULL CHECK(flowers >= 0),
        bought TEXT NOT NULL DEFAULT '{}'
      ) STRICT;
      CREATE TABLE IF NOT EXISTS assets (
        seq INTEGER PRIMARY KEY, file TEXT NOT NULL UNIQUE, som TEXT NOT NULL, kind TEXT NOT NULL,
        w INTEGER NOT NULL, h INTEGER NOT NULL, bytes INTEGER NOT NULL, created_at INTEGER NOT NULL,
        replaced_at INTEGER, replaced_seq INTEGER, removed_at INTEGER, removed_seq INTEGER
      );
      CREATE INDEX IF NOT EXISTS assets_som ON assets(som);
      CREATE INDEX IF NOT EXISTS assets_removed_seq ON assets(removed_seq);
      CREATE INDEX IF NOT EXISTS assets_replaced_seq ON assets(replaced_seq);
      CREATE TABLE IF NOT EXISTS market_history (
        at INTEGER NOT NULL, item INTEGER NOT NULL, json TEXT NOT NULL, PRIMARY KEY (item, at)
      );
      CREATE INDEX IF NOT EXISTS market_history_at ON market_history(at);
      -- 調べもの用の記録 (2.1.0)。画面・API には出さない。期限が来たら古いほうから消す
      CREATE TABLE IF NOT EXISTS shop_history (
        at INTEGER NOT NULL, shop_id INTEGER NOT NULL, som TEXT, json TEXT NOT NULL, PRIMARY KEY (at, shop_id)
      );
      CREATE INDEX IF NOT EXISTS shop_history_shop ON shop_history(shop_id, at);
      CREATE INDEX IF NOT EXISTS shop_history_som ON shop_history(som, at);
      CREATE TABLE IF NOT EXISTS logs_archive (
        id INTEGER PRIMARY KEY, time INTEGER NOT NULL, mode INTEGER NOT NULL,
        from_id INTEGER NOT NULL, to_id INTEGER NOT NULL, msg TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS logs_archive_time ON logs_archive(time);
      CREATE INDEX IF NOT EXISTS logs_archive_from ON logs_archive(from_id, time);
      CREATE INDEX IF NOT EXISTS logs_time ON logs(time);
      CREATE TABLE IF NOT EXISTS survey_answers (
        survey_id TEXT NOT NULL, som TEXT NOT NULL, shop_id INTEGER NOT NULL, shopname TEXT NOT NULL,
        job TEXT NOT NULL, answers TEXT NOT NULL, first_at INTEGER NOT NULL, updated_at INTEGER NOT NULL,
        PRIMARY KEY (survey_id, som)
      );
    `);
    // 2.15.0: いいねショップで今期・今月に買った回数 {"p":{枠:回数},"m":{…}}
    this.addColumn('owner_likes', 'bought', "TEXT NOT NULL DEFAULT '{}'");
    for (const c of ['fairy_name', 'fairy_file']) this.addColumn('owners', c, 'TEXT');
    // 2.0.0-alpha: 部屋に立つドット絵 (店主と相棒)。初期配置 (000000) は別の列に持つ
    for (const c of ['chara_file', 'chara_seed', 'partner_file', 'partner_seed', 'partner_name']) this.addColumn('owners', c, 'TEXT');
    // 部屋 (2.0.0-alpha)。街のデータ (world) とは別の表で、開いたときだけ読む。鍵は som (閉店しても残る)
    this.db.exec(`CREATE TABLE IF NOT EXISTS home_items (
      som TEXT NOT NULL, design TEXT NOT NULL, slot INTEGER, ready_at INTEGER NOT NULL DEFAULT 0,
      direction TEXT NOT NULL DEFAULT 'along' CHECK(direction IN ('along','across')),
      PRIMARY KEY(som,design), UNIQUE(som,slot));
      CREATE TABLE IF NOT EXISTS home_fixed (
      som TEXT NOT NULL, design TEXT NOT NULL, rank INTEGER NOT NULL CHECK(rank BETWEEN 0 AND 5),
      progress INTEGER NOT NULL CHECK(progress >= 0), PRIMARY KEY(som,design))`);
    // 2.0.0-beta: 指定の品を指定数納める形 (12/01)。納めた数を {"品番": 数} で持つ
    this.addColumn('home_fixed', 'delivered', "TEXT NOT NULL DEFAULT '{}'");
    this.db.exec(`CREATE TABLE IF NOT EXISTS home_rooms (
      som TEXT PRIMARY KEY, bg TEXT NOT NULL DEFAULT 'room-1',
      chara_spot INTEGER NOT NULL DEFAULT 1, partner_spot INTEGER,
      chara_pick TEXT, partner_pick TEXT,
      rev INTEGER NOT NULL DEFAULT 0, updated_at INTEGER NOT NULL
    )`);
    // 2.22.0: 模様替えの時刻 (お部屋めぐりの並び)。updated_at は家財を納めても動くので別に持つ。はじめは今の updated_at を写す
    if (this.addColumn('home_rooms', 'decorated_at', 'INTEGER NOT NULL DEFAULT 0')) this.db.exec('UPDATE home_rooms SET decorated_at = updated_at');
    // 2.19.0: 自由配置。標準の配置 (home_items の slot) とは別に持つ。rev は home_rooms のものを一緒に使う
    this.db.exec(`CREATE TABLE IF NOT EXISTS home_layouts (
      som TEXT PRIMARY KEY, mode TEXT NOT NULL CHECK(mode IN ('slots','free')),
      json TEXT NOT NULL, updated_at INTEGER NOT NULL)`);
    // 2.0.2: 閉じた店を消さずに残す (閉じる直前の店の JSON)。救済と、同じ店主の次の店への引き継ぎに使う
    this.db.exec(`CREATE TABLE IF NOT EXISTS closed_shops (
      seq INTEGER PRIMARY KEY AUTOINCREMENT, shop_id INTEGER NOT NULL, som TEXT,
      closed_at INTEGER NOT NULL, reason TEXT NOT NULL, json TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS closed_shops_som ON closed_shops(som, seq);
      CREATE INDEX IF NOT EXISTS closed_shops_shop ON closed_shops(shop_id, seq)`);
    // 3.0.0 アカウント統一の移行のお礼 (施策ごとに持ち主1人1回)。主キーの重なりで二重に配らない (街の保存と同じトランザクションで書く)
    this.db.exec(`CREATE TABLE IF NOT EXISTS migration_gifts (
      campaign TEXT NOT NULL, owner_id TEXT NOT NULL, som TEXT, shop_id INTEGER NOT NULL,
      item INTEGER NOT NULL, count INTEGER NOT NULL, at INTEGER NOT NULL,
      PRIMARY KEY (campaign, owner_id))`);
    // Party から知らされた鍵の世代 (2.24.0)。これより古い確認結果は使わない。再起動しても戻らないように残す
    this.db.exec('CREATE TABLE IF NOT EXISTS party_key_gens (owner_id TEXT PRIMARY KEY, gen INTEGER NOT NULL)');
    // Party で正しいと確かめられた鍵 (ハッシュだけ) と、その時刻 (2.24.0)。Party が落ちている間に再起動しても、前に確かめた店が営業を続けられるように残す
    this.db.exec('CREATE TABLE IF NOT EXISTS party_seen_keys (token_hash TEXT PRIMARY KEY, owner_id TEXT NOT NULL, name TEXT NOT NULL, gen INTEGER NOT NULL, checked_at INTEGER NOT NULL)');
    this.db.exec(WORLD_SPLIT_SCHEMA);
    this.migrateWorldSplit();
  }

  /** 前の版で作った表に、あとから増えた列を足す。もうあれば何もしない。足したら true */
  private addColumn(table: string, column: string, def: string): boolean {
    if (this.db.prepare(`PRAGMA table_info(${table})`).all().some((row) => row.name === column)) return false;
    this.db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${def}`);
    return true;
  }

  /**
   * 2.0.1: 前の形 (world 表の JSON 1 行) を、分けた形に一度だけ移す。1 つのトランザクションで行い、
   * 前の表は world_legacy に名前を変えて残す (戻すときは export-world)。新しい街なら印を付けるだけ
   */
  private migrateWorldSplit(): void {
    if (this.getSetting(WORLD_FORMAT_SETTING) === WORLD_FORMAT_SPLIT) return;
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const json = readLegacyWorldJson(this.db);
      // 前に export-world で戻して、また上げたとき: 分けた表に残っている古い行は捨てて、world 表から移し直す
      for (const t of ['world_parts', 'world_shops', 'world_shop_reports', 'world_orders']) this.db.exec(`DELETE FROM ${t}`);
      if (json !== undefined) {
        const w = JSON.parse(json) as World;
        for (const s of w.shops) s.status = 1;
        const saved = this.db.prepare('SELECT saved_at FROM world WHERE id = 1').get() as { saved_at: number };
        writeWorldRows(this.db, w, new Map(), saved.saved_at);
        this.db.exec('DROP TABLE IF EXISTS world_legacy');
        this.db.exec('ALTER TABLE world RENAME TO world_legacy');
      } else {
        this.db.exec('DROP TABLE IF EXISTS world');
      }
      this.setSetting(WORLD_FORMAT_SETTING, WORLD_FORMAT_SPLIT);
      this.db.exec('COMMIT');
    } catch (e) {
      this.db.exec('ROLLBACK');
      throw e;
    }
  }

  /**
   * 分けた街を前の形 (world 表の JSON 1 行) に書き戻す。前の版に戻すときに使う (サーバーを止めてから)。
   * 印を消すので、また新しい版で起動すれば world 表から移し直す
   */
  exportLegacyWorld(now: number): number {
    const w = this.loadWorld(now);
    const json = JSON.stringify({ ...w, shops: w.shops.filter((s) => s.status) }, (k, v) =>
      k === 'housingRanks' || k === 'likes' || k === 'point' || k === 'status' ? undefined : v,
    );
    this.db.exec('BEGIN IMMEDIATE');
    try {
      this.db.exec('CREATE TABLE IF NOT EXISTS world (id INTEGER PRIMARY KEY CHECK (id = 1), json TEXT NOT NULL, saved_at INTEGER NOT NULL)');
      this.db.prepare('INSERT INTO world(id,json,saved_at) VALUES(1,?,?) ON CONFLICT(id) DO UPDATE SET json=excluded.json, saved_at=excluded.saved_at').run(json, now);
      this.setSetting(WORLD_FORMAT_SETTING, undefined);
      this.db.exec('COMMIT');
    } catch (e) {
      this.db.exec('ROLLBACK');
      throw e;
    }
    return w.shops.length;
  }

  close(): void {
    this.db.close();
  }

  /**
   * 決算を計算する直前の街を、DB ごと snapshots/period-<決算の時刻>.sqlite に写す (2.0.2)。新しいほうから keep 個だけ残す。
   * 決算の計算がおかしかったときに街ごと戻す・倒れた店を戻す (revive-shop) ための保険。
   * 同じ決算の写しがもうあれば何もしない。メモリの DB では写さない。写したファイルを返す
   */
  snapshotBeforePeriod(periodAt: number, keep = SNAPSHOT_KEEP): string | undefined {
    if (this.path === ':memory:' || !this.path) return undefined;
    const dir = join(dirname(this.path), 'snapshots');
    const file = join(dir, `period-${periodAt}.sqlite`);
    if (existsSync(file)) return undefined;
    mkdirSync(dir, { recursive: true });
    this.db.exec(`VACUUM INTO '${file.replaceAll("'", "''")}'`);
    const old = readdirSync(dir).filter((f) => /^period-\d+\.sqlite$/.test(f)).sort((a, b) => Number(b.slice(7, -7)) - Number(a.slice(7, -7)));
    for (const f of old.slice(keep)) rmSync(join(dir, f), { force: true });
    return file;
  }

  getSetting(key: string): string | undefined {
    const row = this.db.prepare('SELECT value FROM settings WHERE key = ?').get(key) as { value: string } | undefined;
    return row?.value;
  }

  setSetting(key: string, value: string | undefined): void {
    if (value === undefined) this.db.prepare('DELETE FROM settings WHERE key = ?').run(key);
    else this.db.prepare('INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').run(key, value);
  }

  townEpoch(): number | null {
    const start = Number(this.getSetting(TOWN_EPOCH_SETTING));
    return isTownEpoch(start, DEFAULT_CONFIG) ? start : null;
  }

  setTownEpoch(start: number, onlyIfUnset = false): void {
    if (!isTownEpoch(start, DEFAULT_CONFIG)) throw new Error('第1期の開始には決算境界のUnix秒を指定してください');
    if (onlyIfUnset) {
      this.db.prepare('INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO NOTHING')
        .run(TOWN_EPOCH_SETTING, String(start));
    } else {
      this.setSetting(TOWN_EPOCH_SETTING, String(start));
    }
  }

  townPeriod(now: number): ReturnType<typeof townPeriodAt> {
    return townPeriodAt(this.townEpoch(), now, DEFAULT_CONFIG);
  }

  taxTrackingStartedAt(): number | null {
    const row = this.db.prepare("SELECT json_extract(json, '$.taxTrackingStartedAt') AS started FROM world_parts WHERE key = 'head'")
      .get() as { started: number | null } | undefined;
    return row?.started ?? null;
  }

  /** 街の保存と同じトランザクション (saveWorld の extra) で、閉店の後処理より前に呼ぶ */
  addTaxTotals(deltas: ReadonlyMap<number, { sales: bigint; deposit: bigint }>): void {
    const add = this.db.prepare(`
      INSERT INTO owner_tax_totals (som, sales, deposit)
      SELECT som, ?, ? FROM owners WHERE shop_id = ?
      ON CONFLICT(som) DO UPDATE SET sales = sales + excluded.sales, deposit = deposit + excluded.deposit
    `);
    for (const [shopId, { sales, deposit }] of deltas) {
      if (add.run(sales, deposit, shopId).changes !== 1) {
        throw new Error(`納税を記録する店主を特定できません (店id: ${shopId})`);
      }
    }
  }

  /** 記録してある納税の合計 (全店主、閉店した店主も含む)。ミューズの樹を植えるときの過去の分 (2.2.0) */
  taxTotalsSum(): number {
    const q = this.db.prepare('SELECT COALESCE(SUM(sales), 0) + COALESCE(SUM(deposit), 0) AS total FROM owner_tax_totals');
    q.setReadBigInts(true); // 累計は安全な整数を超えうる (ownerTaxTotals と同じ)。超えたら頭打ちにする
    return safeNumber((q.get() as { total: bigint }).total);
  }

  /** 店のある店主の納税の累計。キーは店id (ミューズの樹の累計ランキング、2.2.0) */
  taxTotalsByShop(): Map<number, number> {
    const rows = this.db.prepare(`
      SELECT o.shop_id AS shop, t.sales + t.deposit AS total FROM owners o JOIN owner_tax_totals t ON t.som = o.som WHERE o.shop_id IS NOT NULL
    `);
    rows.setReadBigInts(true);
    return new Map((rows.all() as { shop: bigint; total: bigint }[]).map((r) => [Number(r.shop), safeNumber(r.total)]));
  }

  /** 抽選結果と同じ保存で確定。実納税のテーブルには足さない。 */
  addLotteryRanks(deltas: ReadonlyMap<number, { period: number; recent: bigint; total: bigint }>): void {
    const add = this.db.prepare(`
      INSERT INTO owner_lottery_ranks (som, period, recent, total)
      SELECT som, ?, ?, ? FROM owners WHERE shop_id = ?
      ON CONFLICT(som) DO UPDATE SET
        recent = CASE WHEN period = excluded.period THEN recent + excluded.recent ELSE excluded.recent END,
        period = excluded.period, total = total + excluded.total
    `);
    for (const [shop, { period, recent, total }] of deltas) add.run(period, recent, total, shop);
  }

  lotteryRanksByShop(period: number): Map<number, { recent: number; total: number }> {
    const q = this.db.prepare(`
      SELECT o.shop_id AS shop, CASE WHEN t.period = ? THEN t.recent ELSE 0 END AS recent, t.total
      FROM owners o JOIN owner_lottery_ranks t ON t.som = o.som WHERE o.shop_id IS NOT NULL
    `);
    q.setReadBigInts(true);
    return new Map((q.all(period) as { shop: bigint; recent: bigint; total: bigint }[])
      .map((r) => [Number(r.shop), { recent: safeNumber(r.recent), total: safeNumber(r.total) }]));
  }

  /** 既知のsomなら、納税履歴のない店主や閉店済みの店主も取得できる */
  ownerTaxTotals(som: string): { sales: bigint; deposit: bigint; total: bigint } | undefined {
    const get = this.db.prepare(`
      SELECT COALESCE(t.sales, 0) AS sales, COALESCE(t.deposit, 0) AS deposit
      FROM owners o LEFT JOIN owner_tax_totals t ON t.som = o.som WHERE o.som = ?
    `);
    get.setReadBigInts(true);
    const row = get.get(som) as { sales: bigint; deposit: bigint } | undefined;
    return row && { ...row, total: row.sales + row.deposit };
  }

  /** 店の建て直しでも、残高・今期使用済みの枠・表彰は店主についてくる。 */
  ownerLikes(som: string): LikeAccount | undefined {
    const row = this.db.prepare(LIKES_SELECT + ' WHERE o.som = ?').get(som) as LikeRow | undefined;
    return row && readLikes(row);
  }

  /** saveWorld のトランザクション内、閉店処理前。店id→som は owners_shop で引く。返すのは書けた店の数 */
  saveLikes(changes: ReadonlyMap<number, LikeAccount>): number {
    const put = this.db.prepare(`
      INSERT INTO owner_likes(som,total,balance,period,period_earned,exchanged,month,month_earned,auto,flowers,bought)
      SELECT som,?,?,?,?,?,?,?,?,?,? FROM owners WHERE shop_id = ?
      ON CONFLICT(som) DO UPDATE SET
        total=excluded.total, balance=excluded.balance, period=excluded.period, period_earned=excluded.period_earned,
        exchanged=excluded.exchanged, month=excluded.month, month_earned=excluded.month_earned,
        auto=excluded.auto, flowers=excluded.flowers, bought=excluded.bought
    `);
    let saved = 0;
    for (const [id, a] of changes) {
      // 店主が見つからない店は飛ばす (いいねのために街の保存ごと止めない)
      if (put.run(BigInt(a.total), BigInt(a.balance), a.period, BigInt(a.periodEarned), a.exchanged,
        a.month, BigInt(a.monthEarned), Number(a.auto), BigInt(a.flowers), JSON.stringify(a.bought ?? { p: {}, m: {} }), id).changes === 1) saved++;
      else console.warn(`いいねを記録する店主を特定できません (店id: ${id})`);
    }
    return saved;
  }

  loadWorld(now: number): World {
    const w = readWorldRows(this.db, this.worldRows);
    if (!w) return newWorld(now, MAX_ITEM);
    // 商品が増えた場合に備えて配列の長さを合わせる
    while (w.wholestore.length < MAX_ITEM) w.wholestore.push(0);
    const likes = new Map<number, LikeAccount>();
    const rows = this.db.prepare(LIKES_SELECT + ' WHERE o.shop_id IS NOT NULL').all() as LikeRow[];
    for (const row of rows) likes.set(row.shop_id!, readLikes(row));
    const ranksByShop = new Map<number, Ranks>();
    const furniture = this.db.prepare(`SELECT o.shop_id,f.design,f.rank FROM home_fixed f
      JOIN owners o USING (som) WHERE o.shop_id IS NOT NULL AND f.rank > 0`).all() as { shop_id: number; design: FixedId; rank: number }[];
    for (const row of furniture) {
      const ranks = ranksByShop.get(row.shop_id) ?? {};
      ranks[row.design] = row.rank;
      ranksByShop.set(row.shop_id,ranks);
    }
    for (const s of w.shops) {
      while (s.item.length < MAX_ITEM) s.item.push(0);
      s.status = 1;
      // 1.3.0 道具屋・武器屋・防具屋・山師を13職の職コードに分ける (熟練のいちばん高い本・地図の職へ。ボーナスは同じ)
      splitJob(s);
      s.housingRanks = ranksByShop.get(s.id);
      if (likes.has(s.id)) s.likes = likes.get(s.id);
    }
    this.fillBestPoint(w.shops);
    this.fillTaxWins(w.shops);
    return w;
  }

  /**
   * 歴代最高点 (2.11.1) をまだ持っていない店に、残っている決算記録 (shop_history、30期) の一番高い点数を入れる。
   * 入れた店は次の保存で街に書かれ、以後は決算ごとに engine/period.ts が更新する。記録の無い店 (まだ決算していない) は入れない。
   * 改装中の行も数える。改装中に入るときにその場で決算する (engine/rest.ts) ので、改装中の行の点数はその決算の点数で、
   * 休んでいる間は同じ点数が続くだけ (一番高い点数は変わらない)。時刻は同じ点数のうち一番早い行 (休み始めた直後の決算) にする
   */
  private fillBestPoint(shops: Shop[]): void {
    const need = new Map(shops.filter((s) => !s.bestpoint).map((s) => [s.id, s]));
    if (!need.size) return;
    const ids = [...need.keys()];
    const rows = this.db
      .prepare(`SELECT shop_id, json_extract(json,'$.point') AS point, at FROM shop_history
        WHERE shop_id IN (SELECT value FROM json_each(?))
        ORDER BY shop_id, point DESC, at`)
      .all(JSON.stringify(ids)) as { shop_id: number; point: number; at: number }[];
    const best = new Map<number, { point: number; at: number }>();
    // 同じ店 id を閉店後に別の店が使っていたときに備えて、今の店の開店より前の行は数えない
    for (const r of rows) if (!best.has(r.shop_id) && r.point > 0 && r.at >= need.get(r.shop_id)!.foundation) best.set(r.shop_id, { point: r.point, at: r.at });
    for (const [id, b] of best) {
      const s = need.get(id)!;
      s.bestpoint = b.point;
      s.bestpointat = b.at;
    }
  }

  /**
   * 納税1位の回数 (2.30.0) をまだ持っていない店に、残っている決算記録 (shop_history、30期) で1位だった回数を入れる。
   * 一番新しい決算の税は、次の決算までくじの分が足されて順位が決まるので、ここでは数えない (次の決算で数える)。過去のくじの分は記録が無いので足さない。
   * 1位が無かった店にも 0 を入れ、新しい店は 0 で始めるので、1度埋めた店は数え直さない。閉じた店が1位の決算は、だれにも数えない
   */
  private fillTaxWins(shops: Shop[]): void {
    const need = new Map(shops.filter((s) => s.taxwins === undefined).map((s) => [s.id, s]));
    if (!need.size) return;
    for (const s of need.values()) s.taxwins = 0;
    const rows = this.db.prepare(`SELECT at, shop_id FROM (
        SELECT at, shop_id, tax, MAX(tax) OVER (PARTITION BY at) AS top
        FROM (SELECT at, shop_id, json_extract(json,'$.tax') AS tax FROM shop_history)
      ) WHERE tax = top AND tax > 0 AND at < (SELECT MAX(at) FROM shop_history)`).all() as { at: number; shop_id: number }[];
    for (const r of rows) {
      const s = need.get(r.shop_id);
      if (s && r.at >= s.foundation) s.taxwins = (s.taxwins ?? 0) + 1;
    }
  }

  /** 街の状態と、このリクエストで増えた出来事をまとめて保存する */
  saveWorld(w: World, newLogs: LogEntry[], now: number, logKeepSeconds: number, extra?: () => void): void {
    let rows: Map<string, string>;
    this.db.exec('BEGIN');
    try {
      const ins = this.db.prepare('INSERT INTO logs(time,mode,from_id,to_id,msg) VALUES(?,?,?,?,?)');
      for (const l of newLogs) {
        const { lastInsertRowid } = ins.run(l.time, l.mode, l.from, l.to, l.msg);
        const unread = l[AUTO_UNREAD_LOG];
        if (unread) unread.lastLogId = Number(lastInsertRowid);
      }
      // 出来事の番号が確定してから、変わった店・部品・募集の行を書く
      rows = writeWorldRows(this.db, w, this.worldRows, now);
      if (newLogs.length) {
        // 期限の来た出来事は、消す前に控え (logs_archive) へ移す。ゲームが読む logs は今までどおり (2.1.0、調べもの用)
        const cut = now - logKeepSeconds;
        this.db.prepare('INSERT OR IGNORE INTO logs_archive SELECT id,time,mode,from_id,to_id,msg FROM logs WHERE time < ?').run(cut);
        this.db.prepare('DELETE FROM logs WHERE time < ?').run(cut);
        this.db.prepare('DELETE FROM logs_archive WHERE time < ?').run(now - LOG_ARCHIVE_KEEP_SECONDS);
      }
      // 街と同じときに確定させたいもの (開店のトークン・Party のつながりなど)
      extra?.();
      this.db.exec('COMMIT');
    } catch (e) {
      this.db.exec('ROLLBACK');
      throw e;
    }
    this.worldRows = rows;
  }

  /**
   * 決算ごとの値動き (engine/prices.ts) を書き、新しいほうから keep 期ぶんだけ残す。
   * 街の保存と同じトランザクションの中で呼ぶ (saveWorld の extra)
   */
  addPriceRows(rows: PeriodPriceRow[], keep: number): void {
    if (!rows.length) return;
    const ins = this.db.prepare('INSERT OR REPLACE INTO market_history(at,item,json) VALUES(?,?,?)');
    for (const r of rows) ins.run(r.at, r.item, JSON.stringify(r));
    this.db
      .prepare('DELETE FROM market_history WHERE at < (SELECT MIN(at) FROM (SELECT DISTINCT at FROM market_history ORDER BY at DESC LIMIT ?))')
      .run(keep);
  }

  /**
   * 店の決算記録 (engine/shop-history.ts) を書き、新しいほうから keep 期ぶんだけ残す。
   * 街の保存と同じトランザクションの中で、閉じた店の som を切り離す前に呼ぶ (saveWorld の extra)
   */
  addShopRows(rows: ShopPeriodRow[], keep: number): void {
    if (!rows.length) return;
    const ins = this.db.prepare('INSERT OR REPLACE INTO shop_history(at,shop_id,som,json) VALUES(?,?,(SELECT som FROM owners WHERE shop_id = ?),?)');
    for (const r of rows) ins.run(r.at, r.shop, r.shop, JSON.stringify(r));
    this.db
      .prepare('DELETE FROM shop_history WHERE at < (SELECT MIN(at) FROM (SELECT DISTINCT at FROM shop_history ORDER BY at DESC LIMIT ?))')
      .run(keep);
  }

  /** 1店の決算記録。新しい順に n 期ぶん */
  shopHistory(shopId: number, n: number): (ShopPeriodRow & { som: string | null })[] {
    const rows = this.db.prepare('SELECT som,json FROM shop_history WHERE shop_id = ? ORDER BY at DESC LIMIT ?').all(shopId, n) as { som: string | null; json: string }[];
    return rows.map((r) => ({ ...(JSON.parse(r.json) as ShopPeriodRow), som: r.som }));
  }

  /** 1品の値動き。新しい順に n 期ぶん */
  priceHistory(item: number, n: number): PeriodPriceRow[] {
    const rows = this.db.prepare('SELECT json FROM market_history WHERE item = ? ORDER BY at DESC LIMIT ?').all(item, n) as { json: string }[];
    return rows.map((r) => JSON.parse(r.json) as PeriodPriceRow);
  }

  /** いちばん新しい決算の記録 (品番 → 行)。まだ無ければ空 */
  lastPeriodPrices(): Map<number, PeriodPriceRow> {
    const rows = this.db.prepare('SELECT json FROM market_history WHERE at = (SELECT MAX(at) FROM market_history)').all() as { json: string }[];
    return new Map(rows.map((r) => {
      const row = JSON.parse(r.json) as PeriodPriceRow;
      return [row.item, row];
    }));
  }

  /**
   * 最近の出来事。原作 ReadLog と同じく「その店の記録 (from=店id)」と「街全体 (from=0)」を返す。
   * scope='me' なら店の記録だけ、'town' なら街全体だけ。新しい順。
   */
  readLogs(shopId: number, opts: { since?: number; limit: number; scope?: 'me' | 'town' | 'all'; mode?: number; prefix?: string; fromTime?: number; contains?: string[] }): StoredLog[] {
    const where: string[] = ['id > ?'];
    const args: (number | string)[] = [opts.since ?? 0];
    const scope = opts.scope ?? 'all';
    if (scope === 'me') { where.push('from_id = ?'); args.push(shopId); }
    else if (scope === 'town') where.push('from_id = 0');
    else { where.push('(from_id = ? OR from_id = 0)'); args.push(shopId); }
    if (opts.mode !== undefined) { where.push('mode = ?'); args.push(opts.mode); }
    if (opts.fromTime !== undefined) { where.push('time >= ?'); args.push(opts.fromTime); }
    if (opts.prefix !== undefined) { where.push("substr(msg, 1, ?) = ?"); args.push(opts.prefix.length, opts.prefix); }
    // どれかの文字列を含む (instr は LIKE と違って % _ を特別扱いしない)
    if (opts.contains?.length) { where.push('(' + opts.contains.map(() => 'instr(msg, ?) > 0').join(' OR ') + ')'); args.push(...opts.contains); }
    args.push(opts.limit);
    const rows = this.db
      .prepare(`SELECT id,time,mode,from_id,to_id,msg FROM logs WHERE ${where.join(' AND ')} ORDER BY id DESC LIMIT ?`)
      .all(...args) as { id: number; time: number; mode: number; from_id: number; to_id: number; msg: string }[];
    return rows.map((r) => ({ id: r.id, time: r.time, mode: r.mode, from: r.from_id, to: r.to_id, msg: r.msg }));
  }

  /** 募集 order が締まった記録 (どの店のものでも、新しい1件。ゲームが読む logs にある約2日の間だけ)。無ければ undefined (2.20.0) */
  orderEndLog(order: number, words: string[]): { time: number; msg: string } | undefined {
    const head = `募集#${order} `;
    return this.db
      .prepare(`SELECT time,msg FROM logs WHERE from_id > 0 AND mode = 0 AND substr(msg, 1, ?) = ? AND (${words.map(() => 'instr(msg, ?) > 0').join(' OR ')}) ORDER BY id DESC LIMIT 1`)
      .get(head.length, head, ...words) as { time: number; msg: string } | undefined;
  }

  /**
   * 未読の出来事を古い順に limit 件。自分の記録と街の記録で既読の位置が別 (sinceMe / sinceTown)。
   * 古い順に取るので、返した最後の id までは (その scope の) 全部を返したことになり、既読の位置をそこまで進められる (監査 A07)
   */
  readUnreadLogs(shopId: number, sinceMe: number, sinceTown: number, scope: 'me' | 'town' | 'all', limit: number): StoredLog[] {
    const where = scope === 'me' ? 'from_id = ? AND id > ?' : scope === 'town' ? 'from_id = 0 AND id > ?' : '((from_id = ? AND id > ?) OR (from_id = 0 AND id > ?))';
    const args = scope === 'me' ? [shopId, sinceMe] : scope === 'town' ? [sinceTown] : [shopId, sinceMe, sinceTown];
    const rows = this.db
      .prepare(`SELECT id,time,mode,from_id,to_id,msg FROM logs WHERE ${where} ORDER BY id ASC LIMIT ?`)
      .all(...args, limit) as { id: number; time: number; mode: number; from_id: number; to_id: number; msg: string }[];
    return rows.map((r) => ({ id: r.id, time: r.time, mode: r.mode, from: r.from_id, to: r.to_id, msg: r.msg }));
  }

  lastLogId(shopId: number): number {
    const row = this.db.prepare('SELECT MAX(id) AS m FROM logs WHERE from_id = ? OR from_id = 0').get(shopId) as { m: number | null };
    return row.m ?? 0;
  }

  countLogsSince(shopId: number, since: number, scope: 'me' | 'town'): number {
    const sql = scope === 'me'
      ? 'SELECT COUNT(*) AS c FROM logs WHERE id > ? AND from_id = ?'
      : 'SELECT COUNT(*) AS c FROM logs WHERE id > ? AND from_id = 0';
    const row = (scope === 'me' ? this.db.prepare(sql).get(since, shopId) : this.db.prepare(sql).get(since)) as { c: number };
    return row.c;
  }

  // ---- トークン ----
  // 2.0.1: SOLD OUT 独自のトークン (so_) は外した。tokens 表は前の版の DB との互換のために作るだけで、読み書きしない

  // ---- 目安箱 ----

  addSuggestion(shopId: number, shopname: string, category: string, text: string, now: number): number {
    const r = this.db
      .prepare('INSERT INTO suggestions(time,shop_id,shopname,category,text,updated_at) VALUES(?,?,?,?,?,?)')
      .run(now, shopId, shopname, category, text, now);
    return Number(r.lastInsertRowid);
  }

  countSuggestionsSince(shopId: number, since: number): number {
    return (this.db.prepare('SELECT COUNT(*) AS c FROM suggestions WHERE shop_id = ? AND time >= ?').get(shopId, since) as { c: number }).c;
  }

  suggestionsOf(shopId: number, limit: number): Suggestion[] {
    return this.db.prepare('SELECT * FROM suggestions WHERE shop_id = ? ORDER BY id DESC LIMIT ?').all(shopId, limit) as unknown as Suggestion[];
  }

  /** 返事や状態が、seen より後に変わった自分の案の数 */
  countSuggestionUpdates(shopId: number, seen: number): number {
    return (this.db.prepare('SELECT COUNT(*) AS c FROM suggestions WHERE shop_id = ? AND updated_at > ? AND updated_at > time').get(shopId, seen) as { c: number }).c;
  }

  listSuggestions(opts: { status?: string; category?: string; since?: number; limit: number }): Suggestion[] {
    const where = ['id > ?'];
    const args: (string | number)[] = [opts.since ?? 0];
    if (opts.status && opts.status !== 'all') { where.push('status = ?'); args.push(opts.status); }
    if (opts.category) { where.push('category = ?'); args.push(opts.category); }
    args.push(opts.limit);
    return this.db.prepare(`SELECT * FROM suggestions WHERE ${where.join(' AND ')} ORDER BY id ASC LIMIT ?`).all(...args) as unknown as Suggestion[];
  }

  /** 未対応 (open) の案の数・そのうちの不具合の数・いちばん新しい案 (件数に上限なし) */
  openSuggestionSummary(): { open: number; bugs: number; latest: Suggestion | undefined } {
    const c = this.db.prepare("SELECT COUNT(*) AS n, SUM(CASE WHEN category = 'bug' THEN 1 ELSE 0 END) AS b FROM suggestions WHERE status = 'open'").get() as { n: number; b: number | null };
    const latest = this.db.prepare("SELECT * FROM suggestions WHERE status = 'open' ORDER BY id DESC LIMIT 1").get() as unknown as Suggestion | undefined;
    return { open: c.n, bugs: c.b ?? 0, latest };
  }

  getSuggestion(id: number): Suggestion | undefined {
    return this.db.prepare('SELECT * FROM suggestions WHERE id = ?').get(id) as unknown as Suggestion | undefined;
  }

  updateSuggestion(id: number, status: string, reply: string, now: number): void {
    this.db.prepare('UPDATE suggestions SET status = ?, reply = ?, updated_at = ? WHERE id = ?').run(status, reply, now, id);
  }

  countSuggestionsByStatus(): Record<string, number> {
    const rows = this.db.prepare('SELECT status, COUNT(*) AS c FROM suggestions GROUP BY status').all() as { status: string; c: number }[];
    return Object.fromEntries(rows.map((r) => [r.status, r.c]));
  }

  // ---- 店主アンケート (1.6.0) ----

  surveyAnswer(surveyId: string, som: string): SurveyAnswerRow | undefined {
    return this.db.prepare('SELECT * FROM survey_answers WHERE survey_id = ? AND som = ?').get(surveyId, som) as unknown as SurveyAnswerRow | undefined;
  }

  /** 初めての答え。街の保存と同じトランザクションの中で呼ぶ (お礼と一緒に確定させる) */
  addSurveyAnswer(r: Omit<SurveyAnswerRow, 'updated_at'>): void {
    this.db.prepare('INSERT INTO survey_answers(survey_id,som,shop_id,shopname,job,answers,first_at,updated_at) VALUES(?,?,?,?,?,?,?,?)')
      .run(r.survey_id, r.som, r.shop_id, r.shopname, r.job, r.answers, r.first_at, r.first_at);
  }

  /** 答え直し (お礼は増やさない)。店名・職も今のものにする */
  updateSurveyAnswer(surveyId: string, som: string, f: { shop_id: number; shopname: string; job: string; answers: string }, now: number): void {
    this.db.prepare('UPDATE survey_answers SET shop_id = ?, shopname = ?, job = ?, answers = ?, updated_at = ? WHERE survey_id = ? AND som = ?')
      .run(f.shop_id, f.shopname, f.job, f.answers, now, surveyId, som);
  }

  surveyAnswers(surveyId: string): SurveyAnswerRow[] {
    return this.db.prepare('SELECT * FROM survey_answers WHERE survey_id = ? ORDER BY first_at ASC, som ASC').all(surveyId) as unknown as SurveyAnswerRow[];
  }

  // ---- 移行のお礼 (3.0.0 アカウント統一) ----

  /** その施策でその持ち主に配った時刻 (配っていなければ undefined) */
  partyKeyGen(ownerId: string): number {
    const row = this.db.prepare('SELECT gen FROM party_key_gens WHERE owner_id = ?').get(ownerId) as { gen: number } | undefined;
    return row?.gen ?? 0;
  }

  seenKey(hash: string): { who: { ownerId: string; name: string; gen: number }; checkedAt: number } | undefined {
    const r = this.db.prepare('SELECT owner_id, name, gen, checked_at FROM party_seen_keys WHERE token_hash = ?').get(hash) as { owner_id: string; name: string; gen: number; checked_at: number } | undefined;
    return r && { who: { ownerId: r.owner_id, name: r.name, gen: r.gen }, checkedAt: r.checked_at };
  }

  /** 正しいと確かめられた鍵を残し、古い記録 (keepMs より前) は消す */
  saveSeenKey(hash: string, who: { ownerId: string; name: string; gen?: number }, checkedAt: number, keepMs: number): void {
    this.db.prepare('INSERT OR REPLACE INTO party_seen_keys(token_hash,owner_id,name,gen,checked_at) VALUES(?,?,?,?,?)').run(hash, who.ownerId, who.name, who.gen ?? 0, checkedAt);
    this.db.prepare('DELETE FROM party_seen_keys WHERE checked_at < ?').run(checkedAt - keepMs);
  }

  dropSeenKey(hash: string): void {
    this.db.prepare('DELETE FROM party_seen_keys WHERE token_hash = ?').run(hash);
  }

  /** 新しい世代だけ受ける (遅れて届いた前の知らせでは戻らない) */
  raisePartyKeyGen(ownerId: string, gen: number): void {
    this.db
      .prepare('INSERT INTO party_key_gens(owner_id,gen) VALUES(?,?) ON CONFLICT(owner_id) DO UPDATE SET gen=excluded.gen WHERE excluded.gen > gen')
      .run(ownerId, gen);
  }

  migrationGiftAt(campaign: string, ownerId: string): number | undefined {
    const row = this.db.prepare('SELECT at FROM migration_gifts WHERE campaign = ? AND owner_id = ?').get(campaign, ownerId) as { at: number } | undefined;
    return row?.at;
  }

  /**
   * 配った記録を書く。街の保存と同じトランザクションの中で呼ぶ (saveWorld の extra)。
   * すでに記録があれば主キーで失敗し、保存全体 (持ち物に入れた分も) が取り消される
   */
  addMigrationGift(r: { campaign: string; owner_id: string; som: string | null; shop_id: number; item: number; count: number; at: number }): void {
    this.db
      .prepare('INSERT INTO migration_gifts(campaign,owner_id,som,shop_id,item,count,at) VALUES(?,?,?,?,?,?,?)')
      .run(r.campaign, r.owner_id, r.som, r.shop_id, r.item, r.count, r.at);
  }

  // ---- Muse Party の人 (owner_id) とお店の対応 ----

  shopIdByPartyOwner(ownerId: string): number | undefined {
    const row = this.db.prepare('SELECT shop_id FROM party_links WHERE owner_id = ?').get(ownerId) as { shop_id: number } | undefined;
    return row?.shop_id;
  }

  linkPartyOwner(ownerId: string, shopId: number, now: number): void {
    this.db.prepare('INSERT INTO party_links(owner_id,shop_id,created_at) VALUES(?,?,?)').run(ownerId, shopId, now);
  }

  partyOwnerOfShop(shopId: number): string | undefined {
    const row = this.db.prepare('SELECT owner_id FROM party_links WHERE shop_id = ?').get(shopId) as { owner_id: string } | undefined;
    return row?.owner_id;
  }

  /** 店の固定合鍵 (vk_) を確かめる。期限のある見学用リンクは使わない */
  shopIdByFixedViewKey(key: string): number | undefined {
    const row = this.db.prepare("SELECT shop_id FROM view_links WHERE key_hash = ? AND kind = 'fixed'").get(sha256(key)) as { shop_id: number } | undefined;
    return row?.shop_id;
  }

  /** Muse Party でつながった店か */
  isPartyShop(shopId: number): boolean {
    return !!this.db.prepare('SELECT 1 FROM party_links WHERE shop_id = ? LIMIT 1').get(shopId);
  }

  unlinkPartyShop(shopId: number): void {
    this.db.prepare('DELETE FROM party_links WHERE shop_id = ?').run(shopId);
  }

  // ---- 店主 (som ID・店主名・アイコン・許可証)。人ごとに1行で、閉店・建て直しでも残る ----

  /** 店主の公開情報が変わるたびに進める通し番号 (GET /owners?since_rev= のため) */
  private nextRev(): number {
    const n = Number(this.getSetting('owners_rev') ?? 0) + 1;
    this.setSetting('owners_rev', String(n));
    return n;
  }

  ownersRev(): number {
    return Number(this.getSetting('owners_rev') ?? 0);
  }

  /** 新しい som を渡す。番号は通し (欠番も再利用しない) */
  createOwner(o: { partyOwnerId?: string; shopId: number | null; name: string; nameSource: 'party' | 'local'; now: number }): Owner {
    const row = this.db.prepare('SELECT MAX(num) AS m FROM owners').get() as { m: number | null };
    const num = (row.m ?? 0) + 1;
    const som = somId(num);
    this.db
      .prepare('INSERT INTO owners(som,num,party_owner_id,shop_id,display_name,name_source,rev,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?)')
      .run(som, num, o.partyOwnerId ?? null, o.shopId, o.name, o.nameSource, this.nextRev(), o.now, o.now);
    return this.ownerBySom(som)!;
  }

  // ---- 閉じた店 (2.0.2) ----

  /** 閉じる直前の店を残す。街の保存と同じトランザクションの中で呼ぶ (saveWorld の extra) */
  archiveShop(shop: Shop, som: string | null): void {
    const closed = shop.closed ?? { at: 0, reason: '' };
    this.db.prepare('INSERT INTO closed_shops(shop_id,som,closed_at,reason,json) VALUES(?,?,?,?,?)')
      .run(shop.id, som, closed.at, closed.reason, JSON.stringify(shop, (k, v) => (k === 'housingRanks' || k === 'likes' || k === 'point' ? undefined : v)));
  }

  /** その店主がいちばん最後に閉じた店 (無ければ undefined) */
  lastClosedShopOf(som: string): Shop | undefined {
    const row = this.db.prepare('SELECT json FROM closed_shops WHERE som = ? ORDER BY seq DESC LIMIT 1').get(som) as { json: string } | undefined;
    return row ? (JSON.parse(row.json) as Shop) : undefined;
  }

  /** 店id で、いちばん最後に閉じたときの写し */
  closedShop(shopId: number): { shop: Shop; som: string | null } | undefined {
    const row = this.db.prepare('SELECT json, som FROM closed_shops WHERE shop_id = ? ORDER BY seq DESC LIMIT 1').get(shopId) as { json: string; som: string | null } | undefined;
    return row ? { shop: JSON.parse(row.json) as Shop, som: row.som } : undefined;
  }

  /** 店名の店が閉じた (倒産・不在閉店・店じまい) と街の出来事に残った最初の時刻。since より前と、ログが消えていれば undefined */
  closureLogTime(shopname: string, since: number): number | undefined {
    const msgs = ['が資金不足により倒産しました', 'が経営者不在により閉店しました', 'が閉店しました'].map((m) => shopname + m);
    const row = this.db.prepare(`SELECT MIN(time) AS t FROM logs WHERE time >= ? AND msg IN (?, ?, ?)`).get(since, ...msgs) as { t: number | null } | undefined;
    return row?.t ?? undefined;
  }

  ownerBySom(som: string): Owner | undefined {
    return this.db.prepare('SELECT * FROM owners WHERE som = ?').get(som) as Owner | undefined;
  }

  ownerByShop(shopId: number): Owner | undefined {
    return this.db.prepare('SELECT * FROM owners WHERE shop_id = ?').get(shopId) as Owner | undefined;
  }

  ownerByParty(ownerId: string): Owner | undefined {
    return this.db.prepare('SELECT * FROM owners WHERE party_owner_id = ?').get(ownerId) as Owner | undefined;
  }

  ownersByName(name: string): Owner[] {
    return this.db.prepare('SELECT * FROM owners WHERE display_name = ? ORDER BY num').all(name) as unknown as Owner[];
  }

  /** 公開情報が since より後に変わった店主 (since=0 なら全員) */
  ownersSince(since: number): Owner[] {
    return this.db.prepare('SELECT * FROM owners WHERE rev > ? ORDER BY num').all(since) as unknown as Owner[];
  }

  /** 中身は owners の外 (店名など) で変わったとき、差分に出すため rev だけ進める */
  touchOwner(som: string, now: number): void {
    this.db.prepare('UPDATE owners SET rev = ?, updated_at = ? WHERE som = ?').run(this.nextRev(), now, som);
  }

  /** 店主の欄を書き換えて rev を進める */
  updateOwner(som: string, f: Partial<Pick<Owner, OwnerField>>, now: number): void {
    const keys = Object.keys(f) as (keyof typeof f)[];
    if (!keys.length) return;
    const sets = keys.map((k) => `${k} = ?`).join(', ');
    this.db.prepare(`UPDATE owners SET ${sets}, rev = ?, updated_at = ? WHERE som = ?`).run(...keys.map((k) => f[k] ?? null), this.nextRev(), now, som);
  }

  // ---- 部屋 (2.0.0-alpha) ----

  homeItems(som: string) {
    return this.db.prepare('SELECT design,slot,ready_at,direction FROM home_items WHERE som=? ORDER BY design').all(som) as {design: string; slot: number | null; ready_at: number; direction: 'along' | 'across'}[];
  }
  putHomeItem(som: string, design: string, slot: number | null, readyAt = 0, direction: 'along' | 'across' = 'along') {
    this.db.prepare(`INSERT INTO home_items(som,design,slot,ready_at,direction) VALUES(?,?,?,?,?)
      ON CONFLICT(som,design) DO UPDATE SET slot=excluded.slot,ready_at=excluded.ready_at,direction=excluded.direction`).run(som,design,slot,readyAt,direction);
  }
  /** 新しい飾り家具を収納に入れる。もう持っていれば、今の行に触らず false (2.26.0) */
  addHomeItem(som: string, design: string): boolean {
    return this.db.prepare(`INSERT INTO home_items(som,design,slot,ready_at,direction) VALUES(?,?,NULL,0,'along')
      ON CONFLICT(som,design) DO NOTHING`).run(som,design).changes === 1;
  }
  homeFixed(som: string) {
    return this.db.prepare('SELECT design,rank,progress,delivered FROM home_fixed WHERE som=?').all(som) as {design: string; rank: number; progress: number; delivered: string}[];
  }
  /** 全店の固定家具 (2.1.0 の家財の数の見直しで、納め途中の行を直すため) */
  allHomeFixed() {
    return this.db.prepare('SELECT som,design,rank,progress,delivered FROM home_fixed ORDER BY som,design').all() as {som: string; design: string; rank: number; progress: number; delivered: string}[];
  }
  homeRanks(som: string) {
    return Object.fromEntries(this.homeFixed(som).map(row => [row.design,row.rank]));
  }
  putHomeFixed(som: string, design: string, rank: number, progress: number, delivered = '{}') {
    this.db.prepare('INSERT INTO home_fixed(som,design,rank,progress,delivered) VALUES(?,?,?,?,?) ON CONFLICT(som,design) DO UPDATE SET rank=excluded.rank,progress=excluded.progress,delivered=excluded.delivered').run(som,design,rank,progress,delivered);
  }
  /** 自由配置 (2.19.0)。無ければ、まだ一度も使っていない */
  homeLayout(som: string) {
    return this.db.prepare('SELECT mode,json FROM home_layouts WHERE som=?').get(som) as { mode: 'slots' | 'free'; json: string } | undefined;
  }
  putHomeLayout(som: string, mode: 'slots' | 'free', json: string, now: number) {
    this.db.prepare(`INSERT INTO home_layouts(som,mode,json,updated_at) VALUES(?,?,?,?)
      ON CONFLICT(som) DO UPDATE SET mode=excluded.mode,json=excluded.json,updated_at=excluded.updated_at`).run(som,mode,json,now);
  }
  homeTransaction(write: () => void) {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      write();
      this.db.exec('COMMIT');
    } catch (e) {
      this.db.exec('ROLLBACK');
      throw e;
    }
  }

  homeRoom(som: string): HomeRoom | undefined {
    return this.db.prepare('SELECT * FROM home_rooms WHERE som = ?').get(som) as HomeRoom | undefined;
  }

  /** 部屋を書く。ifRev があれば今の rev と同じときだけ (違えば false)。rev は1つ進む */
  saveHomeRoom(r: Omit<HomeRoom, 'rev' | 'updated_at'>, now: number, ifRev?: number): HomeRoom | false {
    const cur = this.homeRoom(r.som);
    if (ifRev !== undefined && (cur?.rev ?? 0) !== ifRev) return false;
    const rev = (cur?.rev ?? 0) + 1;
    this.db.prepare(`INSERT INTO home_rooms(som,bg,chara_spot,partner_spot,chara_pick,partner_pick,rev,updated_at) VALUES(?,?,?,?,?,?,?,?)
      ON CONFLICT(som) DO UPDATE SET bg = excluded.bg, chara_spot = excluded.chara_spot, partner_spot = excluded.partner_spot,
        chara_pick = excluded.chara_pick, partner_pick = excluded.partner_pick, rev = excluded.rev, updated_at = excluded.updated_at`)
      .run(r.som, r.bg, r.chara_spot, r.partner_spot, r.chara_pick, r.partner_pick, rev, now);
    return this.homeRoom(r.som)!;
  }

  /** 模様替えの時刻を進める (家具を置いた・動かした・しまったとき。2.22.0) */
  markDecorated(som: string, now: number): void {
    this.db.prepare('UPDATE home_rooms SET decorated_at = ? WHERE som = ?').run(now, som);
  }

  // ---- 画像 (アイコン・許可証)。ファイル名は不変。差し替えた古いものは後で消す ----

  /** その店主の次の画像の番号 (som ごとに 1 から。消した番号も使い回さない) */
  nextAssetNo(som: string): number {
    // 取り消した予約があっても戻らないよう、行の数ではなく店主ごとの数え上げで配る
    const key = 'asset_no_' + som;
    const used = Number(this.getSetting(key) ?? 0);
    const row = this.db.prepare('SELECT COUNT(*) AS c FROM assets WHERE som = ?').get(som) as { c: number };
    const n = Math.max(used, row.c) + 1;
    this.setSetting(key, String(n));
    return n;
  }

  /** 追加と削除で共通の通し番号 (差分のカーソル)。どちらも必ずこれまでより大きい番号になる */
  private nextAssetSeq(): number {
    const n = this.assetsCursor() + 1;
    this.setSetting('assets_seq', String(n));
    return n;
  }

  addAsset(a: { file: string; som: string; kind: StoredAsset['kind']; w: number; h: number; bytes: number; now: number }): number {
    const seq = this.nextAssetSeq();
    this.db.prepare('INSERT INTO assets(seq,file,som,kind,w,h,bytes,created_at) VALUES(?,?,?,?,?,?,?,?)').run(seq, a.file, a.som, a.kind, a.w, a.h, a.bytes, a.now);
    return seq;
  }

  assetsOfKind(kind: StoredAsset['kind']): StoredAsset[] {
    return this.db.prepare('SELECT * FROM assets WHERE kind = ? ORDER BY seq').all(kind) as unknown as StoredAsset[];
  }

  /** 許可証の名前を替える。新しい名前は「増えた」、前の名前は「消えた」と差分に出す。登録の回数・使い終わりの時刻は引き継ぐ */
  renameAsset(a: StoredAsset, file: string, now: number): void {
    this.db.exec('BEGIN');
    try {
      this.db.prepare('UPDATE assets SET seq = ?, file = ? WHERE file = ?').run(this.nextAssetSeq(), file, a.file);
      // 前の名前の行。登録の回数 (24時間に5回) に数えないよう created_at は 0
      this.db.prepare('INSERT INTO assets(seq,file,som,kind,w,h,bytes,created_at,removed_at,removed_seq) VALUES(?,?,?,?,?,?,?,0,?,?)')
        .run(a.seq, a.file, a.som, a.kind, a.w, a.h, a.bytes, now, this.nextAssetSeq());
      if (this.ownerBySom(a.som)?.card_file === a.file) this.updateOwner(a.som, { card_file: file }, now);
      this.db.exec('COMMIT');
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }
  }

  /** 使い終わった印を付ける (すぐには消さない。消すのは sweepAssets) */
  markAssetReplaced(file: string, now: number): void {
    // 差分のカーソルも進める (外した・差し替えた時点で、スペースは店主の今の画像を読み直す。ファイルを消すのは1日後)
    if (this.db.prepare('SELECT 1 FROM assets WHERE file = ? AND replaced_at IS NULL').get(file)) {
      this.db.prepare('UPDATE assets SET replaced_at = ?, replaced_seq = ? WHERE file = ?').run(now, this.nextAssetSeq(), file);
    }
  }

  /** since の後に「使い終わった」印が付いた画像の持ち主 */
  assetsReplacedSince(since: number): string[] {
    return (this.db.prepare('SELECT DISTINCT som FROM assets WHERE replaced_seq > ?').all(since) as { som: string }[]).map((r) => r.som);
  }

  /** 差し替えから keep 秒たったもの (と運営が下げたもの) を消した扱いにして、消すファイル名を返す */
  sweepAssets(now: number, keep: number, fairyKeep = keep): string[] {
    const rows = this.db.prepare(`SELECT file FROM assets WHERE removed_at IS NULL AND replaced_at IS NOT NULL
      AND replaced_at <= CASE WHEN kind = 'fairy' THEN ? ELSE ? END`).all(now - fairyKeep, now - keep) as { file: string }[];
    for (const r of rows) this.removeAsset(r.file, now);
    return rows.map((r) => r.file);
  }

  /** 消した扱いにする。差分一覧に「消えた」と出すため、そのときの通し番号を removed_seq に入れる */
  removeAsset(file: string, now: number): void {
    const row = this.assetByFile(file);
    if (!row || row.removed_at !== null) return;
    this.db.prepare('UPDATE assets SET removed_at = ?, removed_seq = ? WHERE file = ?').run(now, this.nextAssetSeq(), file);
  }

  /** 差分のカーソル (追加・削除のどちらでも進む) */
  assetsCursor(): number {
    return Number(this.getSetting('assets_seq') ?? 0);
  }

  assetsAddedSince(since: number): StoredAsset[] {
    return this.db.prepare('SELECT * FROM assets WHERE seq > ? AND removed_at IS NULL ORDER BY seq').all(since) as unknown as StoredAsset[];
  }

  assetsRemovedSince(since: number): string[] {
    return (this.db.prepare('SELECT file FROM assets WHERE removed_seq > ? AND seq <= ? ORDER BY removed_seq').all(since, since) as { file: string }[]).map((r) => r.file);
  }

  assetByFile(file: string): StoredAsset | undefined {
    return this.db.prepare('SELECT * FROM assets WHERE file = ?').get(file) as StoredAsset | undefined;
  }

  /** 運営向け: 最近の画像 */
  recentAssets(limit: number): StoredAsset[] {
    return this.db.prepare('SELECT * FROM assets ORDER BY seq DESC LIMIT ?').all(limit) as unknown as StoredAsset[];
  }

  /** since 以降の登録の時刻を古い順に (24時間の回数の上限で、次に登録できる時刻を出すため。2.6.0) */
  assetTimesSince(som: string, kind: string, since: number): number[] {
    const rows = this.db.prepare('SELECT created_at FROM assets WHERE som = ? AND kind = ? AND created_at >= ? ORDER BY created_at').all(som, kind, since) as { created_at: number }[];
    return rows.map((r) => r.created_at);
  }

  /** その店主が今日 (since 以降) 上げた数 */
  countAssetsSince(som: string, kind: string, since: number): number {
    const row = this.db.prepare('SELECT COUNT(*) AS c FROM assets WHERE som = ? AND kind = ? AND created_at >= ?').get(som, kind, since) as { c: number };
    return row.c;
  }

  // ---- 見学用リンク (人間が店長室を見るための鍵) ----

  addViewKey(shopId: number, key: string, expiresAt: number, kind: 'link' | 'fixed'): void {
    if (kind === 'fixed') this.db.prepare("DELETE FROM view_links WHERE shop_id = ? AND kind = 'fixed'").run(shopId);
    this.db.prepare('INSERT INTO view_links(key_hash,shop_id,expires_at,kind) VALUES(?,?,?,?)').run(sha256(key), shopId, expiresAt, kind);
  }

  /**
   * 見学用の鍵を確かめる。期限切れはここで消す。
   * 30分のリンクも期限内なら何度でも開ける (チャットアプリのリンクプレビューが先に開いても、本人が開けるように)
   */
  takeViewKey(key: string, now: number): number | undefined {
    const h = sha256(key);
    const row = this.db.prepare('SELECT shop_id, expires_at, kind FROM view_links WHERE key_hash = ?').get(h) as
      | { shop_id: number; expires_at: number; kind: string }
      | undefined;
    if (!row) return undefined;
    if (row.expires_at && row.expires_at < now) {
      this.db.prepare('DELETE FROM view_links WHERE key_hash = ?').run(h);
      return undefined;
    }
    return row.shop_id;
  }

  deleteViewKeysOf(shopId: number): void {
    this.db.prepare('DELETE FROM view_links WHERE shop_id = ?').run(shopId);
  }

  // ---- 掲示板・井戸端 ----

  addPost(p: Omit<BoardPost, 'id'>, keep: number): number {
    const r = this.db.prepare('INSERT INTO posts(board,time,shop_id,shopname,msg) VALUES(?,?,?,?,?)').run(p.board, p.time, p.shop_id, p.shopname, p.msg);
    // 原作と同じく、掲示板は最新 keep 件だけ残す
    this.db.prepare('DELETE FROM posts WHERE board = ? AND id <= (SELECT id FROM posts WHERE board = ? ORDER BY id DESC LIMIT 1 OFFSET ?)').run(p.board, p.board, keep);
    return Number(r.lastInsertRowid);
  }

  readPosts(board: 'bbs' | 'chat', since: number, limit: number): BoardPost[] {
    return this.db
      .prepare('SELECT id,board,time,shop_id,shopname,msg FROM posts WHERE board = ? AND id > ? ORDER BY id DESC LIMIT ?')
      .all(board, since, limit) as unknown as BoardPost[];
  }

  /** since より後の書き込みを古い順に limit 件 (未読を取りこぼさずに既読を進めるため。監査 A07) */
  readPostsAfter(board: 'bbs' | 'chat', since: number, limit: number): BoardPost[] {
    return this.db
      .prepare('SELECT id,board,time,shop_id,shopname,msg FROM posts WHERE board = ? AND id > ? ORDER BY id ASC LIMIT ?')
      .all(board, since, limit) as unknown as BoardPost[];
  }

  lastPostId(board: 'bbs' | 'chat'): number {
    const row = this.db.prepare('SELECT MAX(id) AS m FROM posts WHERE board = ?').get(board) as { m: number | null };
    return row.m ?? 0;
  }
}

/** bigint を JS の数に。安全な整数を超えたら Number.MAX_SAFE_INTEGER で頭打ち (ミューズの樹の経験値と同じ) */
function safeNumber(n: bigint): number {
  return n > BigInt(Number.MAX_SAFE_INTEGER) ? Number.MAX_SAFE_INTEGER : Number(n);
}
