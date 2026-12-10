import type { DatabaseSync } from 'node:sqlite';
import { newChar, type AdvChar, type RunRecord } from './types.js';
import rules from '../data/adventure.json' with { type: 'json' };

export class AdventureStore {
  constructor(readonly db: DatabaseSync) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS adv_chars (
        shop_id INTEGER PRIMARY KEY, json TEXT NOT NULL, updated_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS adv_runs (
        id INTEGER PRIMARY KEY AUTOINCREMENT, slot INTEGER NOT NULL, at INTEGER NOT NULL,
        members TEXT NOT NULL, json TEXT NOT NULL, UNIQUE(slot, members)
      );
      CREATE INDEX IF NOT EXISTS adv_runs_at ON adv_runs(at);
      CREATE TABLE IF NOT EXISTS adv_state (key TEXT PRIMARY KEY, value INTEGER NOT NULL);
    `);
  }
  char(shopId: number): AdvChar {
    const row = this.db.prepare('SELECT json FROM adv_chars WHERE shop_id=?').get(shopId);
    return row ? JSON.parse(String(row.json)) : newChar(shopId);
  }
  saveChar(c: AdvChar, now: number): void {
    this.db.prepare(`INSERT INTO adv_chars(shop_id,json,updated_at) VALUES(?,?,?)
      ON CONFLICT(shop_id) DO UPDATE SET json=excluded.json, updated_at=excluded.updated_at`)
      .run(c.shopId, JSON.stringify(c), now);
  }
  last(key: 'last_slot' | 'last_auction_period'): number | undefined {
    const row = this.db.prepare('SELECT value FROM adv_state WHERE key=?').get(key);
    return row && Number(row.value);
  }
  /** 街と同じ書き込みトランザクションの中で取得する。失敗時はこの印も巻き戻る。 */
  advance(key: 'last_slot' | 'last_auction_period', value: number): boolean {
    return !!this.db.prepare(`INSERT INTO adv_state(key,value) VALUES(?,?)
      ON CONFLICT(key) DO UPDATE SET value=excluded.value WHERE excluded.value > adv_state.value`)
      .run(key, value).changes;
  }
  addRun(run: RunRecord): number {
    const members = ',' + run.party.map(m => m.id).sort((a,b) => a-b).join(',') + ',';
    return Number(this.db.prepare('INSERT INTO adv_runs(slot,at,members,json) VALUES(?,?,?,?)')
      .run(run.slot, run.at, members, JSON.stringify(run)).lastInsertRowid);
  }
  runs(shopId: number, now: number, id?: number): (RunRecord & { id: number })[] {
    const args = [`%,${shopId},%`, now - rules.schedule.keep_days * 86400];
    if (id !== undefined) args.push(id);
    return this.db.prepare(`SELECT id,json FROM adv_runs WHERE members LIKE ? AND at >= ?
      ${id === undefined ? '' : 'AND id=?'} ORDER BY at DESC, id DESC`).all(...args)
      .map(row => ({ ...JSON.parse(String(row.json)), id: Number(row.id) }));
  }
  sweep(now: number): void {
    this.db.prepare('DELETE FROM adv_runs WHERE at < ?').run(now - rules.schedule.keep_days * 86400);
  }
}
