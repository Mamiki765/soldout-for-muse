// 退会した店主のデータを実際に消す purge-owner (2026-12-15) の決まり
// This program is free software under the GNU GPL v2 or later. See LICENSE.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DEFAULT_CONFIG as BASE_CONFIG } from '../src/config.js';
import { MailBox } from '../src/api/mail.js';
import { PURGED_OWNER_LABEL, PURGED_OWNER_NAME, PURGED_SHOP_LABEL, purgeOwner } from '../src/purge.js';
import { Store } from '../src/store.js';
import { partyToken, startServer } from './helpers.js';

const DEFAULT_CONFIG = { ...BASE_CONFIG, couponTime: 0 };
const T0 = 1_800_000_000;

async function town() {
  const dir = mkdtempSync(join(tmpdir(), 'soldout-purge-'));
  const store = new Store(join(dir, 'town.sqlite'));
  const s = await startServer({ store, clock: () => T0 });
  let n = 0;
  const register = async (token: string, shopname: string) => {
    const r = await fetch(s.base + '/api/v1/register?format=json', { method: 'POST', headers: { authorization: 'Bearer ' + token }, body: JSON.stringify({ name: 'p' + ++n, shopname }) });
    assert.equal(r.status, 201, await r.clone().text());
    return ((await r.json()) as { shop_id: number }).shop_id;
  };
  const leaver = await register(partyToken('shiro'), 'しろい雑貨店');
  const stayer = await register(partyToken('kuro'), 'くろい道具屋');
  s.server.close();
  const som = store.ownerByShop(leaver)!.som;
  const other = store.ownerByShop(stayer)!.som;
  // 手紙のやりとり (相手の手紙には退会する店の名前が出てくる)
  const mail = new MailBox(store);
  const me = store.ownerBySom(som)!;
  const you = store.ownerBySom(other)!;
  const th = mail.send(me, 'しろい雑貨店', you, 'しろい雑貨店からのご案内', 'しろい雑貨店です。よろしく', T0);
  mail.reply(you, 'くろい道具屋', th.thread, 'しろい雑貨店さん、こちらこそ', T0 + 60);
  mail.send(me, 'しろい雑貨店', you, 'もう一通', '返事のない手紙', T0 + 120);
  // 店主ごとの記録
  store.db.prepare('INSERT INTO owner_tax_totals(som,sales,deposit) VALUES(?,?,?) ON CONFLICT(som) DO UPDATE SET sales=excluded.sales').run(som, 100, 0);
  store.db.prepare(`INSERT INTO owner_likes(som,total,balance,period,period_earned,exchanged,month,month_earned,auto,flowers) VALUES(?,1,1,0,1,0,'',1,1,0)`).run(som);
  store.putHomeItem(som, 'chair', null, 0);
  store.db.prepare("INSERT INTO survey_answers VALUES('s1',?,?,?,'',?,?,?)").run(som, leaver, 'しろい雑貨店', '{}', T0, T0);
  // 他店の明細に出てくる店名と、この店の明細
  const log = store.db.prepare('INSERT INTO logs(time,mode,from_id,to_id,msg) VALUES(?,?,?,?,?)');
  log.run(T0, 0, stayer, 0, 'しろい雑貨店から獣の革を買いました');
  log.run(T0, 0, leaver, 0, '獣の革を仕入れました');
  // 前の店名 (改名の出来事は街全体の行に残る)
  log.run(T0 - 60, 1, 0, 0, 'もとの雑貨店が「しろい雑貨店」へ改名しました');
  log.run(T0, 0, stayer, 0, 'もとの雑貨店さんとは前に取引しました');
  // 前回の決算の知らせ (街の保存に入る) と、2.0.1 の移し替え前の街の写し
  const w = store.loadWorld(T0);
  w.periodLog.push({ time: T0, mode: 2, from: 0, to: 0, msg: '前回の決算で しろい雑貨店 が一番売れました' });
  store.saveWorld(w, [], T0, 3600);
  store.db.exec('CREATE TABLE world_legacy (id INTEGER PRIMARY KEY, json TEXT NOT NULL, saved_at INTEGER NOT NULL)');
  store.db.prepare('INSERT INTO world_legacy VALUES (1, ?, ?)').run(JSON.stringify(w), T0);
  // 画像
  const assets = join(dir, 'assets');
  mkdirSync(assets);
  writeFileSync(join(assets, 'icon-x.webp'), 'x');
  store.updateOwner(som, { icon_file: 'icon-x.webp' }, T0);
  store.db.prepare("INSERT INTO assets(seq,file,som,kind,w,h,bytes,created_at) VALUES(1,'icon-x.webp',?,'icon',1,1,1,?)").run(som, T0);
  store.setSetting('assets_seq', '1');
  return { dir, store, som, other, leaver, stayer, assets, done: () => { store.close(); rmSync(dir, { recursive: true, force: true }); } };
}

test('見込みでは何も書かない', async (t) => {
  const s = await town();
  t.after(() => s.done());
  const r = purgeOwner(s.store, DEFAULT_CONFIG, s.som, T0 + 300, { dry: true, assetsDir: s.assets });
  assert.ok(r.closedNow);
  assert.ok((r.deleted.mail ?? 0) > 0 && (r.deleted.logs ?? 0) > 0);
  assert.equal(s.store.ownerBySom(s.som)!.shop_id, s.leaver, '店はまだ開いたまま');
  assert.ok(s.store.loadWorld(T0 + 300).shops.some((x) => x.id === s.leaver));
  assert.ok(existsSync(join(s.assets, 'icon-x.webp')));
});

test('消すと、退会する店主の店・記録・手紙・画像が残らず、写し (closed_shops) も作らない', async (t) => {
  const s = await town();
  t.after(() => s.done());
  purgeOwner(s.store, DEFAULT_CONFIG, s.som, T0 + 300, { assetsDir: s.assets });
  const db = s.store.db;
  const n = (sql: string, ...a: (string | number)[]) => Number((db.prepare(sql).get(...a) as { n: number }).n);
  assert.ok(!s.store.loadWorld(T0 + 300).shops.some((x) => x.id === s.leaver), '街から店が外れる');
  assert.equal(n('SELECT COUNT(*) n FROM closed_shops WHERE som = ? OR shop_id = ?', s.som, s.leaver), 0);
  assert.equal(n('SELECT COUNT(*) n FROM logs WHERE from_id = ? OR to_id = ?', s.leaver, s.leaver), 0);
  assert.equal(n('SELECT COUNT(*) n FROM mail WHERE from_som = ?', s.som), 0);
  for (const tbl of ['owner_tax_totals', 'owner_likes', 'home_items', 'survey_answers', 'town_homes']) {
    assert.equal(n(`SELECT COUNT(*) n FROM ${tbl} WHERE som = ?`, s.som), 0, tbl);
  }
  assert.equal(n('SELECT COUNT(*) n FROM party_links WHERE shop_id = ?', s.leaver), 0);
  assert.ok(!existsSync(join(s.assets, 'icon-x.webp')), '画像ファイルも消す');
  // 画像を持っていたスペース (カーソル 1 まで読んだ) にも「消えた」と届く
  assert.ok(s.store.assetsCursor() > 1, '差分のカーソルが進む');
  assert.deepEqual(s.store.assetsRemovedSince(1), ['icon-x.webp']);
  // どこにも店名・名前 (前の店名も) が残らない
  const all = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as { name: string }[];
  for (const { name } of all) {
    const cols = (db.prepare(`PRAGMA table_info(${name})`).all() as { name: string; type: string }[]).filter((c) => /TEXT/i.test(c.type));
    for (const c of cols) {
      for (const nm of ['しろい雑貨店', 'もとの雑貨店']) {
        assert.equal(n(`SELECT COUNT(*) n FROM ${name} WHERE instr(${c.name}, ?) > 0`, nm), 0, `${name}.${c.name} に ${nm} が残っている`);
      }
    }
  }
});

test('店主番号は使い回さないよう残し、中身は空にする', async (t) => {
  const s = await town();
  t.after(() => s.done());
  purgeOwner(s.store, DEFAULT_CONFIG, s.som, T0 + 300);
  const ow = s.store.ownerBySom(s.som)!;
  assert.equal(ow.display_name, PURGED_OWNER_NAME);
  assert.equal(ow.party_owner_id, null);
  assert.equal(ow.shop_id, null);
  assert.equal(ow.icon_file, null);
  const next = s.store.createOwner({ shopId: null, name: '新しい人', nameSource: 'local', now: T0 + 400 });
  assert.notEqual(next.som, s.som);
  assert.throws(() => purgeOwner(s.store, DEFAULT_CONFIG, s.som, T0 + 500), /もう消してあります/);
});

test('他の人の記録は消さず、店名と名前だけ置き換える', async (t) => {
  const s = await town();
  t.after(() => s.done());
  const before = s.store.loadWorld(T0 + 300).shops.find((x) => x.id === s.stayer)!;
  purgeOwner(s.store, DEFAULT_CONFIG, s.som, T0 + 300);
  const db = s.store.db;
  const logs = db.prepare('SELECT msg FROM logs WHERE from_id = ?').all(s.stayer) as { msg: string }[];
  assert.ok(logs.some((l) => l.msg === `${PURGED_SHOP_LABEL}から獣の革を買いました`));
  const mails = db.prepare('SELECT body FROM mail WHERE from_som = ?').all(s.other) as { body: string }[];
  assert.equal(mails.length, 1, '相手の手紙は残る');
  assert.ok(mails[0].body.startsWith(PURGED_SHOP_LABEL));
  assert.ok(PURGED_OWNER_LABEL.length > 0);
  // 相手の手紙がある会話は残り、自分の手紙しか無い会話は消える
  assert.equal(Number((db.prepare('SELECT COUNT(*) n FROM mail_threads').get() as { n: number }).n), 1);
  assert.equal((db.prepare('SELECT subject FROM mail_threads').get() as { subject: string }).subject, `${PURGED_SHOP_LABEL}からのご案内`);
  // 前回の決算の知らせは残して名前だけ置き換え、前の形の写しからは店を外す
  assert.ok(s.store.loadWorld(T0 + 300).periodLog.some((l) => l.msg.includes(PURGED_SHOP_LABEL)));
  const legacy = JSON.parse((db.prepare('SELECT json FROM world_legacy').get() as { json: string }).json) as { shops: { id: number }[] };
  assert.ok(!legacy.shops.some((x) => x.id === s.leaver));
  assert.ok(legacy.shops.some((x) => x.id === s.stayer));
  // 残る店は変わらない
  const after = s.store.loadWorld(T0 + 300).shops.find((x) => x.id === s.stayer)!;
  assert.equal(after.money, before.money);
  assert.equal(s.store.ownerBySom(s.other)!.shop_id, s.stayer);
});

test('前の形の街の写しは、欄の名前を変えずに値だけ置き換える', async (t) => {
  const s = await town();
  t.after(() => s.done());
  // 店主名が欄の名前と同じ文字でも、写しの形は壊れない
  s.store.db.prepare('UPDATE owners SET display_name = ? WHERE som = ?').run('id', s.som);
  purgeOwner(s.store, DEFAULT_CONFIG, s.som, T0 + 300);
  const legacy = JSON.parse((s.store.db.prepare('SELECT json FROM world_legacy').get() as { json: string }).json) as { shops: { id: number }[] };
  assert.equal(legacy.shops.find((x) => x.id === s.stayer)?.id, s.stayer);
});
