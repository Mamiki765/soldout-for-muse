// 1位の記念の飾り家具の決まり (2027/1/1 リカさん)
// - 点数1位・納品いいね1位・納税1位になると、決算で店主の部屋の収納に届く
// - 一度もらえばずっと店主のもの。2回目からは増えず、置いた場所も変わらない。1位でなくなっても、店を閉めても残る
// - この仕組みより前に1位になった店にも、最初の決算で届く
// - 納税1位は、/tree の「前期の高額納税者」で1位のまま決算を迎えた店 (くじの分も足す)。改装中の店に残った古い税は数えない
// This program is free software under the GNU GPL v2 or later. See LICENSE.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { KEEPSAKES } from '../src/engine/keepsake.js';
import { giftDesigns, isLimited } from '../src/home/furniture.js';
import { earnLikes } from '../src/engine/likes.js';
import { turnPeriod } from '../src/engine/period.js';
import type { Game } from '../src/engine/game.js';
import { periodTaxRows, taxRanking } from '../src/engine/tree.js';
import type { Shop } from '../src/engine/types.js';
import { openTown, registerShop, startServer } from './helpers.js';

const FLAG = 'champion-flag';
const WREATH = 'like-wreath';
const PLAQUE = 'tax-plaque';

test('1位の記念の家具は、今までの1位にもこれからの1位にも、1人1つだけ届く', async () => {
  const s = await startServer();
  try {
    const shops = [];
    for (const name of ['past', 'next', 'other']) shops.push(await registerShop(s.base, name + '商店', name));
    const [past, next, other] = shops.map((x) => x.shopId);
    const som = new Map([past, next, other].map((id) => [id, s.app.owners.ownerOf(id).som]));
    const items = (id: number) => s.store.homeItems(som.get(id)!).filter((i) => i.design === FLAG || i.design === WREATH);
    const has = (id: number) => items(id).map((i) => i.design).sort();
    const notes = (id: number) => (s.store as any).db.prepare("SELECT count(*) AS n FROM logs WHERE from_id = ? AND msg LIKE '%記念の、動く飾り家具%'").get(id).n as number;
    let period = 0;
    const settle = (winner: number, before: (g: Game) => void = () => {}, times = 1) => s.app.runAdmin((g) => {
      before(g);
      for (let i = 0; i < times; i++) {
        // 前の期の売上も点数に入るので、いったん空にして winner だけに売上を付ける
        for (const dt of g.allShops) Object.assign(dt, { saletoday: dt.id === winner ? 10_000_000 : 0, saleyesterday: 0, taxyesterday: 0, profitstock: 0 });
        g.sortShops();
        assert.equal(g.shops[0].id, winner);
        turnPeriod(g, g.now + ++period * g.config.oneDayTime);
      }
    });

    // past は仕組みより前に優勝していて、いいね1位にもなっている。今期の1位は next。決算が2回続いても1つ
    settle(next, (g) => {
      const p = g.shopById(past)!;
      p.rankingcount = 1;
      earnLikes(g, p, 1n);
      p.likes = { ...p.likes!, flowers: '2' };
      g.changedLikes.set(past, p.likes);
    }, 2);
    assert.deepEqual(has(past), [FLAG, WREATH]);
    assert.deepEqual(has(next), [FLAG]);
    assert.deepEqual(has(other), [], '1位になっていない店には届かない');
    assert.deepEqual([past, next, other].map(notes), [2, 1, 0], '届いた家具ごとに1回だけ知らせる');

    // 飾ったあとに、また決算があっても増えず、置いた場所もそのまま
    s.store.putHomeItem(som.get(past)!, FLAG, 1);
    settle(past);
    assert.deepEqual(has(past), [FLAG, WREATH]);
    assert.equal(items(past).find((i) => i.design === FLAG)!.slot, 1);
    assert.deepEqual(has(next), [FLAG], '1位でなくなっても残る');
    assert.deepEqual([past, next, other].map(notes), [2, 1, 0]);

    // 店を閉めても、家具は店主に残る
    s.app.runAdmin((g) => g.closeShop(next, '試験閉店', g.now));
    assert.deepEqual(has(next), [FLAG]);
  } finally {
    s.server.close();
  }
});

test('納品いいねの今期1位にも、その決算で花輪が届く', () => {
  const { g, shops: [a, b] } = openTown({ now: 1_800_000_000, shops: [['a', 'A商店'], ['b', 'B商店']] });
  earnLikes(g, b, 1n);
  g.sortShops();
  turnPeriod(g, g.nextPeriodTime());
  const gift = g.homeGifts.find((h) => h.design === WREATH);
  assert.deepEqual(gift?.shops, [b.id]);
  assert.ok(!gift!.shops.includes(a.id));
});

test('1位の記念の家具は、作れない記念品としてだれでも一覧で見られる', () => {
  for (const k of KEEPSAKES) {
    assert.ok(giftDesigns().some((f) => f.id === k.design), k.design);
    assert.ok(!isLimited(k.design), k.design);
  }
});

test('納税1位の楯は、「前期の高額納税者」で1位のまま決算を迎えた店に届く (同額なら同じ1位)', () => {
  const { g, shops: [a, b, c] } = openTown({ now: 1_800_000_000, shops: [['a', 'A商店'], ['b', 'B商店'], ['c', 'C商店']], each: { money: 10_000_000 } });
  const day = g.config.oneDayTime;
  let at = g.now;
  /** 決算をして、楯の届け先に新しく入った店を返す。taxes はこの期に納めた税 (次の決算で順位になる) */
  const settle = (taxes: number[]) => {
    at += day;
    const wins = [a, b, c].map((s) => s.taxwins ?? 0);
    [a, b, c].forEach((s, i) => { s.taxtoday = taxes[i]; });
    const shown = taxRanking(periodTaxRows(g.allShops, at - day, () => 0), 0).top.filter((r) => r.rank === 1).map((r) => r.shop_id);
    g.homeGifts.length = 0;
    turnPeriod(g, at);
    const won = [a, b, c].filter((s, i) => (s.taxwins ?? 0) > wins[i]).map((s) => s.id);
    assert.deepEqual(won, shown, '決算の直前に見えていた順位の1位と同じ');
    const gift = g.homeGifts.find((h) => h.design === PLAQUE)?.shops ?? [];
    for (const id of won) assert.ok(gift.includes(id));
    return won;
  };
  assert.deepEqual(settle([100, 300, 200]), [], 'まだだれも納めていない');
  assert.deepEqual(settle([300, 100, 0]), [b.id]);
  assert.deepEqual(settle([100, 0, 100]), [a.id]);
  assert.deepEqual(settle([0, 0, 0]), [a.id, c.id], '同額は2店とも1位');

  // b は古い税が残ったまま改装中。休み始めた期より後の決算では数えない
  b.rest = { since: at - 2 * day, min: at - day, until: at + 30 * day };
  b.taxyesterday = 999_999;
  assert.deepEqual(settle([0, 0, 0]), []);
});

test('くじ込みで /tree の「前期の高額納税者」の1位の店に、楯が届く', async () => {
  let now = 1_800_000_000;
  const s = await startServer({ clock: () => now });
  try {
    const a = (await registerShop(s.base, '税の店', 'tax')).shopId;
    const b = (await registerShop(s.base, 'くじの店', 'loto')).shopId;
    s.app.runAdmin((g) => { g.shopById(a)!.taxtoday = 300; g.shopById(b)!.taxtoday = 100; });
    const settle = () => { now = s.app.game().g.nextPeriodTime() + 1; s.app.game(); };
    settle();
    const period = s.app.game().g.nextPeriodTime();
    s.store.addLotteryRanks(new Map([[b, { period, recent: 1892n, total: 1892n }]]));
    assert.equal(s.app.treeRanking(s.app.game().g, 0).period.top[0].shop_id, b);
    settle();
    // 起動し直しても、くじ込みで負けた店を決算記録の税だけで1位に数え直さない
    s.restartApp();
    settle();
    assert.deepEqual([a, b].map((id) => s.store.homeItems(s.app.owners.ownerOf(id).som).some((i) => i.design === PLAQUE)), [false, true]);
  } finally {
    s.server.close();
  }
});

test('納税1位の回数は、始める前の分を残っている決算記録から1度だけ埋める (一番新しい決算の分は、次の決算で決まる)', async () => {
  const s = await startServer();
  try {
    const shops: number[] = [];
    for (const name of ['tax1', 'tax2']) shops.push((await registerShop(s.base, name + '商店', name)).shopId);
    const wins = () => shops.map((id) => s.app.world.shops.find((x: Shop) => x.id === id)!.taxwins ?? 0);
    let period = 0;
    const settle = (...taxes: number[]) => s.app.runAdmin((g) => {
      shops.forEach((id, i) => { g.shopById(id)!.taxtoday = taxes[i]; });
      turnPeriod(g, g.now + ++period * g.config.oneDayTime);
    });
    settle(500, 100);
    settle(500, 100);
    settle(100, 500);
    assert.deepEqual(wins(), [2, 0]);
    // 前の版の街: 決算記録はあるが、回数の欄が無い
    s.app.runAdmin((g) => { for (const dt of g.allShops) delete dt.taxwins; });
    s.restartApp();
    assert.deepEqual(wins(), [2, 0]);
    settle(500, 100);
    assert.deepEqual(wins(), [2, 1]);
    s.restartApp();
    assert.deepEqual(wins(), [2, 1], '起動し直しても二重に数えない');
  } finally {
    s.server.close();
  }
});

test('1位になった決算で倒産した店主にも、記念の家具は残る', async () => {
  const s = await startServer();
  try {
    const { shopId } = await registerShop(s.base, '散りぎわ商店', 'last');
    await registerShop(s.base, '見送り商店', 'stay');
    const som = s.app.owners.ownerOf(shopId).som;
    s.app.runAdmin((g) => {
      const dt = g.shopById(shopId)!;
      Object.assign(dt, { saletoday: 10_000_000, taxyesterday: 1000, costtoday: 1_000_000_000 });
      g.sortShops();
      assert.equal(g.shops[0].id, shopId);
      turnPeriod(g, g.now + g.config.oneDayTime);
      assert.equal(g.shopById(shopId), undefined, '倒産している');
    });
    assert.deepEqual(s.store.homeItems(som).map((i) => i.design).sort(), [FLAG, PLAQUE]);
  } finally {
    s.server.close();
  }
});

for (const broken of ['ownerByShop', 'homeItems', 'putHomeItem'] as const) {
  test(`決算の保存で ${broken} が1度失敗しても、街・決算の記録・記念の家具がそろって戻り、次で1度だけ確定する`, async () => {
    let now = 1_800_000_000;
    const s = await startServer({ clock: () => now });
    try {
      const { shopId } = await registerShop(s.base, '優勝商店', 'win');
      const som = s.app.owners.ownerOf(shopId).som;
      s.app.runAdmin((g) => { g.shopById(shopId)!.saletoday = 10_000_000; });
      const at = s.app.game().g.nextPeriodTime();
      const shop = () => s.app.world.shops.find((x: Shop) => x.id === shopId)!;
      const db = (s.store as any).db;
      const records = () => db.prepare('SELECT count(*) AS n FROM shop_history WHERE at = ? AND shop_id = ?').get(at, shopId).n as number;
      const flags = () => s.store.homeItems(som).filter((i) => i.design === FLAG).length;
      const seen = () => JSON.parse(JSON.stringify(shop()));
      const before = seen();

      now = at + 1;
      const original = s.store[broken];
      (s.store as any)[broken] = () => { throw new Error('故障の試験'); };
      assert.throws(() => s.app.game(), /故障の試験/);
      (s.store as any)[broken] = original;
      assert.deepEqual(seen(), before, 'メモリの街も、決算の前に戻っている');
      assert.deepEqual([records(), flags()], [0, 0]);

      s.app.game();
      assert.equal(shop().rankingcount, 1);
      assert.deepEqual([records(), flags()], [1, 1]);
    } finally {
      s.server.close();
    }
  });
}
