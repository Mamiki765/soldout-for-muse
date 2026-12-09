// SOLD OUT for Muse — Codex 総点検 (2.6.1) の残り (2.7.1) で直したところの決まり。
// This program is free software under the GNU GPL v2 or later. See LICENSE.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { DEFAULT_CONFIG as BASE_CONFIG } from '../src/config.js';
import { itemNoByName, MAX_ITEM } from '../src/data/catalog.js';
import { enterShop, openShop } from '../src/engine/actions.js';
import { Game } from '../src/engine/game.js';
import { cancelOrder, createOrder, orders, periodNo, sweepOrders } from '../src/engine/orders.js';
import { seededRng } from '../src/engine/rng.js';
import { newWorld, type Shop, type World } from '../src/engine/types.js';
import { giveXmasEve, openXmasSeason, XMAS_EVE_DAY, XMAS_EVENT, xmasWindow } from '../src/engine/xmas.js';
import { startServer } from './helpers.js';

const DEFAULT_CONFIG = { ...BASE_CONFIG, couponTime: 0 };
const T0 = 1_800_000_000;
const H = 3600;
const D = DEFAULT_CONFIG.oneDayTime;
const LEATHER = itemNoByName('獣の革');

function setup() {
  const world = newWorld(T0, MAX_ITEM);
  const g0 = new Game(world, DEFAULT_CONFIG, seededRng(1), T0);
  const buyer = openShop(g0, { name: 'ruri', shopname: '瑠璃のしおり堂' });
  buyer.time = T0 - 48 * H;
  buyer.money = 1_000_000;
  // 決算の区切り。最初の募集を出す時刻より後に来るよう、1日先のものを使う
  const boundary = g0.nextPeriodTime() + D;
  return { world, buyer, boundary };
}

function act<T>(world: World, dt: Shop, now: number, fn: (g: Game) => T): T {
  const g = new Game(world, DEFAULT_CONFIG, seededRng(2), now);
  enterShop(g, g.shopById(dt.id)!, true);
  return fn(g);
}
const post = (world: World, dt: Shop, now: number, hours: number) =>
  act(world, dt, now, (g) => createOrder(g, g.shopById(dt.id)!, { itemno: LEATHER, price: 100, count: 10, hours, renew: 'repost', repeat: 3 }));
const shopOf = (world: World, id: number) => world.shops.find((s) => s.id === id)!;

test('期限切れの募集は、どの募集も合わせて期限の早い順に進める (前の期の再掲を次の期の回数で数えない)', () => {
  const { world, buyer, boundary } = setup();
  buyer.showcasecount = 3; // 同時に2件出せるように
  // 先に出した募集は決算の区切りちょうどに、あとから出した募集はその手前に期限が来る
  const first = post(world, buyer, boundary - 10 * H, 10);
  const second = post(world, buyer, boundary - 10 * H + 60, 9);
  assert.equal(first.expires, boundary);
  assert.ok(second.expires < boundary);
  const g = new Game(world, DEFAULT_CONFIG, seededRng(3), boundary);
  sweepOrders(g, boundary);
  const left = orders(g);
  assert.equal(left.length, 2, '両方とも再掲される');
  assert.equal(world.orderStats!.period, periodNo(g), '回数表は区切りのあとの期');
  assert.equal(world.orderStats!.posted[buyer.id], 1, '区切りのあとの期に数えるのは、区切りちょうどに再掲した1件だけ');
});

test('無料で再掲した募集を次の期に取り下げたとき、戻す時間は払った期から引く (次の期の別の行動の分を減らさない)', () => {
  const { world, buyer, boundary } = setup();
  const o = post(world, buyer, boundary - 5 * H, 10); // 払ったのは区切りの前の期、期限は区切りのあと
  const paid = o.time;
  assert.ok(paid > 0);
  sweepOrders(new Game(world, DEFAULT_CONFIG, seededRng(3), o.expires), o.expires);
  const re = world.orders!.find((x) => x.id === o.id)!;
  assert.equal(re.created, boundary + 5 * H, '1個も届かなかったので無料で再掲');
  assert.equal(re.time, paid, '前の回の時間を引き継ぐ');
  // 区切りのあとの期: 決算が済み、この期には別の行動で時間を使っている
  const b = shopOf(world, buyer.id);
  b.timesinceprev = boundary - D;
  b.timesince = boundary;
  b.timeyesterday = paid + 100;
  b.timetoday = 500;
  act(world, buyer, boundary + 6 * H, (g) => cancelOrder(g, g.shopById(buyer.id)!, o.id));
  assert.equal(shopOf(world, buyer.id).timetoday, 500, '今期の使用時間は変わらない');
  assert.equal(shopOf(world, buyer.id).timeyesterday, 100, '払った前の期の使用時間から引く');
});

test('年明けに前の年のイブを追いついて処理しても、その年の分として配り、翌年のイブの贈り物は残る', () => {
  const world = newWorld(T0, MAX_ITEM);
  const g0 = new Game(world, DEFAULT_CONFIG, seededRng(1), T0);
  openShop(g0, { name: 'ruri', shopname: '瑠璃のしおり堂' });
  const year = xmasWindow(T0).year;
  const eve = Date.UTC(year, 11, XMAS_EVE_DAY, 3) / 1000; // 日本時間の昼
  // 街の時計はイブの前で止まっていて、年明けにアクセスが来た
  const g = new Game(world, DEFAULT_CONFIG, seededRng(2), Date.UTC(year + 1, 0, 3) / 1000);
  openXmasSeason(g, eve - D);
  assert.ok(XMAS_EVENT in world.events);
  giveXmasEve(g, eve);
  assert.equal(g.homeGifts.length, 1, 'その年のイブの贈り物は配る');
  assert.equal(world.xmas!.year, year, '状態は区切りの時刻の年のもの');
  assert.equal(world.xmas!.eve, true);
  // 翌年の行事
  delete world.events[XMAS_EVENT];
  const nextEve = Date.UTC(year + 1, 11, XMAS_EVE_DAY, 3) / 1000;
  const g2 = new Game(world, DEFAULT_CONFIG, seededRng(3), nextEve);
  openXmasSeason(g2, nextEve - D);
  giveXmasEve(g2, nextEve);
  assert.equal(g2.homeGifts.length, 1, '翌年のイブにも配る');
});

test('キットの作り方 (build-kit.sh) がばらで置く街の地図の絵とスクリプトは、/assets/kit/town/ で読める', async () => {
  const script = readFileSync(resolve('tools/build-kit.sh'), 'utf8');
  const line = script.split('\n').find((l) => l.includes('"$OUT/town/"'));
  assert.ok(line, 'build-kit.sh に街の地図をばらで置く行がある');
  const sources = line!
    .replace(/^.*?&&\s*cp\s+/, '')
    .replace(/\s+"\$OUT\/town\/".*$/, '')
    .split(/\s+/)
    .flatMap((p) => {
      if (!p.includes('*')) return [p];
      const dir = dirname(p);
      const re = new RegExp('^' + basename(p).replace(/\./g, '\\.').replace(/\*/g, '.*') + '$');
      return readdirSync(dir).filter((f) => re.test(f)).map((f) => join(dir, f));
    });
  assert.ok(sources.length >= 5);
  // VM と同じに、画像の箱の kit/town へ写す
  const assets = mkdtempSync(join(tmpdir(), 'so-kit-'));
  mkdirSync(join(assets, 'kit', 'town'), { recursive: true });
  for (const s of sources) copyFileSync(s, join(assets, 'kit', 'town', basename(s)));
  const t = await startServer({ assetsDir: assets, kitDir: resolve('kit') });
  try {
    for (const s of sources) {
      const r = await fetch(`${t.base}/assets/kit/town/${basename(s)}`);
      assert.equal(r.status, 200, basename(s));
      await r.arrayBuffer();
    }
    // 見本の HTML はページとしては配らない (zip の中だけ)
    assert.equal((await fetch(`${t.base}/assets/kit/town/town-sample.html`)).status, 404);
    assert.equal((await fetch(`${t.base}/assets/kit/town/../../package.json`)).status, 404);
  } finally {
    t.server.close();
    t.store.close();
    rmSync(assets, { recursive: true, force: true });
  }
});
