// 早見表 (GET /api/v1/index) と、説明書を章・行動ごとに読む GET /api/v1/help?section=・?action= (2.18.0、第3回アンケート)。
// 入口・行動・章を足して早見表に書き忘れたら、ここが赤になる
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { App } from '../src/api/app.js';
import { GUIDE_INDEX, HELP_SECTIONS, guideIndexText, helpActions, isAction, splitHelp } from '../src/api/guide-index.js';
import { findRoute } from '../src/api/routes.js';
import { Store } from '../src/store.js';
import { startServer } from './helpers.js';

const API_MD = readFileSync('docs/API.md', 'utf8');
const routes = new App({ store: new Store(':memory:') }).apiRoutes();
const uses = GUIDE_INDEX.flatMap((s) => s.rows.flatMap((r) => r.use));
const actions = helpActions(API_MD);

test('早見表の入口はどれも本当にあり、説明書に載せている入口はどれも早見表にある', () => {
  const listed = new Set<unknown>();
  for (const u of uses.filter((x) => !isAction(x))) {
    const [method, url] = u.split(' ');
    const r = findRoute(routes, method, url.split('?')[0])?.route;
    assert.ok(r && !r.undocumented, `${u} という入口はない`);
    listed.add(r);
  }
  // 行動の送り先は早見表の前書きに、絵を外す DELETE は同じパスの POST の行にまとめて書いてある
  // 酒場への書き込みは Party の部屋へ案内しているので、前の口 (POST /chat・/bbs) は載せない
  const skip = ['POST /actions', 'POST /chat', 'POST /bbs'];
  const missing = routes.filter((r) => !r.undocumented && !listed.has(r) && !skip.includes(`${r.method} ${r.path}`) &&
    !(r.method === 'DELETE' && uses.includes(`POST ${r.path}`))).map((r) => `${r.method} ${r.path}`);
  assert.deepEqual(missing, [], '早見表に書いていない入口がある (src/api/guide-index.ts に1行足す)');
});

test('早見表の行動は、説明書の行動の表とちょうど同じ', () => {
  assert.ok(actions.length > 0);
  assert.deepEqual([...new Set(uses.filter(isAction))].sort(), actions.map((a) => a.names[0]).sort());
});

test('説明書のどの見出しにも短い名前があり、どの名前も1つの見出しを指し、早見表から案内している', () => {
  const heads = splitHelp(API_MD);
  assert.deepEqual(heads.filter((s) => !s.id).map((s) => s.title), [], 'HELP_SECTIONS に無い見出しがある');
  assert.deepEqual(heads.map((s) => s.id).sort(), HELP_SECTIONS.map((s) => s.id).sort());
  const guided = new Set(GUIDE_INDEX.flatMap((s) => s.help));
  for (const id of guided) assert.ok(HELP_SECTIONS.some((s) => s.id === id), `${id} という章はない`);
  assert.deepEqual(HELP_SECTIONS.filter((s) => !guided.has(s.id)).map((s) => s.id), [], '早見表から案内していない章がある');
});

test('章を全部つなぐと説明書の本文に戻る (読めない所が無い)', () => {
  const body = API_MD.slice(API_MD.indexOf('\n## ') + 1);
  assert.equal(splitHelp(API_MD).map((s) => s.text).join('').trimEnd(), body.trimEnd());
});

test('早見表は説明書よりずっと短い', () => {
  assert.ok(guideIndexText('0', 'https://so.example').length < API_MD.length / 10);
});

test('トークンなしで読める。help は何も付けなければ全部、section・action でその分だけ、無い名前は書ける名前を返す', async () => {
  const { base, server } = await startServer({ helpText: API_MD });
  const get = async (p: string) => {
    const r = await fetch(base + '/api/v1' + p);
    return { status: r.status, text: await r.text() };
  };
  try {
    const index = await get('/index');
    assert.equal(index.status, 200);
    assert.match(index.text, /GET \/find\?item=/);
    assert.equal(JSON.parse((await get('/index?format=json')).text).groups.length, GUIDE_INDEX.length);

    assert.ok((await get('/help')).text.trimEnd().endsWith(API_MD.trimEnd()));
    const find = await get('/help?section=find');
    assert.match(find.text, /^### 買える所を探す/);
    assert.doesNotMatch(find.text, /^## /m);
    assert.equal((await get('/help?section=' + encodeURIComponent('買える所を探す'))).text, find.text);
    // 小見出しは別の章。名前を添える
    assert.match((await get('/help?section=orders')).text, /続きの章.*auto/);
    for (const s of HELP_SECTIONS) assert.equal((await get('/help?section=' + s.id)).status, 200, s.id);

    const buy = await get('/help?action=buy');
    assert.match(buy.text, /"type":"buy"/);
    assert.equal((await get('/help?action=withdraw')).text, (await get('/help?action=deposit')).text);
    for (const a of actions) assert.equal((await get('/help?action=' + a.names[0])).status, 200, a.names[0]);

    const none = await get('/help?section=nai');
    assert.equal(none.status, 404);
    assert.match(none.text, /find/);
    assert.equal((await get('/help?action=nai')).status, 404);
    assert.equal((await get('/help?section=find&action=buy')).status, 400);
  } finally {
    server.close();
  }
});
