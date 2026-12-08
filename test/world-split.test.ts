// SOLD OUT for Muse — 街の保存を分けた形 (2.0.1、world-split.ts) の決まり。
// 保存して読み直すと同じ街に戻る / 前の形から移せる・戻せる / 書くのは変わった行だけ / 失敗したら何も変わらない。
// This program is free software under the GNU GPL v2 or later. See LICENSE.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { Store } from '../src/store.js';
import { MAX_ITEM } from '../src/data/catalog.js';
import { newShop, newWorld, type World } from '../src/engine/types.js';

const T0 = 1_800_000_000;

function tempDb(): { file: string; done: () => void } {
  const dir = mkdtempSync(join(tmpdir(), 'so-split-'));
  return { file: join(dir, 'so.sqlite'), done: () => rmSync(dir, { recursive: true, force: true }) };
}

/** 店3つ・募集・明細・掘り出し物などが入った街 (中身の数字に意味はない) */
function sampleWorld(): World {
  const w = newWorld(T0, MAX_ITEM);
  for (const [i, id] of [105, 101, 103].entries()) {
    const s = newShop(id, MAX_ITEM);
    s.name = 'n' + id;
    s.shopname = '店' + id;
    s.money = 1000 * (i + 1);
    s.item[0] = i + 2;
    s.showcase = [1];
    s.price = [50 + i];
    s.exp = { 1: 300 + i };
    s.user = { memo: 'x' + i };
    if (i !== 2) s.costreports = [{ at: T0 - 100, total: 10 + i, showcase: 5, showcasecount: 1, items: 5 + i, untracked: 0, adjust: 0, lines: [[1, 5 + i, 0, 0]], tax: 0 }];
    w.shops.push(s);
  }
  w.nextid = 106;
  w.events = { cold: T0 + 3600 };
  w.orders = [{ id: 1, shop: 101, item: 1, price: 40, count: 5, left: 5, min: 0, escrow: 200, time: 10, created: T0, expires: T0 + 7200 }];
  w.orderSeq = 1;
  w.resale = { stock: { 1: 2 }, today: {}, yesterday: {} };
  w.mstat = { since: T0 - 100, items: { '1': [40, 60, 30, 50] } };
  w.periodLog = [{ time: T0 - 100, mode: 2, from: 0, to: 0, msg: '決算' }];
  return w;
}

/** 保存しない値 (status・point・housingRanks) を除いた、比べるための形 */
function plain(w: World): unknown {
  return JSON.parse(JSON.stringify(w, (k, v) => (k === 'status' || k === 'point' || k === 'housingRanks' ? undefined : v)));
}

const savedAt = (store: Store, table: string, col: string, id: number) =>
  (store.db.prepare(`SELECT saved_at FROM ${table} WHERE ${col} = ?`).get(id) as { saved_at: number } | undefined)?.saved_at;

test('保存して読み直すと同じ街に戻る (店の並び順・明細・募集・部品も)', () => {
  const { file, done } = tempDb();
  try {
    const w = sampleWorld();
    const a = new Store(file);
    a.saveWorld(w, [], T0, 3600);
    a.close();
    const b = new Store(file);
    const r = b.loadWorld(T0);
    assert.deepEqual(r.shops.map((s) => s.id), w.shops.map((s) => s.id));
    assert.deepEqual(plain(r), plain(w));
    // 確認スクリプト用のビューも同じ中身を返す
    const view = JSON.parse((b.db.prepare('SELECT json FROM world_json').get() as { json: string }).json);
    assert.deepEqual(view, plain(w));
    b.close();
  } finally {
    done();
  }
});

test('募集の一覧が空でも「空の一覧」のまま、無ければ無いまま戻る', () => {
  const { file, done } = tempDb();
  try {
    const store = new Store(file);
    // 読み直しに開いた接続も、一時フォルダを消す前に閉じる (閉じないと Windows で消せず EPERM)
    const reopened: Store[] = [];
    const reopen = () => {
      const s = new Store(file);
      reopened.push(s);
      return s;
    };
    try {
      const w = sampleWorld();
      w.orders = [];
      store.saveWorld(w, [], T0, 3600);
      assert.deepEqual(reopen().loadWorld(T0).orders, []);
      delete w.orders;
      store.saveWorld(w, [], T0 + 1, 3600);
      assert.equal(reopen().loadWorld(T0).orders, undefined);
    } finally {
      for (const s of reopened) s.close();
      store.close();
    }
  } finally {
    done();
  }
});

test('行動1回で書き直すのは変わった店だけ。ほかの店の行は前のまま', () => {
  const store = new Store(':memory:');
  const w = sampleWorld();
  store.saveWorld(w, [], T0, 3600);
  w.shops[1].money += 500;
  store.saveWorld(w, [], T0 + 60, 3600);
  assert.equal(savedAt(store, 'world_shops', 'id', 101), T0 + 60);
  assert.equal(savedAt(store, 'world_shops', 'id', 105), T0);
  assert.equal(savedAt(store, 'world_shops', 'id', 103), T0);
  // 明細は変わっていないので書かない
  assert.equal(savedAt(store, 'world_shop_reports', 'shop_id', 101), T0);
  assert.equal(store.loadWorld(T0).shops.find((s) => s.id === 101)?.money, w.shops[1].money);
});

test('閉店した店・締めた募集は読み直しても戻らない (明細の行も消える)', () => {
  const store = new Store(':memory:');
  const w = sampleWorld();
  store.saveWorld(w, [], T0, 3600);
  w.shops[0].status = 0; // 105 を閉店処理済みに
  w.orders = [];
  store.saveWorld(w, [], T0 + 60, 3600);
  const r = store.loadWorld(T0);
  assert.deepEqual(r.shops.map((s) => s.id), [101, 103]);
  assert.deepEqual(r.orders, []);
  assert.equal(savedAt(store, 'world_shop_reports', 'shop_id', 105), undefined);
});

test('保存に失敗したら、どの表も前のまま。次の保存では変わった分をちゃんと書く', () => {
  const store = new Store(':memory:');
  const w = sampleWorld();
  store.saveWorld(w, [], T0, 3600);
  const before = (store.db.prepare('SELECT json FROM world_json').get() as { json: string }).json;
  w.shops[2].money += 1;
  assert.throws(() => store.saveWorld(w, [], T0 + 60, 3600, () => { throw new Error('わざと'); }));
  assert.equal((store.db.prepare('SELECT json FROM world_json').get() as { json: string }).json, before);
  store.saveWorld(w, [], T0 + 120, 3600);
  assert.equal(store.loadWorld(T0).shops.find((s) => s.id === 103)?.money, w.shops[2].money);
});

test('前の形 (world 表の JSON 1行) の街は、起動したときに分けた形へ移り、中身は同じ', () => {
  const { file, done } = tempDb();
  try {
    const w = sampleWorld();
    const legacy = JSON.stringify(plain(w));
    const db = new DatabaseSync(file);
    db.exec('CREATE TABLE world (id INTEGER PRIMARY KEY CHECK (id = 1), json TEXT NOT NULL, saved_at INTEGER NOT NULL)');
    db.prepare('INSERT INTO world VALUES (1, ?, ?)').run(legacy, T0);
    db.close();
    const store = new Store(file);
    assert.deepEqual(plain(store.loadWorld(T0)), plain(w));
    // 前の表は名前を変えて残す (書かない)
    const names = store.db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ('world', 'world_legacy')").all().map((r) => r.name);
    assert.deepEqual(names, ['world_legacy']);
    store.close();
  } finally {
    done();
  }
});

test('export-world で前の形に書き戻せる。また起動すれば書き戻した街から移し直す', () => {
  const { file, done } = tempDb();
  try {
    const w = sampleWorld();
    const a = new Store(file);
    a.saveWorld(w, [], T0, 3600);
    assert.equal(a.exportLegacyWorld(T0 + 10), w.shops.length);
    const json = (a.db.prepare('SELECT json FROM world WHERE id = 1').get() as { json: string }).json;
    assert.deepEqual(JSON.parse(json), plain(w));
    a.close();
    // 前の版で遊んだつもりで world 表だけ書き換える
    const old = JSON.parse(json) as World;
    old.shops[0].money = 777;
    const db = new DatabaseSync(file);
    db.prepare('UPDATE world SET json = ? WHERE id = 1').run(JSON.stringify(old));
    db.close();
    const b = new Store(file);
    assert.equal(b.loadWorld(T0).shops[0].money, 777);
    b.close();
  } finally {
    done();
  }
});
