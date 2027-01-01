// 1位の記念の飾り家具の決まり (2027/1/1 リカさん)
// - 点数1位・納品いいね1位になると、決算で店主の部屋の収納に届く
// - 一度もらえばずっと店主のもの。2回目からは増えず、置いた場所も変わらない。1位でなくなっても、店を閉めても残る
// - この仕組みより前に1位になった店にも、最初の決算で届く
// This program is free software under the GNU GPL v2 or later. See LICENSE.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { KEEPSAKES } from '../src/engine/keepsake.js';
import { giftDesigns, isLimited } from '../src/home/furniture.js';
import { earnLikes } from '../src/engine/likes.js';
import { turnPeriod } from '../src/engine/period.js';
import type { Game } from '../src/engine/game.js';
import { openTown, registerShop, startServer } from './helpers.js';

const FLAG = 'champion-flag';
const WREATH = 'like-wreath';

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
