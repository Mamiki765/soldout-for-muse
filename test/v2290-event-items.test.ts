// SOLD OUT for Muse — 2.29.0 後から足した品がイベントの対象から漏れない (掲示板の声、リカさん 2026-12-30)。
// 倍率そのものは品のデータにだけ置き、ここでは「似た品はブームに入っている」ことと大小を確かめる。
// This program is free software under the GNU GPL v2 or later. See LICENSE.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { BASE_ITEMS, EVENTS, itemNoByName, type ItemDef } from '../src/data/catalog.js';
import { LISTED_EVENTS, eventBook, type EventEffect } from '../src/engine/events-view.js';
import { XMAS_EVENT } from '../src/engine/xmas.js';

const targets = (code: string) => new Set(EVENTS.get(code)!.params.map((p) => p.item_no));
const effectIn = (code: string, name: string): EventEffect => {
  const no = itemNoByName(name);
  const effect = eventBook().find((e) => e.code === code)!.effects.find((x) => x.items.some((i) => i.item === no))?.effect;
  assert.ok(effect, `${name} が ${code} に無い`);
  return effect;
};
const names = (items: ItemDef[]) => items.map((it) => it.name);
/** 店が作って住民に売る品。聖夜の市の品は、期間中の強さを行事のほうで決めているので除く */
const madeFrom = (...books: string[]) => {
  const season = targets(XMAS_EVENT);
  const made = new Set(books.flatMap((b) => BASE_ITEMS[itemNoByName(b)].uses).flatMap((u) => u.get.map((l) => l.item_no)));
  return BASE_ITEMS.filter((it) => it && made.has(it.no) && it.popular > 0 && !season.has(it.no));
};
const missing = (code: string, items: ItemDef[], except: string[] = []) => {
  assert.ok(items.length > 0);
  const on = targets(code);
  return names(items.filter((it) => !on.has(it.no))).filter((n) => !except.includes(n));
};

test('ミノ牛乳から作る品は、どれも乳製品ブームに入っている', () => {
  assert.deepEqual(missing('boom-milk', madeFrom('ミノ牛乳')), []);
});

test('本執筆キットで書く本は、どれも読書週間に入っている', () => {
  const book = BASE_ITEMS[itemNoByName('薬調合入門')].type;
  assert.deepEqual(missing('boom-book', madeFrom('本執筆キット').filter((it) => it.type === book)), []);
});

test('装飾品は、部屋や手元で使う品のほかはどれもファッションブームに入っている', () => {
  const NOT_WORN = ['漆塗りの小箱', '揺り椅子', '木のリュート', '硝子細工の燭台'];
  const type = BASE_ITEMS[itemNoByName('鉄のピアス')].type;
  const worn = madeFrom('革細工入門', '木工細工入門', '装飾細工入門').filter((it) => it.type === type);
  assert.deepEqual(missing('boom-fashion', worn, NOT_WORN), []);
});

// ペリ子の指摘 (12/30): 好況だけ乗って不況を免れるのは変
test('ファッションブームに乗る装飾品は、反アクセサリ運動も受ける', () => {
  const acce = BASE_ITEMS[itemNoByName('鉄のピアス')].type;
  const rumor = targets('kill-acce');
  const free = [...targets('boom-fashion')].filter((no) => BASE_ITEMS[no].type === acce && !rumor.has(no));
  assert.deepEqual(free.map((no) => BASE_ITEMS[no].name), []);
});

test('舶来の織物は、交易船が入港しても市場に湧かない (仕入れる行商人の売り物とぶつからない)', () => {
  assert.ok(!targets('plusup-import').has(itemNoByName('舶来の織物')));
});

test('後から入れた品は、前からある似た品と同じか、それより控えめに動く', () => {
  assert.deepEqual(effectIn('boom-milk', 'ミノバター'), effectIn('boom-milk', 'ミノチーズ'));
  for (const name of ['漆', '銘木']) assert.deepEqual(effectIn('boom-wood', name), effectIn('boom-wood', '樹脂'), name);
  for (const name of ['舶来の織物', '香木']) assert.deepEqual(effectIn('priceup-spice', name), effectIn('priceup-spice', '香辛料'), name);
  assert.deepEqual(effectIn('priceup-misuriru', 'ラメのチョーカー'), effectIn('priceup-misuriru', 'ミスリルの指輪'));
  assert.deepEqual(effectIn('coldwave', '綿入れの鎧下'), effectIn('coldwave', '革のロングコート'));
  // 装飾細工屋は一番稼げる職なので、上位の装飾品は入門の装飾品より控えめにする
  for (const name of ['黒玉のブローチ', '宝石と硝子の髪飾り', '星硝子のティアラ']) {
    const e = effectIn('boom-fashion', name);
    assert.ok(e.customers! > 1, name);
    assert.ok(e.customers! < effectIn('boom-fashion', '宝石のブローチ').customers!, name);
  }
  for (const it of madeFrom('本執筆キット').filter((it) => targets('boom-book').has(it.no))) {
    const e = effectIn('boom-book', it.name);
    assert.ok(e.customers! > 1, it.name);
    assert.ok(e.customers! <= effectIn('boom-book', '薬調合入門').customers!, it.name);
  }
});

test('1つのイベントが、同じ品の同じ欄を2回書き換えない', () => {
  for (const e of LISTED_EVENTS) {
    const keys = e.params.map((p) => `${p.item_no}.${p.key}`);
    assert.equal(new Set(keys).size, keys.length, e.code);
  }
});
