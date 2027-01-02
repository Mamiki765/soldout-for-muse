// 2.31.0 部屋の割引の決まり: 固定家具の合計ランクに比例して基本の売上税率が下がる。お年玉減税とは重ねず軽いほう。
// This program is free software under the GNU GPL v2 or later. See LICENSE.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { meData } from '../src/api/views.js';
import { SALE_TAX_BASE_PERCENT, SALE_TAX_YEN_PER_PERCENT } from '../src/engine/jobs.js';
import { NEWYEAR, NEWYEAR_TAX_EVENT, NEWYEAR_TIMES } from '../src/engine/newyear-state.js';
import { FIXED, HOUSING_OPEN, RANK_TOTAL_MAX, ROOM_TAX_CUT_DIV, rankTotal, roomTaxData, type Ranks } from '../src/home/fixed.js';
import { openOneShop, registerShop, startServer } from './helpers.js';

/** 合計がちょうど total になるランク (前の家具から順に上げる) */
function ranksOf(total: number): Ranks {
  const r: Ranks = {};
  for (const f of FIXED) r[f.id] = Math.max(0, Math.min(HOUSING_OPEN.rank, total - rankTotal(r)));
  return r;
}
const TOTALS = Array.from({ length: RANK_TOTAL_MAX + 1 }, (_, n) => n);
/** 割引なしの率が percent になる利益 */
const profitFor = (percent: number) => percent * SALE_TAX_YEN_PER_PERCENT;

function shop(job = '') {
  const { g, dt } = openOneShop({ now: NEWYEAR_TIMES.taxEndCleared + 86400 });
  dt.job = job;
  const rate = (percent: number, total: number) => {
    dt.profitstock = profitFor(percent);
    dt.housingRanks = ranksOf(total);
    return g.userTaxRate(dt);
  };
  return { g, dt, rate };
}

test('合計ランク0なら元の率のまま、全部最高ランクで割引が上限になる。間は比例 (最後に切り捨て)', () => {
  const { rate } = shop();
  assert.equal(RANK_TOTAL_MAX, FIXED.length * HOUSING_OPEN.rank, 'いま上げられるランクで上限に届く');
  for (const p of [1, 7, 30, 50]) {
    assert.equal(rate(p, 0), p);
    assert.equal(rate(p, RANK_TOTAL_MAX), Math.floor((p * (ROOM_TAX_CUT_DIV - 1)) / ROOM_TAX_CUT_DIV));
    for (const n of TOTALS) {
      const exact = p - (p / ROOM_TAX_CUT_DIV) * (n / RANK_TOTAL_MAX);
      assert.ok(Math.abs(rate(p, n) - exact) < 1 && rate(p, n) <= exact + 1e-9, `${p}% 合計${n}`);
    }
  }
});

test('ランクを上げて率が上がることはなく、家具の種類によらず合計だけで決まる', () => {
  const { g, dt, rate } = shop();
  for (const p of [5, 30, 50]) for (const n of TOTALS.slice(1)) assert.ok(rate(p, n) <= rate(p, n - 1));
  dt.profitstock = profitFor(50);
  const rates = FIXED.map((f) => {
    dt.housingRanks = { [f.id]: HOUSING_OPEN.rank };
    return g.userTaxRate(dt);
  });
  assert.equal(new Set(rates).size, 1);
});

test('率の上限50%は割引の前に掛かり、利益がどれだけ大きくても割引が効く。赤字の店は0%のまま', () => {
  const { rate } = shop();
  assert.equal(rate(1000, RANK_TOTAL_MAX), rate(50, RANK_TOTAL_MAX));
  assert.ok(rate(1000, RANK_TOTAL_MAX) < rate(1000, 0));
  assert.equal(rate(-10, RANK_TOTAL_MAX), 0);
});

test('行商人の割引とは掛け合わせ、切り捨ては最後の1回だけ', () => {
  const { rate } = shop('peddle');
  for (const p of [7, 30, 50]) for (const n of TOTALS) {
    const exact = (p * SALE_TAX_BASE_PERCENT.peddle * (RANK_TOTAL_MAX * ROOM_TAX_CUT_DIV - n)) / (100 * RANK_TOTAL_MAX * ROOM_TAX_CUT_DIV);
    assert.equal(rate(p, n), Math.floor(exact + 1e-9), `${p}% 合計${n}`);
  }
});

test('お年玉減税の間は重ねず軽いほう。終わると部屋の割引だけになる', () => {
  for (const job of ['', 'peddle']) {
    const { g, rate } = shop(job);
    for (const p of [6, 30, 50, 75, 200]) for (const n of [0, 20, RANK_TOTAL_MAX]) {
      delete g.world.events[NEWYEAR_TAX_EVENT];
      const room = rate(p, n);
      const plain = Math.min(50, Math.floor(profitFor(p) / NEWYEAR.tax.yen_per_percent));
      const cut = Math.floor((plain * (SALE_TAX_BASE_PERCENT[job] ?? 100)) / 100);
      g.world.events[NEWYEAR_TAX_EVENT] = NEWYEAR_TIMES.taxEndCleared;
      assert.equal(rate(p, n), Math.min(room, cut), `${job} ${p}% 合計${n}`);
    }
  }
});

test('/me に合計ランク・今の割引・次のランクでの割引が出る。上限なら次は null', () => {
  const { g, dt, rate } = shop();
  for (const n of [0, 12, RANK_TOTAL_MAX]) {
    rate(30, n);
    const { tax } = meData(g, dt);
    assert.deepEqual(tax.room, roomTaxData(dt.housingRanks));
    assert.equal(tax.room.rank_total, n);
    if (n < RANK_TOTAL_MAX) assert.ok(tax.room.next_cut_percent! > tax.room.cut_percent); else assert.equal(tax.room.next_cut_percent, null);
    assert.ok(tax.sale_rate_note.includes(`${n}/${RANK_TOTAL_MAX}`));
  }
});

test('API: GET /home の room_tax と文字版に割引が出て、/me の tax.room と同じ', async () => {
  const s = await startServer();
  try {
    const { auth, shopId } = await registerShop(s.base, '家具屋');
    const som = s.app.store.ownerByShop(shopId)!.som;
    s.app.store.putHomeFixed(som, 'bed', 3, 0, '{}');
    s.app.world.shops[0].housingRanks = s.app.store.homeRanks(som);
    const get = async (p: string) => (await fetch(s.base + p, { headers: auth })).text();
    const home = JSON.parse(await get('/api/v1/home?format=json'));
    assert.equal(home.room_tax.rank_total, 3);
    assert.deepEqual(JSON.parse(await get('/api/v1/me?format=json')).tax.room, home.room_tax);
    assert.ok((await get('/api/v1/home?format=text')).includes(`部屋の割引: 固定家具の合計ランク3/${RANK_TOTAL_MAX}`));
  } finally {
    s.server.close();
  }
});
