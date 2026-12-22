// SOLD OUT for Muse — 1.8.1 アイテム説明の書き足し: 説明に書いた数字が、データ (params) と合っているか。
// This program is free software under the GNU GPL v2 or later. See LICENSE.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { BASE_ITEMS, itemNoByName } from '../src/data/catalog.js';
import { readFileSync } from 'node:fs';
import { v181Info } from './v181-info.js';

/** 1.9.0 で説明を書き直した品 (tools/v184.json)。1.8.1 の文を土台にしている */
const v184 = JSON.parse(readFileSync('tools/v184.json', 'utf8')) as { nayuta: { item: number; info_before: string; info_after: string } };
/** 2.0.0-beta で説明だけ直した品 (tools/v200beta.json の info_changes)。前の版の文を土台にしている */
const v200b = JSON.parse(readFileSync('tools/v200beta.json', 'utf8')) as { info_changes?: { item: number; before: string; after: string }[] };
const v200bInfo = new Map((v200b.info_changes ?? []).map((x) => [x.item, x]));
/** 2.0.0-beta2 で説明を書き直した品 (tools/v200beta2.json の info_changes)。1.8.1 の文を土台にしている */
const v200b2 = JSON.parse(readFileSync('tools/v200beta2.json', 'utf8')) as { info_changes?: { item: number; before: string; after: string }[] };
const v200b2Info = new Map((v200b2.info_changes ?? []).map((x) => [x.item, x]));
/** 2.17.0 で説明を書き直した品 (宝くじ: 当たりは資金へ)。info_before は 1.8.1 の文 */
const v2170 = JSON.parse(readFileSync('tools/v2170-like-lottery.json', 'utf8')) as { info_before: Record<string, string>; items: Record<string, { info?: string }> };
/** 2.17.1 で宝くじの説明をもう一度書き直した (tools/v2171-lottery.json)。2.17.0 の文の後に当たる */
const v2171 = JSON.parse(readFileSync('tools/v2171-lottery.json', 'utf8')) as { items: Record<string, { info?: string }> };

const use = (item: string, name: string) => {
  const u = BASE_ITEMS[itemNoByName(item)].uses.find((x) => x.name === name);
  if (!u) throw new Error(`${item}/${name}`);
  return u;
};

test('1.8.1: 書き足した説明が items.json に入っている', () => {
  assert.equal(v181Info.info_changes.length, 27);
  for (const ch of v181Info.info_changes) {
    const it = BASE_ITEMS[ch.item];
    const info = ch.use_name === undefined ? it.info : it.uses.find((u) => u.name === ch.use_name)?.info;
    if (ch.use_name === undefined && ch.item === v184.nayuta.item) {
      // 1.9.0 が 1.8.1 の文を書き直している
      assert.equal(v184.nayuta.info_before, ch.after, it.name);
      const later = v200bInfo.get(ch.item);
      if (later) assert.equal(later.before, v184.nayuta.info_after, it.name);
      assert.equal(info, later ? later.after : v184.nayuta.info_after, it.name);
      continue;
    }
    const later2170 = ch.use_name === undefined ? v2170.info_before[ch.item] : undefined;
    if (later2170 !== undefined) {
      // 2.17.0 が 1.8.1 の文を書き直し、2.17.1 がさらに書き直している
      assert.equal(later2170, ch.after, it.name);
      assert.equal(info, v2171.items[ch.item]?.info ?? v2170.items[ch.item].info, it.name);
      continue;
    }
    const rewritten = ch.use_name === undefined ? v200b2Info.get(ch.item) : undefined;
    if (rewritten) {
      // 2.0.0-beta2 が 1.8.1 の文を書き直している
      assert.equal(rewritten.before, ch.after, it.name);
      assert.equal(info, rewritten.after, it.name);
      continue;
    }
    assert.equal(info, ch.after, `${it.name}/${ch.use_name ?? ''}`);
  }
});

test('1.8.1: 説明の数字がデータと合っている (データを変えたら説明も直す)', () => {
  // 資金調達の方法: 「1回で N円」 = params[0]
  for (const name of ['ティッシュ配りで資金稼ぎ', '日雇い土木作業で資金稼ぎ']) {
    const u = use('資金調達の方法', name);
    const yen = Number(u.info!.match(/1回で([\d,]+)円/)![1].replace(/,/g, ''));
    assert.equal(yen, Number(u.params[0]), name);
  }
  // 広告 (popup): 「人気50%のとき+N%」 = params[0]/100
  for (const [item, name] of [['広告パック', 'ビラ配りで広告する'], ['広告パック', 'ポスターで広告する'], ['広告パック', 'キャンペーンで広告する'], ['お祝いセット', 'お祝いパーティ']]) {
    const u = use(item, name);
    const pct = Number(u.info!.match(/人気50%のとき\+([\d.]+)%/)![1]);
    assert.equal(pct, Number(u.params[0]) / 100, name);
  }
  // 乳を搾る: 「寿命が N%減り」 = params[0]² / 10 (%)
  for (const name of ['乳を搾る', 'ハードに乳を搾る']) {
    const u = use('ミノタウロス♀', name);
    const pct = Number(u.info!.match(/寿命が([\d.]+)%減り/)![1]);
    const p = Number(u.params[0]);
    assert.equal(pct, (p * p) / 10, name);
  }
  // 剣市の2倍は剣の市場の使い方だけ
  assert.equal(use('剣市への地図', '剣の市場へ仕入に行く').func_before, '_local_b1');
  // 効果なしと書いた使い方は、関数も成果物も無い
  for (const [item, name] of [['七面鳥の丸焼き', '食べる'], ['こだわりのラム酒', '飲む'], ['おしゃれブーツ', '履いてお出かけする'], ['ミノヨーグルト', '食べる'], ['ミノチーズ', '食べる']]) {
    const u = use(item, name);
    assert.match(u.info!, /ほかの効果はありません/, item);
    assert.equal(u.func, null, item);
    assert.equal(u.get.length, 0, item);
  }
});
