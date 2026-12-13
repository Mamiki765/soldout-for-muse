import { artifactSlots } from './data.js';
import type { DatabaseSync } from 'node:sqlite';
import { newChar, type AdvChar, type LootItem, type RunRecord, type PersonalRun } from './types.js';
import rules from '../data/adventure.json' with { type: 'json' };

export class AdventureStore {
  constructor(readonly db: DatabaseSync) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS auctions (
        loot_id INTEGER PRIMARY KEY, seller INTEGER NOT NULL, min_price INTEGER NOT NULL,
        registered_period INTEGER NOT NULL, opened_period INTEGER, state TEXT NOT NULL,
        top_bid INTEGER NOT NULL DEFAULT 0, top_bidder INTEGER, valuation INTEGER NOT NULL,
        sold_price INTEGER, buyer TEXT, settled_at INTEGER
      );
      CREATE INDEX IF NOT EXISTS auctions_state ON auctions(state,opened_period);
      CREATE TABLE IF NOT EXISTS auction_holds (
        shop_id INTEGER NOT NULL, loot_id INTEGER NOT NULL UNIQUE, amount INTEGER NOT NULL, PRIMARY KEY(shop_id,loot_id)
      );
      CREATE TABLE IF NOT EXISTS adv_rescues (shop_id INTEGER NOT NULL, at INTEGER NOT NULL);
      CREATE INDEX IF NOT EXISTS adv_rescues_at ON adv_rescues(at);
      CREATE TABLE IF NOT EXISTS adv_events (id INTEGER PRIMARY KEY AUTOINCREMENT,shop_id INTEGER NOT NULL,at INTEGER NOT NULL,kind TEXT NOT NULL,message TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS adv_events_shop ON adv_events(shop_id,at);
      CREATE TABLE IF NOT EXISTS adv_loot (
        id INTEGER PRIMARY KEY AUTOINCREMENT, owner_shop INTEGER NOT NULL, state TEXT NOT NULL,
        found_at INTEGER NOT NULL, json TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS adv_loot_owner ON adv_loot(owner_shop, state);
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
  held(shopId: number): number {
    const row = this.db.prepare('SELECT coalesce(sum(amount),0) AS total FROM auction_holds WHERE shop_id=?').get(shopId)!;
    return Number(row.total);
  }
  event(shopId: number, at: number, kind: 'auction' | 'gear' | 'bid_returned', message: string): void {
    this.db.prepare('INSERT INTO adv_events(shop_id,at,kind,message) VALUES(?,?,?,?)').run(shopId,at,kind,message);
  }
  events(shopId: number, now: number) {
    return this.db.prepare('SELECT id,kind,message FROM adv_events WHERE shop_id=? AND at>=? ORDER BY id DESC')
      .all(shopId, now - rules.schedule.keep_days * 86400);
  }
  item(id: number): LootItem | undefined {
    const row = this.db.prepare('SELECT id,json FROM adv_loot WHERE id=?').get(id);
    return row && { ...JSON.parse(String(row.json)), id: Number(row.id) };
  }
  items(shopId: number): LootItem[] {
    return this.db.prepare("SELECT id,json FROM adv_loot WHERE owner_shop=? AND state IN ('bag','equipped','listed') ORDER BY id")
      .all(shopId).map(row => ({ ...JSON.parse(String(row.json)), id: Number(row.id) }));
  }
  insert(item: Omit<LootItem,'id'>): LootItem {
    const result = this.db.prepare('INSERT INTO adv_loot(owner_shop,state,found_at,json) VALUES(?,?,?,?)')
      .run(item.ownerShop,item.state,item.foundAt,JSON.stringify(item));
    return { ...item, id: Number(result.lastInsertRowid) };
  }
  saveItem(item: LootItem): void {
    this.db.prepare('UPDATE adv_loot SET owner_shop=?,state=?,json=? WHERE id=?')
      .run(item.ownerShop,item.state,JSON.stringify(item),item.id);
  }
  bagSpace(shopId: number): number {
    const used = this.db.prepare(`SELECT count(*) AS n FROM adv_loot WHERE owner_shop=? AND state='bag'
      AND json_extract(json,'$.origin')='shop'`).get(shopId)!;
    return rules.gear.bag_max - Number(used.n);
  }
  warehouse(shopId: number) {
    const counts = this.db.prepare(`SELECT count(*) AS n, sum(CASE WHEN state='bag' AND NOT json_extract(json,'$.used') THEN 1 ELSE 0 END) AS eligible
      FROM adv_loot WHERE owner_shop=? AND state IN ('bag','listed') AND json_extract(json,'$.origin')='dungeon'`).get(shopId)!;
    const reserved = Number(this.db.prepare('SELECT count(*) AS n FROM auction_holds WHERE shop_id=?').get(shopId)!.n);
    const count=Number(counts.n), capacity=rules.gear.artifact_max, eligible=Number(counts.eligible??0);
    const space=Math.max(0,capacity-count-reserved);
    const recommend=count>rules.gear.artifact_warn && eligible>0;
    return {count,capacity,reserved,space,eligible,recommend};
  }
  char(shopId: number): AdvChar {
    const row = this.db.prepare('SELECT json FROM adv_chars WHERE shop_id=?').get(shopId);
    const c: AdvChar=row ? JSON.parse(String(row.json)) : newChar(shopId);
    c.materials??={};
    c.scout??=false;
    c.tactics??=[];
    // 旧版の発見品は同じ番号の魂枠に移す。店の商品には触れない。
    for(const [i,slot] of artifactSlots.entries()){
      const acc=('acc'+(i+1)) as keyof AdvChar['gear'];
      const old=c.gear[acc];
      if(old?.kind==='loot'&&!c.gear[slot]){c.gear[slot]=old;delete c.gear[acc];}
    }
    return c;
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
  addRun(run: RunRecord, personal: Record<number,PersonalRun> = {}): number {
    const members = ',' + run.party.map(m => m.id).sort((a,b) => a-b).join(',') + ',';
    return Number(this.db.prepare('INSERT INTO adv_runs(slot,at,members,json) VALUES(?,?,?,?)')
      .run(run.slot, run.at, members, JSON.stringify({ ...run, personal })).lastInsertRowid);
  }
  runs(shopId: number, now: number, id?: number, latest = false): (RunRecord & { id: number; personal?: PersonalRun })[] {
    const args = [`%,${shopId},%`, now - rules.schedule.keep_days * 86400];
    if (id !== undefined) args.push(id);
    return this.db.prepare(`SELECT id,json FROM adv_runs WHERE members LIKE ? AND at >= ?
      ${id === undefined ? '' : 'AND id=?'} ORDER BY at DESC, id DESC ${latest ? 'LIMIT 1' : ''}`).all(...args)
      .map(row => {
        // 同行者の支度は返さない。旧版の記録には personal がない。
        const { personal, ...run } = JSON.parse(String(row.json));
        return { ...run, id:Number(row.id), personal:personal?.[shopId] };
      });
  }
  sweep(now: number): void {
    this.db.prepare('DELETE FROM adv_rescues WHERE at < ?').run(now - rules.schedule.keep_days * 86400);
    this.db.prepare('DELETE FROM adv_events WHERE at < ?').run(now - rules.schedule.keep_days * 86400);
    this.db.prepare('DELETE FROM adv_runs WHERE at < ?').run(now - rules.schedule.keep_days * 86400);
  }
}
