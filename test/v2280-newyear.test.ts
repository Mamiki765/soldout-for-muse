// お正月の納品「新春大商い祭　〜もちもち福袋大作戦〜」とお年玉減税 (2.28.0) の決まり。日付・品・目標・税の目盛りは src/data/newyear.json にだけ置き、ここでは仕組みと大小を確かめる。
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { BASE_ITEMS, CATALOG, EVENTS } from '../src/data/catalog.js';
import { Game, GameError } from '../src/engine/game.js';
import { enterShop, openShop } from '../src/engine/actions.js';
import { addReserveAction, createAutoOrder, editAutoDeliver } from '../src/engine/autoorders.js';
import { staleAt } from '../src/engine/orders.js';
import { HANDY, JOB_PARENT, SALE_TAX_YEN_PER_PERCENT } from '../src/engine/jobs.js';
import { deliverNewyear, newyearData, newyearOpen, newyearTaxOpen, newyearTeaseLine, newyearText } from '../src/engine/newyear.js';
import { NEWYEAR, NEWYEAR_EVENT, NEWYEAR_ITEMS, NEWYEAR_TAX_EVENT, NEWYEAR_TIMES, newyearInfo, newyearTease } from '../src/engine/newyear-state.js';
import { seasonsData } from '../src/engine/seasons.js';
import { turnProc } from '../src/engine/turn.js';
import { newyearProgress } from '../src/api/viewer.js';
import { saleRateNote } from '../src/api/views.js';
import { openOneShop, registerShop, startServer } from './helpers.js';

const T = NEWYEAR_TIMES;
const HOUR = 3600;

/** at の時刻まで街の計算を進めた、店が1つの街 */
function fixture(at: number) {
  const { g, dt } = openOneShop({ now: at - HOUR });
  return { ...step(g, at), first: dt };
}
function step(g: Game, at: number) {
  // 何日も進めても、不在・倒産で店が閉じないようにしておく
  Object.assign(g.shops[0], { lastlogin: at, money: 10_000_000 });
  const next = new Game(g.world, g.baseConfig, g.rng, at);
  turnProc(next);
  const dt = next.shops[0];
  next.dt = dt;
  dt.time = at - 24 * HOUR;
  return { g: next, dt };
}

test('日付で開いて、日付で閉じる (達成していなければ、減税も納品と同じ日に終わる)', () => {
  const before = fixture(T.start - 60);
  assert.ok(!newyearOpen(before.g) && !newyearTaxOpen(before.g));
  assert.equal(seasonsData(before.g).length, 0);
  const on = step(before.g, T.start + 60);
  assert.ok(newyearOpen(on.g) && newyearTaxOpen(on.g));
  assert.equal(on.g.world.events[NEWYEAR_EVENT], T.end);
  assert.equal(on.g.world.events[NEWYEAR_TAX_EVENT], T.taxEnd);
  const off = step(on.g, T.end + 600);
  assert.ok(!newyearOpen(off.g) && !newyearTaxOpen(off.g));
  assert.ok(off.g.newLogs.some((l) => l.msg === EVENTS.get(NEWYEAR_TAX_EVENT)!.endmsg), '終わりの知らせ');
  const later = step(off.g, T.taxEndCleared - HOUR);
  assert.ok(!newyearTaxOpen(later.g), '達成していなければ開き直さない');
});

test('どの職にも、自分の職ボーナスで作れる・採れる品が3つ以上ある', () => {
  const all = Object.keys(CATALOG.jobTypes).filter((j) => j && j !== HANDY && !Object.values(JOB_PARENT).includes(j));
  assert.deepEqual(Object.keys(NEWYEAR.jobs).sort(), all.sort(), '13職ぜんぶ');
  for (const [job, items] of Object.entries(NEWYEAR.jobs)) {
    assert.ok(items.length >= 3, job);
    for (const no of items) {
      const makes = BASE_ITEMS.some((it) => it?.uses?.some((u) => u.get.some((x) => x.item_no === no) && u.jobs.some((b) => b.job === job || b.job === JOB_PARENT[job])));
      assert.ok(makes, `${CATALOG.jobTypes[job]} が ${BASE_ITEMS[no].name} を作れる`);
    }
  }
});

test('市場にふだんから・イベントで湧く品は入れない (買って納めるだけで儲かるため)', () => {
  for (const no of NEWYEAR_ITEMS) {
    assert.ok(BASE_ITEMS[no].plus <= 0, `${BASE_ITEMS[no].name} は湧かない`);
    for (const ev of EVENTS.values()) assert.ok(!ev.params.some((p) => p.item_no === no && p.key === 'plus' && p.value > 0), `${ev.code} で ${BASE_ITEMS[no].name} が湧かない`);
  }
});

test('納めると在庫が減り、ふだんの標準価格より高い代金が入金庫に入り、街と自分の店に数える', () => {
  const { g, dt } = fixture(T.start + HOUR);
  const no = NEWYEAR.jobs.shield[0];
  dt.item[no - 1] = 10;
  dt.profitstock = 0;
  // 値上がり中でも、代金はふだんの標準価格で決まる
  g.items[no].price = BASE_ITEMS[no].price * 2;
  const money = dt.moneystock;
  const sale = dt.saletoday;
  const time = dt.time;
  const std = BASE_ITEMS[no].price * 4;
  deliverNewyear(g, dt, [{ item: no, count: 4 }]);
  assert.equal(dt.item[no - 1], 6);
  const paid = dt.saletoday - sale;
  assert.equal(paid, Math.floor((std * NEWYEAR.pay_percent) / 100));
  assert.ok(paid > std);
  assert.ok(dt.moneystock > money && dt.moneystock - money <= paid);
  assert.ok(dt.time > time, '運ぶ手間');
  const d = newyearData(g, dt);
  assert.equal(d.points, Math.floor(std / NEWYEAR.point_yen));
  assert.equal(d.my_points, d.points);
  assert.equal(d.shops.length, 1);
});

test('断るときは何も変わらない (対象外・在庫不足・同じ品2回・0個・期間外)', () => {
  const { g, dt } = fixture(T.start + HOUR);
  const no = NEWYEAR_ITEMS[0];
  const other = BASE_ITEMS.find((it) => it?.code && !NEWYEAR_ITEMS.includes(it.no))!.no;
  dt.item[no - 1] = 3;
  dt.item[other - 1] = 1;
  const snap = () => JSON.stringify([dt.item, dt.moneystock, dt.time, g.world.newyear]);
  const was = snap();
  for (const lines of [
    [], [{ item: other, count: 1 }], [{ item: no, count: 4 }], [{ item: no, count: 1 }, { item: no, count: 1 }], [{ item: no, count: 0 }],
    [{ item: no, count: 1 }, { item: other, count: 1 }],
  ]) {
    assert.throws(() => deliverNewyear(g, dt, lines), GameError);
    assert.equal(snap(), was);
  }
  // 街の計算がまだでも、終わりの時刻を過ぎたら受け付けない
  const late = new Game(g.world, g.baseConfig, g.rng, T.end);
  assert.throws(() => deliverNewyear(late, dt, [{ item: no, count: 1 }]), /期間/);
});

test('目標に届くと減税の終わりが延び、納品は続けられる。延びた減税も日付で終わる', () => {
  const { g, dt } = fixture(T.start + HOUR);
  const no = NEWYEAR.jobs.mine[0];
  dt.item[no - 1] = 10;
  g.world.newyear!.total = NEWYEAR.target_yen - 1;
  const msgs = deliverNewyear(g, dt, [{ item: no, count: 1 }]);
  assert.equal(msgs.length, 2);
  assert.ok(T.taxEndCleared > T.taxEnd);
  assert.equal(g.world.events[NEWYEAR_TAX_EVENT], T.taxEndCleared);
  assert.equal(g.world.events[NEWYEAR_EVENT], T.end);
  assert.equal(deliverNewyear(g, dt, [{ item: no, count: 1 }]).length, 1, '達成の知らせは1回だけ');
  const after = step(g, T.end + 600);
  assert.ok(!newyearOpen(after.g) && newyearTaxOpen(after.g));
  assert.equal(seasonsData(after.g)[0].ends_at, T.taxEndCleared);
  assert.equal(seasonsData(after.g)[0].how, null);
  const end = step(after.g, T.taxEndCleared + 600);
  assert.ok(!newyearTaxOpen(end.g));
  assert.equal(newyearProgress(end.g), '');
});

test('匂わせは、目標を達成してから納品が終わるまでだけ出る。届く前と届いた後で文が変わり、中身は明かさない', () => {
  const { g, dt } = fixture(T.start + HOUR);
  const st = g.world.newyear!;
  const goalYen = NEWYEAR.tease_points * NEWYEAR.point_yen;
  assert.ok(goalYen > NEWYEAR.target_yen, '最初の目標より先');
  const shown = (x: Game) => [newyearText(newyearData(x, dt), newyearTeaseLine(x)), seasonsData(x, dt)[0].lines.join('\n'), newyearProgress(x), newyearInfo(NEWYEAR_EVENT, x.world)!];
  assert.equal(newyearTeaseLine(g), undefined, '達成前は出さない');
  for (const s of shown(g)) assert.ok(!s.includes('undefined') && !s.includes('更に'));

  st.cleared = g.now;
  g.world.events[NEWYEAR_TAX_EVENT] = T.taxEndCleared;
  const words = [goalYen - 1, goalYen].map((total) => {
    st.total = total;
    const line = newyearTeaseLine(g)!;
    for (const s of shown(g)) assert.ok(s.includes(line), s);
    assert.doesNotMatch(line, /税|家具|割引/);
    return line;
  });
  assert.notEqual(words[0], words[1]);

  // 街の計算がまだでも、締切を過ぎたら出さない。減税が続いていても戻らない
  assert.equal(newyearTeaseLine(new Game(g.world, g.baseConfig, g.rng, T.end)), undefined);
  const turned = step(g, T.end + 600).g;
  // イベント欄は Game を作ったときに決まるので、街の計算のあとに作り直して見る
  const after = new Game(turned.world, turned.baseConfig, turned.rng, turned.now);
  assert.ok(newyearTaxOpen(after));
  const tease = newyearTease(after.world)!;
  for (const s of [seasonsData(after)[0].lines.join('\n'), newyearProgress(after), after.eventMessages.join('\n')]) assert.ok(!s.includes(tease));
});

test('減税の間だけ基本の売上税率が下がる。最大は同じで、順位に使う利益には触らない', () => {
  const { g, dt } = fixture(T.start + HOUR);
  assert.ok(NEWYEAR.tax.yen_per_percent > SALE_TAX_YEN_PER_PERCENT);
  const rate = (profit: number, on: boolean) => {
    dt.profitstock = profit;
    if (on) g.world.events[NEWYEAR_TAX_EVENT] = T.taxEnd;
    else delete g.world.events[NEWYEAR_TAX_EVENT];
    const r = g.userTaxRate(dt);
    assert.equal(dt.profitstock, profit);
    return r;
  };
  const top = rate(1e9, false);
  for (const p of [-1, 0, 100_000, 600_000, 1_000_000, 1e9]) assert.ok(rate(p, true) <= rate(p, false), String(p));
  assert.ok(rate(600_000, true) < rate(600_000, false));
  assert.equal(rate(1e9, true), top);
  assert.notEqual(saleRateNote(dt.job, g), saleRateNote(dt.job));
  rate(0, false);
  assert.equal(saleRateNote(dt.job, g), saleRateNote(dt.job), '減税でなければ、いつもの文');
});

test('API: 期間の前は案内だけ、期間中は GET /newyear と行動 newyear で納められ、digest・募集・トップに出る', async () => {
  let now = T.start - 6 * HOUR;
  const s = await startServer({ clock: () => now });
  try {
    const { auth } = await registerShop(s.base, '初売り堂');
    const get = async (path: string) => (await fetch(s.base + path, { headers: auth })).text();
    type D = ReturnType<typeof newyearData>;
    assert.equal((JSON.parse(await get('/api/v1/newyear?format=json')) as D).open, false);
    now = T.start + HOUR;
    await get('/api/v1/digest');
    const d = JSON.parse(await get('/api/v1/newyear?format=json')) as D;
    assert.equal(d.open, true);
    const no = d.jobs[0].items[0].item;
    s.app.world.shops[0].item[no - 1] = 5;
    assert.match(await get('/api/v1/digest'), /出せる手持ち/);
    assert.match(await get('/api/v1/orders'), /★お正月の納品/);
    const r = await (await fetch(s.base + '/api/v1/actions?format=json', { method: 'POST', headers: { ...auth, 'content-type': 'application/json' }, body: JSON.stringify({ type: 'newyear', items: [{ item: BASE_ITEMS[no].name, count: 2 }] }) })).json() as { results: { ok: boolean; msg: string[] }[] };
    assert.ok(r.results[0].ok, JSON.stringify(r.results));
    assert.ok((JSON.parse(await get('/api/v1/newyear?format=json')) as D).my_points! > 0);
    assert.match(await get('/api/v1/newyear'), /初売り堂/);
  } finally {
    s.server.close();
  }
});

test('街の計算が長く止まって境目をまたいでも、境目の前後の売上にそれぞれの税率が掛かる', () => {
  const no = NEWYEAR.jobs.mine[0];
  for (const cut of [T.start, T.taxEnd, T.taxEndCleared]) {
    const { g } = fixture(cut === T.start ? T.start - 3 * HOUR : T.start + HOUR);
    if (cut === T.taxEndCleared) {
      g.world.newyear!.cleared = g.now;
      g.world.events[NEWYEAR_TAX_EVENT] = T.taxEndCleared;
    }
    // 境目の2時間前まで進めておき、そこから4時間後までを1回で計算する
    const { g: near, dt } = step(g, cut - 2 * HOUR);
    dt.showcase[0] = no;
    dt.price[0] = BASE_ITEMS[no].price;
    dt.item[no - 1] = BASE_ITEMS[no].limit;
    const long = new Game(near.world, near.baseConfig, near.rng, cut + 4 * HOUR);
    // 売上に税を掛けるたびに、そのとき減税中かを控える
    const cutNow: boolean[] = [];
    const orig = long.userTaxRate.bind(long);
    long.userTaxRate = (s) => {
      cutNow.push(NEWYEAR_TAX_EVENT in long.world.events);
      return orig(s);
    };
    turnProc(long);
    assert.deepEqual([...new Set(cutNow)], cut === T.start ? [false, true] : [true, false], new Date(cut * 1000).toISOString());
  }
});

test('境目ちょうどの00分の自動納品には、切り替えた後の税率が掛かる', () => {
  const no = NEWYEAR.jobs.mine[0];
  for (const cut of [T.start, T.taxEnd]) {
    const opened = staleAt(cut) - cut; // 募集が自動納品の相手になるまでの時間
    const { g, dt: seller } = fixture(cut - opened - HOUR);
    const buyer = openShop(g, { name: 'kai', shopname: '買い手の店' });
    Object.assign(buyer, { time: g.now - 24 * HOUR, money: 10_000_000 });
    const at = new Game(g.world, g.baseConfig, g.rng, cut - opened);
    enterShop(at, buyer, true);
    addReserveAction(at, buyer, 120);
    createAutoOrder(at, buyer, { itemno: no, price: BASE_ITEMS[no].price, keep: BASE_ITEMS[no].limit });
    // 棚は空にして、売上は自動納品だけにする
    for (const s of [seller, buyer]) s.showcase.fill(0);
    seller.item[no - 1] = BASE_ITEMS[no].limit;
    enterShop(at, seller, true);
    addReserveAction(at, seller, 120);
    editAutoDeliver(at, seller, { item: no, keep: 0, minPrice: 1 });
    const over = new Game(g.world, g.baseConfig, g.rng, cut + 600);
    const seen: boolean[] = [];
    const orig = over.userTaxRate.bind(over);
    over.userTaxRate = (s) => {
      seen.push(newyearTaxOpen(over));
      return orig(s);
    };
    turnProc(over);
    assert.ok(seller.item[no - 1] < BASE_ITEMS[no].limit, '自動納品が成立した');
    assert.deepEqual([...new Set(seen)], [cut === T.start], new Date(cut * 1000).toISOString());
  }
});

test('観戦トップの新春バナーは納品中または達成による減税延長中だけ表示し、通常の4階も残す', async () => {
  for (const clear of [false, true]) {
    let now = T.start - HOUR;
    const s = await startServer({ clock: () => now, basePath: '/soldout' });
    try {
      const { auth } = await registerShop(s.base + '/soldout', '初売り堂');
      const top = async () => (await fetch(s.base + '/soldout/')).text();
      const banner = '/soldout/images/newyear-banner-2.28.0.png';
      const absent = (html: string) => {
        assert.match(html, /id="fl1" checked/);
        assert.ok(!html.includes(banner));
      };
      const shown = (html: string) => {
        assert.match(html, /id="fl-event" checked/);
        assert.ok(html.includes('<div class="tabs"><label for="fl-event">イベント</label>'));
        assert.ok(html.includes('src="' + banner + '"'));
        assert.ok(html.includes('alt="' + NEWYEAR.name));
        assert.match(html, /width="1774" height="887"/);
        assert.doesNotMatch(html, /xmas-banner/);
        for (let floor = 1; floor <= 4; floor++) assert.ok(html.includes('id="fl' + floor + '"'));
      };
      absent(await top());
      now = T.start + HOUR;
      shown(await top());
      const image = await fetch(s.base + banner);
      assert.equal(image.status, 200);
      assert.equal(image.headers.get('content-type'), 'image/png');
      const buffer = Buffer.from(await image.arrayBuffer());
      assert.equal(buffer.readUInt32BE(16), 1774);
      assert.equal(buffer.readUInt32BE(20), 887);
      if (clear) {
        const no = NEWYEAR_ITEMS[0];
        s.app.world.newyear!.total = NEWYEAR.target_yen - 1;
        s.app.world.shops[0].item[no - 1] = 1;
        const r = await (await fetch(s.base + '/soldout/api/v1/actions?format=json', {
          method: 'POST', headers: { ...auth, 'content-type': 'application/json' },
          body: JSON.stringify({ type: 'newyear', item: no, count: 1 }),
        })).json() as { results: { ok: boolean }[] };
        assert.ok(r.results[0].ok);
        assert.ok(s.app.world.newyear!.cleared);
      }
      now = T.end + 600;
      if (clear) shown(await top()); else absent(await top());
      now = T.taxEndCleared + 600;
      absent(await top());
    } finally {
      s.server.close();
    }
  }
});
