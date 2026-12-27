// SOLD OUT for Muse — キットの digest_light.py: 前回から変わったところだけの軽い digest。
// サーバーが実際に返す digest の JSON を読ませて、決まり (危ない知らせと棚は省かない・変わったものを「変わりなし」と言わない・控えを壊さない) を確かめる。
// Python が無い所では飛ばす (ゲームのサーバーには要らないもの)。
// This program is free software under the GNU GPL v2 or later. See LICENSE.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { registerShop, startServer } from './helpers.js';

const skip = spawnSync('python3', ['--version']).status === 0 ? false : 'python3 が要る';
const TOOL = resolve('kit/digest_light.py');

/** 本物の digest と、それを道具に読ませる手 */
async function setup() {
  const dir = mkdtempSync(join(tmpdir(), 'soldout-light-'));
  const s = await startServer();
  const shop = await registerShop(s.base, '軽い店', 'light');
  const digest = (await (await fetch(s.base + '/api/v1/digest?format=json', { headers: shop.auth })).json()) as any;
  const state = join(dir, 'state.json');
  const raw = (text: string, ...args: string[]) => {
    writeFileSync(join(dir, 'digest.json'), text);
    return spawnSync('python3', ['-B', TOOL, join(dir, 'digest.json'), '--state', state, ...args], { encoding: 'utf8' });
  };
  const run = (d: unknown, ...args: string[]) => {
    const r = raw(JSON.stringify(d), ...args);
    assert.equal(r.status, 0, r.stderr);
    return r.stdout;
  };
  const same = (text: string) => /^変わりなし: (.*)$/m.exec(text)?.[1].split('・') ?? [];
  const close = () => { s.server.close(); rmSync(dir, { recursive: true, force: true }); };
  const slot = (n: number, item: number, name: string, stock: number, sold: number) => ({ slot: n, item, name, price: 100, stock, empty_in: null, sold_today: sold, sold_yesterday: 0 });
  // いろいろな欄が埋まっている店
  const rich = { ...digest, warnings: ['棚2が空', 'このままだと決算で倒産の恐れ'], shelves: [slot(1, 1, '薬草', 9, 4), { slot: 2, item: 0 }], events: ['祭りの日'], keep: [{ item: 70, name: 'お守り' }],
    my_orders: ['#7薬草残5 0/5届いた'], on_shelves: [{ item: 2, name: '獣の革', shops: 3, price: 90, shop: 1, market: false }], surveys: ['アンケート受付中「好きな品」'] };
  return { s, shop, dir, state, digest, rich, raw, run, same, close };
}

test('変わりが無くても、店のお金・注意・棚は毎回出す。ほかは名前だけにして短くなる', { skip }, async () => {
  const t = await setup();
  try {
    const first = t.run(t.rich);
    for (const w of ['祭りの日', 'お守り', '#7薬草', '獣の革', '好きな品']) assert.ok(first.includes(w), `はじめては全部出す: ${w}`);
    assert.deepEqual(t.same(first), []);
    const again = t.run(t.rich);
    for (const w of [`資金${t.rich.money}`, `入金庫${t.rich.moneystock}`, ...t.rich.warnings, '薬草', '2:空']) assert.ok(again.includes(w), `毎回出す: ${w}`);
    for (const w of ['祭りの日', 'お守り', '#7薬草', '獣の革', '好きな品']) assert.ok(!again.includes(w), `変わりなしは中身を出さない: ${w}`);
    for (const w of ['イベント', '大事なもの', '自分の募集', '他店の棚に', 'アンケート']) assert.ok(t.same(again).includes(w), `省いたことは伝える: ${w}`);
    assert.ok(again.length < first.length);
    assert.ok(t.run(t.rich, '--full').includes('お守り'), '--full はいつでも全部');
  } finally { t.close(); }
});

test('増えたもの・中身が変わったもの・なくなったものを出し、「変わりなし」に入れない', { skip }, async () => {
  const t = await setup();
  try {
    t.run(t.rich);
    const out = t.run({ ...t.rich, money: t.rich.money - 30.5, events: ['雨の日'], keep: [], my_orders: ['#7薬草残2(預かり中3) 3/5届いた'],
      on_shelves: [{ ...t.rich.on_shelves[0], shops: 8, price: 60 }], brand_new: [1] });
    assert.match(out, /雨の日.*なくなった: 祭りの日/);
    assert.match(out, /^大事なもの なくなった: ★お守り$/m);
    assert.match(out, /3\/5届いた/);
    assert.doesNotMatch(out, /なくなった: #7/, '数が動いた募集を、なくなったとは言わない');
    assert.match(out, /資金\d+\(-3[01]\)/);
    assert.match(out, /brand_new/, '道具が知らない欄が増えたら、名前は知らせる');
    for (const w of ['イベント', '大事なもの', '自分の募集']) assert.ok(!t.same(out).includes(w), w);
    assert.ok(t.same(out).includes('他店の棚に'), '店の数が動いただけなら変わりなし');
  } finally { t.close(); }
});

test('未確認の自動取引: 確認したあとに同じ件数だけ新しく取引しても、変わりなしにしない', { skip }, async () => {
  const t = await setup();
  try {
    const batch = (since: number, name: string, time = 60) => ({ ...t.rich, auto_unread: { since, last: since, count: 1, time, refunded: 0, bought: [{ item: 1, name, count: 2 }], bought_yen: 10, delivered: [], delivered_yen: 0, sold: [], sold_yen: 0 } });
    t.run(batch(100, '薬草'));
    assert.ok(t.same(t.run(batch(100, '薬草', 90))).includes('未確認の自動取引'), '予備時間が動いただけなら同じ');
    assert.match(t.run(batch(200, '薬草')), /未確認の自動取引 1件 薬草\+2/, '始まりが違う');
    assert.match(t.run(batch(200, '魔石')), /未確認の自動取引 1件 魔石\+2/, '中身が違う');
  } finally { t.close(); }
});

test('値動き: 少しの動きは出さず、最後に出したときから積もった分は出す', { skip }, async () => {
  const t = await setup();
  try {
    const at = (p: number) => ({ ...t.rich, price_moves: [{ item: 1, name: '薬草', market_change: p, price_change: null }] });
    const shown = (p: number) => /^値動き .*薬草/m.test(t.run(at(p)));
    assert.ok(shown(20));
    // 1ずつ動かすと、1回ごとは小さくても、いつかは出る
    const hits = Array.from({ length: 40 }, (_, i) => shown(21 + i)).filter(Boolean).length;
    assert.ok(hits > 0, '積もった分は拾う');
    assert.ok(hits < 20, '毎回は出さない');
    assert.ok(shown(-20), '向きが変わったら出す');
  } finally { t.close(); }
});

test('納品のお礼だけが変わったときも出す', { skip }, async () => {
  const t = await setup();
  try {
    const at = (b: string) => ({ ...t.rich, wanted: [{ item: 1, name: '薬草', orders: 1, price: 30, left: 5 }], wanted_bonus: b });
    t.run(at('今期あと2本'));
    assert.match(t.run(at('今期あと1本')), /今期あと1本/);
    assert.doesNotMatch(t.run(at('今期あと1本')), /今期あと/);
  } finally { t.close(); }
});

test('棚の売れた数: 同じ期は前回からの差、決算をまたいだら引き算しない。同じ品の棚は残りを1回だけ', { skip }, async () => {
  const t = await setup();
  try {
    const herb = t.rich.shelves[0];
    const at = (over: object, d: object = {}) => ({ ...t.rich, ...d, shelves: [{ ...herb, ...over }, { ...herb, ...over, slot: 2 }] });
    t.run(at({ stock: 9, sold_today: 4 }));
    const mid = t.run(at({ stock: 6, sold_today: 7 }));
    assert.match(mid, /残6\(前9\)3売れ/);
    assert.equal(mid.match(/残6/g)?.length, 1);
    assert.match(mid, /2:棚1と同じ品/);
    const next = t.run(at({ stock: 5, sold_today: 1 }, { next_period: t.rich.next_period + 97200 }));
    assert.match(next, /残5\(前6\)今期1売れ/);
    assert.match(next, /決算をまたいだ/);
  } finally { t.close(); }
});

test('版・店が変わったとき、前回から長くあいたときは全部出す', { skip }, async () => {
  const t = await setup();
  try {
    for (const d of [{ version: '999.0.0' }, { shop: 'ほかの店' }]) {
      t.run(t.rich);
      assert.ok(t.run({ ...t.rich, ...d }).includes('お守り'), JSON.stringify(d));
    }
    t.run(t.rich);
    const s = JSON.parse(readFileSync(t.state, 'utf8'));
    writeFileSync(t.state, JSON.stringify({ ...s, at: s.at - 30 * 86400 }));
    assert.ok(t.run(t.rich).includes('お守り'));
    writeFileSync(t.state, '{こわれた');
    assert.ok(t.run(t.rich).includes('お守り'), '控えが壊れていても全部出して続ける');
  } finally { t.close(); }
});

test('部屋に来た店: 同じ期なら1回だけ、決算をまたいだら同じ数でもまた出す', { skip }, async () => {
  const t = await setup();
  try {
    const d = { ...t.rich, room_visitors: 2 };
    assert.match(t.run(d), /2店が部屋を見に来た/);
    assert.doesNotMatch(t.run(d), /部屋を見に来た/);
    assert.match(t.run({ ...d, next_period: d.next_period + 97200 }), /2店が部屋を見に来た/);
  } finally { t.close(); }
});

const NOTICES = [
  [401, { error: 'token_reissued', message: 'これはマスターへの伝言です。作り直されました', cancel_until: '2026-12-30T10:00:00+09:00', cancel: '取り消し方' }],
  [403, { error: 'key_disputed', message: 'これはマスターへの伝言です。止めてあります', cancel_until: null }],
] as const;
/** 伝言・期限・そのほかの欄を1つも落とさず、マスターに伝えるよう言う */
const toldAll = (text: string, body: Record<string, string | null>) => {
  for (const [k, v] of Object.entries(body)) if (v && k !== 'error') assert.ok(text.includes(v), `${k}: ${text}`);
  assert.match(text, /マスターに伝えて/);
};

test('鍵の知らせが保存されていたら、伝言と期限を標準出力に出し、控えを変えない', { skip }, async () => {
  const t = await setup();
  try {
    t.run(t.rich);
    const before = readFileSync(t.state, 'utf8');
    for (const [, body] of NOTICES) {
      const r = t.raw(JSON.stringify(body));
      assert.notEqual(r.status, 0);
      toldAll(r.stdout, body);
      assert.equal(readFileSync(t.state, 'utf8'), before);
    }
    assert.match(t.raw('NG これはマスターへの伝言です\n').stdout, /マスターへの伝言/, '文字版で取ったとき');
  } finally { t.close(); }
});

test('digest でない返事・読めないファイルでは失敗し、控えを変えない', { skip }, async () => {
  const t = await setup();
  try {
    t.run(t.rich);
    const before = readFileSync(t.state, 'utf8');
    for (const bad of ['', '軽い店 1位/1 人気50%', '{"error":"店のトークンが違います"}', '[]']) {
      assert.notEqual(t.raw(bad).status, 0, bad);
      assert.equal(readFileSync(t.state, 'utf8'), before);
    }
  } finally { t.close(); }
});

test('--fetch: 環境変数の鍵で本物のサーバーから取る。鍵は控えにも出力にも残らない。転送には付いて行かない', { skip }, async () => {
  const t = await setup();
  try {
    // 行き先は道具の引数では変えられないので、手元のサーバーへ向けるのはテストの中だけ
    const point = `import sys; sys.path.insert(0, ${JSON.stringify(resolve('kit'))}); import digest_light as d; d.URL = sys.argv.pop(1); d.main()`;
    const go = (url: string) => new Promise<{ status: number | null; text: string }>((done) => {
      const p = spawn('python3', ['-B', '-c', point, url, '--fetch', '--state', t.state], { env: { ...process.env, SOLDOUT_TOKEN: t.shop.token, NO_PROXY: '127.0.0.1', no_proxy: '127.0.0.1' } });
      let text = '';
      p.stdout.on('data', (x) => (text += x)); p.stderr.on('data', (x) => (text += x));
      p.on('close', (status) => done({ status, text }));
    });
    const ok = await go(t.s.base + '/api/v1/digest?format=json');
    assert.equal(ok.status, 0, ok.text);
    assert.match(ok.text, /^軽い店 /);
    assert.ok(!(ok.text + readFileSync(t.state, 'utf8')).includes(t.shop.token));
    const { createServer } = await import('node:http');
    let followed = false;
    const hop = createServer((req, res) => {
      if (req.url === '/next') { followed = true; res.end('{}'); return; }
      res.writeHead(302, { location: '/next' }); res.end();
    });
    await new Promise<void>((r) => hop.listen(0, '127.0.0.1', r));
    const moved = await go(`http://127.0.0.1:${(hop.address() as { port: number }).port}/`);
    hop.close();
    assert.notEqual(moved.status, 0);
    assert.equal(followed, false);
    assert.ok(!moved.text.includes(t.shop.token));
    const before = readFileSync(t.state, 'utf8');
    for (const [status, body] of NOTICES) {
      const deny = createServer((_req, res) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)); });
      await new Promise<void>((r) => deny.listen(0, '127.0.0.1', r));
      const r = await go(`http://127.0.0.1:${(deny.address() as { port: number }).port}/`);
      deny.close();
      assert.notEqual(r.status, 0);
      toldAll(r.text, body);
      assert.equal(readFileSync(t.state, 'utf8'), before);
    }
    const other = spawnSync('python3', ['-B', TOOL, '--fetch', '--url', 'http://127.0.0.1:9/', '--state', t.state], { encoding: 'utf8' });
    assert.match(other.stderr, /unrecognized arguments/, '鍵の行き先は引数で変えられない');
  } finally { t.close(); }
});

test('キットの zip に入る', () => {
  assert.ok(existsSync(TOOL));
  assert.match(readFileSync(resolve('tools/build-kit.sh'), 'utf8'), /^cp .*kit\/digest_light\.py.*"\$WORK\/soldout-kit\/"$/m);
});
