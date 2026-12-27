// SOLD OUT for Muse — 2.0.0-beta 追加の飾り家具・記念品・固定家具の納品リストの決まり。
// This program is free software under the GNU GPL v2 or later. See LICENSE.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import layout from '../src/home/layout.json' with { type: 'json' };
import { BASE_ITEMS } from '../src/data/catalog.js';
import { CATALOG_ITEMS, catalogTableMarkdown, giftDesigns, rankTableMarkdown } from '../src/home/furniture.js';
import { homeStatic } from '../src/home/home.js';
import { FIXED, HOUSING_OPEN, RANK_COST, RANK_ITEMS } from '../src/home/fixed.js';
import { sha256, newToken } from '../src/store.js';
import { registerShop, startServer } from './helpers.js';

type Design = { id: string; mount: string; size: number[]; catalog?: number | null; gift?: string; limited?: boolean; materials: number[][]; topWidth?: number; seconds: number };
const designs = layout.furniture as Design[];

test('飾り家具はどれも、どこか1つの枠 (台の天板を含む) に置ける', () => {
  const tops = designs.filter((f) => f.topWidth).map((f) => f.topWidth!);
  for (const f of designs) {
    const slot = layout.slots.some((s) => (s.mount === f.mount || (s.mount === 'floor' && f.mount === 'surface')) && s.width >= f.size[0])
      || (f.mount === 'surface' && layout.slots.some((s) => s.mount === 'tabletop' && s.width >= 16));
    const onTable = (f.mount === 'tabletop' || f.mount === 'surface') && tops.some((w) => w >= f.size[0]);
    assert.ok(slot || onTable, f.id);
  }
});

test('作れる飾り家具は家具カタログのどれかに載り、材料はある品で、記念品は作れない', () => {
  for (const f of designs) {
    if (f.gift) {
      assert.equal(f.catalog ?? null, null, f.id);
      assert.equal(f.materials.length, 0, f.id);
      continue;
    }
    assert.ok((CATALOG_ITEMS as readonly number[]).includes(f.catalog!), f.id);
    assert.ok(f.materials.length > 0 && f.seconds > 0, f.id);
    for (const [no, n] of f.materials) assert.ok(BASE_ITEMS[no] && n > 0 && n <= BASE_ITEMS[no].limit, `${f.id} ${no}`);
  }
  for (const no of CATALOG_ITEMS) assert.ok(designs.some((f) => f.catalog === no), `カタログ ${no} に家具がある`);
  assert.deepEqual(giftDesigns().map((f) => f.id).sort(), designs.filter((f) => f.gift).map((f) => f.id).sort());
});

test('固定家具の納品リスト: ランク1〜5が全家具にあり (全部開いている)、合計はおよそ目安の額、上のランクほど多く要る', () => {
  assert.equal(HOUSING_OPEN.rank, RANK_COST.length);
  const price = (w: number | 'catalog') => BASE_ITEMS[w === 'catalog' ? CATALOG_ITEMS[0] : w].price;
  for (const f of FIXED) {
    const lists = RANK_ITEMS[f.id];
    assert.equal(lists.length, RANK_COST.length, f.id);
    let prev = 0;
    lists.forEach((list, level) => {
      const total = list.reduce((a, [w, n]) => a + price(w) * n, 0);
      assert.ok(Math.abs(total - RANK_COST[level]) <= RANK_COST[level] * 0.1, `${f.id} ランク${level + 1} 合計${total}`);
      assert.ok(total > prev, `${f.id} ランク${level + 1} は前より多い`);
      prev = total;
      for (const [w, n] of list) assert.ok(n > 0 && (w === 'catalog' || BASE_ITEMS[w]), `${f.id} ${w}`);
    });
  }
});

test('記念品は管理人が登録の時刻で配り、予定だけ見られ、二重には配らない', async () => {
  const admin = newToken('sa_');
  const clock = { now: 1_800_000_000 };
  const assetsDir = mkdtempSync(join(tmpdir(), 'soldout-gift-'));
  const s = await startServer({ assetsDir, clock: () => clock.now, ratePerMinute: 10_000, prepare: (st) => st.setSetting('admin_token_hash', sha256(admin)) });
  try {
    const early = await registerShop(s.base, '古い店', 'giftA');
    clock.now += 3600;
    const cut = clock.now;
    clock.now += 3600;
    const late = await registerShop(s.base, '新しい店', 'giftB');
    const adm = { authorization: 'Bearer ' + admin, accept: 'application/json' };
    const gift = async (body: object) => (await fetch(s.base + '/api/v1/admin/home/gift', { method: 'POST', headers: adm, body: JSON.stringify(body) })).json() as Promise<{ soms: string[] }>;
    const id = giftDesigns()[0].id;
    const owned = async (auth: Record<string, string>) => ((await (await fetch(s.base + '/api/v1/home', { headers: { ...auth, accept: 'application/json' } })).json()) as { decor: { owned: { design: string }[] } }).decor.owned.some((i) => i.design === id);
    const dry = await gift({ id, before: cut, dry_run: true });
    assert.equal(dry.soms.length, 1);
    assert.equal(await owned(early.auth), false, '予定だけなら配らない');
    assert.deepEqual((await gift({ id, before: cut })).soms, dry.soms);
    assert.equal(await owned(early.auth), true);
    assert.equal(await owned(late.auth), false, '区切りより後の店には配らない');
    assert.deepEqual((await gift({ id, before: cut })).soms, [], '二重には配らない');
    assert.equal((await gift({ id, after: cut, before: clock.now + 1 })).soms.length, 1, 'after で後の店だけ');
    // 記念品は作れない
    const r = await fetch(s.base + '/api/v1/home', { method: 'POST', headers: { ...late.auth, accept: 'application/json' }, body: JSON.stringify({ action: 'craft', id: giftDesigns()[1].id }) });
    assert.equal(r.status, 409);
  } finally {
    s.server.close();
    rmSync(assetsDir, { recursive: true, force: true });
  }
});

test('ミュート像は4種ともカタログ外の記念品で、虹の像はアニメーションのまま配信する', async () => {
  const gifts = giftDesigns();
  for (const metal of ['bronze', 'silver', 'gold', 'rainbow']) {
    const id = 'mute-statue-' + metal;
    const f = layout.furniture.find(d => d.id === id);
    assert.ok(f?.file && gifts.some(g => g.id === id), id);
    assert.equal(f.catalog, null, id);
    assert.equal(f.mount, 'floor', id);
    const image = await homeStatic(f.file);
    assert.equal(image?.type, 'image/png', id);
    assert.equal(image?.data.includes('acTL'), metal === 'rainbow', id);
  }
});

test('限定の家具は、配った店にだけ見え、ほかの店には無い家具と同じに見える', async () => {
  const artList = (await homeStatic('art.json'))!.data.toString();
  const limited = designs.filter((f) => f.limited);
  assert.ok(limited.length > 0);
  for (const f of limited) {
    assert.ok(f.gift, `${f.id} は配布品`);
    assert.ok(!artList.includes(f.id), `${f.id} は公開の一覧に載せない`);
  }
  const admin = newToken('sa_');
  const s = await startServer({ ratePerMinute: 10_000, prepare: (st) => st.setSetting('admin_token_hash', sha256(admin)) });
  try {
    const a = await registerShop(s.base, '限定の店', 'limitA');
    const b = await registerShop(s.base, '隣の店', 'limitB');
    const som = s.app.owners.ownerOf(a.shopId).som;
    const home = async (auth: Record<string, string>, body?: object) => {
      const r = await fetch(s.base + '/api/v1/home', { method: body ? 'POST' : 'GET', headers: { ...auth, accept: 'application/json' }, body: body && JSON.stringify(body) });
      return { status: r.status, text: await r.text() };
    };
    const { id } = limited[0];
    assert.ok(!(await home(a.auth)).text.includes(id), '配る前');
    const gift = await fetch(s.base + '/api/v1/admin/home/gift', { method: 'POST', headers: { authorization: 'Bearer ' + admin }, body: JSON.stringify({ id, soms: [som] }) });
    assert.equal(gift.status, 200);
    const mine = JSON.parse((await home(a.auth)).text);
    assert.ok(mine.decor.catalog.some((f: Design) => f.id === id));
    // 持っていない限定品は、1つ持っている店にも見えない
    for (const f of limited.slice(1)) assert.ok(!mine.decor.catalog.some((c: Design) => c.id === f.id), f.id);
    assert.ok(!(await home(b.auth)).text.includes(id), '配っていない店');
    const rev = JSON.parse((await home(b.auth)).text).rev;
    const craft = async (x: string) => { const r = await home(b.auth, { action: 'craft', id: x, if_rev: rev }); return [r.status, JSON.parse(r.text).error]; };
    assert.deepEqual(await craft(id), await craft('no-such-furniture'));
    // 配られただけで飾っていない限定品は、ほかの店からも観戦画面からも見えない。飾ったら見え、しまったらまた見えない
    const visits = async () => {
      const api = await (await fetch(`${s.base}/api/v1/home/${som}`, { headers: { ...b.auth, accept: 'application/json' } })).text();
      const text = await (await fetch(`${s.base}/api/v1/home/${som}`, { headers: b.auth })).text();
      const pages = await Promise.all([`/view/home/${som}`, `/view/home/${som}?mode=layout`, '/view/rooms'].map(async (p) => (await fetch(s.base + p)).text()));
      return [api, text, ...pages].map((x) => x.includes(id));
    };
    assert.ok((await visits()).every((x) => !x), '飾る前');
    assert.ok(JSON.parse(await (await fetch(`${s.base}/api/v1/home/${som}`, { headers: { ...a.auth, accept: 'application/json' } })).text()).decor.catalog.some((f: Design) => f.id === id), '自分の部屋は自分には全部見える');
    const slot = mine.decor.catalog.find((f: Design) => f.id === id).fits[0];
    assert.equal((await home(a.auth, { action: 'place', id, slot, if_rev: mine.rev })).status, 200);
    const placed = JSON.parse((await home(a.auth)).text);
    assert.ok(placed.decor.layers.some((l: Design) => l.id === id));
    assert.ok((await visits()).every((x) => x), '飾ったあと');
    // 標準の枠に置いたままでも、自由配置で見せていて出していなければ見えない
    const free = await home(a.auth, { action: 'layout_update', if_rev: placed.rev, changes: [{ id, place: null }] });
    assert.equal(free.status, 200, free.text);
    assert.ok((await visits()).every((x) => !x), '自由配置でしまったあと');
  } finally {
    s.server.close();
  }
});

test('固定家具に納める品は、どれも作るか採るか、市場に自然に入荷して手に入る', () => {
  const made = new Set<number>();
  for (const it of BASE_ITEMS) for (const u of it?.uses ?? []) for (const l of u.get) if (l.count > 0 && l.proba > 0) made.add(l.item_no);
  for (const f of FIXED) for (const list of RANK_ITEMS[f.id]) for (const [w] of list) {
    for (const no of w === 'catalog' ? CATALOG_ITEMS : [w]) assert.ok(made.has(no) || BASE_ITEMS[no].plus > 0, `${f.id} ${BASE_ITEMS[no].name}`);
  }
});

test('飾り家具の材料は、どれも作るか採るか、市場に自然に入荷して手に入る (賞品や行事でしか出ない品は使わない)', () => {
  // ミノ牛乳はレシピの表ではなく、搾乳の処理 (src/engine/scripts.ts) で手に入る
  const made = new Set<number>([26]);
  for (const it of BASE_ITEMS) for (const u of it?.uses ?? []) for (const l of u.get) if (l.count > 0 && l.proba > 0) made.add(l.item_no);
  for (const f of designs) for (const [no] of f.materials) assert.ok(made.has(no) || BASE_ITEMS[no].plus > 0, `${f.id} ${BASE_ITEMS[no].name}`);
});

test('ハウジングガイドの固定家具の表は、実際の納品リスト (RANK_ITEMS) と同じ (ずれたら node tools/housing/rank-table.mjs)', () => {
  const md = readFileSync('public/home/HOUSING-BETA.md', 'utf8');
  for (const table of rankTableMarkdown()) assert.ok(md.includes(table), table.split('\n')[0]);
  // 2.13.0: カタログごとの家具の表も layout.json と同じ (並べ替えでガイドだけ古いままにならないように)
  assert.ok(md.includes(catalogTableMarkdown()), 'カタログごとの家具の表');
});
