// GET /api/v1/find: 品がどこでいくらで買えるかを、市場・掘り出し物・ほかの店の棚からまとめて返す (2.18.0、第3回アンケート
// 「市場・ほかの店を調べるのが重い」)。書き方はミュートと相談して決めた (2026-12-22):
//   数なし (?item=31)      … 買える所を安い順に全部 (相場調べ・値付け用)
//   数つき (?item=31:50)   … その数がそろう所まで。合計の金額と時間、足りなければ不足数 (買い物用)
//   家具   (?for=home)     … 固定家具に足りない数 (必要数 − 納めた数 − 手持ち) を、家具ごとに数つきで
// 見せるのは、市場と棚の一覧で誰でも見られるものだけ。乱数は使わず、読むだけ。
// This program is free software under the GNU GPL v2 or later. See LICENSE.

import type { Game } from '../engine/game.js';
import { wholeStoreCase } from '../engine/market.js';
import { resaleStoreCase } from '../engine/resale.js';
import type { Shop } from '../engine/types.js';
import type { fixedData } from '../home/furniture.js';
import { dealWord, dur, waysToGet } from './views.js';

/** 1回に聞ける品の数 */
export const FIND_MAX_ITEMS = 20;

type Where = 'market' | 'bargain' | 'shop';

/** 買える所の1つ */
export interface Offer {
  where: Where;
  item: number;
  /** ほかの店のときだけ: 店id と棚番号 (1始まり)。buy の from・slot にそのまま使える */
  shop?: number;
  slot?: number;
  price: number;
  stock: number;
  /** ここで1回買うのにかかる時間 (秒、個数に関係しない) */
  deal_time: number;
}

/** 数つきで聞いたときの、買う所の1つ */
export interface Pick extends Offer {
  take: number;
  /** 前に出た買い物と1回にまとめられる (市場と掘り出し物、または同じ棚)。合計の時間には足さない */
  together: boolean;
}

/** 数を減らしながら何度か見るための、品ごとの残り */
type Left = { offer: Offer; left: number }[];

/** 安い順。同じ値段なら時間の短い順、在庫の多い順 (買いに行く回数が少なくて済むように) */
const byPrice = (a: Offer, b: Offer) => a.price - b.price || a.deal_time - b.deal_time || b.stock - a.stock || (a.shop ?? 0) - (b.shop ?? 0);

/** その品を買える所。安い順。自分の店・改装中の店・購入不可の品の棚は除く */
export function offersOf(g: Game, dt: Shop, no: number): Offer[] {
  const out: Offer[] = [];
  const whole = wholeStoreCase(g, no);
  if (whole && whole.stock > 0) out.push({ where: 'market', item: no, price: whole.price, stock: whole.stock, deal_time: g.buyTime(no, whole.price, true) });
  const bargain = resaleStoreCase(g, no);
  if (bargain) out.push({ where: 'bargain', item: no, price: bargain.price, stock: bargain.stock, deal_time: g.buyTime(no, bargain.price, true) });
  if (!g.itemFlag(no, 'nobuy')) {
    for (const s of g.shops) {
      const stock = s.item[no - 1] ?? 0;
      if (s.id === dt.id || !(stock > 0)) continue;
      // 同じ品を2つの棚に並べていても在庫は共通なので、店ごとに安い方の棚を1つだけ
      let slot = -1;
      for (let i = 0; i < s.showcasecount; i++) {
        if (s.showcase[i] === no && s.price[i] > 0 && (slot < 0 || s.price[i] < s.price[slot])) slot = i;
      }
      if (slot >= 0) out.push({ where: 'shop', item: no, shop: s.id, slot: slot + 1, price: s.price[slot], stock, deal_time: g.buyTime(no, s.price[slot], false) });
    }
  }
  return out.sort(byPrice);
}

/** 1回の買い物の単位。市場のふつうの在庫と掘り出し物は、bargain を書かずに買えば続けて買えて時間は1回ぶん */
const tripOf = (o: Offer) => (o.where === 'shop' ? `${o.item}:${o.shop}:${o.slot}` : `${o.item}:market`);

/** want 個そろうまで安い順に取る。left と trips は呼ぶたびに減る・増える (同じ品を2つの家具で使うとき、同じ在庫を二度数えない) */
function fill(left: Left, want: number, trips: Set<string>) {
  const buy: Pick[] = [];
  let short = want;
  for (const x of left) {
    if (short <= 0) break;
    if (x.left <= 0) continue;
    const take = Math.min(short, x.left);
    const trip = tripOf(x.offer);
    buy.push({ ...x.offer, take, together: trips.has(trip) });
    trips.add(trip);
    x.left -= take;
    short -= take;
  }
  return {
    buy,
    cost: buy.reduce((a, b) => a + b.price * b.take, 0),
    time: buy.reduce((a, b) => a + (b.together ? 0 : b.deal_time), 0),
    short,
  };
}

const kept = (dt: Shop, nos: readonly number[]) => nos.some((no) => dt.keep?.includes(no));
const haveOf = (dt: Shop, nos: readonly number[]) => nos.reduce((a, no) => a + (dt.item[no - 1] ?? 0), 0);

/** 品番 (と、あれば数) を渡して買える所を見る */
export function findData(g: Game, dt: Shop, asks: { item: number; want?: number }[]) {
  const trips = new Set<string>();
  const items = asks.map(({ item, want }) => {
    const offers = offersOf(g, dt, item);
    const head = { item, name: g.items[item].name, std: g.items[item].price, have: haveOf(dt, [item]), limit: g.items[item].limit };
    // 買える所が1つも無いときだけ、手に入れ方を添える (2.24.1)
    const how = offers.length ? {} : { how: waysToGet(item) };
    if (want === undefined) return { ...head, offers, ...how };
    return { ...head, want, ...fill(offers.map((offer) => ({ offer, left: offer.stock })), want, trips), ...how };
  });
  const buys = items.filter((x) => 'want' in x);
  return {
    items,
    ...(buys.length ? { total: { cost: buys.reduce((a, x) => a + x.cost, 0), time: buys.reduce((a, x) => a + x.time, 0), short_items: buys.filter((x) => x.short > 0).length } } : {}),
  };
}

/** 固定家具の、次のランクに足りない品を買える所。手持ちは上の家具から順に当てる */
export function findHomeData(g: Game, dt: Shop, fixed: ReturnType<typeof fixedData>) {
  const trips = new Set<string>();
  const offers = new Map<string, Left>();
  const stock = [...dt.item];
  // 代わりの品 (2.30.0): 元の品で足りない分 (short) を、全部こちらで納めるときの数。
  // どちらで納めるかは店が決めるので、総計にもほかの行のまとめ買いにも入れない
  const altOf = (alt: { item: number; name: string; per: number }, units: number) => {
    const need = units * alt.per;
    const have = haveOf(dt, [alt.item]);
    const want = need - Math.min(need, stock[alt.item - 1] ?? 0);
    const list = offersOf(g, dt, alt.item).map((offer) => ({ offer, left: offer.stock }));
    return { item: alt.item, name: alt.name, per: alt.per, units, need, have, kept: kept(dt, [alt.item]), want, ...fill(list, want, new Set()),
      ...(want > 0 && !list.length ? { how: waysToGet(alt.item) } : {}) };
  };
  const housing = fixed.map((f) => {
    const items = f.needs.filter((n) => n.left > 0).map((n) => {
      // 家具カタログの行は、どのカタログでもよい
      const nos: readonly number[] = n.item === 'catalog' ? n.items ?? [] : [n.item];
      const have = haveOf(dt, nos);
      let want = n.left;
      for (const no of nos) {
        const use = Math.min(want, stock[no - 1] ?? 0);
        stock[no - 1] = (stock[no - 1] ?? 0) - use;
        want -= use;
      }
      const key = String(n.item);
      if (!offers.has(key)) {
        const list = nos.flatMap((no) => offersOf(g, dt, no)).sort(byPrice);
        offers.set(key, list.map((offer) => ({ offer, left: offer.stock })));
      }
      // カタログの行はどの冊でもよく、手に入れ方を1つに決められないので付けない
      const how = want > 0 && !offers.get(key)!.length && typeof n.item === 'number' ? { how: waysToGet(n.item) } : {};
      const main = { item: n.item, name: n.name, left: n.left, have, kept: kept(dt, nos), want, ...fill(offers.get(key)!, want, trips), ...how };
      return n.alt && main.short > 0 ? { ...main, alt: altOf(n.alt, main.short) } : main;
    });
    return { id: f.id, name: f.name, next_rank: f.rank + 1, fee: f.fee, items };
  });
  const all = housing.flatMap((h) => h.items);
  return {
    housing,
    total: {
      cost: all.reduce((a, x) => a + x.cost, 0),
      time: all.reduce((a, x) => a + x.time, 0),
      short_items: all.filter((x) => x.short > 0).length,
      fee: housing.reduce((a, h) => a + h.fee, 0),
    },
  };
}

// ---------------------------------------------------------------------------
// 文字版

const yen = (n: number) => '￥' + n.toLocaleString('en-US');
const LEGEND_PLACE = '店147-4=店id147の棚4、掘出=市場の掘り出し物';
const LEGEND_TIME = '最後の時間=あなたが1回買うのに使う持ち時間 (何個でも同じ)';

function place(o: Offer, catalog = false): string {
  const at = o.where === 'shop' ? `店${o.shop}-${o.slot}` : o.where === 'market' ? '市場' : '掘出';
  return at + (catalog ? `(品番${o.item})` : '') + `@${o.price}`;
}

/** 文字版に書く使い方の数。残りは「ほか○通り」 */
const HOW_MAX = 2;

/** 買える所が無い品の「今はどこにもない」と、手に入れ方。how が無ければ (在庫を上の家具で使い切ったなど) 前半だけ */
function nowhere(item: number | string, how?: ReturnType<typeof waysToGet>): string {
  if (!how) return '今はどこにもない';
  const uses = how.made_by.slice(0, HOW_MAX).map((r) => `${r.tool}「${r.name}」`).join('・');
  const more = how.made_by.length > HOW_MAX ? ` ほか${how.made_by.length - HOW_MAX}通り` : '';
  const ways = [how.market && '市場の入荷を待つ', uses && uses + more].filter(Boolean).join(' か ');
  return `今はどこにもない。手に入れ方: ${ways ? `${ways} (/items/${item})` : `/items/${item}`}`;
}

/** 数つきの行の右側: 買う所 | 計 | 不足 */
function buyText(x: { item: number | string; buy: Pick[]; cost: number; time: number; short: number; how?: ReturnType<typeof waysToGet> }, catalog = false): string {
  const list = x.buy.map((b) => `${place(b, catalog)} 買${b.take}/在庫${b.stock} ${b.together ? 'まとめて' : dealWord(b.deal_time)}`).join(', ');
  return [list || nowhere(x.item, x.how), x.buy.length && `計${yen(x.cost)} / ${dur(x.time)}`, x.short > 0 && `★不足${x.short}`].filter(Boolean).join(' | ');
}

const totalText = (t: { cost: number; time: number; short_items: number }) =>
  `総計${yen(t.cost)} / ${dur(t.time)}` + (t.short_items ? ` ★不足のある品${t.short_items}` : '');
const buyLegend = (hasTogether: boolean) =>
  `# 安い順に、数がそろう所まで。${LEGEND_PLACE}。${LEGEND_TIME}` + (hasTogether ? '。まとめて=前に出た同じ所 (市場と掘出も) と1回で買えば時間は増えない' : '');

export function findText(d: ReturnType<typeof findData>): string {
  const lines: string[] = [];
  const buys = d.items.filter((x) => 'want' in x);
  if (buys.length) lines.push(buyLegend(buys.some((x) => x.buy.some((b) => b.together))));
  if (buys.length < d.items.length) lines.push(`# ${buys.length ? '数なしの品は' : ''}安い順に全部。${LEGEND_PLACE}、x=在庫。${LEGEND_TIME}`);
  for (const x of d.items) {
    const head = `${x.item} ${x.name} 標準${x.std}` + (x.have ? ` 手持ち${x.have}` : '');
    if ('want' in x) {
      const over = x.have + x.want > x.limit ? ` (所持上限${x.limit}なので一度には持てない)` : '';
      lines.push(`${head} 買う数${x.want}${over} | ${buyText(x)}`);
    } else lines.push(`${head} | ` + (x.offers.map((o) => `${place(o)}x${o.stock} ${dealWord(o.deal_time)}`).join(', ') || nowhere(x.item, x.how)));
  }
  if (d.total && buys.length > 1) lines.push(totalText(d.total));
  return lines.join('\n') + '\n';
}

const haveText = (x: { have: number; kept: boolean }) => (x.have ? ` 手持ち${x.have}${x.kept ? '(大事なもの。★のまま納められる)' : ''}` : '');

/** rest: 省いた家具 (まだ1つも納めていない固定家具) */
export function findHomeText(d: ReturnType<typeof findHomeData>, rest: readonly { id: string; name: string }[] = []): string {
  const more = rest.length ? `まだ1つも納めていない家具は &id=家具id で見られます (カンマで何台でも)。例 ?for=home&id=${rest[0].id}。id: ${rest.map((f) => `${f.id} ${f.name}`).join('・')}\n` : '';
  if (!d.housing.length) return '納め途中の固定家具はありません。\n' + more;
  const all = d.housing.flatMap((h) => h.items);
  const lines = [buyLegend(all.some((x) => x.buy.some((b) => b.together))) + '。足りない数=納める残り−手持ち'];
  for (const h of d.housing) {
    lines.push(`## ${h.name}→ランク${h.next_rank} (工賃${yen(h.fee)}は別)`);
    if (!h.items.length) lines.push('納め終わり');
    for (const x of h.items) {
      const have = haveText(x);
      lines.push(`${x.item === 'catalog' ? '' : x.item + ' '}${x.name} 残り${x.left}${have} ` + (x.want ? `足りない${x.want} | ${buyText(x, x.item === 'catalog')}` : '手持ちで足りる'));
      if ('alt' in x) {
        const a = x.alt;
        lines.push(`  └ 代わりに ${a.item} ${a.name} ${a.per}個で1個ぶん。不足${a.units}個ぶんなら${a.need}個${haveText(a)} ` + (a.want ? `足りない${a.want} | ${buyText(a)}` : '手持ちで足りる') + ' (総計には入れていない)');
      }
    }
  }
  lines.push(`${totalText(d.total)} / 工賃は別に${yen(d.total.fee)}`);
  return lines.join('\n') + '\n' + more;
}

// ---------------------------------------------------------------------------
// GET /api/v1/shops?view=items: 街の棚を品ごとに1行で

export function shelfItemsData(g: Game, dt: Shop, only?: ReadonlySet<number>) {
  const rows = new Map<number, { item: number; name: string; std: number; shops: number; stock: number; cheapest: { shop: number; slot: number; price: number; stock: number }; buyable: boolean }>();
  for (const s of g.shops) {
    if (s.id === dt.id) continue;
    const seen = new Set<number>();
    for (let i = 0; i < s.showcasecount; i++) {
      const no = s.showcase[i];
      const price = s.price[i];
      const stock = no ? s.item[no - 1] ?? 0 : 0;
      if (!no || !(stock > 0) || !(price > 0) || (only && !only.has(no))) continue;
      const here = { shop: s.id, slot: i + 1, price, stock };
      const r = rows.get(no);
      if (!r) rows.set(no, { item: no, name: g.items[no].name, std: g.items[no].price, shops: 1, stock, cheapest: here, buyable: !g.itemFlag(no, 'nobuy') });
      else {
        // 同じ店の2つの棚は在庫が共通なので、店の数と在庫は1回だけ数える
        if (!seen.has(no)) {
          r.shops++;
          r.stock += stock;
        }
        if (price < r.cheapest.price) r.cheapest = here;
      }
      seen.add(no);
    }
  }
  return [...rows.values()].sort((a, b) => a.item - b.item);
}

export function shelfItemsText(d: ReturnType<typeof shelfItemsData>): string {
  const lines = ['# 品番 名前 標準 店の数 在庫の合計 最安の棚 (店id-棚番号@単価x在庫)。その品を買える所を全部見るのは GET /api/v1/find?item=品番'];
  for (const x of d) lines.push(`${x.item} ${x.name} ${x.std} ${x.shops}店 計${x.stock} ${x.cheapest.shop}-${x.cheapest.slot}@${x.cheapest.price}x${x.cheapest.stock}${x.buyable ? '' : ' 購入不可'}`);
  return lines.join('\n') + '\n';
}
