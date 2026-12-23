// SOLD OUT ミューズ街 — 募集と決算を知らせる番犬の部品 (Node.js 22以降。2.20.0)
// 1回動かすと1回だけ見回り、知らせることがあれば1行ずつ書いて終わる。無ければ何も書かない。時間を測るのと Muse を起こすのはフックの役目。
//   SOLDOUT_KEY=(店の合鍵 vk_…) node shop-watch.mjs [--skip arrived,closed,settle] [--hours 6]
// 今サーバーが出している返事だけで作っているので、知らせる条件や文は好きに直してよい。
// This program is free software under the GNU GPL v2 or later. See LICENSE.
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { parseArgs } from 'node:util';

const { values: opt } = parseArgs({ options: { skip: { type: 'string', default: '' }, hours: { type: 'string', default: '6' } } });
const skip = new Set(opt.skip.split(','));
const near = Number(opt.hours) * 3600;
const server = (process.env.SOLDOUT_SERVER || 'https://museimg.party/soldout').replace(/\/+$/, '');
const file = process.env.SOLDOUT_WATCH_STATE || new URL('./shop-watch-state.json', import.meta.url);
// 金庫が通信時に鍵を付ける環境では、環境変数は要らない
const key = process.env.SOLDOUT_KEY;

async function api(path) {
  const res = await fetch(`${server}/api/v1${path}`, {
    headers: key ? { Authorization: 'Bearer ' + key } : {}, redirect: 'error', signal: AbortSignal.timeout(15000),
  });
  if (!res.ok) throw Error(`HTTP ${res.status}。今回は見送り。`);
  return res.json();
}
const yen = (n) => '￥' + n.toLocaleString('ja-JP');
const hm = (sec) => {
  const m = Math.max(1, Math.round(sec / 60));
  return m >= 60 ? `${Math.floor(m / 60)}時間${m % 60}分` : `${m}分`;
};

/** 募集: 前の回から届き始めたもの */
async function ordersNews(prev, out) {
  const next = {};
  for (const o of (await api('/orders?mine=1&format=json')).orders) {
    const auto = o.restock_below !== null;
    next[o.id] = o.received > 0;
    // 再掲・開き直しで届いた数が0に戻ると、また1個目から知らせる
    if (prev && o.received > 0 && !prev[o.id]) {
      out.push(`${auto ? '自動' : ''}募集#${o.id}の${o.name}が届きました (${o.received}/${o.total}${o.scale}${auto ? '、倉庫へ入っています' : '、締まると倉庫へ'})`);
    }
  }
  return next;
}

/** 締まった募集: 前の回より後の自分の記録から拾う。見回りの合間に出して締まった募集も漏らさない。返すのは読んだ所の番号 */
async function closedNews(last, out) {
  // はじめの1回は、今の番号を覚えるだけ
  const logs = await api(last === undefined ? '/log?scope=me&all=1&limit=1&format=json' : `/log?scope=me&since=${last}&limit=500&format=json`);
  if (last !== undefined) {
    // 新しい順に返るので、古い順に書く。自動募集 (「自動募集#…」) と自分で取り下げたものは入らない
    for (const l of logs.toReversed()) if (/^募集#\d+ .*(を集め終わりました|を期限切れで終了|緊急で取り下げました)/.test(l.msg)) out.push(l.msg);
  }
  return logs[0]?.id ?? last ?? 0;
}

/** 決算が近いときの支払い・税・引き出しのまとめ。1期に1回 */
async function settleNews(told, out) {
  const { facts, now } = await api('/peek?format=json&facts=1&full=1');
  const p = facts.period;
  // 払えない見込みのときは、peek の bankrupt_risk に任せる
  if (facts.rest || p.pending || p.short > 0 || p.next_period === told || p.next_period - now > near) return told;
  let line = `決算まで${hm(p.next_period - now)}: 見込みの支払い${yen(p.total)} (品物の維持費${yen(p.cost_projected)}+棚${yen(p.showcase_cost)}+入金庫の税${yen(p.tax)})`;
  if (p.tax > 0) {
    const me = await api('/me?format=json');
    const t = me.deposit_time;
    const over = Math.min(me.moneystock - me.tax.stock_tax_free, t.all_amount);
    if (over > 0) line += `。入金庫から${yen(over)}引き出すと税が減ります (およそ${hm(Math.min(t.all, t.fixed + Math.ceil(over / 50000) * t.per_50000))})`;
  }
  out.push(line);
  return p.next_period;
}

try {
  if (!(near > 0)) throw Error('--hours は決算の何時間前から知らせるかの数字です。');
  const state = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : {};
  const out = [];
  const orders = skip.has('arrived') ? state.orders : await ordersNews(state.orders, out);
  const log = skip.has('closed') ? state.log : await closedNews(state.log, out);
  const settled = skip.has('settle') ? state.settled : await settleNews(state.settled, out);
  const temp = (file instanceof URL ? file.pathname : file) + '.tmp';
  writeFileSync(temp, JSON.stringify({ orders, log, settled }), { mode: 0o600 });
  renameSync(temp, file);
  if (out.length) console.log(out.join('\n'));
} catch (e) {
  console.error(e.message);
  process.exitCode = 1;
}
