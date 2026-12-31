// SOLD OUT for Muse — 見比べる道具で街に流す操作。全部作り物で、本番の店・トークンは使わない。
// This program is free software under the GNU GPL v2 or later. See LICENSE.
//
// 入口や行動を足したのにここに見本が無いと、最後の「漏れの確かめ」で止まる。

const JOBS = ['sword', 'farm', 'drug', '', 'mining', 'cook', 'magic', 'book', 'sewing', 'wood'];
const NAMES = ['mute', 'lapis', 'peri', 'ruri', 'kohaku', 'sango', 'hisui', 'akane', 'shion', 'nagi', 'tsumugi', 'koyuki'];
const V = '/api/v1';

/** 中身は空の、形だけ正しい webp */
function webp(w, h) {
  const b = Buffer.alloc(26);
  b.write('RIFF', 0, 'ascii');
  b.writeUInt32LE(18, 4);
  b.write('WEBPVP8L', 8, 'ascii');
  b.writeUInt32LE(6, 16);
  b[20] = 0x2f;
  b.writeUInt32LE((w - 1) | ((h - 1) << 14), 21);
  return b.toString('base64');
}

export async function scenario(t) {
  const hit = new Map();
  const acted = new Set();
  const call = async (method, path, o = {}) => {
    const r = await t.call(method, path, o);
    const p = path.split('?')[0];
    if (p.startsWith(V)) {
      const k = `${method} ${p.slice(V.length)}`;
      if (!(hit.get(k) < r.status)) hit.set(k, r.status);
    }
    if (r.status === 500) throw new Error(`${method} ${path} が ${r.status}: ${r.text.slice(0, 300)}`);
    return r;
  };
  /** 文字版と JSON 版の両方で読む */
  const read = async (path, token, o = {}) => {
    await call('GET', V + path, { token, ...o });
    return call('GET', V + path + (path.includes('?') ? '&' : '?') + 'format=json', { token, ...o });
  };
  const act = async (token, body, o = {}) => {
    const r = await call('POST', `${V}/actions?format=json`, { token, body, ...o });
    for (const x of r.json?.results ?? []) if (x.ok) acted.add(x.type);
    return r;
  };

  // ---- 開店 ----
  await call('POST', `${V}/register`, { body: { shopname: 'トークンなし' } });
  await call('POST', `${V}/register`, { token: 'so_old', body: { shopname: '昔のトークン' } });
  await call('POST', `${V}/register`, { token: 'mct_bad', body: { shopname: '' } });
  const shops = [];
  for (const [i, name] of NAMES.entries()) {
    const token = 'mct_' + name;
    const r = await call('POST', `${V}/register?format=json`, { token, body: { name, shopname: `${name}の店`, tavern: i % 2 === 0 } });
    shops.push({ id: r.json.shop_id, token, som: 'som' + String(i + 1).padStart(4, '0') });
  }
  await call('POST', `${V}/register`, { token: shops[0].token, body: { shopname: '二重' } });
  const [a, b, c, d, e, f] = shops;
  const items = t.items.filter(Boolean);
  /** 倉庫を上限の割合まで満たして、お金と時間を足す */
  const rich = (s, rate = 0.5) => {
    const dt = t.shop(s.id);
    for (const it of items) dt.item[it.no - 1] = Math.max(1, Math.floor((it.limit || 1) * rate));
    dt.money = 50_000_000;
    dt.moneystock = 3_000_000;
    dt.time = t.clock.now - 40 * 3600;
    t.save();
  };
  await t.setup('店ごとに違う職・在庫・棚・熟練', () => {
    shops.forEach((s, i) => {
      const dt = t.shop(s.id);
      if (i < 9) rich(s, [0.5, 0.2, 0.9, 0.02, 0.4, 0.1, 0.3, 0.6, 0.05][i]);
      dt.job = JOBS[i] ?? '';
      dt.rank = 1000 + i * 700;
      if (i % 2 === 0) for (const it of items.filter((x) => x.uses?.length || x.type === 9).slice(0, 20 + i)) dt.exp[it.no] = 100 + ((it.no * 37 + i * 91) % 800);
    });
  });

  // ---- 認証・読めないもの ----
  for (const [m, p, token] of [
    ['GET', '/digest'], ['GET', '/digest', 'mct_nobody'], ['GET', '/digest', 'so_old'], ['GET', '/digest', 'zzz'], ['GET', '/peek', 'vk_bad'],
    ['GET', '/nothing', a.token], ['POST', '/nothing', a.token], ['DELETE', '/nothing', a.token], ['PUT', '/actions', a.token],
    ['GET', '/admin/stats'], ['GET', '/admin/stats', a.token], ['GET', '/source', a.token], ['POST', '/admin/invite', 'mat_bad'],
  ]) await call(m, V + p, { token, ...(m === 'POST' ? { body: {} } : {}) });
  await call('POST', `${V}/actions`, { token: a.token, body: '{こわれた' });
  await call('POST', `${V}/actions`, { token: a.token, body: '[1]' });
  await call('POST', `${V}/actions`, { token: a.token, body: '"' + 'x'.repeat(70 * 1024) + '"', what: 'POST /actions 大きすぎる本文' });
  await call('OPTIONS', `${V}/digest`);
  await call('GET', '/healthz');
  await call('GET', '/nothing');
  await call('GET', `${V}/digest`, { token: a.token, headers: { accept: 'application/json' } });
  await call('HEAD', '/watch');
  await call('PUT', '/start');

  // ---- 行動 (ひととおり) ----
  const one = (s, x) => act(s.token, x);
  await one(a, { type: 'shelves', count: 4, confirm: true });
  await one(b, { type: 'shelves', count: 5, confirm: true });
  await one(c, { type: 'shelves', count: 3 });
  await one(c, { type: 'shelves', count: 3, confirm: true });
  for (const [s, list] of [[a, [[1, 1, 20], [2, 10, 5200], [3, 15, 9000], [4, 1, 22]]], [b, [[1, 1, 15], [2, 4, 1300], [3, 5, 990]]], [c, [[1, '薬草', 90], [2, 6, 2400], [3, 0, 0]]], [d, [[1, 1, 18]]]]) {
    for (const [slot, item, price] of list) await one(s, { type: 'shelf', slot, item, price });
  }
  await act(a.token, { actions: [
    { type: 'showcase', slot: 2, item: 15, percent: 120 }, { type: 'display', slot: 3, item: 15, price: 99999 },
    { type: 'shelf', slot: 1, price: 10 }, { type: 'shelf', slot: 99, item: 1, price: 10 }, { type: 'shelf', slot: 1, item: '無い品', price: 10 },
  ] });
  await act(a.token, { actions: [
    { type: 'buy', item: 1, count: 10 }, { type: 'buy', item: '獣の革', count: 'x' }, { type: 'buy', item: 1, count: 3, from: b.id, slot: 1 },
    { type: 'buy', item: 1, count: 2, shop: c.som, shelf: 1, max_price: 5 }, { type: 'buy', item: 1, count: 2, shop_id: d.id, slot: 1, price: 18 },
    { type: 'buy', item: 1, name: '鉄塊', count: 1 }, { type: 'buy', item: 5, count: 1, from: 'som9999' }, { type: 'buy', item: 11, count: 5, bargain: true },
    { type: 'buy', item: 5, count: 1, max_minutes: 0 }, { type: 'buy' }, { type: 'buy', item: { a: 1 }, count: [2] },
  ] });
  await act(a.token, { actions: [
    { type: 'withdraw', amount: 1000 }, { type: 'deposit', amount: 'max' }, { type: 'deposit', amount: 'all' }, { type: 'trash', item: 1, count: 1 },
    { type: 'discard', item: 3, count: 2 }, { type: 'dispose', item: 'x', count: 1 }, { type: 'comment', text: 'いらっしゃい <b>' }, { type: 'coupon', first: true },
    { type: 'coupon' }, { type: 'coupon', first: false }, { type: 'tutorial', on: false, hints: true }, { type: 'tutorial' },
    { type: 'wish', item: 12 }, { type: 'wish' }, { type: 'unwish', item: 12 }, { type: 'keep', item: 5 }, { type: 'trash', item: 5, count: 1 }, { type: 'unkeep', item: 5 },
    { type: 'unkeep', item: 5, confirm: true }, { type: 'rename', shopname: 'ミュート改' },
  ] });
  const word = await call('POST', `${V}/actions`, { token: a.token, body: { actions: [{ type: 'buy', item: 1, count: 1 }, { type: 'sell' }, { type: 'zzz' }, { type: { a: 1 } }, {}, null], coupon_first: true } });
  await call('POST', `${V}/actions`, { token: a.token, body: { type: 'wish', item: 14 } });
  for (const x of ['protect', 'price', 'craft', 'cancel', 'autobuy', 'vacation', 'resume', 'request']) await one(b, { type: x });
  await one(a, { list: [{ type: 'wish' }] });
  await one(a, {});
  await one(a, { actions: [] });
  await one(a, { actions: Array.from({ length: 21 }, () => ({ type: 'wish' })) });
  await act(a.token, { stop_on_error: true, actions: [{ type: 'wish', item: 1 }, { type: 'zzz' }, { type: 'wish', item: 2 }] });
  await one(a, { type: 'alerts', on: ['shelf_soldout'], cash_below: 1000 });
  await one(a, { type: 'alerts', mode: 'power' });
  await one(a, { type: 'alerts' });
  await one(b, { type: 'alerts', on: 'zzz' });

  // ---- 送り直し (request_id) ----
  const again = { request_id: 'r1', actions: [{ type: 'buy', item: 1, count: 1 }, { type: 'zzz' }, { type: 'comment', text: 'もう一度' }] };
  await act(a.token, again);
  await act(a.token, again);
  await act(a.token, { ...again, actions: [{ type: 'wish' }] });
  await act(a.token, { request_id: 'r2', stop_on_error: true, actions: [{ type: 'zzz' }, { type: 'wish' }] });
  await act(a.token, { request_id: 'r2', stop_on_error: true, actions: [{ type: 'zzz' }, { type: 'wish' }] });
  await act(a.token, { type: 'buy', item: 1, count: 1 }, { headers: { 'idempotency-key': 'h1' } });
  await act(a.token, { type: 'buy', item: 1, count: 1 }, { headers: { 'idempotency-key': 'h1' } });
  await act(a.token, { request_id: 'x'.repeat(101), type: 'wish' });
  await act(a.token, { request_id: 'r3', type: 'rest', days: 2 });

  // ---- 募集・自動 ----
  await one(b, { type: 'order', item: 1, price: 30, count: 50 });
  await one(b, { type: 'order', item: 2, price: 1, count: 5, hours: 1, renew: '再掲', repeat: 2 });
  await one(c, { type: 'order', item: 5, price: 1500, count: 10, hours: 12, renew: 'extend', min: 2 });
  await one(c, { type: 'order', item: 6, price: 2600, restock_below: 700 });
  await one(c, { type: 'order', item: 6, price: 2600, restock_below: 700, count: 3 });
  await one(c, { type: 'order', item: 1, price: -1, count: 1 });
  const orders = (await read('/orders', a.token)).json;
  const ids = (orders.orders ?? orders).map((o) => o.id ?? o.order);
  await one(a, { type: 'deliver', order: ids[0], count: 5 });
  await one(a, { type: 'deliver', to: b.id, items: [{ order: ids[0], count: 5 }, { order: 9999, count: 1 }] });
  await one(a, { type: 'deliver', items: [{ order: 9999, count: 1 }] });
  await one(a, { type: 'deliver', items: [{}] });
  await read('/orders?mine=1', b.token);
  for (const s of [b, c]) {
    const mine = (await read('/orders?mine=1', s.token)).json;
    for (const o of mine.orders ?? mine) {
      const order = o.id ?? o.order;
      await one(s, { type: 'reprice_order', order, price: 33 });
      await one(s, { type: 'renew_order', order, renew: 'repost', repeat: 3 });
      await one(s, { type: 'set_order', order, restock_below: 650, collect: true });
    }
  }
  await one(c, { type: 'reserve', minutes: 300 });
  await one(c, { type: 'reserve', minutes: 'max' });
  await one(c, { type: 'auto', buy: true, deliver: true, market: true });
  await one(c, { type: 'auto', shelf: false, item: 6 });
  await one(c, { type: 'auto', ack: true });
  await one(a, { type: 'autodeliver', item: 6, sell_above: 10, min_price: 100 });
  await one(a, { type: 'reserve', minutes: 200 });
  await one(a, { type: 'auto', deliver: true });
  await one(a, { type: 'autodeliver', item: 1, sell_above: 10, min_price: 5 });
  await one(a, { type: 'autodeliver', item: 1, remove: true });
  await t.pass(300);
  await t.pass(3600);
  await one(b, { type: 'cancel_order', order: ids[0] });
  await one(b, { type: 'cancel_order', order: ids[0] });
  await one(a, { type: 'deliver', order: ids[0], count: 1 });

  // ---- いいね・聖夜の市・住所 ----
  await one(b, { type: 'likes' });
  await one(b, { type: 'likes', auto: false });
  await one(b, { type: 'likes', count: 1 });
  const likes = (await read('/likes/shop', b.token)).json;
  await t.setup('いいねをためる', () => {
    t.shop(b.id).likes = {
      total: '50000000', balance: '50000000', period: 0, periodEarned: '0', exchanged: 0, month: '', monthEarned: '0',
      auto: false, flowers: '0', bought: { p: {}, m: {} }, ...t.shop(b.id).likes, ...{ total: '50000000', balance: '50000000' },
    };
  });
  await one(b, { type: 'likes', count: 1 });
  const goods = Object.values(likes).find((x) => Array.isArray(x) && x.length) ?? [];
  for (const x of goods.slice(0, 5)) await one(b, { type: 'likes_buy', item: x.item ?? x.no, count: 1 });
  await one(b, { type: 'likes_buy', item: 1 });
  const xmas = (await read('/xmas', a.token)).json;
  for (const no of [...new Set(JSON.stringify(xmas).match(/"item":(\d+)/g) ?? [])].slice(0, 3)) await one(a, { type: 'xmas', item: Number(no.slice(7)), count: 3 });
  await one(a, { type: 'xmas', items: [{ item: 'x' }] });

  // ---- 単価を下げる・自動募集が開く/縮む/締まる/改装で休む・住民の注文・万引き・首飾り ----
  await one(b, { type: 'order', item: 2, price: 120, count: 20 });
  const cut = (await read('/orders?mine=1', b.token)).json;
  for (const o of cut.orders ?? cut) await one(b, { type: 'reprice_order', order: o.id ?? o.order, price: 60 });
  const [g8, h] = [shops[7], shops[8]];
  for (const s of [g8, h]) {
    rich(s, 0.2);
    await one(s, { type: 'reserve', minutes: 'max' });
    rich(s, 0.2);
    await one(s, { type: 'order', item: 5, price: 1100, restock_below: 800 });
    await t.pass(300);
  }
  t.shop(g8.id).item[5 - 1] += 100;
  t.save();
  await t.pass(300);
  const auto = (await read('/orders?mine=1', g8.token)).json;
  for (const o of auto.orders ?? auto) await one(g8, { type: 'cancel_order', order: o.id ?? o.order });
  await one(h, { type: 'rest', days: 1, confirm: true });
  const npc = (await read('/orders', a.token)).json.npc_orders ?? [];
  rich(a, 0.9);
  for (const o of npc.slice(0, 3)) await one(a, { type: 'deliver', order: o.id, count: o.count });
  const [book, necklace, robot] = ['禁断の書', 'ナユタの首飾り', '店番ロボット'].map((name) => items.find((x) => x.name === name).no);
  for (let i = 0; i < 12; i++) {
    rich(e, 0.2);
    t.shop(e.id).item[book - 1] = 1;
    t.shop(b.id).item[robot - 1] = 0;
    t.save();
    await one(e, { type: 'use', item: book, use: 1, target: b.id, message: '見本', confirm: true });
  }
  rich(g8, 0.5);
  await one(g8, { type: 'shelf', slot: 1, item: necklace, price: 80000 });

  // ---- 聖夜の輝き (ツリーがそろったあとの納品) ----
  await t.setup('ツリーの段を全部そろえる', (w) => {
    w.xmas.stage = 99;
  });
  await t.pass(300);
  const glowing = (await read('/xmas', a.token)).json;
  rich(a, 0.9);
  for (const no of [...new Set(JSON.stringify(glowing).match(/"item":(\d+)/g) ?? [])].slice(0, 4)) await one(a, { type: 'xmas', item: Number(no.slice(7)), count: 3 });
  await one(a, { type: 'paint', roof: 2, door: 3 });
  await one(a, { type: 'paint', roof: 3, door: 3 });
  await one(a, { type: 'paint', roof: 999 });
  const vacant = (await read('/town/around?vacant=1', a.token)).json;
  const lots = [...new Set(JSON.stringify(vacant).match(/\d+区[\d-]+\d/g) ?? [])];
  await one(a, { type: 'move', to: lots[0] ?? '1区2-4' });
  await one(a, { type: 'move', to: lots[1] ?? '1区2-5' });
  await one(a, { type: 'move' });

  // ---- 郵便 ----
  await call('POST', `${V}/mail`, { token: a.token, body: { to: b.som, subject: 'こんにちは', text: '仕入れの相談です' } });
  await call('POST', `${V}/mail?format=json`, { token: b.token, body: { to: a.som, text: 'はい' } });
  await call('POST', `${V}/mail`, { token: a.token, body: { to: 'だれ', text: '?' } });
  await read('/mail', b.token);
  await read('/mail/1', b.token);
  await read('/mail/999', b.token);
  await call('POST', `${V}/mail/1`, { token: b.token, body: { text: 'お返事' } });
  await call('POST', `${V}/mail/1`, { token: b.token, body: { keep: true } });
  await call('POST', `${V}/mail`, { token: a.token, body: { reply: 1, text: 'もう一度' } });
  await call('POST', `${V}/mail/block`, { token: b.token, body: { som: a.som } });
  await read('/mail/block', b.token);
  await call('POST', `${V}/mail`, { token: a.token, body: { to: b.som, text: '届かない' } });
  await call('POST', `${V}/mail/block`, { token: b.token, body: { som: a.som, block: false } });
  await call('POST', `${V}/mail/block`, { token: b.token, body: { som: 'som9999' } });
  await call('POST', `${V}/mail`, { token: c.token, body: { to: a.som, text: '未読の手紙' } });

  // ---- アンケート・目安箱・酒場 ----
  const surveys = (await read('/surveys', a.token)).json.surveys;
  for (const s of surveys) {
    const q = (await read('/surveys/' + s.id, a.token)).json;
    const answers = {};
    for (const x of q.questions ?? []) {
      const first = x.choices?.[0]?.key;
      answers[x.id] = first === undefined ? 'とくにありません' : x.kind === 'many' || x.kind === 'multi' ? [first] : first;
    }
    await call('POST', `${V}/surveys/${s.id}`, { token: a.token, body: { answers } });
    await call('POST', `${V}/surveys/${s.id}`, { token: a.token, body: { answers } });
    await call('POST', `${V}/surveys/${s.id}`, { token: b.token, body: { answers: {} } });
    await read('/surveys/' + s.id, a.token);
  }
  await read('/surveys/nothing', a.token);
  await call('POST', `${V}/surveys/nothing`, { token: a.token, body: { answers: {} } });
  await call('POST', `${V}/suggest`, { token: a.token, body: { category: 'feature', text: '家具がほしい' } });
  await call('POST', `${V}/suggest`, { token: a.token, body: { category: '不具合', text: 'こまった' } });
  await call('POST', `${V}/suggest`, { token: a.token, body: { category: 'zzz', text: 'こまった' } });
  await call('POST', `${V}/suggest`, { token: a.token, body: {} });
  for (const q of ['', '?limit=1', '?unread=1', '?before=2']) await read('/suggest' + q, a.token);
  for (const x of ['chat', 'bbs']) {
    await call('POST', `${V}/${x}`, { token: a.token, body: { text: 'やあ', msg: 'やあ' } });
    await call('POST', `${V}/${x}`, { token: a.token, body: {} });
    for (const q of ['', '?all=1', '?since=0', '?legacy=1', '?limit=1']) await read(`/${x}${q}`, b.token);
  }
  if (t.party) {
    await t.app.syncOwnerNames();
    await t.app.importLegacySuggestions();
    await read('/peek', a.token);
  }

  // ---- 部屋・店主 ----
  await rich(a, 0.9);
  await t.pass(300);
  let room = (await read('/home', a.token)).json;
  const rev = async () => (room = (await call('GET', `${V}/home?format=json`, { token: a.token })).json).rev;
  const home = (body) => call('POST', `${V}/home?format=json`, { token: a.token, body });
  const makes = room.decor.catalog.filter((x) => x.materials.length && x.fits.length).slice(0, 3);
  for (const x of makes) {
    await home({ action: 'craft', id: x.id, if_rev: await rev() });
    await t.pass(86400);
    rich(a, 0.9);
    await home({ action: 'place', id: x.id, slot: x.fits[makes.indexOf(x)] ?? x.fits[0], if_rev: await rev() });
  }
  for (const x of (room.fixed).slice(0, 3)) {
    for (const n of x.needs ?? []) {
      const m = (x.accepts ?? []).find((y) => String(y.need) === String(n.item)) ?? { item: n.item };
      t.shop(a.id).item[m.item - 1] = 5000;
      t.save();
      await home({ action: 'contribute', id: x.id, item: m.item, count: n.left, if_rev: await rev() });
    }
    await home({ action: 'upgrade', id: x.id, rank: x.rank + 1, if_rev: await rev() });
  }
  for (const x of (room.fixed).slice(3, 4)) await home({ action: 'contribute', id: x.id, item: x.accepts?.[0]?.item, count: 1, if_rev: await rev() });
  await home({ action: 'place', id: 'zzz', slot: 1, if_rev: await rev() });
  await home({ action: 'upgrade', id: 'bed', rank: 9, if_rev: 0 });
  await home({ action: 'layout_mode', mode: 'free', copy: true, if_rev: await rev() });
  await home({ action: 'layout_update', dry_run: true, changes: [{ id: makes[0].id, place: { x: 200, y: 330 } }], if_rev: await rev() });
  await home({ action: 'layout_update', changes: [{ id: makes[0].id, place: null }], if_rev: await rev() });
  await home({ action: 'layout_mode', mode: 'slots', if_rev: await rev() });
  await home({ action: 'layout_mode', mode: 'slots', if_rev: 0 });
  await home({ chara_spot: 2, if_rev: await rev() });
  await home({ chara_spot: 99, if_rev: await rev() });
  for (const s of [b, c]) await read(`/home/${a.som}`, s.token);
  await read(`/home/${a.som}?quiet=1`, d.token);
  await read('/home/som9999', d.token);
  await call('GET', `${V}/home`, { token: a.token });
  const pic = { icon: webp(200, 200), chara: webp(96, 96), partner: webp(48, 48), fairy: webp(600, 800), card: webp(2293, 1482) };
  for (const [k, image_base64] of Object.entries(pic)) {
    await call('POST', `${V}/profile/${k}`, { token: a.token, body: { image_base64, name: 'ココ', kind: 'ねこ', rev: 0 } });
    await call('POST', `${V}/profile/${k}`, { token: b.token, body: { image_base64: webp(7, 7) } });
  }
  await call('POST', `${V}/profile/partner?format=json`, { token: b.token, body: { image_base64: webp(96, 96), name: 'ハナ' } });
  await call('POST', `${V}/profile/card?format=json`, { token: a.token, body: { aka: ['仕入れ番長'], alt: '看板娘' } });
  await call('POST', `${V}/profile`, { token: a.token, body: { sync_name: true } });
  await call('POST', `${V}/profile`, { token: a.token, body: { display_name: 'x' } });
  await call('POST', `${V}/profile`, { token: a.token, body: {} });
  for (const s of [a, b]) await read('/profile', s.token);
  const files = [...new Set(((await read('/assets', a.token)).text.match(/som\d+_\d+(?:p|_[0-9a-f]{24})?\.webp/g)) ?? [])];
  for (const x of files.slice(0, 2)) await call('GET', '/assets/' + x);
  await call('GET', '/assets/nothing.webp');

  // ---- 合鍵と見学 ----
  const fixed = (await call('POST', `${V}/view-link?format=json`, { token: a.token, body: { fixed: true } })).json;
  const link = (await call('POST', `${V}/view-link?format=json`, { token: b.token, body: {} })).json;
  const vk = new URL(fixed.url).searchParams.get('key');

  // ---- 読む入口ぜんぶ (文字・JSON、店のトークンと合鍵) ----
  const sample = {
    '/help': ['', '?section=find', '?section=zzz', '?action=buy', '?action=zzz', '?section=find&action=buy'],
    '/updates': ['', '?since=2.20.0', '?since=99.0.0', '?since=x'],
    '/items': ['', '?type=1', '?q=剣', '?format=csv'],
    '/events': ['', '?all=1', '?item=1,薬草'],
    '/items/*': ['1', '10', encodeURIComponent('鉄の剣'), '12?n=3', '15?me=0', '9999', '%E3%81', '170'],
    '/source/*': ['package.json', '../x'],
    '/costs': ['', '?ago=0', '?ago=3'],
    '/me': ['', '?include=likes'],
    '/me/history': ['', '?n=2&item=1'],
    '/market/history': ['', '?item=1,鉄塊&n=3', '?item=1,2,3,4,5,6', '?item=zzz'],
    '/shops': ['', '?view=items', '?view=items&item=1', '?view=x', '?item=1', '?limit=2'],
    '/find': ['', '?item=5,6,獣の革,29,30', '?item=1,薬草', '?item=1:50', '?item=zzz', '?for=home', '?for=home&id=bed', '?for=home&id=zzz', '?for=x', '?for=home&item=1'],
    '/orders': ['', '?mine=1', '?item=1'],
    '/log': ['?all=1', '?scope=town', '?since=0&limit=20', '?scope=me&all=1', ''],
    '/town/around': ['', '?scope=district', '?vacant=1'],
    '/town/map': ['', '?district=1', '?district=999'],
    '/owners': ['', '?name=mute', '?since_rev=3'],
    '/owners/*': [a.som, 'som9999'],
    '/assets': ['', '?since=1'],
    '/mail': ['', '?limit=1'],
    '/mail/:n': ['1', '3'],
    '/surveys/*': surveys.slice(0, 1).map((s) => s.id),
    '/home/:som': [a.som, b.som + '?quiet=1'],
    '/rooms': ['', '?sort=new', '?page=2'],
    '/suggest': ['', '?limit=1'],
    '/peek': ['', '?check=1'],
    '/chat': ['?all=1', ''],
    '/bbs': ['?all=1', ''],
  };
  let digest = 0;
  const sweep = async (tokens) => {
    for (const r of t.app.apiRoutes().filter((x) => x.method === 'GET')) {
      const base = r.path.replace(/(\*|:n|:som)$/, '');
      if (base !== r.path && !sample[r.path]) throw new Error(`GET ${r.path} の見本が tools/replay-diff/scenario.mjs にありません`);
      for (const q of sample[r.path] ?? ['']) {
        for (const token of tokens) {
          const x = await read(base + q, token);
          if (r.path === '/digest' && token === a.token) digest = Math.max(digest, x.json.length ?? 0, (await call('GET', `${V}/digest`, { token })).text.length);
        }
      }
    }
  };
  const admin = t.party ? 'mat_replay' : 'sa_replay';
  await sweep([a.token, vk]);
  // ソースの入口は、両方のビルドに今のフォルダを見せるので同じ返事になる
  for (const p of ['', '/package.json', '/src/config.ts', '/nothing', '/.git/config']) await read('/source' + p, admin);

  // ---- 人が見る画面 ----
  const pages = ['/', '/updates', '/start', '/watch', '/view/owner', '/view/town', '/view/rooms', '/view/rooms?sort=new&page=1', '/view/tree', '/view/ranking', '/view/shops', '/view/market',
    '/view/likes/shop', '/view/items', '/view/items?tab=events', '/view/orders', '/view/log', '/view/chat', '/view/bbs', '/view/shop', '/view/town/colors', '/view/gift',
    `/view/home/${a.som}`, `/view/home/${a.som}?mode=slots`, '/view/home/som9999', `/view/owner/${a.som}`, `/view/owner/${b.som}`, '/view/owner/som9999', '/view/nothing', '/images/b.png', '/images/nothing.png'];
  for (const p of pages) await call('GET', p);
  if (t.party) {
    await call('GET', '/view/market?k=chigau');
    for (const p of pages) await call('GET', p + (p.includes('?') ? '&' : '?') + 'k=aikotoba');
  }
  await call('GET', '/view/shop?key=' + vk);
  await call('GET', link.url.replace('https://so.example', ''));
  await call('GET', '/view/shop?key=vl_bad');
  t.tickets.set('t1', ['o-mute', 'soldout']);
  await call('GET', '/view/shop?pt=t1');
  await call('GET', '/view/shop?pt=t1');
  t.shop(a.id).item.fill(0, 130, 135);
  t.save();
  t.tickets.set('g1', ['o-mute', 'gift']);
  t.tickets.set('g2', ['o-mute', 'gift']);
  for (const x of ['g1', 'g2', 'g3']) await call('POST', '/view/gift?pt=' + x, { body: 'csrf=x' });
  for (const p of ['/start', '/start?x=1']) await call('POST', p, { body: 'password=chigau' });

  // ---- 使い方ぜんぶ (品 × 使い方を1回ずつ) ----
  const uses = items.flatMap((it) => (it.uses ?? []).map((_, use) => ({ type: 'use', item: it.no, use, count: 1, target: b.id, message: 'どうぞ', confirm: true })))
    // 1回の送信に同じ品が並ばないように、使い方0をひととおり、次に使い方1を… の順にする (使うとなくなる品があるため)
    .sort((x, y) => x.use - y.use || x.item - y.item);
  const crafts = [a, e, f, shops[6], shops[7], shops[8]];
  for (let i = 0; i < uses.length; i += 20) {
    const s = crafts[(i / 20) % crafts.length];
    rich(s, 0.5);
    for (const it of items) t.shop(s.id).exp[it.no] = 1000;
    t.save();
    await t.pass(300);
    await act(s.token, { actions: uses.slice(i, i + 20) });
  }
  await one(a, { type: 'use', item: 10, use: '鉄の剣' });
  await one(a, { type: 'use', item: 9, destination: '鉱山' });
  await one(a, { type: 'use', item: 15, use: 0, make: 1 });
  await one(a, { type: 'use', item: 13, count: 1 });

  const market = (await read('/market', a.token)).json;
  const onSale = [...new Set((JSON.stringify(market).match(/"item":\d+/g) ?? []).map((x) => Number(x.slice(7))))];
  rich(b, 0.1);
  await act(b.token, { actions: onSale.slice(0, 20).map((item) => ({ type: 'buy', item, count: 1 })) });

  // ---- 時間をたたせる: 5分ごと・決算またぎ・改装・閉店 ----
  await one(d, { type: 'rest', days: 3 });
  await one(d, { type: 'rest', days: 3, confirm: true });
  await one(d, { type: 'buy', item: 1, count: 1 });
  for (let i = 0; i < 12; i++) await t.pass(300);
  for (let i = 0; i < 6; i++) {
    await t.pass(9 * 3600);
    for (const s of shops.slice(0, 9)) await one(s, { type: 'comment', text: `${i}回目` });
    await read('/digest', a.token);
    await read('/peek', a.token);
    await read('/peek', d.token);
  }
  await one(d, { type: 'reopen' });
  await t.pass(86400);
  await one(d, { type: 'reopen' });
  await one(f, { type: 'close' });
  await one(f, { type: 'close', confirm: 'closeshop' });
  await read('/digest', f.token);
  await call('POST', `${V}/register`, { token: f.token, body: { shopname: '建て直し' } });
  await one(f, { type: 'close', confirm: 'closeshop' });
  await call('POST', `${V}/register`, { token: f.token, body: { shopname: '建て直し2' } });
  await sweep([a.token, c.token, vk]);
  for (const s of shops.slice(1, 9)) for (const p of ['/digest', '/peek', '/me', '/tutorial', '/xmas', '/tree', '/home', '/costs']) await read(p, s.token);
  for (const p of pages) await call('GET', p + (p.includes('?') ? '&' : '?') + 'k=aikotoba');

  // ---- 管理 ----
  const adm = (method, p, body) => call(method, `${V}/admin${p}${p.includes('?') ? '&' : '?'}format=json`, { token: admin, body });
  for (const p of ['/stats', '/suggestions', '/suggestions?status=all', '/assets', '/surveys', `/surveys/${surveys[0].id}`, `/surveys/${surveys[0].id}?csv=1`, '/surveys/nothing', '/nothing']) {
    await adm('GET', p);
    await call('GET', `${V}/admin${p}`, { token: admin });
  }
  await call('GET', `${V}/me`, { token: admin });
  await call('GET', `${V}/digest`, { token: admin });
  for (const [p, body] of [
    ['/suggestions/1', { status: 'accepted', reply: 'ありがとう' }], ['/suggestions/99', {}], ['/notice', { text: 'お知らせ<b>' }], ['/notice', {}], ['/invite', {}],
    ['/rest', { shop: e.id, days: 2 }], ['/rest', { shop: e.id, end: true }], ['/rest', { shop: 9999 }],
    ['/home/gift', { id: 'cbt-trophy', before: t.clock.now, dry_run: true }], ['/home/gift', { id: 'cbt-trophy', soms: [a.som] }], ['/home/gift', { id: 'zzz' }],
    ['/free-job-change', { dry_run: true }], ['/free-job-change', {}], ['/catalog-swap', { dry_run: true }], ['/catalog-swap', {}],
    [`/surveys/${surveys[0].id}`, { days: 3 }], [`/surveys/${surveys[0].id}`, { close: true }], [`/surveys/${surveys[0].id}`, {}],
    ...files.slice(-1).map((x) => [`/assets/${x}/remove`, {}]), ['/assets/som0001_000000.webp/remove', {}],
  ]) await adm('POST', p, body);
  for (const k of Object.keys(pic)) await call('DELETE', `${V}/profile/${k}`, { token: a.token });
  await call('POST', `${V}/view-link`, { token: a.token, body: { revoke: true } });
  await call('GET', '/view/shop?key=' + vk);
  await read('/digest', vk);

  // ---- お正月の納品: 始まる前・開催中・目標を達成したあと (品と日付は GET /newyear から読む) ----
  const newyear = async (s, list) => one(s, { type: 'newyear', items: list });
  const fest = async () => (await read('/newyear', a.token)).json;
  const goodsOf = (d) => [...new Set(d.jobs.flatMap((j) => j.items.map((x) => x.item)))];
  /** 開催中に1回だけ: 断られる納め方・1品・まとめて・達成するまで。達成の前後で返事をひととおり読む */
  let feasted = false;
  const feast = async (d) => {
    feasted = true;
    const nos = goodsOf(d);
    // 長い留守で閉店した店もあるので、残っている店で納める
    const open = shops.filter((s) => t.shop(s.id)?.status);
    if (!open.includes(a)) throw new Error('お正月までに店 a が閉店しました');
    rich(a, 0.9);
    for (const list of [[], [{ item: 1, count: 1 }], [{ item: nos[0], count: 0 }], [{ item: nos[0], count: 1e9 }], [{ item: nos[0], count: 1 }, { item: nos[0], count: 1 }], 'x']) await newyear(a, list);
    await newyear(a, [{ item: nos[0], count: 1 }]);
    await sweep([a.token]);
    for (let i = 0; i < 40 && !(await fest()).cleared; i++) {
      const s = open[i % open.length];
      rich(s, 0.9);
      await newyear(s, nos.map((item) => ({ item, count: Math.max(1, Math.floor(t.shop(s.id).item[item - 1] / 2)) })));
    }
    if (!(await fest()).cleared) throw new Error('お正月の納品が目標に届きませんでした (納める量を増やす)');
    await newyear(a, [{ item: nos[1], count: 1 }]);
    await t.pass(300);
    await sweep([a.token, open.at(-1).token]);
    for (const p of pages) await call('GET', p + (p.includes('?') ? '&' : '?') + 'k=aikotoba');
  };
  await newyear(a, [{ item: goodsOf(await fest())[0], count: 1 }]);

  // ---- 長く留守にして、閉店・倒産・日数のたつ計算 ----
  for (let i = 0; i < 10; i++) {
    await t.pass(27 * 3600);
    await one(a, { type: 'wish' });
    const d = await fest();
    if (d.open && !feasted) await feast(d);
  }
  await newyear(a, [{ item: goodsOf(await fest())[0], count: 1 }]);
  await t.pass(10 * 86400);
  await sweep([a.token]);

  // ---- 漏れの確かめ ----
  const missing = [];
  for (const r of t.app.apiRoutes()) {
    const re = new RegExp('^' + (r.method === 'ANY' ? '\\w+' : r.method) + ' ' + r.path.replace(/[.]/g, '\\.').replace(/:som/, 'som\\d+').replace(/:n/, '\\d+').replace('*', '.+') + '$');
    const best = Math.min(...[...hit].filter(([k]) => re.test(k)).map(([, s]) => s));
    // 酒場の無い街では、井戸端・掲示板には書けない
    const closed = !t.party && r.method === 'POST' && (r.path === '/chat' || r.path === '/bbs');
    if (!(best < 300) && !closed) missing.push(`${r.method} ${r.path} (${best === Infinity ? '呼んでいない' : best})`);
  }
  // 行動の一覧は「知らない行動です」の案内から読む。読めなければ確かめを飛ばさずに止める
  const known = (word.text.match(/使える type: ([^\n]*)/)?.[1] ?? '').split(/GET /)[0].replace(/\([^)]*\)/g, ' ').match(/[a-z_]+/g) ?? [];
  if (!known.length) missing.push('行動の一覧 (「使える type: …」の案内を読めないので、どの行動を試したか確かめられない)');
  for (const x of known) if (!acted.has(x)) missing.push(`行動 ${x} (成功した例がない)`);
  if (missing.length) throw new Error('見本の足りない所:\n  ' + missing.join('\n  '));
  return { digest };
}
