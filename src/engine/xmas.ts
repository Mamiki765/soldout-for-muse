// SOLD OUT for Muse — 聖夜の市 (2.3.0、リカさん 2026-12-06。GPT企画書＋共同納品の案)。
// This program is free software under the GNU GPL v2 or later. See LICENSE.
//
// - 毎年 12/1 0時〜12/25 24時 (日本時間) に、日付で開く季節行事。運営の手作業はいらない。
//   開いている間はイベント xmas が world.events に入る (digest のイベント行・市場の入荷はイベントの仕組みのまま)。
// - 季節の品 (160〜168) は維持費0で、終わっても持っていられる。採る・作るは期間中だけ (使い方の前処理 xmas_season)。
// - 共同納品「ミューズ街のクリスマスツリー」: 街が買い手。段ごとに決まった品を、営業中の店の数に比例した数だけ集める。
//   納めた店は標準価格で代金を受け取る (普段の売上税はかかる)。1セットごとに運ぶ手間がかかり、回数の上限はない (2.6.1、前は1店1日1セット)。店の買い取り募集の枠・回数は使わない。
//   段がそろうと営業中の全店にタイムシガレット、全段そろうと記念の飾り家具。順位は出さない。届かなくても罰はない。
// - 季節の品を棚に並べると、期間中だけ人気が少し上がる (何種類・何個並べても1つ分)。

import xmasRaw from '../data/xmas.json' with { type: 'json' };
import { CATALOG } from '../data/catalog.js';
import { doorTime } from '../home/fixed.js';
import { GameError, type Game } from './game.js';
import { assertNotKept } from './keep.js';
import { addItemSub } from './scripts.js';
import type { Shop } from './types.js';

export const XMAS_EVENT = 'xmas';
/** 開く期間 (日本時間)。月は1〜12、終わりの日はその日の24時まで */
export const XMAS_SEASON = { fromMonth: 12, fromDay: 1, toMonth: 12, toDay: 25 } as const;
/** 季節の品 (維持費0、終わっても残る) */
export const XMAS_ITEMS: readonly number[] = Object.freeze([160, 161, 162, 163, 164, 165, 166, 167, 168]);
/** 棚に並べると人気が少し上がる完成品 */
export const XMAS_DISPLAY_ITEMS: readonly number[] = Object.freeze([163, 164, 165, 166, 167, 168]);
/** 人気の上がり方: ナユタの首飾り (1日で 1000 = 10%) のこの割合 */
export const XMAS_DISPLAY_RATE = 0.25;

const JST = 9 * 3600;

interface XmasFile {
  name: string;
  cigarette_item: number;
  cigarettes: number;
  daily_share: number;
  gift: string;
  eve_gift: string;
  eve_day: number;
  stages: { name: string; items: [number, number][] }[];
}
const DATA = xmasRaw as unknown as XmasFile;
export const XMAS_TREE_NAME = DATA.name;
export const XMAS_GIFT = DATA.gift;
/** 1店が1日に1品を納められる、目標に対する割合 (2.6.1) */
export const XMAS_DAILY_SHARE = DATA.daily_share;
/** 12月の eve_day (日本時間0時) に、その時の全店に配る飾り家具 (2.4.0、リカさん 12/06) */
export const XMAS_EVE_GIFT = DATA.eve_gift;
export const XMAS_EVE_DAY = DATA.eve_day;
export const XMAS_STAGES = DATA.stages;

export interface XmasState {
  /** 何年の行事か (日本時間の年) */
  year: number;
  /** いまの段 (0 から。XMAS_STAGES.length なら全段そろった) */
  stage: number;
  /** いまの段の目標 (段が始まったときの営業中の店の数で決める。途中で店が増減しても変えない) */
  target: Record<number, number>;
  /** いまの段で届いた数 */
  got: Record<number, number>;
  /** 納めた店 (今年の、どの段でも)。順位は出さず、名前を並べるだけ */
  by: number[];
  /** 店ごとに最後に納めた日 (日本時間の日の番号) */
  day: Record<number, number>;
  /** 店ごとの、今日 (day の日) この段で納めた数 (品番→数)。日か段が変わると数え直す (2.6.1) */
  mine?: Record<number, { stage: number; day: number; got: Record<number, number> }>;
  /** 今年のイブの贈り物を配ったか (2.4.0) */
  eve?: boolean;
}

/** 日本時間の日の番号 (1970-01-01 = 0) */
export function jstDay(t: number): number {
  return Math.floor((t + JST) / 86400);
}

/** t の年の期間 [開始, 終わり) (UNIX秒) と、その年 */
export function xmasWindow(t: number): { year: number; start: number; end: number } {
  const year = new Date((t + JST) * 1000).getUTCFullYear();
  const s = XMAS_SEASON;
  const start = Date.UTC(year, s.fromMonth - 1, s.fromDay) / 1000 - JST;
  const end = Date.UTC(year, s.toMonth - 1, s.toDay + 1) / 1000 - JST;
  return { year, start, end };
}

export function inXmasSeason(t: number): boolean {
  const w = xmasWindow(t);
  return t >= w.start && t < w.end;
}

/** 聖夜の市が開いているか (イベントが入っているか) */
export function xmasOpen(g: Game): boolean {
  return XMAS_EVENT in g.world.events;
}

/**
 * 街の計算の区切りごとに呼ぶ (turn.ts のイベント開始の前)。期間に入っていて、まだ開いていなければ開く。
 * 終わりはイベントの終わりの時刻 (= 期間の終わり) で、普段のイベントと同じく消える。
 */
export function openXmasSeason(g: Game, at: number): void {
  const w = g.world;
  if (XMAS_EVENT in w.events || !inXmasSeason(at)) return;
  const win = xmasWindow(at);
  w.events[XMAS_EVENT] = win.end;
  if (w.xmas?.year !== win.year) w.xmas = newState(g, win.year);
  g.writeLog(2, 0, 0, '街に聖夜の市が立ちました (12/25まで)。季節の行き先・作り方と、' + XMAS_TREE_NAME + 'への納品 (GET /api/v1/xmas) があります');
}

/** イブ (12月 XMAS_EVE_DAY 日 日本時間0時) を過ぎていて、今年まだなら、いまある全店に飾り家具を配る。
 *  行事の期間中だけ。配るのは保存側 (g.homeGifts、持っている店主は飛ばす) */
export function giveXmasEve(g: Game, at: number): void {
  if (!(XMAS_EVENT in g.world.events) || !inXmasSeason(at)) return;
  const win = xmasWindow(at);
  const eve = Date.UTC(win.year, 11, XMAS_EVE_DAY) / 1000 - JST;
  if (at < eve) return;
  const st = state(g);
  if (st.eve) return;
  st.eve = true;
  const recipients = g.allShops.filter((s) => s.status).map((s) => s.id);
  g.homeGifts.push({ design: XMAS_EVE_GIFT, shops: recipients });
  g.writeLog(2, 0, 0, '聖夜の贈り物として、街のすべての店主の部屋にケーキが届きました');
}

function newState(g: Game, year: number): XmasState {
  const st: XmasState = { year, stage: 0, target: {}, got: {}, by: [], day: {} };
  setTargets(g, st);
  return st;
}

/** 段の目標を、いま営業中の店の数から決める */
function setTargets(g: Game, st: XmasState): void {
  st.target = {};
  st.got = {};
  const stage = XMAS_STAGES[st.stage];
  if (!stage) return;
  const shops = Math.max(1, g.shops.length);
  for (const [no, per] of stage.items) st.target[no] = Math.max(1, Math.ceil(per * shops));
}

function state(g: Game): XmasState {
  const year = xmasWindow(g.now).year;
  if (g.world.xmas?.year !== year) g.world.xmas = newState(g, year);
  return g.world.xmas!;
}

export interface XmasLine {
  item: number;
  count: number;
}

/** 納品の結果。全段そろったら gift = true (記念の飾り家具は呼んだ側 (店主の家) で配る) */
export interface XmasDeliverResult {
  msgs: string[];
  /** この納品で全段そろった */
  gift: boolean;
}

/** 1店が1日に1品を納められる数 = 目標の daily_share (切り上げ、1以上)。2.6.1 リカさん 12/07 */
export function xmasDailyMax(target: number): number {
  return Math.max(1, Math.ceil(target * DATA.daily_share));
}

/** 今日この段でこの店が納めた数 (品番→数) */
function mineToday(st: XmasState, shopId: number, day: number): Record<number, number> {
  const m = st.mine?.[shopId];
  return m && m.stage === st.stage && m.day === day ? m.got : {};
}

/** ツリーへ納める (回数の上限なし、1品は1日に目標の2割まで。2.6.1 リカさん 12/07)。lines は同じ段の品 */
export function deliverXmas(g: Game, dt: Shop, lines: XmasLine[]): XmasDeliverResult {
  if (!xmasOpen(g)) throw new GameError('聖夜の市の期間 (毎年12/1〜12/25) ではありません');
  const st = state(g);
  if (st.stage >= XMAS_STAGES.length) throw new GameError(`${XMAS_TREE_NAME}はもう全部の飾りがそろいました。ありがとうございました`);
  const today = jstDay(g.now);
  const mine = mineToday(st, dt.id, today);
  if (!lines.length) throw new GameError('items に [{"item":品番,"count":数}] を入れてください');
  const seen = new Set<number>();
  const take: [number, number][] = [];
  for (const line of lines) {
    const no = Math.trunc(line.item);
    if (seen.has(no)) throw new GameError(`品番${no}が2回入っています`);
    seen.add(no);
    const item = g.items[no];
    const target = st.target[no];
    if (!item?.code || target === undefined) throw new GameError(`${item?.code ? item.name : '品番' + no}は今の段 (${XMAS_STAGES[st.stage].name}) では集めていません。GET /api/v1/xmas で今の段の品を見られます`);
    let num = Math.trunc(line.count);
    if (!(num >= 1)) throw new GameError(`${item.name}: 数量を指定してください`);
    const left = target - (st.got[no] ?? 0);
    if (left <= 0) throw new GameError(`${item.name}はこの段ではもう集まりました`);
    if (num > left) num = left;
    const dailyLeft = xmasDailyMax(target) - (mine[no] ?? 0);
    if (dailyLeft <= 0) throw new GameError(`${item.name}は今日はもう納められません (1店が1日に納められるのは目標の${Math.round(DATA.daily_share * 100)}%、${xmasDailyMax(target)}${item.scale}まで。日本時間の0時に戻ります)`);
    if (num > dailyLeft) num = dailyLeft;
    assertNotKept(g, dt, no, '納品する');
    const have = dt.item[no - 1];
    if (have < num) throw new GameError(`${item.name}の在庫が足りません (在庫${have})`);
    take.push([no, num]);
  }
  // ツリーまで運ぶ手間は、棚に1回並べるのと同じ (1セットで1回)
  g.useTime(doorTime(dt, CATALOG.timeEditShowcase));
  const msgs: string[] = [];
  const parts: string[] = [];
  let total = 0;
  let taxSum = 0;
  for (const [no, num] of take) {
    const item = g.items[no];
    const amount = num * item.price;
    const [, tax] = g.saleTax(no, num, amount, g.userTaxRate(dt));
    dt.item[no - 1] -= num;
    dt.itemtoday[no] = (dt.itemtoday[no] ?? 0) + num;
    dt.moneystock += amount - tax;
    dt.saletoday += amount;
    g.recordSaleTax(dt, tax, amount);
    st.got[no] = (st.got[no] ?? 0) + num;
    mine[no] = (mine[no] ?? 0) + num;
    total += amount;
    taxSum += tax;
    parts.push(`${item.name}${num}${item.scale}`);
  }
  st.day[dt.id] = today;
  (st.mine ??= {})[dt.id] = { stage: st.stage, day: today, got: mine };
  if (!st.by.includes(dt.id)) st.by.push(dt.id);
  const msg = `${XMAS_TREE_NAME}に${parts.join('・')}を納めました (代金￥${total}、税￥${taxSum})`;
  // 結果の文には、受け取り先と、募集の納品のお礼 (ハッカ) とは別枠であることを添える (ログは短いまま)
  msgs.push(msg.replace(/\)$/, '、入金庫へ)') + '。街が買い手の納品なので、買い取り募集の納品のお礼 (ハッカ) の対象外です');
  g.writeLog(0, dt.id, 0, msg);

  let gift = false;
  if (Object.keys(st.target).every((k) => (st.got[Number(k)] ?? 0) >= st.target[Number(k)])) {
    msgs.push(...finishStage(g, st));
    gift = st.stage >= XMAS_STAGES.length;
  }
  return { msgs, gift };
}

/** 段がそろった: 営業中の全店にタイムシガレット、次の段へ */
function finishStage(g: Game, st: XmasState): string[] {
  const done = XMAS_STAGES[st.stage];
  const cig = DATA.cigarette_item;
  for (const s of g.shops) {
    const n = addItemSub(g, s, cig, DATA.cigarettes);
    g.writeLog(0, s.id, 0, n > 0
      ? `${XMAS_TREE_NAME}の「${done.name}」がそろいました。お礼に${g.items[cig].name}を${n}本受け取りました`
      : `${XMAS_TREE_NAME}の「${done.name}」がそろいました (${g.items[cig].name}は所持上限で受け取れませんでした)`);
  }
  st.stage += 1;
  setTargets(g, st);
  const last = st.stage >= XMAS_STAGES.length;
  const msg = last
    ? `${XMAS_TREE_NAME}の飾りが全部そろいました。営業中の全店に${g.items[cig].name}${DATA.cigarettes}本と、記念の飾り家具が届きます`
    : `${XMAS_TREE_NAME}の「${done.name}」がそろいました (営業中の全店に${g.items[cig].name}${DATA.cigarettes}本)。次は「${XMAS_STAGES[st.stage].name}」`;
  g.writeLog(2, 0, 0, msg);
  return [msg];
}

/** GET /api/v1/xmas の中身 */
/** dt なし (観戦トップ) なら、手持ち・今日納めたかは出さない */
export function xmasData(g: Game, dt?: Shop) {
  const open = xmasOpen(g);
  const win = xmasWindow(g.now);
  const st = g.world.xmas?.year === win.year ? g.world.xmas : undefined;
  const stage = st && st.stage < XMAS_STAGES.length ? XMAS_STAGES[st.stage] : undefined;
  const nextStart = g.now < win.start ? win.start : xmasWindow(win.end + 86400 * 300).start;
  return {
    name: XMAS_TREE_NAME,
    open,
    starts_at: open ? win.start : nextStart,
    ends_at: open ? win.end : xmasWindow(nextStart).end,
    stages: XMAS_STAGES.length,
    done: st ? Math.min(st.stage, XMAS_STAGES.length) : 0,
    stage: stage && st
      ? {
          no: st.stage + 1,
          name: stage.name,
          items: stage.items.map(([no]) => {
            const target = st.target[no] ?? 0;
            const got = Math.min(target, st.got[no] ?? 0);
            const daily_max = xmasDailyMax(target);
            const today_left = dt ? Math.max(0, Math.min(target - got, daily_max - (mineToday(st, dt.id, jstDay(g.now))[no] ?? 0))) : undefined;
            return { item: no, name: g.items[no].name, price: g.items[no].price, target, got, left: target - got, daily_max, today_left, have: dt ? dt.item[no - 1] : undefined };
          }),
        }
      : null,
    delivered_today: !!st && !!dt && st.day[dt.id] === jstDay(g.now),
    reward: { cigarette: g.items[DATA.cigarette_item].name, per_stage: DATA.cigarettes, gift: XMAS_GIFT },
    shops: st ? st.by.map((id) => g.shopById(id)?.shopname).filter((x): x is string => !!x) : [],
  };
}

/** 納めると何がもらえるか (店主向けの一言、2.4.1 のあと) */
export function xmasRewardLine(d: ReturnType<typeof xmasData>): string {
  return `納めた店: 標準価格の代金が入金庫に (売上税あり)。段がそろうと営業中の全店に${d.reward.cigarette}${d.reward.per_stage}本 (納めていない店にも)、全段そろうと全店に記念の飾り家具。買い取り募集の納品のお礼 (ハッカ) の対象外`;
}

export function xmasText(d: ReturnType<typeof xmasData>): string {
  const day = (t: number) => {
    const x = new Date((t + JST) * 1000);
    return `${x.getUTCMonth() + 1}/${x.getUTCDate()}`;
  };
  const lines = [`${d.name} (聖夜の市 ${day(d.starts_at)}〜${day(d.ends_at - 1)}、${d.open ? '開催中' : 'お休み中'})`];
  if (d.open) {
    lines.push(`飾り ${d.done}/${d.stages}段`);
    if (d.stage) {
      lines.push(`今の段 ${d.stage.no}「${d.stage.name}」: ` + d.stage.items.map((x) => `${x.name}(品番${x.item}) ${x.got}/${x.target} 残り${x.left} 今日あと${x.today_left ?? '-'} [手持ち${x.have ?? '-'}]`).join('、'));
      lines.push('納め方: POST /api/v1/actions {"type":"xmas","items":[{"item":品番,"count":数}]} (回数は何回でも、1品は1店1日に目標の' + Math.round(DATA.daily_share * 100) + '%まで。1セットごとに運ぶ手間、標準価格で買い取り・売上税あり)' + (d.delivered_today ? ' / 今日も納めました' : ''));
    } else lines.push('全部の飾りがそろいました。ありがとうございました');
    lines.push(xmasRewardLine(d));
    if (d.shops.length) lines.push('飾った店: ' + d.shops.join('、'));
  }
  return lines.join('\n') + '\n';
}

/** 棚に季節の完成品を標準価格以下で並べているか (人気の補正の対象) */
function showsXmas(g: Game, dt: Shop): boolean {
  for (let i = 0; i < dt.showcasecount; i++) {
    const no = dt.showcase[i];
    if (no && XMAS_DISPLAY_ITEMS.includes(no) && dt.item[no - 1] > 0 && dt.price[i] <= g.items[no].price) return true;
  }
  return false;
}

/**
 * 季節の品を棚に並べている店の人気を少し上げる (クリスマスツリー 163 の functurn で、区切りごとに1回呼ばれる)。
 * 期間外は何もしない。上がり方はナユタの首飾りの XMAS_DISPLAY_RATE 倍、何種類並べても1つ分
 */
export function xmasDisplayTurn(g: Game, timespan: number): void {
  if (!xmasOpen(g)) return;
  let up = (timespan / 86.4) * XMAS_DISPLAY_RATE;
  up = up < 1 ? (g.rand(1) < up ? 1 : 0) : Math.trunc(up);
  if (!up) return;
  for (const dt of g.shops) {
    if (!showsXmas(g, dt)) continue;
    dt.rank = Math.min(10000, dt.rank + up);
  }
}
