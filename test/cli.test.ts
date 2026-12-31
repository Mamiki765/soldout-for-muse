// SOLD OUT for Muse — 管理コマンド (dist/src/main.js) の決まり。デプロイのときに本番の DB に打つものなので、
// 「二重に配らない」「変な引数は何も書かずに断る」を確かめる。
// This program is free software under the GNU GPL v2 or later. See LICENSE.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openShop } from '../src/engine/actions.js';
import { OTOSHIDAMA } from '../src/engine/campaign.js';
import { Game } from '../src/engine/game.js';
import { NEWYEAR_TIMES } from '../src/engine/newyear-state.js';
import { DEFAULT_CONFIG } from '../src/config.js';
import { serveLockPath } from '../src/serve-lock.js';
import { sha256, Store } from '../src/store.js';

const CIG = 132;

function withDb(fn: (db: string, run: (...args: string[]) => ReturnType<typeof spawnSync>) => void): void {
  const dir = mkdtempSync(join(tmpdir(), 'so-cli-'));
  const db = join(dir, 'so.sqlite');
  const run = (...args: string[]) =>
    spawnSync(process.execPath, ['--disable-warning=ExperimentalWarning', 'dist/src/main.js', ...args], {
      env: { ...process.env, DB_PATH: db, PORT: '0', HOST: '127.0.0.1' },
      timeout: 30_000,
      encoding: 'utf8',
      windowsHide: true,
    });
  try {
    fn(db, run);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function seedShop(db: string, now = Math.floor(Date.now() / 1000)): void {
  const store = new Store(db);
  const world = store.loadWorld(now);
  const g = new Game(world, DEFAULT_CONFIG, { next: Math.random }, now);
  openShop(g, { name: 'mute', shopname: 'ミュート商店' });
  store.saveWorld(world, g.newLogs, now, DEFAULT_CONFIG.logExpireTime);
  store.close();
}

const cigarettes = (db: string): number => {
  const store = new Store(db);
  const w = store.loadWorld(Math.floor(Date.now() / 1000));
  store.close();
  return w.shops[0].item[CIG - 1];
};

test('set-invite: 2.0.1 で外したので断り、何も書かない', () => {
  withDb((db, run) => {
    assert.notEqual(run('set-invite', 'abc').status, 0);
    const store = new Store(db);
    assert.equal(store.getSetting('invite_hash'), undefined);
    store.close();
  });
});

test('set-party-invite: mip_ で始まらない値は断り、何も書かない', () => {
  withDb((db, run) => {
    assert.notEqual(run('set-party-invite', 'mct_xxx').status, 0);
    const store = new Store(db);
    assert.equal(store.getSetting('party_join_invite'), undefined);
    store.close();
  });
});

test('give-time: 同じ名前の配布は一度きり。二度目は断り、持ち物も増えない', () => {
  withDb((db, run) => {
    seedShop(db);
    const r1 = run('give-time', '4', 'cli-test');
    assert.equal(r1.status, 0, String(r1.stderr));
    const after = cigarettes(db);
    assert.ok(after > 0);
    const r2 = run('give-time', '4', 'cli-test');
    assert.notEqual(r2.status, 0);
    assert.equal(cigarettes(db), after);
    // 名前を変えれば別の配布として配れる
    assert.equal(run('give-time', '4', 'cli-test-2').status, 0);
    assert.ok(cigarettes(db) >= after);
  });
});

test('give-time: 本数や名前がおかしいときは断る', () => {
  withDb((db, run) => {
    seedShop(db);
    assert.notEqual(run('give-time', '0', 'x').status, 0);
    assert.notEqual(run('give-time', '4', 'Bad Name').status, 0);
    assert.equal(cigarettes(db), 0);
  });
});

test('give-otoshidama: 見るだけでは配らず、配るのは一度きり。打ち直しても失敗にせず、増えない', () => {
  withDb((db, run) => {
    seedShop(db);
    const bags = () => {
      const store = new Store(db);
      const w = store.loadWorld(Math.floor(Date.now() / 1000));
      store.close();
      return w.shops[0].item[OTOSHIDAMA - 1];
    };
    assert.equal(run('give-otoshidama', '--dry-run').status, 0);
    assert.equal(bags(), 0);
    const r1 = run('give-otoshidama');
    assert.equal(r1.status, 0, String(r1.stderr));
    assert.equal(bags(), 1);
    const r2 = run('give-otoshidama');
    assert.equal(r2.status, 0, String(r2.stderr));
    assert.match(String(r2.stdout), /配り済み/);
    assert.equal(bags(), 1);
  });
});

test('give-otoshidama: サーバーが動いている間は断って何も変えない。サーバーが落ちたあとなら配れる', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'so-cli-'));
  const db = join(dir, 'so.sqlite');
  // 三が日に走らせても、サーバーが起動してすぐ自分で配らないよう、元日の前の日の時計で動かす
  const eve = NEWYEAR_TIMES.start - 86400;
  seedShop(db, eve);
  const clock = `data:text/javascript,const n=Date.now,d=${eve * 1000}-n();Date.now=()=>n()+d`;
  const node = ['--disable-warning=ExperimentalWarning', '--import', clock, 'dist/src/main.js'];
  const env = { ...process.env, DB_PATH: db, PORT: '0', HOST: '127.0.0.1' };
  const run = (...args: string[]) => spawnSync(process.execPath, [...node, ...args], { env, encoding: 'utf8', windowsHide: true });
  const bags = () => {
    const store = new Store(db);
    const w = store.loadWorld(Math.floor(Date.now() / 1000));
    store.close();
    return [w.shops[0].item[OTOSHIDAMA - 1], w.gifted];
  };
  const server = spawn(process.execPath, [...node, 'serve'], { env, windowsHide: true });
  const exited = new Promise((r) => server.once('exit', r));
  try {
    await new Promise<void>((ok, ng) => {
      server.stdout.on('data', (d) => { if (String(d).includes('SOLD OUT for Muse:')) ok(); });
      server.once('exit', () => ng(new Error('サーバーが起動しませんでした')));
    });
    const r = run('give-otoshidama');
    assert.notEqual(r.status, 0);
    assert.match(r.stderr, /動いているので配りません/);
    assert.deepEqual(bags(), [0, undefined]);
    assert.equal(run('give-otoshidama', '--dry-run').status, 0, '見るだけなら動いていてよい');
    server.kill('SIGKILL');
    await exited;
    assert.equal(run('give-otoshidama').status, 0, '落ちても錠は残らない');
    assert.equal(bags()[0], 1);
  } finally {
    server.kill('SIGKILL');
    await exited;
    rmSync(dir, { recursive: true, force: true });
  }
});

test('serve: 動いている印を付けられないときは起動しない', () => {
  withDb((db, run) => {
    mkdirSync(serveLockPath(db)); // 錠のファイルを開けない状態
    const r = run('serve');
    assert.equal(r.error, undefined);
    assert.notEqual(r.status, 0);
    assert.doesNotMatch(String(r.stdout), /SOLD OUT for Muse:/);
  });
});

test('give-time-list: 店ごとの本数で配り、同じ名前は一度きり。--dry-run と変な引数は何も書かない', () => {
  withDb((db, run) => {
    seedShop(db);
    const store = new Store(db);
    const id = store.loadWorld(Math.floor(Date.now() / 1000)).shops[0].id;
    store.close();
    assert.equal(run('give-time-list', `${id}:6`, 'list-test', '--dry-run').status, 0);
    assert.equal(cigarettes(db), 0, '見るだけでは配らない');
    assert.notEqual(run('give-time-list', `${id}:6,${id}:2`, 'list-test').status, 0, '同じ店を2回は断る');
    assert.notEqual(run('give-time-list', `${id}:0`, 'list-test').status, 0);
    assert.notEqual(run('give-time-list', `${id}:6`, 'Bad Name').status, 0);
    assert.equal(cigarettes(db), 0);
    const r1 = run('give-time-list', `${id}:6`, 'list-test', 'お詫びです');
    assert.equal(r1.status, 0, String(r1.stderr));
    const after = cigarettes(db);
    assert.ok(after > 0);
    assert.notEqual(run('give-time-list', `${id}:6`, 'list-test').status, 0);
    assert.equal(cigarettes(db), after, '二度目は配らない');
  });
});
