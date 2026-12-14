// 見張り (peek) のテスト: 読むだけで時間を進めないこと・アラートの判定・seen で 204・設定
// This program is free software under the GNU GPL v2 or later. See LICENSE.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { DEFAULT_CONFIG } from '../src/config.js';
import { MAX_ITEM } from "../src/data/catalog.js";
import { App } from '../src/api/app.js';
import { openShop } from '../src/engine/actions.js';
import { Game } from '../src/engine/game.js';
import { seededRng } from '../src/engine/rng.js';
import { newWorld } from '../src/engine/types.js';
import { discardPlan, materialLow, peekData, periodAfter, periodEstimate, WATCH_RULES, wornTools } from '../src/engine/watch.js';
import { BOOK_LIFE_MIN } from '../src/engine/scripts.js';
import { loadUses } from '../src/engine/use.js';
import { settleShop } from '../src/engine/period.js';
import { sha256, Store } from '../src/store.js';
import { startServer, registerVia, fakePartyVerifier } from './helpers.js';

const start = (clock: () => number) => startServer({ clock });

type Peek = {
  as_of: number;
  age: number;
  cursor: string;
  next_timed: number | null;
  alerts: { type: string; level: string; key: string; msg: string }[];
  new: { type: string }[];
  setting: { mode: string; enabled: string[] };
  facts: { period: { next_period: number }; closing_at: number };
};

test('peek は読むだけ: 時間を進めず、as_of と古さを返し、seen で 204', async () => {
  let now = 1_800_000_000;
  const { base, server, store } = await start(() => now);
  try {
    let r = await registerVia(base + '/api/v1/register?format=json', { name: 'mute', shopname: 'ミュート商店' });
    const { token } = (await r.json()) as { token: string };
    const auth = { authorization: 'Bearer ' + token };

    // 開店直後の棚は空 → 省トークン既定でも1番棚のアラート
    r = await fetch(base + '/api/v1/peek?format=json&facts=1', { headers: auth });
    assert.equal(r.status, 200);
    let d = (await r.json()) as Peek;
    assert.equal(d.setting.mode, 'save');
    assert.ok(d.alerts.some((a) => a.type === 'shelf1_low' && a.level === 'high'), JSON.stringify(d.alerts));
    assert.equal(r.headers.get('x-as-of'), String(d.as_of));
    const asOf = d.as_of;
    const lastBefore = store.loadWorld(0).lasttime;

    // 2時間たっても peek だけなら時間計算は進まない (as_of・保存した世界の lasttime が変わらない)
    now += 2 * 3600;
    r = await fetch(base + '/api/v1/peek?format=json&facts=1', { headers: auth });
    d = (await r.json()) as Peek;
    assert.equal(d.as_of, asOf);
    assert.equal(d.age, 2 * 3600);
    assert.equal(store.loadWorld(0).lasttime, lastBefore);

    // 前回の cursor を seen に渡すと、新しいアラートが無ければ 204 (ヘッダーに as_of と cursor)
    r = await fetch(base + '/api/v1/peek?seen=' + d.cursor, { headers: auth });
    assert.equal(r.status, 204);
    assert.equal(r.headers.get('x-as-of'), String(asOf));
    assert.equal(r.headers.get('x-cursor'), d.cursor);

    // facts は facts=1 のときだけ。イベントの終わる時刻は出さない
    r = await fetch(base + '/api/v1/peek?format=json', { headers: auth });
    assert.equal('facts' in ((await r.json()) as object), false);

    // テキストは1行目に as_of、アラートは NEW/OLD で
    r = await fetch(base + '/api/v1/peek?full=1&seen=' + d.cursor, { headers: auth });
    const text = await r.text();
    assert.match(text.split('\n')[0], /^as_of \d+ age \d+s cursor /);
    assert.match(text, /^OLD high shelf1_low /m);
    assert.doesNotMatch(text, /--- facts/);
    // テキストでも facts=1 なら判断の材料が付く
    r = await fetch(base + '/api/v1/peek?facts=1', { headers: auth });
    const textFacts = await r.text();
    assert.match(textFacts, /^--- facts$/m);
    assert.match(textFacts, /^次の決算 \d+ 見込み支払い \d+/m);
    assert.match(textFacts, /^棚1 /m);

    // digest を読めば時間が進み、as_of が新しくなる
    await fetch(base + '/api/v1/digest', { headers: auth });
    r = await fetch(base + '/api/v1/peek?format=json&facts=1', { headers: auth });
    d = (await r.json()) as Peek;
    assert.equal(d.as_of, now);
    assert.equal(d.age, 0);

    // 決算の2時間前に入ると period_soon (時刻で鳴るものは next_timed で前もって分かる)
    assert.ok(d.next_timed && d.next_timed > now);
    now = d.facts.period.next_period - 3600;
    r = await fetch(base + '/api/v1/peek?format=json&facts=1', { headers: auth });
    d = (await r.json()) as Peek;
    assert.ok(d.alerts.some((a) => a.type === 'period_soon'), JSON.stringify(d.alerts));
    // 決算前の2時間に読んでも、next_timed は次の決算の予告より先にはならない
    assert.ok(d.next_timed !== null && d.next_timed > now && d.next_timed <= d.facts.period.next_period + 27 * 3600 - 2 * 3600, String(d.next_timed));

    // 最後の行動から日数がたつと不在閉店の予告 (見るだけでは延びない)
    now = d.facts.closing_at - 86400;
    r = await fetch(base + '/api/v1/peek?format=json&facts=1', { headers: auth });
    d = (await r.json()) as Peek;
    assert.ok(d.alerts.some((a) => a.type === 'closing_soon' && a.level === 'critical'), JSON.stringify(d.alerts));
    const closeAt = d.facts.closing_at;
    // 段階の切り替わり (6時間前) は next_timed に入っている
    assert.ok(d.next_timed !== null && d.next_timed <= closeAt - 6 * 3600, String(d.next_timed));
    // 重い知らせは段階ごとに鍵が変わる (1日前 → 6時間前で、もう一度新着になる)
    const cur = d.cursor;
    now = closeAt - 5 * 3600;
    r = await fetch(base + '/api/v1/peek?format=json&seen=' + cur, { headers: auth });
    assert.equal(r.status, 200);
    assert.ok(((await r.json()) as Peek).new.some((a) => a.type === 'closing_soon'));
    now = closeAt - 86400;
    r = await fetch(base + '/api/v1/peek?format=json&facts=1', { headers: auth });
    d = (await r.json()) as Peek;
    assert.equal(d.facts.closing_at, closeAt);
  } finally {
    server.close();
  }
});

test('見張りの設定: mode と on/off、知らない種類は NG', async () => {
  const now = 1_800_000_000;
  const { base, server } = await start(() => now);
  try {
    let r = await registerVia(base + '/api/v1/register?format=json', { name: 'mute', shopname: 'ミュート商店' });
    const { token } = (await r.json()) as { token: string };
    const auth = { authorization: 'Bearer ' + token };
    const act = async (a: unknown) => (await fetch(base + '/api/v1/actions', { method: 'POST', headers: auth, body: JSON.stringify(a) })).text();

    assert.match(await act({ type: 'alerts', mode: 'off' }), /^OK alerts: 見張りの設定: off .*有効: なし/);
    r = await fetch(base + '/api/v1/peek?format=json&facts=1', { headers: auth });
    let d = (await r.json()) as Peek;
    assert.equal(d.alerts.length, 0);
    assert.equal(d.next_timed, null);

    assert.match(await act({ type: 'alerts', mode: 'normal', off: ['time_full'] }), /^OK alerts: 見張りの設定: normal -time_full/);
    r = await fetch(base + '/api/v1/peek?format=json&facts=1', { headers: auth });
    d = (await r.json()) as Peek;
    assert.ok(d.setting.enabled.includes('soldout_soon'));
    assert.ok(!d.setting.enabled.includes('time_full'));

    // on に入れたものは off から外れる
    assert.match(await act({ type: 'alerts', on: 'time_full,wanted' }), /normal \+time_full,wanted/);
    assert.match(await act({ type: 'alerts', on: ['nope'] }), /^NG alerts: 知らないアラートです: nope/);
    assert.match(await act({ type: 'alerts', mode: 'loud' }), /^NG alerts: mode は/);
    // 日本語のプリセット名でも送れる (おまかせ は normal)
    assert.match(await act({ type: 'alerts', mode: '節約' }), /見張りの設定: save/);
    assert.match(await act({ type: 'alerts', mode: 'Power向け', on: [], off: [] }), /見張りの設定: power → 有効: bankrupt_risk/);
    assert.match(await act({ type: 'alerts', mode: 'おまかせ' }), /見張りの設定: normal/);
  } finally {
    server.close();
  }
});

test('募集の締まりは、ほかの記録が30件あとに続いても知らせる', async () => {
  const now = 1_800_000_000;
  const { base, server, store } = await start(() => now);
  try {
    const r = await registerVia(base + '/api/v1/register?format=json', { name: 'mute', shopname: 'ミュート商店' });
    const { token } = (await r.json()) as { token: string };
    const auth = { authorization: 'Bearer ' + token };
    const id = store.loadWorld(now).shops[0].id;
    const db = (store as unknown as { db: { prepare(sql: string): { run(...a: unknown[]): unknown } } }).db;
    const ins = db.prepare('INSERT INTO logs(time,mode,from_id,to_id,msg) VALUES(?,?,?,?,?)');
    ins.run(now - 600, 0, id, 0, '募集#1 香油を集め終わりました');
    for (let i = 0; i < 40; i++) ins.run(now - 300, 0, id, 0, 'ほかの記録' + i);
    await fetch(base + '/api/v1/actions', { method: 'POST', headers: auth, body: JSON.stringify({ type: 'alerts', mode: 'normal' }) });
    const d = (await (await fetch(base + '/api/v1/peek?format=json', { headers: auth })).json()) as Peek;
    assert.ok(d.alerts.some((a) => a.type === 'order_closed'), JSON.stringify(d.alerts));
  } finally {
    server.close();
  }
});

test('倒産の見込み: 決算で払えなければ bankrupt_risk と digest の注意', () => {
  const T = 1_800_000_000;
  const world = newWorld(T, MAX_ITEM);
  const g0 = new Game(world, DEFAULT_CONFIG, seededRng(1), T);
  const dt = openShop(g0, { name: 'a', shopname: 'あ商店' });
  // 棚8個 (1期100万) なのに手元が少ない
  dt.showcasecount = 8;
  dt.money = 1000;
  dt.moneystock = 0;
  world.lasttime = T;
  const g = new Game(world, DEFAULT_CONFIG, seededRng(1), T);
  const est = periodEstimate(g, dt);
  assert.equal(est.showcase_cost, 1_000_000);
  assert.ok(est.short > 0);
  assert.equal(est.next_period, periodAfter(g, T));
  const d = peekData(g, dt);
  assert.ok(d.alerts.some((a) => a.type === 'bankrupt_risk'));

  // 入金庫の税: 300万なら 200万×12%
  dt.moneystock = 3_000_000;
  dt.money = 2_000_000;
  const est2 = periodEstimate(g, dt);
  assert.equal(est2.tax, 240_000);
  assert.equal(est2.short, 0);
});

test('サーバーのタイマー (tick) で、誰も読まなくても街の時間が進む', async () => {
  let now = 1_800_000_000;
  const store = new Store(':memory:');
  const app = new App({ partyVerifier: fakePartyVerifier, store, rng: seededRng(7), clock: () => now, helpText: 'HELP' });
  const server = createServer((req, res) => void app.handle(req, res));
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  try {
    const r = await registerVia(base + '/api/v1/register?format=json', { name: 'mute', shopname: 'ミュート商店' });
    const { token } = (await r.json()) as { token: string };
    const auth = { authorization: 'Bearer ' + token };
    now += 3 * 60;
    app.tick(); // 5分たっていないので進まない
    let d = (await (await fetch(base + '/api/v1/peek?format=json', { headers: auth })).json()) as Peek;
    assert.equal(d.age, 3 * 60);
    now += 3 * 60;
    app.tick();
    d = (await (await fetch(base + '/api/v1/peek?format=json', { headers: auth })).json()) as Peek;
    assert.equal(d.as_of, now);
    assert.equal(store.loadWorld(0).lasttime, now);
  } finally {
    server.close();
  }
});

test('破棄の予告: 同じ品の募集が2件あれば、預かり分を足して数える', () => {
  const T = 1_800_000_000;
  const world = newWorld(T, MAX_ITEM);
  const g0 = new Game(world, DEFAULT_CONFIG, seededRng(1), T);
  const dt = openShop(g0, { name: 'a', shopname: 'あ商店' });
  const g = new Game(world, DEFAULT_CONFIG, seededRng(1), T);
  const no = 1;
  const limit = g.items[no].limit;
  dt.item[no - 1] = limit - 20;
  const base = { shop: dt.id, item: no, price: 100, count: 20, left: 5, min: 0, escrow: 0, expires: T + 86400 };
  world.orders = [{ ...base, id: 1 }, { ...base, id: 2 }] as typeof world.orders;
  const plan = discardPlan(g, dt);
  assert.equal(plan.get(1), undefined);
  assert.equal(plan.get(2), 10);
  dt.user._alerts = JSON.stringify({ mode: 'normal' });
  assert.ok(peekData(g, dt).alerts.some((a) => a.type === 'order_discard' && a.key === 'discard:2'));
});

test('空棚の知らせは、空のまま決算をまたぐと鍵が変わってもう一度届く', () => {
  const T = 1_800_000_000;
  const world = newWorld(T, MAX_ITEM);
  const g0 = new Game(world, DEFAULT_CONFIG, seededRng(1), T);
  const dt = openShop(g0, { name: 'a', shopname: 'あ商店' });
  const key = (now: number) => peekData(new Game(world, DEFAULT_CONFIG, seededRng(1), now), dt).alerts.find((a) => a.type === 'shelf1_low')?.key;
  const first = key(T);
  assert.ok(first);
  assert.equal(key(T + 60), first, '同じ期のうちは同じ鍵');
  const next = periodAfter(g0, T);
  assert.notEqual(key(next + 60), first, '次の期にはもう一度新着になる');
  assert.ok(peekData(new Game(world, DEFAULT_CONFIG, seededRng(1), T), dt).next_timed! <= next, '番犬が寝ていても次の決算で起きられる');
});

/** 材料つきの作り方がある道具を1つ探す (品のデータに数字を直書きしない) */
function toolWithMaterial(g: Game) {
  for (let tool = 1; tool <= g.maxItem; tool++) {
    if (!g.items[tool]?.uses?.length) continue;
    for (const u of loadUses(g, tool)) {
      const line = u.use.find((l) => l.count > 0 && l.no !== tool);
      if (line && u.itemcode !== 'mino') return { tool, u, line };
    }
  }
  throw new Error('材料つきの作り方がない');
}

test('材料の残りわずか (material_low): 使ったことのある作り方の材料が切れる前に出て、買い足すと消える。選んだ店だけ', () => {
  const T = 1_800_000_000;
  const world = newWorld(T, MAX_ITEM);
  const g = new Game(world, DEFAULT_CONFIG, seededRng(1), T);
  const dt = openShop(g, { name: 'a', shopname: 'あ商店' });
  dt.user._alerts = JSON.stringify({ mode: 'normal', on: ['material_low'] });
  const { tool, u, line } = toolWithMaterial(g);
  dt.item[tool - 1] = 2;
  dt.item[line.no - 1] = 0;
  const has = () => peekData(g, dt).alerts.some((a) => a.type === 'material_low');
  dt.exp[u.expno] = 0;
  assert.equal(materialLow(g, dt).some((m) => m.item === line.no), false, '使ったことのない作り方は数えない');
  dt.exp[u.expno] = Math.max(1, u.needexp);
  assert.equal(materialLow(g, dt).some((m) => m.item === line.no), false, 'もう切れた品は出さない (他店の棚の知らせが受け持つ)');
  dt.item[line.no - 1] = line.count;
  assert.ok(materialLow(g, dt).some((m) => m.item === line.no && m.runs === 1));
  assert.ok(has());
  dt.item[line.no - 1] = line.count * WATCH_RULES.materialRuns;
  assert.equal(materialLow(g, dt).some((m) => m.item === line.no), false, '決めた回数ぶんあれば出ない');
  dt.item[line.no - 1] = line.count;
  dt.user._alerts = JSON.stringify({ mode: 'normal' });
  assert.equal(has(), false, '選んでいなければ「ふつう」では出ない');
});

test('道具の耐久わずか (tool_worn): 最後の1つで耐久が決めた%以下なら出て、2つ以上なら出ない', () => {
  const T = 1_800_000_000;
  const world = newWorld(T, MAX_ITEM);
  const g = new Game(world, DEFAULT_CONFIG, seededRng(1), T);
  const dt = openShop(g, { name: 'a', shopname: 'あ商店' });
  const { tool } = toolWithMaterial(g);
  dt.item[tool - 1] = 1;
  dt.bookwear = { [tool]: [BOOK_LIFE_MIN * (1 - WATCH_RULES.wornPercent / 100), 1] };
  assert.ok(wornTools(g, dt).some((w) => w.item === tool && w.durability <= WATCH_RULES.wornPercent));
  dt.bookwear = { [tool]: [0, 1] };
  assert.equal(wornTools(g, dt).length, 0, '新品なら出ない');
  dt.bookwear = { [tool]: [BOOK_LIFE_MIN, 1] };
  dt.item[tool - 1] = 2;
  assert.equal(wornTools(g, dt).length, 0, '替えがあれば出ない');
});

test('今期使った時間: 行動で増え、戻すと減り、決算で前期に移って0から数え直す', () => {
  const T = 1_800_000_000;
  const world = newWorld(T, MAX_ITEM);
  const g = new Game(world, DEFAULT_CONFIG, seededRng(1), T);
  const dt = openShop(g, { name: 'a', shopname: 'あ商店' });
  dt.time = T - g.config.maxStockTime;
  g.dt = dt;
  g.useTime(600);
  g.useTime(300);
  assert.equal(dt.timetoday, 900);
  g.refundTime(dt, 300);
  assert.equal(dt.timetoday, 600);
  const S = T - 3600;
  dt.timesince = S;
  dt.timesinceprev = S - g.config.oneDayTime;
  dt.timeyesterday = 1000;
  g.refundTime(dt, 200, 0, 0, S - 60);
  assert.equal(dt.timetoday, 600, '前の期に払った分を戻すときは今期の合計を減らさない');
  assert.equal(dt.timeyesterday, 800, '払った前期の合計から引く');
  // 街の時計が次の決算を過ぎていても、店の決算の計算より先に戻すなら、まだ数えている期 (今期) から引く
  const late = new Game(world, DEFAULT_CONFIG, seededRng(1), S + 2 * g.config.oneDayTime);
  late.refundTime(dt, 100, 0, 0, S + 60);
  assert.equal(dt.timetoday, 500, '決算ちょうどで戻すときも、払った期の合計から引く');
  dt.timesince = undefined;
  dt.timesinceprev = undefined;
  const kept = dt.timetoday;
  g.useTime(-100);
  assert.equal(dt.timetoday, kept, '時間が増える使い方 (シガレット) は数えない');
  settleShop(g, dt, T, 0);
  assert.equal(dt.timeyesterday, kept);
  assert.equal(dt.timetoday, 0);
  assert.equal(dt.timesince, T, '決算の時刻から数え直す');
});

test('材料の残りわずか: 使っても減らない道具 (proba 0) は数えない', () => {
  const T = 1_800_000_000;
  const world = newWorld(T, MAX_ITEM);
  const g = new Game(world, DEFAULT_CONFIG, seededRng(1), T);
  const dt = openShop(g, { name: 'a', shopname: 'あ商店' });
  for (let tool = 1; tool <= g.maxItem; tool++) {
    if (!g.items[tool]?.uses?.length) continue;
    for (const u of loadUses(g, tool)) {
      const keep = u.use.find((l) => l.proba === 0 && l.count > 0 && l.no !== tool);
      if (!keep) continue;
      dt.item[tool - 1] = 1;
      dt.exp[u.expno] = Math.max(1, u.needexp);
      dt.item[keep.no - 1] = keep.count;
      const others = loadUses(g, tool).flatMap((x) => x.use).filter((l) => l.no === keep.no && l.proba !== 0);
      if (others.length) continue;
      assert.equal(materialLow(g, dt).some((m) => m.item === keep.no), false);
      return;
    }
  }
  assert.fail('減らない道具を使う作り方が見つからない');
});

test('道具の耐久わずか: 作り方を持たない道具 (耐久の記録があるもの) も数える', () => {
  const T = 1_800_000_000;
  const world = newWorld(T, MAX_ITEM);
  const g = new Game(world, DEFAULT_CONFIG, seededRng(1), T);
  const dt = openShop(g, { name: 'a', shopname: 'あ商店' });
  let no = 1;
  while (no <= g.maxItem && g.items[no]?.uses?.length) no++;
  dt.item[no - 1] = 1;
  dt.bookwear = { [no]: [BOOK_LIFE_MIN, 1] };
  assert.ok(wornTools(g, dt).some((w) => w.item === no));
});

test('今期使った時間: 決算ちょうどに決算の計算より先に使った分は、次の期 (決算のあと) の合計に入る', () => {
  const T = 1_800_000_000;
  const world = newWorld(T, MAX_ITEM);
  const g = new Game(world, DEFAULT_CONFIG, seededRng(1), T);
  const dt = openShop(g, { name: 'a', shopname: 'あ商店' });
  const S = g.periodAfter(T) - g.config.oneDayTime;
  const end = g.periodAfter(S);
  dt.timesince = S;
  dt.timetoday = 1800;
  // 決算の時刻に、決算の計算より先に再掲で使った (まだ合計は前の期を数えている)
  g.addTimeUsed(dt, 900, end);
  assert.equal(dt.timetoday, 1800, '決算を待っている期の合計には入れない');
  settleShop(g, dt, end, 0);
  assert.equal(dt.timeyesterday, 1800, '前期は前期に使った分だけ');
  assert.equal(dt.timetoday, 900, '決算のあと、次の期の合計に入る');
  // その募集を取り下げて戻すと、使った期 (今期) から引く
  g.refundTime(dt, 900, 0, 0, end);
  assert.equal(dt.timetoday, 0);
  assert.equal(dt.timeyesterday, 1800, '前期の合計は変わらない');
});

test('決算時刻をまだ保存していない店も、募集で使った期の合計に時間を戻す', () => {
  const now = 1_800_000_000;
  const world = newWorld(now, MAX_ITEM);
  const g = new Game(world, DEFAULT_CONFIG, seededRng(1), now);
  const dt = openShop(g, { name: 'a', shopname: 'あ商店' });
  delete dt.timesince;
  delete dt.timesinceprev;
  const start = g.nextPeriodTime() - g.config.oneDayTime;
  dt.timetoday = 300;
  dt.timeyesterday = 500;
  g.refundTime(dt, 100, 0, 0, start - 1);
  assert.equal(dt.timetoday, 300);
  assert.equal(dt.timeyesterday, 400);
  g.refundTime(dt, 100, 0, 0, start - g.config.oneDayTime - 1);
  assert.equal(dt.timeyesterday, 400, '前々期の分は集計の対象外');
  g.refundTime(dt, 100, 0, 0, start);
  assert.equal(dt.timetoday, 200);
});

test('2番棚以降の売り切れ (shelf_soldout): ふつうなら1棚でも鳴る。未使用の空棚・節約・1番棚では鳴らず、売り切れのままなら決算をまたいでも鍵が同じ', () => {
  const T = 1_800_000_000;
  const world = newWorld(T, MAX_ITEM);
  const g0 = new Game(world, DEFAULT_CONFIG, seededRng(1), T);
  const dt = openShop(g0, { name: 'a', shopname: 'あ商店' });
  dt.showcasecount = Math.max(dt.showcasecount, 3);
  const no = 1;
  for (let i = 0; i < dt.showcasecount; i++) dt.showcase[i] = 0;
  dt.user._alerts = JSON.stringify({ mode: 'normal' });
  const soldout = (now = T) => peekData(new Game(world, DEFAULT_CONFIG, seededRng(1), now), dt).alerts.filter((a) => a.type === 'shelf_soldout');
  assert.equal(soldout().length, 0, '品を並べていない空棚では鳴らない');
  // 2番棚に並べた品が売り切れた (棚の割り当ては残り、在庫が0)
  dt.showcase[1] = no;
  dt.item[no - 1] = 0;
  const first = soldout();
  assert.equal(first.length, 1, '1棚だけでも鳴る');
  assert.equal(peekData(g0, dt).alerts.some((a) => a.type === 'shelves_empty' && a.msg.includes('棚2')), true, '2棚以上の空棚の知らせはそのまま');
  const next = periodAfter(g0, T);
  assert.equal(soldout(next + 60)[0]?.key, first[0].key, '売り切れのままなら決算をまたいでも同じ鍵 (鳴らし直さない)');
  dt.item[no - 1] = 1;
  assert.equal(soldout().length, 0, '補充すると消える');
  dt.item[no - 1] = 0;
  dt.showcase[0] = no;
  dt.showcase[1] = 0;
  assert.equal(soldout().length, 0, '1番棚は shelf1_low が受け持つ');
  dt.showcase[0] = 0;
  dt.showcase[1] = no;
  dt.user._alerts = JSON.stringify({ mode: 'save' });
  assert.equal(soldout().length, 0, '節約では鳴らない');
});
