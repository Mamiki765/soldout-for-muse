// 売れたときの帳簿 (Game.bookSale) の決まり: どの値段で何個売れても、品とお金の行き先が合う。
// This program is free software under the GNU GPL v2 or later. See LICENSE.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { refundMoney } from '../src/engine/game.js';
import { openOneShop } from './helpers.js';

const NOW = 1_800_000_000;
const ITEM = 1;

test('売れた代金は、売上税と入金庫への入金に残らず分かれ、品は売れた数だけ減る', () => {
  const { g, dt } = openOneShop({ now: NOW });
  const std = g.items[ITEM].price;
  for (const price of [1, Math.ceil(std / 2), std, std * 3, std * 100]) {
    for (const num of [1, 3]) {
      dt.item[ITEM - 1] = 10;
      const before = structuredClone(dt);
      const gross = price * num;
      const tax = g.bookSale(dt, ITEM, num, gross);
      assert.ok(tax >= 0 && tax <= gross, `税 ${tax} / 売上 ${gross}`);
      assert.ok(dt.moneystock - before.moneystock + tax === gross, '入金庫に入った額 + 税 = 売上');
      assert.ok(dt.taxtoday - before.taxtoday === tax, '今期の税に同じ額が入る');
      assert.equal(dt.saletoday - before.saletoday, gross);
      assert.equal(before.item[ITEM - 1] - dt.item[ITEM - 1], num);
      assert.equal((dt.itemtoday[ITEM] ?? 0) - (before.itemtoday[ITEM] ?? 0), num);
      assert.equal(dt.money, before.money, '資金は動かない');
    }
  }
});

test('預かり金を返すとき、資金は上限を超えず、超えた分は入金庫に入って消えない', () => {
  const { g, dt } = openOneShop({ now: NOW });
  for (const [money, yen] of [[0, 100], [g.maxMoney - 50, 100], [g.maxMoney, 100], [g.maxMoney - 100, 100]]) {
    dt.money = money;
    dt.moneystock = 0;
    const toStock = refundMoney(dt, yen);
    assert.ok(dt.money <= g.maxMoney);
    assert.equal(dt.moneystock, toStock);
    assert.equal(dt.money + dt.moneystock, money + yen);
  }
});
