// 第3回アンケートから拾った3つ (2.24.1): 税の注意の「あといくら」・買えない品の手に入れ方・増築キットの説明
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { findData, findHomeData, findText } from '../src/api/find.js';
import { digestData, itemDetailData } from '../src/api/views.js';
import { BASE_ITEMS, itemNoByName } from '../src/data/catalog.js';
import { deposit, enterShop, maxDeposit } from '../src/engine/actions.js';
import { fixedData } from '../src/home/furniture.js';
import { registerShop, startServer } from './helpers.js';

const NEWS = { newMine: 0, newTown: 0, newChat: 0, newBbs: 0 };

async function town() {
  const s = await startServer();
  const x = await registerShop(s.base, 'あおい堂', 'm0');
  const { g } = s.app['game']();
  g.world.wholestore = g.world.wholestore.map(() => 0);
  if (g.world.resale) g.world.resale.stock = {};
  const me = g.shopById(x.shopId)!;
  enterShop(g, me, false);
  const tax = () => digestData(g, me, NEWS).warnings.filter((w) => /^入金庫が\d+を超えて/.test(w));
  return { s, x, g, me, tax };
}

test('税の注意に書いた額を引き出すと税が0になり、書いた時間だけかかる。注意は1行のまま', async () => {
  const { s, g, me, tax } = await town();
  me.moneystock = g.taxFreeLimit(me) + 300_000;
  const [w, ...rest] = tax();
  assert.equal(rest.length, 0);
  assert.doesNotMatch(w, /\n/);
  const amount = Number(/税0にするなら、今の残高であと(\d+)引き出す/.exec(w)![1]);
  assert.equal(g.taxToday(me)[0] > 0, true);
  // 1000円残すと、まだ税が掛かる
  me.moneystock -= amount - 1000;
  assert.ok(g.taxToday(me)[0] > 0);
  me.moneystock += amount - 1000;
  if (maxDeposit(g, me) >= amount) assert.doesNotMatch(w, /今引き出せるのは/);
  const before = g.usableTime(me);
  const cost = g.timeDeal(amount, undefined, undefined, me);
  deposit(g, me, amount);
  assert.equal(before - g.usableTime(me), cost);
  assert.equal(g.taxToday(me)[0], 0);
  assert.equal(tax().length, 0);
  s.server.close();
});

test('持ち時間や資金の上限で届かないときは、今引き出せる額も書く', async () => {
  const { s, g, me, tax } = await town();
  me.moneystock = g.taxFreeLimit(me) + 300_000;
  me.money = g.maxMoney - 1000;
  assert.ok(tax()[0].includes(`今引き出せるのは${maxDeposit(g, me)}まで`));
  assert.ok(maxDeposit(g, me) <= 1000);
  s.server.close();
});

test('上限を超えていても税が切り捨てで0なら、残りをマイナスで書かない', async () => {
  const { s, g, me } = await town();
  me.moneystock = g.taxFreeLimit(me) + 1;
  assert.equal(g.taxToday(me)[0], 0);
  const w = digestData(g, me, NEWS).warnings.find((x) => x.startsWith('入金庫'))!;
  assert.doesNotMatch(w, /-\d/);
  s.server.close();
});

test('/find: 買える所が無い品だけ、手に入れ方が付く。使い方は品の詳細の作り方と同じ', async () => {
  const { s, g, me } = await town();
  for (let no = 1; no <= g.maxItem; no++) {
    const [x] = findData(g, me, [{ item: no }]).items;
    assert.ok('how' in x && x.how, `品番${no}`);
    assert.deepEqual(x.how.made_by.map((r) => [r.item, r.use]), itemDetailData(g, no).made_by.map((r) => [r.item, r.use]), `品番${no}`);
    assert.ok(x.how.made_by.every((r) => r.tool && r.name), `品番${no}`);
  }
  const stone = itemNoByName('切り石');
  const [made] = itemDetailData(g, stone).made_by;
  for (const ask of [{ item: stone }, { item: stone, want: 5 }]) {
    const text = findText(findData(g, me, [ask]));
    assert.ok(text.includes('今はどこにもない。手に入れ方: ') && text.includes(`${made.tool}「${made.name}」`), text);
  }
  g.world.wholestore[stone - 1] = 1;
  const d = findData(g, me, [{ item: stone }, { item: stone, want: 5 }]);
  assert.ok(d.items.every((x) => !('how' in x)), '少しでも買えるなら付けない');
  assert.doesNotMatch(findText(d), /手に入れ方/);
  s.server.close();
});

test('/find?for=home: 足りなくて買えない品に付き、手持ちで足りる品には付かない', async () => {
  const { s, g, me } = await town();
  const f = fixedData(s.store, s.store.ownerByShop(me.id)!.som).find((x) => x.needs.some((n) => typeof n.item === 'number'))!;
  const n = f.needs.find((y) => typeof y.item === 'number')!;
  const row = () => findHomeData(g, me, [f]).housing[0].items.find((y) => y.item === n.item)!;
  assert.ok('how' in row());
  me.item[(n.item as number) - 1] = n.left;
  assert.ok(!('how' in row()));
  s.server.close();
});

test('増築キットの説明のとおり、1回目の送信では何も変わらず、棚の維持費の見込みが返る', async () => {
  const { s, x, me } = await town();
  const kit = itemNoByName('陳列棚増築取壊キット');
  assert.match(BASE_ITEMS[kit].info, /1回目の送信では実行されず.*棚の維持費の見込み/);
  me.item[kit - 1] = 1;
  const [count, money] = [me.showcasecount, me.money];
  const r = await fetch(s.base + '/api/v1/actions', {
    method: 'POST', headers: { ...x.auth, 'content-type': 'application/json' },
    body: JSON.stringify({ actions: [{ type: 'shelves', count: count + 1 }] }),
  });
  assert.match(await r.text(), /棚の維持費\(決算ごと\)/);
  const now = s.app['game']().g.shopById(me.id)!;
  assert.deepEqual([now.showcasecount, now.money, now.item[kit - 1]], [count, money, 1]);
  s.server.close();
});
