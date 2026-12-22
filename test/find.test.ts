// GET /api/v1/find (買える所をまとめて探す)・/shops?view=items・item での絞り込み (2.18.0、第3回アンケート)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_CONFIG } from '../src/config.js';
import { BASE_ITEMS } from '../src/data/catalog.js';
import { findData, findHomeData, findHomeText, findText, offersOf, shelfItemsData } from '../src/api/find.js';
import { buy, enterShop } from '../src/engine/actions.js';
import { fixedData, planUpgrade } from '../src/home/furniture.js';
import { registerShop, startServer } from './helpers.js';

const HERB = 1;
const LEATHER = 2;

/** 店を4つ開き、街の市場を空にして、自分 (me) と売り手3店を返す */
async function town() {
  const s = await startServer();
  const shops: Awaited<ReturnType<typeof registerShop>>[] = [];
  for (const [i, name] of ['あおい堂', 'べに屋', 'しろ商店', 'くろ商会'].entries()) shops.push(await registerShop(s.base, name, 'm' + i));
  const { g } = s.app['game']();
  g.world.wholestore = g.world.wholestore.map(() => 0);
  if (g.world.resale) g.world.resale.stock = {};
  const [me, a, b, c] = shops.map((x) => g.shopById(x.shopId)!);
  for (const x of [me, a, b, c]) {
    x.item = x.item.map(() => 0);
    x.showcase = x.showcase.map(() => 0);
    x.showcasecount = 2;
  }
  enterShop(g, me, false);
  const put = (dt: typeof me, slot: number, no: number, price: number, stock: number) => {
    dt.showcase[slot] = no;
    dt.price[slot] = price;
    dt.item[no - 1] = stock;
  };
  const get = async (path: string) => fetch(s.base + '/api/v1' + path, { headers: shops[0].auth });
  return { s, g, me, a, b, c, put, get };
}

test('数なしは買える所を安い順に全部。自分の店は入れず、同じ店の2つの棚は在庫が共通なので1回だけ', async () => {
  const { s, g, me, a, b, put } = await town();
  put(me, 0, HERB, 1, 99);
  put(a, 0, HERB, 50, 7);
  put(a, 1, HERB, 40, 7);
  put(b, 0, HERB, 30, 3);
  const o = offersOf(g, me, HERB);
  assert.deepEqual(o.map((x) => [x.shop, x.slot, x.price, x.stock]), [[b.id, 1, 30, 3], [a.id, 2, 40, 7]]);
  assert.ok(o.every((x) => x.deal_time === g.buyTime(HERB, x.price, false)));
  const row = shelfItemsData(g, me).find((x) => x.item === HERB)!;
  assert.deepEqual([row.shops, row.stock, row.cheapest.shop], [2, 10, b.id]);
  s.server.close();
});

test('数つきは、そろう所で止まる。合計の金額と時間は買う分の足し算で、足りなければ不足数', async () => {
  const { s, g, me, a, b, c, put } = await town();
  put(a, 0, HERB, 30, 3);
  put(b, 0, HERB, 40, 5);
  put(c, 0, HERB, 90, 50);
  const enough = findData(g, me, [{ item: HERB, want: 6 }]).items[0];
  assert.ok('want' in enough);
  assert.deepEqual(enough.buy.map((x) => [x.shop, x.take]), [[a.id, 3], [b.id, 3]]);
  assert.equal(enough.cost, enough.buy.reduce((n, x) => n + x.price * x.take, 0));
  assert.equal(enough.time, enough.buy.reduce((n, x) => n + x.deal_time, 0));
  assert.equal(enough.short, 0);
  const short = findData(g, me, [{ item: HERB, want: 60 }]);
  const x = short.items[0];
  assert.ok('want' in x);
  assert.equal(x.buy.reduce((n, y) => n + y.take, 0) + x.short, 60, '買う数と不足で、頼んだ数になる');
  assert.match(findText(short), /計￥[\d,]+ \/ .+ \| ★不足2$/m);
  s.server.close();
});

test('市場と掘り出し物は1回の買い物。見込みの時間・金額が、実際に買ったときと同じ', async () => {
  const { s, g, me } = await town();
  g.world.wholestore[HERB - 1] = 4;
  g.world.resale = { stock: { [HERB]: 5 }, today: {}, yesterday: {} };
  me.money = 1_000_000;
  const x = findData(g, me, [{ item: HERB, want: 9 }]).items[0];
  assert.ok('want' in x);
  assert.deepEqual(new Set(x.buy.map((y) => y.where)), new Set(['market', 'bargain']));
  assert.deepEqual(x.buy.map((y) => y.together), [false, true]);
  const [time, money] = [me.time, me.money];
  buy(g, me, { from: 0, itemno: HERB, count: 9 });
  assert.equal(me.item[HERB - 1], 9);
  assert.equal(money - me.money, x.cost);
  assert.equal(Math.abs(me.time - time), x.time);
  s.server.close();
});

test('購入不可の品は、棚に並んでいても買える所に出さない', async () => {
  const { s, g, me, a, put } = await town();
  const no = BASE_ITEMS.findIndex((it, i) => !!it && g.itemFlag(i, 'nobuy'));
  assert.ok(no > 0);
  put(a, 0, no, 100, 5);
  assert.deepEqual(offersOf(g, me, no), []);
  assert.equal(shelfItemsData(g, me).find((x) => x.item === no)?.buyable, false);
  s.server.close();
});

test('for=home は、納めた数と手持ちを引いた分だけ。2つの家具で同じ在庫や手持ちを二度数えない', async () => {
  const { s, g, me, a, put } = await town();
  const som = s.store.ownerByShop(me.id)!.som;
  const fixed = fixedData(s.store, som);
  // 同じ品 (カタログ以外) を次のランクに使う家具2つ
  const uses = new Map<number, typeof fixed>();
  for (const f of fixed) for (const n of f.needs) if (typeof n.item === 'number') uses.set(n.item, [...(uses.get(n.item) ?? []), f]);
  let [no, pair] = [...uses].find(([i, fs]) => fs.length > 1 && !g.itemFlag(i, 'nobuy')) ?? [0, []];
  if (!no) {
    // 今のリストに重なりが無ければ、1つの家具を2台ぶんとして見る
    const f = fixed.find((x) => x.needs.some((n) => typeof n.item === 'number' && !g.itemFlag(n.item, 'nobuy')))!;
    no = f.needs.find((n) => typeof n.item === 'number' && !g.itemFlag(n.item, 'nobuy'))!.item as number;
    pair = [f, f];
  }
  pair = pair.slice(0, 2);
  const left = pair.reduce((n, f) => n + f.needs.find((x) => x.item === no)!.left, 0);
  me.item[no - 1] = 1;
  put(a, 0, no, 100, left - 2);
  const d = findHomeData(g, me, pair);
  const rows = d.housing.flatMap((h) => h.items).filter((x) => x.item === no);
  assert.equal(rows.reduce((n, x) => n + x.want, 0), left - 1, '手持ちは1回だけ引く');
  assert.equal(rows.reduce((n, x) => n + x.buy.reduce((m, b) => m + b.take, 0), 0), left - 2, '在庫より多く買うことにしない');
  assert.equal(rows.reduce((n, x) => n + x.short, 0), 1);
  assert.equal(rows.reduce((n, x) => n + x.time, 0), g.buyTime(no, 100, false), '同じ棚の買い物は1回ぶん');
  assert.equal(d.total.cost, d.housing.flatMap((h) => h.items).reduce((n, x) => n + x.cost, 0), '工賃は総計に入れない');
  const text = findHomeText(d);
  for (const f of pair) assert.ok(text.includes(`## ${f.name}→ランク${f.rank + 1}`));
  s.server.close();
});

test('for=home は、大事なもの (★) を外させない。固定家具には★のまま納められ、★も残る', async () => {
  const { s, g, me } = await town();
  const som = s.store.ownerByShop(me.id)!.som;
  const f = fixedData(s.store, som).find((x) => x.needs.some((n) => typeof n.item === 'number'))!;
  const no = f.needs.find((n) => typeof n.item === 'number')!.item as number;
  me.item[no - 1] = 1;
  me.keep = [no];
  const d = findHomeData(g, me, [f]);
  assert.equal(d.housing[0].items.find((x) => x.item === no)!.kept, true);
  const text = findHomeText(d);
  assert.match(text, /大事なもの/);
  assert.doesNotMatch(text, /unkeep/);
  const plan = planUpgrade(s.store, som, { action: 'contribute', id: f.id, item: no, count: 1 }, me, g);
  plan.pay();
  plan.write();
  assert.equal(me.item[no - 1], 0);
  assert.deepEqual(me.keep, [no]);
  assert.equal(fixedData(s.store, som).find((x) => x.id === f.id)!.needs.find((n) => n.item === no)!.delivered, 1);
  s.server.close();
});

test('入口: 品名・複数・数の読み方と、断り方', async () => {
  const { s, g, me, a, put, get } = await town();
  put(a, 0, HERB, 30, 3);
  const herb = encodeURIComponent(BASE_ITEMS[HERB].name);
  let r = await get(`/find?item=${herb}:2,${LEATHER},${HERB}:3&format=json`);
  assert.equal(r.status, 200);
  const j = (await r.json()) as { items: { item: number; want?: number }[] };
  assert.deepEqual(j.items.map((x) => [x.item, x.want]), [[HERB, 5], [LEATHER, undefined]], '同じ品の数は足す');
  for (const [path, status] of [['/find', 400], [`/find?item=${HERB}:0`, 400], [`/find?item=${HERB}:x`, 400], ['/find?item=nai', 404], ['/find?for=shop', 400], ['/find?for=home&id=nai', 404], [`/find?for=home&item=${HERB}`, 400]] as const) {
    r = await get(path);
    assert.equal(r.status, status, path);
    await r.text();
  }
  r = await get('/find?for=home');
  assert.match(await r.text(), /納め途中の固定家具はありません/);
  const id = fixedData(s.store, 'som0001')[0].id;
  const one = await get('/find?for=home&id=' + id);
  assert.equal(one.status, 200);
  assert.doesNotMatch(await one.text(), /まだ1つも納めていない/, '家具を選んだときは案内しない');
  // 納め途中があっても、出ていない家具の見方と id が分かる
  const need = fixedData(s.store, 'som0001')[0].needs.find((n) => typeof n.item === 'number')!;
  me.item[(need.item as number) - 1] = 1;
  const plan = planUpgrade(s.store, 'som0001', { action: 'contribute', id, item: need.item, count: 1 }, me, g);
  plan.pay();
  plan.write();
  const text = await (await get('/find?for=home')).text();
  assert.match(text, /^## /m);
  const last = text.trim().split('\n').at(-1)!;
  assert.match(last, /&id=/);
  for (const f of fixedData(s.store, 'som0001')) assert.equal(last.includes(`${f.id} ${f.name}`), f.id !== id && f.needs.length > 0, f.id);
  s.server.close();
});

test('/shops と /orders の item は、品名や複数の品番でも絞れる (黙って全部を返さない)', async () => {
  const { s, a, b, c, put, get } = await town();
  put(a, 0, HERB, 30, 3);
  put(b, 0, LEATHER, 90, 3);
  put(c, 0, 3, 90, 3);
  const ids = async (item: string) => ((await (await get(`/shops?format=json&item=${encodeURIComponent(item)}`)).json()) as { id: number }[]).map((x) => x.id).sort();
  assert.deepEqual(await ids(String(HERB)), [a.id]);
  assert.deepEqual(await ids(BASE_ITEMS[HERB].name), [a.id]);
  assert.deepEqual(await ids(`${HERB},${LEATHER}`), [a.id, b.id].sort());
  assert.equal((await get('/shops?item=nai')).status, 404);
  assert.equal((await get('/orders?item=nai')).status, 404);
  assert.equal((await get('/shops?view=nai')).status, 400);
  // 全件数: 切ったときも切らないときもヘッダーに、文字版は切ったときだけ
  let r = await get('/shops?limit=2');
  assert.equal(r.headers.get('x-total-count'), '4');
  assert.match(await r.text(), /# 4店のうち2店まで/);
  r = await get('/shops?limit=4');
  assert.equal(r.headers.get('x-total-count'), '4');
  assert.doesNotMatch(await r.text(), /店のうち/);
  s.server.close();
});
