// 2.0.3 ミノバター (tools/v203-butter.json) の決まり
// This program is free software under the GNU GPL v2 or later. See LICENSE.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { itemNoByName } from '../src/data/catalog.js';

type Line = { item_no: number; count: number; proba: number; fraction?: number };
type Use = { name: string; exptime: number; time: number; use: Line[]; get: Line[]; jobs: { job: string }[] };
type Item = { no: number; name: string; price: number; popular: number; uses: Use[] };
const raw = JSON.parse(readFileSync('src/data/items.json', 'utf8')) as { items: Item[] };
const byNo = new Map(raw.items.map((x) => [x.no, x]));
const value = (ls: Line[]) => ls.reduce((s, l) => s + byNo.get(l.item_no)!.price * (l.count + (l.fraction ?? 0) / 1000) * l.proba / 1000, 0);
/** 熟練100%・材料を標準価格で買ったときの時給 */
const rate = (u: Use) => (value(u.get) - value(u.use)) / u.exptime;
const makes = (no: number) => raw.items.flatMap((it) => it.uses).filter((u) => u.get.some((l) => l.item_no === no));

const butter = itemNoByName('ミノバター');
const cream = itemNoByName('ミノクリーム');

test('ミノバターは酪農家がミノクリームから作り、客に売れる', () => {
  const recipes = makes(butter);
  assert.ok(recipes.length > 0);
  const milk = byNo.get(itemNoByName('ミノ牛乳'))!;
  for (const u of recipes) {
    assert.ok(milk.uses.includes(u), 'ミノ牛乳のレシピ');
    assert.ok(u.jobs.some((j) => j.job === 'cow'), '酪農家の職ボーナスが効く');
    assert.ok(u.use.some((l) => l.item_no === cream && l.proba > 0), 'ミノクリームを使う');
    assert.ok(rate(u) > 0, '赤字にならない');
    assert.ok(u.time >= u.exptime, '熟練が上がると短くなる');
  }
  assert.ok(byNo.get(butter)!.popular > 0, '客が買う');
});

test('ミノバターで酪農家は強くならない: 時給は乳菓 (ジェラート・チーズケーキ) を超えない', () => {
  const sweets = [itemNoByName('ミノ・ジェラート'), itemNoByName('ロイヤルチーズケーキ')].flatMap(makes);
  assert.ok(sweets.length > 0);
  const top = Math.max(...sweets.map(rate));
  for (const u of makes(butter)) assert.ok(rate(u) <= top, `${u.name} ${rate(u)} <= ${top}`);
});
