// SOLD OUT for Muse — 2.29.0 後から足した品がブームの対象から漏れない (掲示板の声、リカさん 2026-12-30)。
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

test('装飾品は、部屋や手元で使う品と黒玉のほかはどれもファッションブームに入っている', () => {
  const NOT_WORN = ['漆塗りの小箱', '揺り椅子', '木のリュート', '硝子細工の燭台'];
  // 石炭・黒玉は寒波のほかのイベントに入れない (test/v150-coal.test.ts)
  const JET = '黒玉のブローチ';
  const type = BASE_ITEMS[itemNoByName('鉄のピアス')].type;
  const worn = madeFrom('革細工入門', '木工細工入門', '装飾細工入門').filter((it) => it.type === type);
  assert.deepEqual(missing('boom-fashion', worn, [...NOT_WORN, JET]), []);
});

test('後から入れた品は、前からある似た品と同じか、それより控えめに動く', () => {
  assert.deepEqual(effectIn('boom-milk', 'ミノバター'), effectIn('boom-milk', 'ミノチーズ'));
  assert.deepEqual(effectIn('boom-wood', '漆'), effectIn('boom-wood', '樹脂'));
  // 装飾細工屋は一番稼げる職なので、上位の装飾品は入門の装飾品より控えめにする
  for (const name of ['宝石と硝子の髪飾り', '星硝子のティアラ']) {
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
