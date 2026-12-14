// SOLD OUT for Muse — 部屋 (ハウジング 2.0.0-alpha) の決まり
// This program is free software under the GNU GPL v2 or later. See LICENSE.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { registerShop, startServer } from './helpers.js';
import { HOME_WRITES_PER_HOUR, SPOTS } from '../src/home/home.js';
import { CATALOG_ITEMS } from '../src/home/furniture.js';
import { importHomeSeeds } from '../src/home/seed.js';
import { BASE_ITEMS, CATALOG, MAX_ITEM } from '../src/data/catalog.js';
import { DEFAULT_CONFIG } from '../src/config.js';
import { enterShop, openShop } from '../src/engine/actions.js';
import { Game } from '../src/engine/game.js';
import { settleShop } from '../src/engine/period.js';
import { wearStep } from '../src/engine/scripts.js';
import { turnProc } from '../src/engine/turn.js';
import { newWorld } from '../src/engine/types.js';
import { meData } from '../src/api/views.js';
import { itemUseTime, loadUses, useItemAction } from '../src/engine/use.js';
import { FIXED, HOUSING_OPEN, shelfTime, vanityMinutes, vanityMinutesBefore, type Ranks } from '../src/home/fixed.js';
import { newerVersion } from '../src/updates.js';

/** 形だけ正しい webp (VP8L の頭だけ。検品は頭しか見ない) */
function webp(w: number, h: number): Buffer {
  const vp8l = Buffer.alloc(6);
  vp8l[0] = 0x2f;
  vp8l.writeUInt32LE(((w - 1) & 0x3fff) | (((h - 1) & 0x3fff) << 14), 1);
  const head = Buffer.alloc(8);
  head.write('VP8L', 0, 'ascii');
  head.writeUInt32LE(vp8l.length, 4);
  const body = Buffer.concat([head, vp8l]);
  const riff = Buffer.alloc(12);
  riff.write('RIFF', 0, 'ascii');
  riff.writeUInt32LE(body.length + 4, 4);
  riff.write('WEBP', 8, 'ascii');
  return Buffer.concat([riff, body]);
}
const b64 = (w: number, h: number) => webp(w, h).toString('base64');

async function setup(clock: { now: number }) {
  const assetsDir = mkdtempSync(join(tmpdir(), 'soldout-home-'));
  const s = await startServer({ assetsDir, clock: () => clock.now, ratePerMinute: 10_000 });
  const a = await registerShop(s.base, '部屋の店', 'roomA');
  const b = await registerShop(s.base, '隣の店', 'roomB');
  const call = async (auth: Record<string, string>, method: string, path: string, body?: unknown) => {
    const r = await fetch(s.base + path, { method, headers: { ...auth, accept: 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: r.status, json: (await r.json()) as any };
  };
  const done = () => {
    s.server.close();
    rmSync(assetsDir, { recursive: true, force: true });
  };
  return { ...s, assetsDir, a, b, call, done };
}

test('私室から家具の画像一覧と、追加家具の原寸素材を参照できる', async () => {
  const t = await setup({now:1_800_000_000});
  try {
    const { json:room } = await t.call(t.a.auth,'GET','/api/v1/home');
    for (const url of [room.housing_guide.furniture_gallery,room.housing_guide.furniture_art,room.housing_guide.furniture_in_room]) {
      const image = await fetch(t.base + new URL(url).pathname);
      assert.equal(image.status,200);
      assert.match(image.headers.get('content-type') ?? '',/^image\/png/);
    }
    const catalogPath = new URL(room.housing_guide.furniture_art_catalog).pathname;
    const catalog = await (await fetch(t.base + catalogPath)).json() as {
      id:string; file:string; size:[number,number]; feet:[number,number]
    }[];
    assert.ok(catalog.some(f => f.id === 'telescope'));
    for (const f of catalog) {
      const response = await fetch(t.base + catalogPath.replace(/art\.json$/,'art/' + f.file));
      assert.equal(response.status,200,f.id);
      const png = Buffer.from(await response.arrayBuffer());
      assert.deepEqual([png.readUInt32BE(16),png.readUInt32BE(20)],f.size);
      assert.ok(f.feet.every((value,axis) => Number.isInteger(value) && value >= 0 && value <= f.size[axis]),f.id);
    }
  } finally {
    t.done();
  }
});

test('ドット絵の無い店は既定の Jolly が立ち、相棒は出ない', async () => {
  const clock = { now: 1_800_000_000 };
  const t = await setup(clock);
  try {
    const r = await t.call(t.a.auth, 'GET', '/api/v1/home');
    assert.equal(r.status, 200);
    assert.equal(r.json.chara.kind, 'default');
    assert.equal(r.json.chara.name, 'Jolly');
    assert.equal(r.json.partner, null);
    assert.deepEqual(r.json.choices.chara, ['default']);
    // 絵の作り方の欄は 2.2.4 で housing_guide に改名。前の名前 kit も同じ中身で残す (後方互換)
    const { note, ...oldKit } = r.json.kit;
    assert.deepEqual(oldKit, r.json.housing_guide);
    assert.match(note, /card\/frames/, '前の名前の欄には、スペース用キットの zip はここではないと案内を添える');
    // 背景と Jolly の絵、ドット絵の作り方と見本は合言葉なしで読める
    for (const url of [r.json.bg.url, r.json.chara.url, r.json.housing_guide.guide, r.json.housing_guide.furniture_guide, ...r.json.housing_guide.refs]) {
      const f = await fetch(t.base + new URL(url).pathname);
      assert.equal(f.status, 200);
    }
    // 名前だけの相棒がいても、Jolly の店では出さない
    assert.equal((await t.call(t.a.auth, 'POST', '/api/v1/profile/partner', { name: 'こもれび' })).status, 200);
    assert.equal((await t.call(t.a.auth, 'GET', '/api/v1/home')).json.partner, null);
  } finally {
    t.done();
  }
});

test('店主は 96×96、相棒は 48×48 か 96×96 の WebP だけ受け付ける', async () => {
  const clock = { now: 1_800_000_000 };
  const t = await setup(clock);
  try {
    for (const [w, h] of [[64, 96], [100, 100], [48, 48]]) {
      assert.equal((await t.call(t.a.auth, 'POST', '/api/v1/profile/chara', { image_base64: b64(w, h) })).status, 409);
    }
    assert.equal((await t.call(t.a.auth, 'POST', '/api/v1/profile/chara', { image_base64: Buffer.from('\x89PNG\r\n\x1a\n0000000000000000').toString('base64') })).status, 409);
    const c = await t.call(t.a.auth, 'POST', '/api/v1/profile/chara', { image_base64: b64(96, 96) });
    assert.equal(c.status, 201);
    assert.equal(c.json.chara.seed, false);
    assert.equal((await t.call(t.a.auth, 'POST', '/api/v1/profile/partner', { image_base64: b64(64, 64) })).status, 409);
    for (const n of [48, 96]) {
      const p = await t.call(t.a.auth, 'POST', '/api/v1/profile/partner', { image_base64: b64(n, n), name: 'こもれび' });
      assert.equal(p.status, 201);
      const home = (await t.call(t.a.auth, 'GET', '/api/v1/home')).json;
      assert.equal(home.chara.kind, 'own');
      assert.deepEqual(home.partner.size, [n, n]);
      assert.equal(home.partner.name, 'こもれび');
      // 足もとの点は絵の中にある
      assert.ok(home.partner.feet[0] > 0 && home.partner.feet[0] < n && home.partner.feet[1] > 0 && home.partner.feet[1] <= n);
    }
  } finally {
    t.done();
  }
});

test('初期配置 (000000) は本人の投稿を上書きせず、外すと初期配置に戻り、掃除でも消えない。3つから選べる', async () => {
  const clock = { now: 1_800_000_000 };
  const t = await setup(clock);
  const seedDir = mkdtempSync(join(tmpdir(), 'soldout-seed-'));
  try {
    const jolly = readFileSync('public/home/jolly-96.webp');
    writeFileSync(join(seedDir, 'som0001.webp'), jolly);
    writeFileSync(join(seedDir, 'som0001-partner.webp'), webp(48, 48));
    writeFileSync(join(seedDir, 'som0002.webp'), webp(64, 64)); // 大きさ違いは断る
    writeFileSync(join(seedDir, 'som0999.webp'), jolly); // 店主のいない som は飛ばす
    writeFileSync(join(seedDir, 'readme.txt'), 'x');
    const r1 = await importHomeSeeds(t.app.owners, seedDir, clock.now);
    assert.deepEqual(r1.added, ['som0001-partner.webp', 'som0001.webp']);
    assert.equal(r1.bad.length, 1);
    assert.deepEqual(r1.noOwner, ['som0999.webp']);
    assert.deepEqual(r1.ignored, ['readme.txt']);
    // 2回目は入れ済みとして飛ばす (同じファイル名の中身を変えない)
    const r2 = await importHomeSeeds(t.app.owners, seedDir, clock.now);
    assert.equal(r2.added.length, 0);
    assert.equal(r2.exists.length, 2);

    let home = (await t.call(t.a.auth, 'GET', '/api/v1/home')).json;
    assert.equal(home.chara.kind, 'seed');
    assert.equal(home.chara.file, 'som0001_000000.webp');
    assert.equal(home.partner.file, 'som0001_000000p.webp');
    assert.equal((await fetch(t.base + '/assets/som0001_000000.webp')).status, 200);
    assert.equal((await fetch(t.base + '/assets/som0001_000000p.webp')).status, 200);

    // 本人の投稿が入ると自動ではそちらが出るが、初期配置は残る
    const own = await t.call(t.a.auth, 'POST', '/api/v1/profile/chara', { image_base64: b64(96, 96) });
    assert.equal(own.status, 201);
    assert.notEqual(own.json.chara.file, 'som0001_000000.webp');
    home = (await t.call(t.a.auth, 'GET', '/api/v1/home')).json;
    assert.equal(home.chara.kind, 'own');
    assert.deepEqual(home.choices.chara, ['own', 'seed', 'default']);

    // 選べる: 集合絵 → Jolly (相棒は消える) → 自分
    assert.equal((await t.call(t.a.auth, 'POST', '/api/v1/home', { chara_pick: 'seed' })).json.room.chara.kind, 'seed');
    const def = (await t.call(t.a.auth, 'POST', '/api/v1/home', { chara_pick: 'default' })).json.room;
    assert.equal(def.chara.kind, 'default');
    assert.equal(def.partner, null);
    assert.equal((await t.call(t.a.auth, 'POST', '/api/v1/home', { chara_pick: 'own' })).json.room.chara.kind, 'own');
    assert.equal((await t.call(t.a.auth, 'POST', '/api/v1/home', { partner_pick: 'none' })).json.room.partner, null);
    // 持っていないものは選べない
    assert.equal((await t.call(t.b.auth, 'POST', '/api/v1/home', { chara_pick: 'seed' })).status, 409);
    assert.equal((await t.call(t.b.auth, 'POST', '/api/v1/home', { chara_pick: 'own' })).status, 409);

    // 自分の絵を外すと、own を選んだままでも初期配置に戻る
    assert.equal((await t.call(t.a.auth, 'DELETE', '/api/v1/profile/chara')).status, 200);
    home = (await t.call(t.a.auth, 'GET', '/api/v1/home')).json;
    assert.equal(home.chara.kind, 'seed');
    // 何日たっても初期配置は掃除されない (外した本人の絵は消える)
    clock.now += 40 * 86400;
    await t.app.owners.sweep(clock.now);
    assert.equal((await fetch(t.base + '/assets/som0001_000000.webp')).status, 200);
    assert.equal((await fetch(t.base + '/assets/' + own.json.chara.file)).status, 404);
  } finally {
    rmSync(seedDir, { recursive: true, force: true });
    t.done();
  }
});

test('立ち位置: 決まった番号だけ・店主と相棒は重ならない・rev 違いは 409・1時間の回数に上限', async () => {
  const clock = { now: 1_800_000_000 };
  const t = await setup(clock);
  try {
    await t.call(t.a.auth, 'POST', '/api/v1/profile/chara', { image_base64: b64(96, 96) });
    await t.call(t.a.auth, 'POST', '/api/v1/profile/partner', { image_base64: b64(48, 48) });
    assert.equal((await t.call(t.a.auth, 'POST', '/api/v1/home', {})).status, 409);
    assert.equal((await t.call(t.a.auth, 'POST', '/api/v1/home', { chara_spot: 0 })).status, 409);
    assert.equal((await t.call(t.a.auth, 'POST', '/api/v1/home', { chara_spot: SPOTS.length + 1 })).status, 409);
    assert.equal((await t.call(t.a.auth, 'POST', '/api/v1/home', { chara_spot: '2' })).status, 409);
    const ok = await t.call(t.a.auth, 'POST', '/api/v1/home', { chara_spot: 2, partner_spot: 3 });
    assert.equal(ok.status, 200);
    assert.equal(ok.json.room.chara.spot, 2);
    assert.equal(ok.json.room.partner.spot, 3);
    assert.equal((await t.call(t.a.auth, 'POST', '/api/v1/home', { partner_spot: 2 })).status, 409);
    // rev
    const rev = ok.json.room.rev;
    assert.equal((await t.call(t.a.auth, 'POST', '/api/v1/home', { chara_spot: 4, if_rev: rev - 1 })).status, 409);
    const next = await t.call(t.a.auth, 'POST', '/api/v1/home', { chara_spot: 4, if_rev: rev });
    assert.equal(next.status, 200);
    assert.ok(next.json.room.rev > rev);
    // ほかの店の部屋は変わらない
    assert.equal((await t.call(t.b.auth, 'GET', '/api/v1/home')).json.chara.spot, 1);
    // 1時間の上限 (ここまでの書き込みも数える)
    let last = 200;
    for (let i = 0; i < HOME_WRITES_PER_HOUR; i++) last = (await t.call(t.a.auth, 'POST', '/api/v1/home', { chara_spot: 1 + (i % 2) })).status;
    assert.equal(last, 429);
    clock.now += 3601;
    assert.equal((await t.call(t.a.auth, 'POST', '/api/v1/home', { chara_spot: 5 })).status, 200);
  } finally {
    t.done();
  }
});

test('部屋を書き換えても街のデータ (world) は変わらない。閉店しても部屋は som に残る', async () => {
  const clock = { now: 1_800_000_000 };
  const t = await setup(clock);
  try {
    await t.call(t.a.auth, 'GET', '/api/v1/home');
    const world = () => t.store.db.prepare("SELECT json, (SELECT MAX(saved_at) FROM world_parts) AS saved_at FROM world_json").get();
    const before = world();
    assert.equal((await t.call(t.a.auth, 'POST', '/api/v1/home', { chara_spot: 6 })).status, 200);
    assert.deepEqual(world(), before);
    // 閉店しても、ほかの店から som で同じ部屋が見える (建て直せば同じ som)
    t.app.owners.onClosed(t.a.shopId, clock.now);
    const other = await t.call(t.b.auth, 'GET', '/api/v1/home/som0001');
    assert.equal(other.status, 200);
    assert.equal(other.json.chara.spot, 6);
    assert.equal((await t.call(t.b.auth, 'GET', '/api/v1/home/som9999')).status, 404);
  } finally {
    t.done();
  }
});

test('観戦の部屋ページ: 閲覧は番号なし、編集モードは立ち位置の番号つき。店主ページからリンク', async () => {
  const clock = { now: 1_800_000_000 };
  const t = await setup(clock);
  try {
    const view = await (await fetch(t.base + '/view/home/som0001')).text();
    assert.ok(view.includes('jolly-96.webp'));
    assert.ok(!view.includes('class="spot"'));
    const edit = await (await fetch(t.base + '/view/home/som0001?mode=edit')).text();
    assert.equal(edit.split('class="spot"').length - 1, SPOTS.length);
    assert.equal((await fetch(t.base + '/view/home/som9999')).status, 404);
    assert.ok((await (await fetch(t.base + '/view/owner/som0001')).text()).includes('/view/home/som0001'));
  } finally {
    t.done();
  }
});

test('家具カタログ1で相棒に製作を頼み、完成した家具を置いて収納する', async () => {
  const clock = { now: 1_800_000_000 };
  const t = await setup(clock);
  try {
    const path = '/api/v1/home';
    const read = async () => (await t.call(t.a.auth,'GET',path)).json;
    const edit = (body: object, rev: number) => t.call(t.a.auth,'POST',path,{...body,if_rev:rev});
    const home = await read();
    const dt = t.app.world.shops.find(s => s.id === t.a.shopId)!;
    const decor = home.decor;
    // 最初のカタログ (家具カタログ1)。名前は版で変わる (2.13.0 で「はじめての店先」) ので品の code で見る
    assert.equal(BASE_ITEMS[decor.catalog_item].code,'furniture-catalog');
    // 初期の6種はカタログ1に載ったまま (家具が増えても外れない)
    const first = decor.catalog.filter((f: {catalog_item:number}) => f.catalog_item === decor.catalog_item).map((f: {id:string}) => f.id);
    for (const id of ['coffee-table','side-table','plant','table-lamp','wall-hanging','stone-bench']) assert.ok(first.includes(id), id);
    const table = decor.catalog.find((f: {id:string}) => f.id === 'coffee-table');
    const lamp = decor.catalog.find((f: {id:string}) => f.id === 'table-lamp');
    const make = {action:'craft',id:table.id};
    assert.equal((await edit(make,home.rev)).status,409,'カタログが必要');
    for (const {item,count} of [...table.materials,...lamp.materials]) dt.item[item-1] = count;
    dt.item[decor.catalog_item-1] = 2;
    const made = await edit(make,home.rev);
    assert.equal(made.status,200);
    let room = made.json.room;
    assert.equal(room.decor.work.ready_at,clock.now+table.seconds);
    // 材料が倉庫から減るので明細に残る (2.12.1、納めたのを見失った件と同じ穴)
    const log = await (await fetch(t.base + '/api/v1/log?limit=20',{headers:t.a.auth})).text();
    assert.equal(log.match(new RegExp(`${table.name}を作り始めました \\(材料: `,'g'))?.length,1,'作り始めた1回だけ行がある');
    for (const m of table.materials as {item:number}[]) assert.ok(log.includes(BASE_ITEMS[m.item].name),'材料の名前が行に出る');
    assert.equal((await edit(make,home.rev)).status,409,'古い依頼は再適用しない');
    assert.equal((await edit(make,room.rev)).json.room.rev,room.rev,'同じ家具の再依頼は何も消費しない');
    assert.equal((await edit({action:'craft',id:lamp.id},room.rev)).status,409,'相棒の作業は一件ずつ');
    const floor = room.decor.slots.find((s: {mount:string;no:number}) => s.mount === 'floor' && table.fits.includes(s.no));
    const putTable = {action:'place',id:table.id,slot:floor.no};
    assert.equal((await edit(putTable,room.rev)).status,409,'完成までは置けない');
    for (const m of table.materials) assert.equal(t.store.loadWorld(clock.now).shops.find(s => s.id === dt.id)!.item[m.item-1],0);
    clock.now += table.seconds;
    const placed = await edit(putTable,room.rev);
    assert.equal(placed.status,200);
    room = placed.json.room;
    const onTop = room.decor.slots.find((s: {support:number}) => s.support === floor.no);
    assert.ok(onTop);
    const startLamp = await edit({action:'craft',id:lamp.id},room.rev);
    assert.equal(startLamp.status,200);
    clock.now += lamp.seconds;
    assert.equal((await edit({action:'place',id:lamp.id,slot:floor.no},startLamp.json.room.rev)).status,409);
    const placedLamp = await edit({action:'place',id:lamp.id,slot:onTop.no},startLamp.json.room.rev);
    assert.equal(placedLamp.status,200);
    const scene = placedLamp.json.room.decor.layers;
    const tableLayer = scene.find((l: {id:string}) => l.id === table.id);
    const lampLayer = scene.find((l: {id:string}) => l.id === lamp.id);
    assert.equal(lampLayer.depth,tableLayer.depth+1);
    for (const layer of scene) {
      const r = await fetch(t.base + new URL(layer.url).pathname);
      assert.equal(r.status,200);
      const png = Buffer.from(await r.arrayBuffer());
      assert.deepEqual([png.readUInt32BE(16),png.readUInt32BE(20)],layer.size);
    }
    const html = await (await fetch(t.base + '/view/home/som0001')).text();
    assert.match(html,/table-lamp\.png/);
    const turned = await edit({...putTable,direction:'across'},placedLamp.json.room.rev);
    assert.equal(turned.status,200);
    assert.equal(turned.json.room.decor.layers.find((l: {id:string}) => l.id === table.id).url,table.across_url);
    assert.equal(turned.json.room.decor.owned.find((i: {design:string}) => i.design === lamp.id).slot,onTop.no);
    assert.equal((await edit({action:'place',id:lamp.id,slot:onTop.no,direction:'across'},turned.json.room.rev)).status,409);
    const stowed = await edit({action:'place',id:table.id,slot:null},turned.json.room.rev);
    assert.equal(stowed.status,200);
    assert.ok(stowed.json.room.decor.owned.every((i: {slot:unknown}) => i.slot === null));
    assert.equal(t.store.homeItems('som0001').length,2);

    const bench = decor.catalog.find((f: {id:string}) => f.id === 'stone-bench');
    t.store.putHomeItem('som0001',bench.id,null);
    const benchPlace = {action:'place',id:bench.id,slot:bench.fits[0]};
    const benchBase = await edit(benchPlace,stowed.json.room.rev);
    assert.equal(benchBase.status,200);
    const layerForBench = (room: {decor:{layers:{id:string;url:string;feet:number[]}[]}}) =>
      room.decor.layers.find(layer => layer.id === bench.id)!;
    const benchAcross = await edit({...benchPlace,direction:'across'},benchBase.json.room.rev);
    assert.equal(benchAcross.status,200);
    const base = layerForBench(benchBase.json.room);
    const across = layerForBench(benchAcross.json.room);
    assert.deepEqual(across,{...base,url:bench.across_url});
    const image = await fetch(t.base + new URL(across.url).pathname);
    assert.equal(image.status,200);
    const png = Buffer.from(await image.arrayBuffer());
    assert.deepEqual([png.readUInt32BE(16),png.readUInt32BE(20)],bench.size);
  } finally {
    t.done();
  }
});

test('固定家具の家財と工賃は一度だけ消費し、保存から効果を復元できる', async () => {
  const clock = { now: 1_800_000_000 };
  const t = await setup(clock);
  try {
    const path = '/api/v1/home';
    const read = async () => (await t.call(t.a.auth,'GET',path)).json;
    const edit = (body: object, rev: number) => t.call(t.a.auth,'POST',path,{...body,if_rev:rev});
    const home = await read();
    assert.equal(home.fixed.length,13);
    assert.ok(home.fixed.every((f: {rank:number}) => f.rank === 0));
    const books = home.fixed.find((f: {id:string}) => f.id === 'books');
    assert.deepEqual(books.accepts.map((m: {item:number}) => m.item),[10]);
    // 家財は「指定の品を指定数」(リカさん 12/01)。少しずつ納めてよく、全部そろうまでは強化できない
    const coffer = home.fixed.find((f: {id:string}) => f.id === 'coffer');
    type Need = {item:number;count:number;delivered:number;left:number};
    assert.ok(coffer.needs.length >= 2,'ランク1の納品リストに2品以上');
    assert.ok(coffer.needs.every((n: Need) => n.delivered === 0 && n.left === n.count));
    const dt = t.app.world.shops.find(s => s.id === t.a.shopId)!;
    const upgrade = {action:'upgrade',id:coffer.id,rank:1};
    for (const n of coffer.needs as Need[]) dt.item[n.item-1] = n.count + 3;
    dt.moneystock = 1_200_000 + coffer.fee;
    assert.equal((await edit(upgrade,home.rev)).status,409,'まだ家財が無い');
    const [first,...rest] = coffer.needs as Need[];
    assert.equal((await edit({action:'contribute',id:coffer.id,item:first.item,count:first.count+1},home.rev)).status,409,'残りの数より多くは納められない');
    assert.equal((await edit({action:'contribute',id:coffer.id,item:dt.item.findIndex((c,i) => c > 0 && !coffer.needs.some((n: Need) => n.item === i+1)) + 1 || 1,count:1},home.rev)).status,409,'リストに無い品は納められない');
    // 少しずつ納める
    let room = (await edit({action:'contribute',id:coffer.id,item:first.item,count:1},home.rev)).json.room;
    let now = room.fixed.find((f: {id:string}) => f.id === coffer.id);
    assert.equal(now.needs[0].left,first.count - 1);
    assert.equal((await edit(upgrade,room.rev)).status,409,'そろうまでは強化できない');
    room = (await edit({action:'contribute',id:coffer.id,item:first.item,count:first.count - 1},room.rev)).json.room;
    for (const n of rest) room = (await edit({action:'contribute',id:coffer.id,item:n.item,count:n.count},room.rev)).json.room;
    now = room.fixed.find((f: {id:string}) => f.id === coffer.id);
    assert.ok(now.needs.every((n: Need) => n.left === 0) && now.accepts.length === 0);
    assert.equal(now.progress,now.target);
    const up = await edit(upgrade,room.rev);
    assert.equal(up.status,200);
    assert.equal((await edit(upgrade,room.rev)).status,409);
    const saved = t.store.loadWorld(clock.now).shops.find(s => s.id === dt.id)!;
    assert.equal(saved.moneystock,1_200_000);
    assert.equal(saved.housingRanks?.coffer,1);
    for (const n of coffer.needs as Need[]) assert.equal(saved.item[n.item-1],3,'納めた数だけ倉庫から減る (余りは残る)');
    const next = up.json.room.fixed.find((f: {id:string}) => f.id === coffer.id);
    assert.equal(next.rank,1);
    // 鏡台の効き目の文には内訳 (ほかの12家具の平均ランク・鏡台のランク) を出す (2.11.2、リカさん「その説明も残す」)
    const vanity = up.json.room.fixed.find((f: {id:string}) => f.id === 'vanity');
    assert.match(vanity.next,/\(ほかの12家具の平均ランク[\d.]+＋鏡台のランク1\)×\d+分/);
    // 納めと強化は明細に残る (2.11.2、12/13 納めたのを見失った件)。強化の行には次のランクで納める品も出る
    const log = await (await fetch(t.base + '/api/v1/log?limit=50',{headers:t.a.auth})).text();
    assert.equal(log.match(new RegExp(`${coffer.name}に.+を\\d+個納めました`,'g'))?.length,2 + rest.length,'納めた回数だけ行がある');
    assert.match(log,new RegExp(`${coffer.name}をランク1に強化しました`));
    for (const n of next.needs as {name:string}[]) assert.ok(log.includes(n.name),'強化の行に次の納め先の品');
    assert.ok(next.needs.every((n: Need) => n.delivered === 0),'次のランクは0から');
    assert.ok(next.target > coffer.target,'上のランクほど多く要る');
    // いま上げられる上限 (2.0.0-beta はランク2、リカさん 11/30) に届いたら、家財も強化も受け付けない
    t.store.putHomeFixed('som0001','books',HOUSING_OPEN.rank,0);
    const locked = await read();
    const lockedBooks = locked.fixed.find((f: {id:string}) => f.id === 'books');
    assert.equal(lockedBooks.max_rank,HOUSING_OPEN.rank);
    assert.deepEqual(lockedBooks.accepts,[]);
    dt.item[10-1] = 5;
    assert.equal((await edit({action:'contribute',id:'books',item:10,count:1},locked.rev)).status,409);
    assert.equal((await edit({action:'upgrade',id:'books',rank:HOUSING_OPEN.rank+1},locked.rev)).status,409);
    // 上限を外すと、書架の上のランクはカタログから納める
    const open = HOUSING_OPEN.rank;
    HOUSING_OPEN.rank = 5;
    try {
      t.store.putHomeFixed('som0001','books',2,0);
      const fresh = await read();
      const after = fresh.fixed.find((f: {id:string}) => f.id === 'books');
      const catalogs = after.accepts.filter((m: {need:string}) => m.need === 'catalog').map((m: {item:number}) => m.item);
      assert.deepEqual(catalogs,[...CATALOG_ITEMS],'どのカタログでも1冊');
      // カタログは共通で数える: 2と3を1冊ずつ納めると、カタログの行が2冊進む
      dt.item[148-1] = 1; dt.item[149-1] = 1;
      let r = (await edit({action:'contribute',id:'books',item:148,count:1},fresh.rev)).json.room;
      r = (await edit({action:'contribute',id:'books',item:149,count:1},r.rev)).json.room;
      const line = r.fixed.find((f: {id:string}) => f.id === 'books').needs.find((n: {item:unknown}) => n.item === 'catalog');
      assert.equal(line.delivered,2);
    } finally {
      HOUSING_OPEN.rank = open;
    }
  } finally {
    t.done();
  }
});

test('固定家具はゲームの課税、決算、取引、製作や持ち時間に反映される', () => {
  const now = 1_800_000_000;
  const world = newWorld(now,MAX_ITEM);
  const rng = { next: () => 0.01 };
  const g = new Game(world,DEFAULT_CONFIG,rng,now);
  const own = openShop(g,{name:'own',shopname:'強化した店'});
  const other = openShop(g,{name:'other',shopname:'素の店'});
  const maxRanks: Ranks = Object.fromEntries(FIXED.map(f => [f.id,5]));
  own.housingRanks = maxRanks;
  for (const dt of [own,other]) {
    dt.job = 'mine';
    dt.money = 1_000_000;
    dt.moneystock = 1_500_000;
    dt.exp[9] = 500;
    dt.item[9-1] = 4;
    dt.time = now-3_600;
    enterShop(g,dt,true);
  }
  assert.equal(g.taxToday(own)[0],0);
  assert.ok(g.taxToday(other)[0] > 0);
  assert.ok(g.couponMax(own) > g.couponMax({...own,housingRanks:{...maxRanks,armor:0}}),'鏡台は全家具の最低ランク');
  const vanityOnly = (r: Ranks) => g.couponMax({...other,housingRanks:r});
  assert.ok(vanityOnly({vanity:1}) > vanityOnly({}),'鏡台を上げていれば、一番低いのが0でも少し効く');
  assert.ok(vanityOnly({vanity:1}) < vanityOnly(Object.fromEntries(FIXED.map(f => [f.id,1]))),'0のときは1より小さい');
  assert.equal(vanityOnly({larder:0,armor:3}),vanityOnly({}),'鏡台が0なら効かない');
  // 2.11.2 (リカさん 12/13): 鏡台自身を上げても、ほかを上げても増える。全部5なら前の計算 (最低ランク5×60分) と同じ上限
  assert.ok(vanityOnly({vanity:2}) > vanityOnly({vanity:1}),'鏡台自身を上げると増える (ほかが0でも)');
  assert.ok(vanityOnly({vanity:1,armor:1}) > vanityOnly({vanity:1}),'ほかの家具を上げても増える');
  const all = (n: number) => Object.fromEntries(FIXED.map(f => [f.id,n])) as Ranks;
  // 前の式 (最低ランク×60分) より減る店はない。全部同じランクなら同じ (リカさん「減るところがあるなら調整」)
  for (const r of [{vanity:1},{vanity:3,armor:1},all(1),all(3),all(5),{...all(5),bed:0},{...all(2),vanity:5},{...all(4),vanity:1}] as Ranks[]) {
    assert.ok(vanityMinutes(r) >= vanityMinutesBefore(r),'前より減らない ' + JSON.stringify(r));
  }
  for (const n of [1,2,3,4,5]) assert.equal(vanityMinutes(all(n)),vanityMinutesBefore(all(n)),'全部同じランクなら前と同じ');
  assert.equal(vanityOnly(all(5)) - vanityOnly({...all(5),vanity:0}),vanityMinutes(all(5)) * 60,'鏡台の分だけクーポンが増える');
  assert.ok(g.couponMax(own) > g.couponMax(other),'食料棚と鏡台でクーポンが増える');
  const steel = BASE_ITEMS[5];
  enterShop(g,other,false);
  const marketBefore = g.buyTime(steel.no,steel.price,true);
  const shelfBefore = g.buyTime(steel.no,steel.price,false);
  const cashBefore = g.timeDeal(100_000);
  enterShop(g,own,false);
  assert.ok(g.buyTime(steel.no,steel.price,true) < marketBefore,'扉で市場の取引が速くなる');
  assert.ok(g.buyTime(steel.no,steel.price,false)/shelfBefore < g.buyTime(steel.no,steel.price,true)/marketBefore,'ソファは棚だけ追加で効く');
  assert.ok(g.timeDeal(100_000) < cashBefore,'帳簿机は出金に効く');
  assert.ok(shelfTime(own,CATALOG.timeEditShowcase) < shelfTime(other,CATALOG.timeEditShowcase),'吊り灯は棚替えに効く');
  wearStep(g,own,9,0.25);
  wearStep(g,other,9,0.25);
  assert.ok(own.bookwear![9][0] < other.bookwear![9][0],'鎧立てで地図が長持ちする');
  const [cocoa] = loadUses(g,132);
  const [mint] = loadUses(g,144);
  assert.equal(itemUseTime(own,cocoa),itemUseTime(other,cocoa));
  assert.ok(itemUseTime(own,mint) < itemUseTime(other,mint),'薬棚はハッカ味だけに効く');
  const recipe = loadUses(g,9).find(u => u.result.create.some(line => line.no === 146))!;
  assert.ok(itemUseTime(own,recipe) < itemUseTime(other,recipe),'書架で本業が速くなる');
  for (const dt of [other,own]) {
    enterShop(g,dt,true);
    useItemAction(g,dt,recipe.itemno,recipe.no,{count:1});
  }
  const ore = recipe.result.create[0].no;
  assert.ok(own.item[ore-1] > other.item[ore-1],'暖炉で本業の収穫が増える');
  assert.ok(own.exp[9] > other.exp[9],'書架で本業の熟練が多く上がる');
  for (const dt of [own,other]) {
    dt.exp[9] = 500;
    dt.costtoday = 0;
    dt.showcasecount = CATALOG.showcaseCost.findIndex(cost => cost > 0)+1;
    dt.moneystock = 0;
    dt.time = now;
    settleShop(g,dt,now,0);
  }
  assert.ok(own.exp[9] > other.exp[9],'寝台で熟練の自然減少が減る');
  assert.ok(own.costyesterday < other.costyesterday,'絨毯で決算の棚維持費が下がる');
  turnProc(new Game(world,DEFAULT_CONFIG,rng,now+600));
  assert.ok(own.time < other.time,'寝台で持ち時間が速くたまる');
});

test('版の比べ方: 試作 (2.0.0-alpha) は 1.11.0 より新しく、2.0.0 より古い', () => {
  assert.ok(newerVersion('2.0.0-alpha', '1.11.0'));
  assert.ok(!newerVersion('1.11.0', '2.0.0-alpha'));
  assert.ok(newerVersion('2.0.0', '2.0.0-alpha'));
  assert.ok(!newerVersion('2.0.0-alpha', '2.0.0'));
  assert.ok(newerVersion('2.0.0-beta', '2.0.0-alpha'));
  assert.ok(!newerVersion('2.0.0-alpha', '2.0.0-alpha'));
});

test('固定家具の工賃は入金庫から先に払い、足りない分を資金 (手持ち) から払う。合わせても足りなければ強化しない (2.2.4)', async () => {
  const clock = { now: 1_800_000_000 };
  const t = await setup(clock);
  try {
    const path = '/api/v1/home';
    const edit = (body: object, rev: number) => t.call(t.a.auth,'POST',path,{...body,if_rev:rev});
    let room = (await t.call(t.a.auth,'GET',path)).json;
    const desk = room.fixed.find((f: {id:string}) => f.id === 'desk');
    const dt = t.app.world.shops.find(s => s.id === t.a.shopId)!;
    for (const n of desk.needs as {item:number;count:number}[]) {
      dt.item[n.item-1] = n.count;
      room = (await edit({action:'contribute',id:desk.id,item:n.item,count:n.count},room.rev)).json.room;
    }
    assert.ok(desk.fee > 1);
    const upgrade = {action:'upgrade',id:desk.id,rank:1};
    // 入金庫と資金を合わせて1円足りない
    const stock = Math.floor(desk.fee / 3);
    dt.moneystock = stock;
    dt.money = desk.fee - stock - 1;
    assert.equal((await edit(upgrade,room.rev)).status,409);
    let saved = t.store.loadWorld(clock.now).shops.find(s => s.id === dt.id)!;
    assert.equal(saved.housingRanks?.desk ?? 0,0,'足りないときは上がらない');
    // 合わせて足りれば、入金庫を使い切ってから資金で払う
    dt.money = desk.fee - stock + 500;
    const before = dt.money + dt.moneystock;
    const up = await edit(upgrade,room.rev);
    assert.equal(up.status,200);
    saved = t.store.loadWorld(clock.now).shops.find(s => s.id === dt.id)!;
    assert.equal(saved.housingRanks?.desk,1);
    assert.equal(saved.moneystock,0,'入金庫から先に払う');
    assert.equal(saved.money + saved.moneystock,before - desk.fee,'払うのは工賃ちょうど');
    // 入金庫だけで足りるときは資金に触らない
    const deskNext = up.json.room.fixed.find((f: {id:string}) => f.id === 'desk');
    room = up.json.room;
    for (const n of deskNext.needs as {item:number;count:number}[]) {
      dt.item[n.item-1] = n.count;
      room = (await edit({action:'contribute',id:desk.id,item:n.item,count:n.count},room.rev)).json.room;
    }
    dt.moneystock = deskNext.fee + 7;
    const money = dt.money;
    assert.equal((await edit({action:'upgrade',id:desk.id,rank:2},room.rev)).status,200);
    saved = t.store.loadWorld(clock.now).shops.find(s => s.id === dt.id)!;
    assert.equal(saved.moneystock,7);
    assert.equal(saved.money,money);
  } finally {
    t.done();
  }
});

test('固定家具の工賃は今期の支払い (経費) に入り、売上税率を決める利益から引かれる。家財を納めるだけ・強化できなかったときは入らない (2.8.1)', async () => {
  const clock = { now: 1_800_000_000 };
  const t = await setup(clock);
  try {
    const path = '/api/v1/home';
    const edit = (body: object, rev: number) => t.call(t.a.auth,'POST',path,{...body,if_rev:rev});
    let room = (await t.call(t.a.auth,'GET',path)).json;
    const desk = room.fixed.find((f: {id:string}) => f.id === 'desk');
    const dt = t.app.world.shops.find(s => s.id === t.a.shopId)!;
    const pay0 = dt.paytoday;
    for (const n of desk.needs as {item:number;count:number}[]) {
      dt.item[n.item-1] = n.count;
      room = (await edit({action:'contribute',id:desk.id,item:n.item,count:n.count},room.rev)).json.room;
    }
    assert.equal(dt.paytoday,pay0,'家財を納めるだけでは支払いは増えない');
    const upgrade = {action:'upgrade',id:desk.id,rank:1};
    dt.moneystock = 0;
    dt.money = desk.fee - 1;
    assert.equal((await edit(upgrade,room.rev)).status,409);
    assert.equal(dt.paytoday,pay0,'強化できなければ支払いは増えない');
    dt.money = desk.fee;
    assert.equal((await edit(upgrade,room.rev)).status,200);
    const saved = t.store.loadWorld(clock.now).shops.find(s => s.id === dt.id)!;
    assert.equal(saved.paytoday,pay0 + desk.fee,'払った工賃ちょうどが今期の支払いに入る');
  } finally {
    t.done();
  }
});

test('入金庫の税: me の stock_tax_free を超えた分からかかり、税率は残高とともに下がらず上限を超えない', () => {
  const now = 1_800_000_000;
  const g = new Game(newWorld(now,MAX_ITEM),DEFAULT_CONFIG,{ next: () => 0.01 },now);
  const dt = openShop(g,{name:'tax',shopname:'税の店'});
  dt.housingRanks = Object.fromEntries(FIXED.map(f => [f.id,0])) as Ranks;
  for (const r of [0,5]) {
    dt.housingRanks = {...dt.housingRanks,coffer:r};
    const free = meData(g,dt).tax.stock_tax_free;
    assert.equal(free,g.taxFreeLimit(dt));
    dt.moneystock = free;
    assert.equal(g.taxToday(dt)[0],0,'免税の額ちょうどなら税はかからない');
    dt.moneystock = free + 1000;
    assert.ok(g.taxToday(dt)[0] > 0,'超えると税がかかる');
  }
  assert.ok(g.taxFreeLimit(dt) > g.taxFreeLimit({...dt,housingRanks:{...dt.housingRanks,coffer:0}}),'出金箱で免税の額が増える');
  let prev = 0;
  for (let m = 0; m <= 200_000_000; m += 1_000_000) {
    dt.moneystock = m;
    const [tax,rate] = g.taxToday(dt);
    assert.ok(rate >= prev,'税率は残高が増えても下がらない');
    assert.ok(rate <= 100 && tax <= m,'税は残高を超えない');
    prev = rate;
  }
  dt.moneystock = 2_000_000_000;
  assert.equal(g.taxToday(dt)[1],prev,'税率には上限がある (それ以上増やしても同じ)');
});

test('天板の家具: 置ける枠が無いときは理由 (幅と、置けるテーブル) を出し、狭い枠に置こうとしたら幅を返す (目安箱#46)', async () => {
  const clock = { now: 1_800_000_000 };
  const t = await setup(clock);
  try {
    const home = (await t.call(t.a.auth,'GET','/api/v1/home')).json;
    type D = {id:string;name:string;mount:string;size:[number,number];fits:number[];fits_note:string|null;catalog_item:number|null};
    const designs = home.decor.catalog as D[];
    for (const d of designs) {
      if (d.fits.length) assert.equal(d.fits_note, null, d.name);
      else assert.ok(d.fits_note && d.fits_note.includes('幅'), `${d.name} は置けない理由が出る`);
      if (!d.fits.length && d.mount === 'tabletop') assert.match(d.fits_note!, /を床に置くと/, `${d.name} はどのテーブルなら置けるかが出る`);
    }
    // 床に何も無くても置ける天板の家具が、初期の卓上ランプのほかにもある (前はカタログ2〜4の天板の家具がテーブルなしでは1つも置けなかった)
    const tabletop = designs.filter((d) => d.mount === 'tabletop');
    assert.ok(tabletop.filter((d) => d.fits.length && d.catalog_item !== home.decor.catalog_item).length > 0);
    // 狭い枠を指定したら、枠と家具の幅を返す
    const narrow = (home.decor.slots as {no:number;mount:string;width:number}[]).filter((s) => s.mount === 'tabletop').sort((a, b) => a.width - b.width)[0];
    const wide = tabletop.find((d) => d.size[0] > narrow.width)!;
    const dt = t.app.world.shops.find(s => s.id === t.a.shopId)!;
    t.store.putHomeItem(t.store.ownerByShop(dt.id)!.som, wide.id, null, 0);
    const r = await t.call(t.a.auth,'POST','/api/v1/home',{action:'place',id:wide.id,slot:narrow.no,if_rev:home.rev});
    assert.equal(r.status, 409);
    assert.match(JSON.stringify(r.json), new RegExp(`幅${narrow.width}.*幅${wide.size[0]}`));
  } finally {
    t.server.close();
  }
});

test('飾り家具: ほかの家具がある枠を指定したら、何が置いてあるかと空け方を返す', async () => {
  const clock = { now: 1_800_000_000 };
  const t = await setup(clock);
  try {
    const home = (await t.call(t.a.auth,'GET','/api/v1/home')).json;
    type D = {id:string;name:string;fits:number[]};
    const designs = home.decor.catalog as D[];
    // 同じ床の枠に置ける家具を2つ選ぶ
    let pair: [D, D, number] | undefined;
    for (const a of designs) for (const b of designs) {
      if (pair || a.id === b.id) continue;
      const slot = a.fits.find((n) => b.fits.includes(n));
      if (slot !== undefined) pair = [a, b, slot];
    }
    assert.ok(pair);
    const [a, b, slot] = pair;
    const som = t.store.ownerByShop(t.a.shopId)!.som;
    t.store.putHomeItem(som, a.id, slot, 0);
    t.store.putHomeItem(som, b.id, null, 0);
    const rev = (await t.call(t.a.auth,'GET','/api/v1/home')).json.rev;
    const r = await t.call(t.a.auth,'POST','/api/v1/home',{action:'place',id:b.id,slot,if_rev:rev});
    assert.equal(r.status, 409);
    const msg = JSON.stringify(r.json);
    assert.ok(msg.includes(a.name), '置いてある家具の名前');
    assert.match(msg, /収納/);
  } finally {
    t.server.close();
  }
});
