// 棚に置く前の売上税と手取り (2.29.0、第3回アンケート)
// This program is free software under the GNU GPL v2 or later. See LICENSE.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { itemDetailData, itemDetailText } from '../src/api/views.js';
import { itemNoByName } from '../src/data/catalog.js';
import { editShowcase, salePriceNote } from '../src/engine/actions.js';
import { openTown, registerShop, startServer } from './helpers.js';

const POTION = itemNoByName('ハイポーション');

test('置く前の税率と手取りは、同じ値段で並べたあとの表示・実際に引かれる税と同じ', () => {
  for (const job of ['', 'peddle']) {
    for (const profitstock of [0, 3_000_000]) {
      const { g, shops: [dt] } = openTown({ now: 1_800_000_000, each: { money: 1_000_000, job } });
      dt.profitstock = profitstock;
      const rows = itemDetailData(g, POTION, dt).sale_tax!;
      assert.ok(rows.length > 1);
      for (const x of rows) {
        dt.item[POTION - 1] = 1;
        dt.time = 0;
        editShowcase(g, dt, { slot: 0, itemno: POTION, price: x.price });
        const note = salePriceNote(g, dt, 0);
        if (note) assert.ok(note.includes(`売上税は${x.rate}%`) && note.includes(`￥${x.net}です`), note);
        const before = dt.moneystock;
        const profit = dt.profitstock;
        g.bookSale(dt, POTION, 1, x.price);
        dt.profitstock = profit;
        assert.equal(dt.moneystock - before, x.net);
      }
      // 高いほど税率は下がらない
      for (let i = 1; i < rows.length; i++) assert.ok(rows[i].rate >= rows[i - 1].rate);
    }
  }
});

test('値段を指定するとその1件だけ。並べられない品と、店の無い読み方には出ない', () => {
  const { g, shops: [dt] } = openTown({ now: 1_800_000_000 });
  const d = itemDetailData(g, POTION, dt, undefined, 451);
  assert.deepEqual(d.sale_tax!.map((x) => x.price), [451]);
  assert.match(itemDetailText(d), /^棚に置くと1個で \(今の税率なら\): ￥451\(\d+%\) 税\d+% 手取り￥\d+$/m);
  const noShelf = g.items.find((it) => it && g.itemFlag(it.no, 'noshowcase'))!;
  assert.equal('sale_tax' in itemDetailData(g, noShelf.no, dt), false);
  assert.equal('sale_tax' in itemDetailData(g, POTION), false);
});

test('GET /items/品番: トークン付きだけに出て、読むだけでは店が変わらない。おかしな price は断る', async (t) => {
  const { base, server, app } = await startServer();
  t.after(() => server.close());
  const { auth, shopId } = await registerShop(base, '下見商店');
  const get = (path: string, headers = {}) => fetch(`${base}/api/v1/items/${POTION}${path}`, { headers });
  const dt = () => app.world.shops.find((s) => s.id === shopId)!;
  const before = JSON.stringify([dt().showcase, dt().price, dt().time, dt().money]);
  assert.match(await (await get('?price=500', auth)).text(), /棚に置くと1個で .*￥500/);
  assert.equal(JSON.stringify([dt().showcase, dt().price, dt().time, dt().money]), before);
  assert.doesNotMatch(await (await get('')).text(), /棚に置くと/);
  assert.doesNotMatch(await (await get('?me=0', auth)).text(), /棚に置くと/);
  for (const bad of ['0', '-5', 'abc', '1.5', '']) assert.equal((await get(`?price=${bad}`, auth)).status, 400, bad);
});
