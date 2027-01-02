// SOLD OUT for Muse — お正月の納品「新春大商い祭　〜もちもち福袋大作戦〜」とお年玉減税 (2.28.0、リカさん 2026-12-29)。原作にない追加機能。
// This program is free software under the GNU GPL v2 or later. See LICENSE.
//
// - 日付で開く (src/data/newyear.json の starts_on から days 日)。運営の手作業はいらない。
// - 街が買い手。職ごとの品を、ふだんの標準価格の pay_percent % で買い取る (普段の売上税はかかる)。品ごとの目標も量の上限もなく、街全体の合計だけを見る。
//   値段は、値上がりイベントに左右されないふだんの標準価格で数える (イベントの前の値段で棚に残っている品を買って納めるだけで儲かるのを防ぐ)。
// - お年玉減税は同じ日に始まる。税率は売れた瞬間に決まるので、決算を待たずに始まり、終わる。
//   合計が目標に届くと、減税の終わりが days_cleared 日目まで延びる。達成したあとも、納品は終わりの日まで続く。

import { BASE_ITEMS, CATALOG, EVENTS } from '../data/catalog.js';
import { doorTime } from '../home/fixed.js';
import { GameError, type Game } from './game.js';
import { SALE_TAX_YEN_PER_PERCENT } from './jobs.js';
import { assertNotKept } from './keep.js';
import {
  NEWYEAR, NEWYEAR_EVENT, NEWYEAR_ITEMS, NEWYEAR_TAX_EVENT, NEWYEAR_TIMES, lastDay, newyearPoints, newyearState, newyearTaxEnd, newyearTease, taxStepWords, type NewyearState,
} from './newyear-state.js';
import type { Shop } from './types.js';

export const NEWYEAR_HOW = '納め方: POST /api/v1/actions {"type":"newyear","items":[{"item":品番,"count":数}]} (何種類でも、何回でも)';
const TIMES_WORDS = `${NEWYEAR.pay_percent / 100}倍`;
const fmt = (n: number) => n.toLocaleString('en-US');

export function newyearOpen(g: Game): boolean {
  return NEWYEAR_EVENT in g.world.events;
}
export function newyearTaxOpen(g: Game): boolean {
  return NEWYEAR_TAX_EVENT in g.world.events;
}

/** 街の計算の区切り (時刻 at) ごとに呼ぶ (turn.ts)。終わりの時刻になっていれば閉じ、期間に入っていてまだ開いていなければ開く */
export function switchNewyear(g: Game, at: number): void {
  const w = g.world;
  for (const code of [NEWYEAR_EVENT, NEWYEAR_TAX_EVENT]) {
    if (!(code in w.events) || at < w.events[code]) continue;
    delete w.events[code];
    const msg = EVENTS.get(code)?.endmsg;
    if (msg) g.writeLog(2, 0, 0, msg);
  }
  const t = NEWYEAR_TIMES;
  if (at < t.start) return;
  if (!(NEWYEAR_EVENT in w.events) && at < t.end) {
    w.events[NEWYEAR_EVENT] = t.end;
    state(g);
    g.writeLog(2, 0, 0, `お正月の納品「${NEWYEAR.name}」が始まりました (${lastDay(t.end)}まで)。どの職の品も、街がふだんの標準価格の${TIMES_WORDS}で買い取ります。みんなで目標に届くと${NEWYEAR.tax.name}が${lastDay(t.taxEndCleared)}まで延びます (GET /api/v1/newyear)`);
  }
  const taxEnd = newyearTaxEnd(w);
  if (!(NEWYEAR_TAX_EVENT in w.events) && at < taxEnd) {
    w.events[NEWYEAR_TAX_EVENT] = taxEnd;
    g.writeLog(2, 0, 0, `${NEWYEAR.tax.name}が始まりました (${lastDay(taxEnd)}まで)。基本の売上税率が、${taxStepWords(SALE_TAX_YEN_PER_PERCENT)}から${taxStepWords(NEWYEAR.tax.yen_per_percent)}に軽くなります`);
  }
}

function state(g: Game): NewyearState {
  return newyearState(g.world) ?? (g.world.newyear = { start: NEWYEAR.starts_on, total: 0, by: {} });
}

/** 新春大商い祭に納める */
export function deliverNewyear(g: Game, dt: Shop, lines: { item: number; count: number }[]): string[] {
  // 街の計算は数分おきなので、終わりの時刻は時計でも確かめる
  if (!newyearOpen(g) || g.now >= NEWYEAR_TIMES.end) throw new GameError(`お正月の納品の期間 (${lastDay(NEWYEAR_TIMES.start + 1)}〜${lastDay(NEWYEAR_TIMES.end)}) ではありません`);
  if (!lines.length) throw new GameError('items に [{"item":品番,"count":数}] を入れてください');
  const seen = new Set<number>();
  const take: [number, number][] = [];
  for (const line of lines) {
    const no = Math.trunc(line.item);
    if (seen.has(no)) throw new GameError(`品番${no}が2回入っています`);
    seen.add(no);
    const item = g.items[no];
    if (!item?.code || !NEWYEAR_ITEMS.includes(no)) {
      throw new GameError(`${item?.code ? item.name : '品番' + no}は${NEWYEAR.name}では集めていません。GET /api/v1/newyear で納められる品を見られます`);
    }
    const num = Math.trunc(line.count);
    if (!(num >= 1)) throw new GameError(`${item.name}: 数量を指定してください`);
    assertNotKept(g, dt, no, '納品する');
    const have = dt.item[no - 1];
    if (have < num) throw new GameError(`${item.name}の在庫が足りません (在庫${have})`);
    take.push([no, num]);
  }
  // 運ぶ手間は、棚に1回並べるのと同じ (1セットで1回、聖夜の市と同じ)
  g.useTime(doorTime(dt, CATALOG.timeEditShowcase));
  const st = state(g);
  const parts: string[] = [];
  let total = 0;
  let taxSum = 0;
  let given = 0;
  for (const [no, num] of take) {
    const amount = payFor(no, num);
    const tax = g.bookSale(dt, no, num, amount);
    given += num * BASE_ITEMS[no].price;
    total += amount;
    taxSum += tax;
    parts.push(`${g.items[no].name}${num}${g.items[no].scale}`);
  }
  const before = newyearPoints(st.total);
  st.total += given;
  st.by[dt.id] = (st.by[dt.id] ?? 0) + given;
  const msg = `${NEWYEAR.name}に${parts.join('・')}を納めました (代金￥${total}、税￥${taxSum}、入金庫へ)。+${fmt(newyearPoints(st.total) - before)}pt (街のポイント${fmt(newyearPoints(st.total))}/${fmt(newyearPoints(NEWYEAR.target_yen))}pt、自分の店${fmt(newyearPoints(st.by[dt.id]))}pt)`;
  g.writeLog(0, dt.id, 0, msg);
  const msgs = [msg];
  if (st.cleared === undefined && st.total >= NEWYEAR.target_yen) {
    st.cleared = g.now;
    g.world.events[NEWYEAR_TAX_EVENT] = newyearTaxEnd(g.world);
    const done = `${NEWYEAR.name}の目標を達成しました。${NEWYEAR.tax.name}が${lastDay(NEWYEAR_TIMES.taxEndCleared)}まで続きます。納品は${lastDay(NEWYEAR_TIMES.end)}まで、同じ${TIMES_WORDS}で受け付けます`;
    g.writeLog(2, 0, 0, done);
    msgs.push(done);
  }
  return msgs;
}

/** 街が払う代金 (ふだんの標準価格 × 数 × pay_percent %、切り捨て) */
function payFor(no: number, num: number): number {
  return Math.floor((num * BASE_ITEMS[no].price * NEWYEAR.pay_percent) / 100);
}

/** GET /api/v1/newyear の中身。dt なし (観戦トップ) なら手持ち・自分の店の分は出さない */
export function newyearData(g: Game, dt?: Shop) {
  const st = newyearState(g.world);
  const t = NEWYEAR_TIMES;
  return {
    name: NEWYEAR.name,
    open: newyearOpen(g) && g.now < t.end,
    starts_at: t.start,
    ends_at: t.end,
    pay_percent: NEWYEAR.pay_percent,
    point_yen: NEWYEAR.point_yen,
    points: newyearPoints(st?.total ?? 0),
    target_points: newyearPoints(NEWYEAR.target_yen),
    cleared: st?.cleared !== undefined,
    my_points: dt ? newyearPoints(st?.by[dt.id] ?? 0) : undefined,
    tax: {
      name: NEWYEAR.tax.name,
      open: newyearTaxOpen(g),
      ends_at: newyearTaxEnd(g.world),
      ends_at_cleared: t.taxEndCleared,
      yen_per_percent: NEWYEAR.tax.yen_per_percent,
      usual_yen_per_percent: SALE_TAX_YEN_PER_PERCENT,
    },
    jobs: Object.entries(NEWYEAR.jobs).map(([job, items]) => ({
      job,
      name: CATALOG.jobTypes[job],
      items: items.map((no) => ({ item: no, name: g.items[no].name, pay: payFor(no, 1), have: dt ? dt.item[no - 1] : undefined })),
    })),
    shops: st ? Object.keys(st.by).map((id) => g.shopById(Number(id))?.shopname).filter((x): x is string => !!x) : [],
  };
}
export type NewyearData = ReturnType<typeof newyearData>;

/** 今の様子の1行 */
export function newyearLine(d: NewyearData): string {
  return `街のポイント${fmt(d.points)}/${fmt(d.target_points)}pt${d.cleared ? ' 達成！' : ''}${d.my_points !== undefined ? ` (自分の店${fmt(d.my_points)}pt)` : ''}`;
}

/** 匂わせの1行。納品を受け付けている間だけ出す */
export function newyearTeaseLine(g: Game): string | undefined {
  return newyearOpen(g) && g.now < NEWYEAR_TIMES.end ? newyearTease(g.world) : undefined;
}

/** 減税の1行 */
export function newyearTaxLine(d: NewyearData): string {
  return `${d.tax.name} ${lastDay(d.tax.ends_at)}まで${d.open && !d.cleared ? ` (目標に届くと${lastDay(d.tax.ends_at_cleared)}まで)` : ''}: 基本の売上税率が${taxStepWords(d.tax.yen_per_percent)} (いつもは${taxStepWords(d.tax.usual_yen_per_percent)})`;
}

/** 納めると何がもらえるか */
export function newyearReward(d: NewyearData): string {
  return `納めた店: ふだんの標準価格の${d.pay_percent / 100}倍の代金が入金庫に (売上税あり、量の上限なし)。街全体で目標に届くと、全店の${d.tax.name}が${lastDay(d.tax.ends_at_cleared)}まで延びる。買い取り募集の納品のお礼 (いいね) の対象外`;
}

export function newyearText(d: NewyearData, tease?: string): string {
  const lines = [`${d.name} (お正月の納品 ${lastDay(d.starts_at + 1)}〜${lastDay(d.ends_at)}、${d.open ? '開催中' : 'お休み中'})`];
  if (d.open || d.points) lines.push(`${newyearLine(d)} (標準価格${d.point_yen}円ぶんで1pt)`);
  if (tease) lines.push(tease);
  if (d.tax.open) lines.push(newyearTaxLine(d));
  lines.push('納められる品 (@は1個の買い取り値。職は目安で、どの店でもどれでも納められる):');
  for (const j of d.jobs) lines.push(`${j.name}: ` + j.items.map((i) => `${i.name}(品番${i.item})@${i.pay}${i.have ? ` 手持ち${i.have}` : ''}`).join('、'));
  if (d.open) lines.push(NEWYEAR_HOW);
  lines.push(newyearReward(d));
  if (d.shops.length) lines.push('納めた店: ' + d.shops.join(' / '));
  return lines.join('\n');
}
