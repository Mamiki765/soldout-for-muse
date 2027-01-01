// SOLD OUT for Muse — 2.30.0 本職より出来高の少ない作り方の「（簡易）」と、探鉱夫の研磨宝石 (リカさん 2026-12-31)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { BASE_ITEMS, itemNoByName } from '../src/data/catalog.js';
import { LEGACY_USE_NAMES } from '../src/api/item-input.js';
import { gatherToolFor } from '../src/engine/gather-tools.js';
import { registerShop, startServer } from './helpers.js';

const MARK = '（簡易）';
const all = BASE_ITEMS.filter(Boolean).flatMap((it) => it.uses.map((u) => ({ it, u: { ...u, name: u.name ?? '' } })));
const simple = all.filter(({ u }) => u.name.endsWith(MARK));

test('（簡易）の作り方には、材料と時間が同じで、もっと多く作れる本職の作り方がある', () => {
  assert.ok(simple.length > 0);
  for (const { it, u } of simple) {
    const main = all.filter((x) => x.it !== it && x.u.name === u.name.slice(0, -MARK.length));
    assert.equal(main.length, 1, `${it.name}「${u.name}」の本職は1つ`);
    const m = main[0].u;
    const used = (x: typeof u) => x.use.filter((l) => l.proba > 0).map((l) => [l.item_no, l.count]).sort((a, b) => a[0] - b[0]);
    assert.deepEqual(used(u), used(m), `${it.name}: 材料が同じ`);
    assert.deepEqual([u.time, u.exptime], [m.time, m.exptime], `${it.name}: 時間が同じ`);
    assert.deepEqual(u.get.map((l) => [l.item_no, l.proba]), m.get.map((l) => [l.item_no, l.proba]), `${it.name}: できる品と確率が同じ`);
    assert.ok(u.get[0].count < m.get[0].count, `${it.name}: 出来高は本職より少ない`);
  }
});

test('同じ作り方が2つ以上の本にあるとき、（簡易）が付かないのは本職の1つだけ', () => {
  const books = new Map<string, number>();
  for (const { u } of all) if (u.get.length && u.name.endsWith('を作成する')) books.set(u.name, (books.get(u.name) ?? 0) + 1);
  for (const [name, n] of books) assert.equal(n, 1, name);
});

test('研磨宝石（簡易）に、掘る道具のツルハシは効かない (鉱山の行き先には効く)', () => {
  const map = itemNoByName('近くの鉱山への地図');
  for (const { u } of all.filter((x) => x.it.no === map)) {
    assert.equal(gatherToolFor(map, u.name) === undefined, u.name.endsWith(MARK), u.name);
  }
});

test('旧名の表は、今ある使い方の名前に読み替える。旧名と同じ名前の使い方はその品に無い', () => {
  for (const [no, table] of Object.entries(LEGACY_USE_NAMES)) {
    const names = BASE_ITEMS[Number(no)].uses.map((u) => u.name);
    for (const [old, now] of Object.entries(table)) {
      assert.ok(names.includes(now), now);
      assert.ok(!names.includes(old), old);
    }
  }
});

test('前の名前でも、同じ作り方が動く', async () => {
  const t = await startServer();
  try {
    const me = await registerShop(t.base, '旧名の店');
    const book = itemNoByName('盾の作り方');
    const send = async (use: string) => {
      const r = await fetch(`${t.base}/api/v1/actions?format=json`, { method: 'POST', headers: { ...me.auth, 'content-type': 'application/json' }, body: JSON.stringify({ type: 'use', item: book, use }) });
      // digest の持ち時間は秒が進むと変わるので、行動の結果だけを比べる
      return JSON.stringify(((await r.json()) as { results: unknown }).results);
    };
    // 本を持っていないので作れないが、名前が分からないときとは違う返事になる
    const now = await send('精鋼板を作成する（簡易）');
    assert.equal(await send('精鋼板を作成する'), now);
    assert.doesNotMatch(now, /使い方「/);
    assert.match(await send('精鋼板をこねる'), /使い方「精鋼板をこねる」はありません/);
  } finally {
    t.server.close();
  }
});
