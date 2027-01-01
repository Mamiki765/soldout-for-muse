// SOLD OUT for Muse — キットの make_room.py (2.19.0): 部屋を1枚の画像にする。
// build-kit.sh で作った zip の中身だけで、サーバーが出す部屋を通信なしで描けることを確かめる。
// Python・Pillow・zip・curl が無い所では飛ばす (ゲームのサーバーには要らないもの)。
// This program is free software under the GNU GPL v2 or later. See LICENSE.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import layout from '../src/home/layout.json' with { type: 'json' };
import { KIT_ZIP } from '../src/api/owners.js';
import { registerShop, startServer } from './helpers.js';

const runs = (cmd: string, ...args: string[]) => spawnSync(cmd, args).status === 0;
const ready = runs('python3', '-c', 'import PIL') && runs('zip', '-v') && runs('curl', '--version');

test('キットの zip だけで、標準の配置も自由配置も通信なしで画像にできる', { skip: ready ? false : 'python3 + Pillow・zip・curl が要る' }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'soldout-room-'));
  const s = await startServer();
  try {
    // 書体は重いので、ここでは空のファイルで代える
    mkdirSync(join(dir, 'font'));
    for (const f of ['ShipporiMinchoB1-ExtraBold.ttf', 'OFL.txt']) writeFileSync(join(dir, 'font', f), '-');
    execFileSync('sh', [resolve('tools/build-kit.sh')], { env: { ...process.env, ASSETS_ROOT: join(dir, 'assets'), FONT_BASE: pathToFileURL(join(dir, 'font')).href }, stdio: 'pipe' });
    execFileSync('python3', ['-m', 'zipfile', '-e', join(dir, 'assets', 'kit', KIT_ZIP), dir]);
    const kit = join(dir, 'soldout-kit');
    // 一覧に出す絵がそろっている
    for (const f of layout.furniture as { id: string; file?: string }[]) assert.ok(existsSync(join(kit, 'home', f.file ?? f.id + '.png')), f.id);

    const a = await registerShop(s.base, '画像の部屋', 'roomPng');
    const som = s.app.owners.ownerOf(a.shopId).som;
    for (const f of layout.furniture) s.store.putHomeItem(som, f.id, null);
    s.store.putHomeItem(som, 'coffee-table', 1, 0, 'across');
    const headers = { ...a.auth, accept: 'application/json' };
    const draw = (name: string, home: any, ...opts: string[]) => {
      // つながらない先に替えて、キットの絵だけで描けることを確かめる
      writeFileSync(join(dir, name + '.json'), JSON.stringify(home).replaceAll(s.base, 'http://127.0.0.1:1'));
      const r = spawnSync('python3', [join(kit, 'make_room.py'), '--home', join(dir, name + '.json'), '--out', join(dir, name + '.png'), '--scale', '1', ...opts], { encoding: 'utf8' });
      assert.equal(r.status, 0, r.stderr);
      const size = execFileSync('python3', ['-c', 'import sys;from PIL import Image;print(*Image.open(sys.argv[1]).size)', join(dir, name + '.png')], { encoding: 'utf8' });
      assert.deepEqual(size.trim().split(' ').map(Number), home.bg.size);
    };
    const home = await (await fetch(s.base + '/api/v1/home', { headers })).json() as any;
    // 自由配置: 床の家具をぜんぶ出す。固定家具の切り抜きも重なる
    const changes = layout.furniture.filter((f) => f.mount === 'floor').slice(0, 40).map((f, i) => ({ id: f.id, place: { on: 'floor', x: 300 + (i % 10) * 20, y: 260 + Math.floor(i / 10) * 8 } }));
    const free = await (await fetch(s.base + '/api/v1/home', { method: 'POST', headers, body: JSON.stringify({ action: 'layout_update', if_rev: home.rev, changes }) })).json() as any;
    assert.ok(free.room?.decor.layers.some((l: any) => l.id.startsWith('fixed-')), free.error);
    // 動く絵 (APNG) の家具だけを足した部屋。描くあいだはサーバーが返事をできないので、先に全部もらっておく
    const frames = (...files: string[]) => execFileSync('python3', ['-c', 'import sys;from PIL import Image\nfor f in sys.argv[1:]: print(getattr(Image.open(f), "n_frames", 1))', ...files], { encoding: 'utf8' }).trim().split('\n').map(Number);
    const art = layout.furniture as { id: string; file?: string }[];
    const count = frames(...art.map((f) => join(kit, 'home', f.file ?? f.id + '.png')));
    const moving = art.filter((_, i) => count[i] > 1);
    assert.ok(moving.length > 0);
    const show = await (await fetch(s.base + '/api/v1/home', { method: 'POST', headers, body: JSON.stringify({ action: 'layout_update', if_rev: free.room.rev, changes: moving.map((f, i) => ({ id: f.id, place: { on: 'floor', x: 360 + i * 20, y: 300 } })) }) })).json() as any;
    assert.ok(show.room, show.error);
    draw('slots', home);
    draw('free', free.room);
    draw('moving', show.room);
    draw('still', show.room, '--still');
    // 長さの違う動きが混ざっても、どの絵の変わり目も落とさず、いちばん長い動きの1周で終わる
    const py = 'import sys,json;sys.path.insert(0,sys.argv[1]);import make_room;a=[(0,80)]*6;b=[(0,50),(0,70)];print(json.dumps([make_room.timeline(x) for x in ([a,b],[a],[])]))';
    const [mixed, one, none] = JSON.parse(execFileSync('python3', ['-c', py, kit], { encoding: 'utf8' })) as [number, number][][];
    const starts = mixed.map(([t]) => t);
    for (const t of [0, 80, 160, 240, 320, 400, 50, 120, 170, 290, 410]) assert.ok(starts.includes(t), String(t));
    assert.equal(mixed.reduce((x, [, d]) => x + d, 0), 480);
    assert.ok(mixed.every(([, d]) => d > 0));
    assert.deepEqual(one.map(([, d]) => d), [80, 80, 80, 80, 80, 80]);
    assert.equal(none.length, 1);
    const out = frames(...['slots', 'free', 'still'].map((n) => join(dir, n + '.png')));
    assert.deepEqual(out, [1, 1, 1], '動く家具が無いときと --still のときは動かない');
    // 動く部屋は、いちばん長い動きの1周で終わり、どれかの絵が変わる時刻でコマが変わる (周期の違う家具が混ざってもよい)
    const spans = (...files: string[]) => JSON.parse(execFileSync('python3', ['-c', `import sys,json
from PIL import Image
out=[]
for f in sys.argv[1:]:
  im=Image.open(f); d=[]
  for i in range(im.n_frames):
    im.seek(i); im.load(); d.append(round(im.info['duration']))
  out.append(d)
print(json.dumps(out))`, ...files], { encoding: 'utf8' })) as number[][];
    const sources = spans(...moving.map((f) => join(kit, 'home', f.file ?? f.id + '.png')));
    const total = (d: number[]) => d.reduce((a, b) => a + b, 0);
    const longest = Math.max(...sources.map(total));
    const turns = new Set<number>();
    for (const d of sources) for (let t = 0, i = 0; t < longest; t += d[i++ % d.length]) turns.add(t);
    const [room] = spans(join(dir, 'moving.png'));
    assert.equal(total(room), longest, 'いちばん長い動きの1周で終わる');
    assert.deepEqual(room.map((_, i) => total(room.slice(0, i))), [...turns].sort((a, b) => a - b), '絵が変わる時刻を落とさない');
  } finally {
    s.server.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
