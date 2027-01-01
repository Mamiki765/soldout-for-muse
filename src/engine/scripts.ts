// SOLD OUT for Muse — 商品データに埋め込まれていた Perl のコード (@@FUNC*, _local_) の移植。
// 原作 inc-item-data.cgi の該当箇所をそのまま TypeScript にしたもの。
// 商品データの JSON には元の Perl コードも残してある (local_func など) ので、突き合わせに使える。
// Copyright (C) 2001-2004 MUTOYS (original), SOLD OUT for Muse contributors (port)
// This program is free software under the GNU GPL v2 or later. See LICENSE.

import { rank, shelfCost } from '../home/fixed.js';
import { CATALOG, itemNoByName } from '../data/catalog.js';
import type { Game, RtItem } from './game.js';
import { lotteryResultText } from './lottery.js';
import { shownPeople, type LotteryResult, type Shop } from './types.js';
import { formatHms, itemUseTime, type RtUse } from './use.js';

import { giveJobGift } from './campaign.js';
import { BLOCKED_ENDS, pickText, ROBBERY_INTROS, SHOPLIFT_INTROS } from './crime-texts.js';
import { HANDY, JOB_PARENT } from './jobs.js';
import { joblvName } from './joblv.js';
import { xmasDisplayTurn, xmasOpen } from './xmas.js';
import { XMAS_GLOW_EVENT, glowStrength } from './xmas-glow.js';

/** 1.0.0 の飼い葉桶 (干し草を与えて搾るの牛乳が 頭数×1本 増える) */
const TROUGH = 131;

// ---------------------------------------------------------------------------
// package item の補助関数 (原作 inc/inc-item.cgi)

/** item::UseItem($itemno,$count,$msg): 商品を消費し、結果に記録する */
function itemUseItem(dt: Shop, u: RtUse, itemno: number, count: number, msg: string): void {
  if (dt.item[itemno - 1] < count) count = dt.item[itemno - 1];
  dt.item[itemno - 1] -= count;
  u.result.useitem.push({ item_no: itemno, count });
  u.result.usemsg.push(msg);
}

/** item::AddItemSub */
export function addItemSub(g: Game, dt: Shop, itemno: number, count: number): number {
  const limit = g.items[itemno].limit;
  if (limit < dt.item[itemno - 1] + count) count = limit - dt.item[itemno - 1];
  dt.item[itemno - 1] += count;
  return count;
}

/** 搾った牛乳を持ちきれずに捨てた本数の文 */
const milkLostText = (n: number): string => '持てる上限で' + n + '本は捨てました';

/** item::AddItem($itemno,$count,$msg) */
function itemAddItem(g: Game, dt: Shop, u: RtUse, itemno: number, count: number, msg: string): void {
  count = addItemSub(g, dt, itemno, count);
  u.result.additem.push({ item_no: itemno, count });
  u.result.addmsg.push(msg);
}

/** item::WriteLog / event::WriteLog ($mode,$from,$msg)。news: Muse がやった万引き・悪い噂の結果。段 3 や NPC と同じ文でも、街の噂として酒場に流す (1.8.0) */
function log(g: Game, mode: number, from: number, msg: string, news?: boolean): void {
  g.writeLog(mode, from, 0, msg, news);
}

/** 盗まれた・手に入れた品の並び「革の鎧3個・銅の剣1本」(2.12.1、被害を当たった店の明細にも残す) */
function itemsText(g: Game, list: [number, number][]): string {
  const sum = new Map<number, number>();
  for (const [no, n] of list) if (n > 0) sum.set(no, (sum.get(no) ?? 0) + n);
  return [...sum].map(([no, n]) => `${g.items[no].name}${n}${g.items[no].scale}`).join('・');
}

/**
 * 店 dt の棚の品を1棚ごとに 1/part ずつ持ち去る (万引き・強盗)。持ち去った品と、棚の値段での合計を返す。
 * thief があれば、その店の倉庫に入る分だけ移す
 */
function takeFromShelves(g: Game, dt: Shop, part: number, thief?: Shop): { yen: number; taken: [number, number][] } {
  let yen = 0;
  const taken: [number, number][] = [];
  for (let slot = 0; slot < dt.showcasecount; slot++) {
    const itemno = dt.showcase[slot];
    if (!itemno) continue;
    let cnt = Math.trunc(dt.item[itemno - 1] / part);
    if (thief && thief.item[itemno - 1] + cnt > g.items[itemno].limit) cnt = g.items[itemno].limit - thief.item[itemno - 1];
    dt.item[itemno - 1] -= cnt;
    if (thief) thief.item[itemno - 1] += cnt;
    yen += cnt * dt.price[slot];
    taken.push([itemno, cnt]);
  }
  return { yen, taken };
}

function capRank(dt: Shop): void {
  if (dt.rank > 10000) dt.rank = 10000;
}

/** 本の寿命 (傷みの平均を1とした割合) の幅。1.1.0 */
export const BOOK_LIFE_MIN = 0.7;
export const BOOK_LIFE_MAX = 1.3;

/**
 * 本・地図・牛・桶・ナユタの首飾り (1.9.0) の耐久の表示 (100〜0%)。新品が100%、寿命のいちばん短い場合 (BOOK_LIFE_MIN) に届くと0%。
 * 0%になるまでは壊れず、0%のあとはいつ壊れてもおかしくない (寿命の幅そのものは見せない。リカさん案)
 */
export function bookDurability(dt: Shop, itemno: number): number | undefined {
  const w = dt.bookwear?.[itemno];
  return w ? Math.min(100, Math.max(0, Math.ceil((1 - w[0] / BOOK_LIFE_MIN) * 100 - 1e-9))) : undefined;
}

/** 結果に出す1行「薬調合入門の耐久: 46%」。0%なら「いつ壊れてもおかしくない」を添える */
export function durabilityLine(g: Game, dt: Shop, itemno: number, label: string, zero: string): string {
  const d = bookDurability(dt, itemno) ?? 100;
  return `${g.items[itemno].name}の${label}: ${d}%` + (d === 0 ? ` (${zero})` : '');
}

/**
 * 耐久値を wear (平均の寿命=1) だけ減らし、寿命に届いたら true (超えた分は次の1個に持ち越す)。
 * 品物は減らさない (呼び出し側で減らす)。持っている数が0になっても傷みは残す (売って買い直しても新品にならない)。
 * wear=0 で呼ぶと、たまった傷みでもう1個壊れるかだけを見る。
 */
export function wearStep(g: Game, dt: Shop, itemno: number, wear: number): boolean {
  dt.bookwear ??= {};
  const newLife = (): number => BOOK_LIFE_MIN + g.rand(BOOK_LIFE_MAX - BOOK_LIFE_MIN);
  const w = (dt.bookwear[itemno] ??= [0, newLife()]);
  const armor = itemno === 25 || g.items[itemno].functurn ? 0 : rank(dt,'armor');
  w[0] += wear * (100 - 5 * armor) / 100;
  if (w[0] < w[1]) return false;
  w[0] = Math.max(0, w[0] - w[1]);
  w[1] = newLife();
  return true;
}

/**
 * 品 itemno を have 個持つ店で wear だけ傷ませ、寿命に届いた個数を返す (品物は減らさない)。
 * まとめて傷ませると続けて何個も尽きることがあるので、たまった傷みが無くなるまで数える
 */
function wearOut(g: Game, dt: Shop, itemno: number, wear: number, have: number): number {
  if (!(have > 0) || !wearStep(g, dt, itemno, wear)) return 0;
  let lost = 1;
  while (lost < have && wearStep(g, dt, itemno, 0)) lost++;
  return lost;
}

/** 1回に1セット (1往復) だけ使ったときに耐久の行へ添える一言 (1.8.2)。置き場の本・地図 (作業に使う本) は何セットまとめても傷むのは1回分 */
export const BATCH_WEAR_TIP = 'count で回数をまとめると、何回分でも傷むのは1回分。1回ずつ送ると毎回傷みます';
/** 材料欄の道具の本 (lostbooktool の params[1]) の耐久の行に添える一言 (2.12.2)。置き場の本と違い、まとめてもセット数に応じて傷む */
export const TOOL_WEAR_TIP = 'この本は材料欄の道具なので、まとめてもセット数に応じて傷みます';

/** 本・地図を wear だけ傷め、寿命に届いたら1冊破棄する。結果に耐久の%を出す。tip は耐久の行に添える一言 */
function addBookWear(g: Game, dt: Shop, u: RtUse, itemno: number, wear: number, tip = ''): string {
  if (!(wear > 0) || !(dt.item[itemno - 1] > 0)) return '';
  const name = g.items[itemno].name;
  if (wearStep(g, dt, itemno, wear)) itemUseItem(dt, u, itemno, 1, name + 'が読めない程ボロボロになりましたので破棄しました');
  return durabilityLine(g, dt, itemno, '耐久', 'いつ壊れてもおかしくない。この%は使っている1個のもので、買い足した分は予備として壊れたあと新品から使います') + (tip ? ` (${tip})` : '');
}

/** 6等 (宝くじの標準価格が戻る) は何枚に1枚か (2.17.0) */
export const LOTTERY_SMALL_ODDS = 10;
const LOTTERY_ROLL_MAX = 6096454;
// 小さい乱数から順に1〜6等。6等の額は通常くじの標準価格。
const LOTTERY_TIERS = [[1, 1000000000], [6, 150000000], [216, 5000000], [10000, 100000], [152411, 10000]] as const;

export function lotteryRankYen(price: number): number {
  let last = 0;
  let weighted = 0;
  for (const [end, prize] of LOTTERY_TIERS) {
    weighted += (end - last) * prize;
    last = end;
  }
  const expected = weighted / LOTTERY_ROLL_MAX + price / LOTTERY_SMALL_ODDS;
  return Math.max(0, Math.floor(price - expected));
}

/** 抽選される宝くじの品番 (宝くじ・宝くじ（いいね）) */
export const LOTTERY_ITEMS = () => [itemNoByName('宝くじ'), itemNoByName('宝くじ（いいね）')];
const ROBOT = (): number => itemNoByName('店番ロボット');
/** 干し草 (0.6.0) */
const HAY = 115;

// ---------------------------------------------------------------------------
// USE の function (使用したときの効果)

export interface UseFuncContext {
  /** 標的の店 ($DTS) */
  dts: Shop | undefined;
  /** 実行回数 ($count) */
  count: number;
}

export type UseFunc = (g: Game, dt: Shop, u: RtUse, c: UseFuncContext) => string | void;

/** キーは "関数名" (共通関数, @@FUNCITEM) または "商品コード:関数名" (その商品専用の _local_) */
export const USE_FUNCS: Record<string, UseFunc> = {
  // ★本or地図がボロボロになって破棄するという処理
  // 1.1.0: 原作は毎回 rand(1000)<param1 で壊れていたが、運の偏りで続けて壊れることがあったので耐久値制にした。
  // 1回ごとに param1/1000 だけ傷み、寿命 (0.7〜1.3、平均1) に届いたら壊れる。長い目で見た壊れる冊数は原作と同じ。
  // 1.8.2: 1セット (1往復) だけのときは、まとめても傷みは1回分だと耐久の行に添える
  lostbook(g, dt, u, { count }) {
    const itemno = u.itemno;
    return addBookWear(g, dt, u, itemno, Number(u.params[0]) / 1000, count === 1 ? BATCH_WEAR_TIP : '');
  },

  // v0.3.0: 置き場の本のすり切れ (lostbook と同じ) に加え、道具の本 params[1] が1セットごとに params[2]/1000 ですり切れる。
  // 1回の実行で減るのは最大1冊 (まとめて作っても、持っている冊数で作れるセット数が縛られない)
  // 1.1.0: 道具の本も耐久値制。1回の実行で傷むのは、原作の「1回で1冊減る確率」1-(1-p)^セット数 と同じ量
  lostbooktool(g, dt, u, { count }) {
    const lines = [USE_FUNCS.lostbook(g, dt, u, { dts: undefined, count })];
    const tool = Number(u.params[1]);
    const proba = Number(u.params[2]) / 1000;
    // 2.12.2: 置き場の本の「まとめても1回分」と取り違えないよう、道具の本の行には毎回ひとこと添える
    if (tool && dt.item[tool - 1] > 0) lines.push(addBookWear(g, dt, u, tool, 1 - (1 - proba) ** count, TOOL_WEAR_TIP));
    return lines.filter(Boolean).join('<br>');
  },

  // ★人気アップ(汎用) param1 アップポイント / param2 最近の出来事用コメント
  popup(g, dt, u) {
    const up = Math.trunc(Number(u.params[0]) * (2 - dt.rank / 5000));
    dt.rank += up;
    capRank(dt);
    const ret = (u.params[1] ?? '') + '：人気' + Math.trunc(up / 100) + '%アップ';
    log(g, 0, dt.id, ret);
    log(g, 3, 0, dt.shopname + 'が' + (u.params[1] ?? ''));
    return ret;
  },

  // 2.29.0 お年玉ポチ袋: params[0] 円を税なしで資金へ (ココア味は get の行で入る。入りきらないときは USE_CANCEL_CHECKS で開ける前に断る)
  otoshidama(g, dt, u) {
    const yen = Number(u.params[0]);
    const ret = `￥${yen}が` + untaxedWhere(yen, payUntaxed(g, dt, yen)) + ' (非課税)';
    u.result.logmsg = [ret];
    return ret;
  },

  // 資金調達の方法
  'book-work:_local_1'(g, dt, u, { count }) {
    dt.money += Number(u.params[0]) * count;
    const ret = '￥' + Number(u.params[0]) * count + 'ゲット！';
    log(g, 0, dt.id, 'バイトし、' + ret);
    log(g, 3, 0, dt.shopname + 'がバイトしたようです');
    return ret;
  },

  // ミノタウロス♀ 乳を搾る
  'mino:_local_1'(g, dt, u, { count }) {
    // 職レベルの出来高倍率は意図して掛けない (2026-11-23)。
    const p1 = Number(u.params[0]);
    let val = p1 * count;
    val *= dt.item[25 - 1];
    val = Math.trunc(g.rand(val)) + 1;
    const milkBefore = dt.item[26 - 1];
    itemAddItem(g, dt, u, 26, val, 'ミノ牛乳を精製しました');
    const milkLost = val - (dt.item[26 - 1] - milkBefore);
    if (milkLost > 0) u.result.logmsg = [milkLostText(milkLost)];
    // 1.1.0: 原作は1回ごとに p1*p1/1000 で1頭ずつ天に召されていた。本と同じ耐久値制にして、
    // 搾るたびに p1*p1/1000×回数 だけ老い、寿命 (0.7〜1.3) に届くごとに1頭。平均の頭数は原作と同じ
    const useproba = p1 * p1;
    const heads = dt.item[25 - 1];
    const usecount = wearOut(g, dt, 25, (useproba / 1000) * count, heads);
    if (usecount) {
      itemUseItem(dt, u, 25, usecount, g.items[25].name + 'が' + (p1 === 1 ? '寿命' : '過労') + 'で天に召されました');
    }
    // 明細には useItemAction が1行残す (2.23.0 より前は、ここでも書いて2行になっていた)
    const ret = 'ミノ牛乳を' + val + '本精製しました';
    return heads > 0 ? `${ret}<br>${durabilityLine(g, dt, 25, '寿命', 'いつ天に召されてもおかしくない')}` : ret;
  },

  // 干し草を与えて搾る (目安箱 #7、0.6.0 で追加。原作に無い使い方)。干し草は前処理 mino:_local_b2 で頭数ぶん×回数を消費済み。
  // 1回で 頭数×params[0] 〜 頭数×(params[0]+params[1]) 本 (5〜7、平均6)。
  // 1.1.1: 牛は「乳を搾る」と同じく1回ごとに 1/1000 だけ老い、寿命に届くごとに1頭天に召される (前は減らなかった)
  'mino:_local_2'(g, dt, u, { count }) {
    // 飼い葉桶の上乗せを含め、職レベルの出来高倍率は意図して掛けない (2026-11-23)。
    const base = Number(u.params[0]);
    const spread = Number(u.params[1]);
    const n = dt.item[25 - 1] * count;
    // 1.0.0: 飼い葉桶 (131) を持っていると 1回ごとに 頭数×1本 多く出る。1回ごとに10%で桶が1個壊れ、
    // 桶が無くなったあとの回には上乗せしない (まとめて搾っても1回ずつ搾っても同じになるように)
    const heads = dt.item[25 - 1];
    let troughs = dt.item[TROUGH - 1];
    const spreadRoll = Math.trunc(g.rand(spread * n + 1));
    let bonus = 0;
    let broken = 0;
    // 1.1.0: 桶も耐久値制。1回ごとに10%傷み、寿命 (0.7〜1.3) に届いたら1個壊れる。平均の個数は今までと同じ
    const hadTrough = troughs > 0;
    for (let i = 0; i < count && troughs > 0; i++) {
      bonus += heads;
      if (wearStep(g, dt, TROUGH, 0.1)) {
        troughs--;
        broken++;
      }
    }
    const val = base * n + spreadRoll + bonus;
    const got = addItemSub(g, dt, 26, val);
    u.result.additem.push({ item_no: 26, count: got });
    u.result.addmsg.push('ミノ牛乳を精製しました');
    let ret = 'ミノ牛乳を' + val + '本精製しました';
    if (got < val) {
      const lost = milkLostText(val - got);
      ret += ' (' + lost + ')';
      u.result.logmsg = [lost];
    }
    if (broken) {
      itemUseItem(dt, u, TROUGH, broken, g.items[TROUGH].name + 'が壊れました');
      ret += ' (' + g.items[TROUGH].name + 'が' + broken + '個壊れました)';
    }
    const died = wearOut(g, dt, 25, (1 / 1000) * count, heads);
    if (died) itemUseItem(dt, u, 25, died, g.items[25].name + 'が寿命で天に召されました');
    const lines = [ret];
    if (heads > 0) lines.push(durabilityLine(g, dt, 25, '寿命', 'いつ天に召されてもおかしくない'));
    if (hadTrough) lines.push(durabilityLine(g, dt, TROUGH, '耐久', 'いつ壊れてもおかしくない'));
    return lines.join('<br>');
  },

  // ミノ牛乳 飲む
  'mino_milk:_local_1'(g, dt, _u, { count }) {
    let ret = '';
    if (count >= 30) {
      dt.rank -= count * 2;
      if (dt.rank < 0) dt.rank = 0;
      log(g, 2, 0, dt.shopname + 'の店主が救急車で運ばれました');
      log(g, 2, 0, 'いっぺんにミノ牛乳' + count + '本を飲むなんて正気の沙汰じゃありません');
      ret = '…気が付いたら病院のベッドの上でした';
    } else if (count >= 10) {
      ret = 'オナカを壊してしまいました  いっぺんにミノ牛乳' + count + '本は飲み過ぎです';
      log(g, 0, dt.id, ret);
    } else {
      dt.rank += Math.trunc(g.rand(count + 1)) + count;
      capRank(dt);
      ret = 'ミノ牛乳を飲んで健康になった気がします';
      log(g, 0, dt.id, ret);
    }
    return ret;
  },

  // 陳列棚増築取壊キット
  // 結果に棚の増減と決算ごとの棚の維持費を数字で出す (案: リカさんより)。原作は「陳列棚をN個にしました」だけ。
  'edit-showcase:_local_1'(g, dt, u) {
    const oldcnt = dt.showcasecount;
    const newcnt = Number(u.params[0]);
    dt.showcasecount = newcnt;
    if (oldcnt < newcnt) {
      for (let i = oldcnt; i < newcnt; i++) {
        dt.showcase[i] = 0;
        dt.price[i] = 0;
      }
    }
    if (oldcnt > newcnt) {
      dt.showcase.splice(newcnt);
      dt.price.splice(newcnt);
    }
    log(g, 0, dt.id, `陳列棚を${dt.showcasecount}個にしました`);
    log(g, 3, 0, `${dt.shopname}の陳列棚が${dt.showcasecount}個になりました`);
    return showcaseChangeText(oldcnt, newcnt, dt);
  },

  // 禁断の書 悪い噂を流す
  'badgossip:_local_1'(g, dt, u, { dts }) {
    if (!dts) return '';
    let ret: string;
    let rate = g.shopIndex(dt.id) - g.shopIndex(dts.id);
    if (rate < 0) rate = -rate * 2;
    if (rate < 1.5) rate = 1.5;
    const proba = 1000 / rate;
    if (g.rand(1000) < proba) {
      const down = Math.trunc(dts.rank / 4);
      dts.rank -= down;
      ret = dts.shopname + 'の悪い噂を流す作戦が成功しました';
      // 当たった店の明細にも残す (2.12.1)。誰の仕業かは街の出来事と同じく書かない
      log(g, 0, dts.id, `悪い噂が広まり、人気が${Math.trunc(down / 100)}%下がりました`);
      log(g, 0, dt.id, ret);
      log(g, 3, 0, dts.shopname + 'の悪い噂が広まり人気が下がりました', true);
      if (u.arg.message) log(g, 2, 0, dt.shopname + 'からの犯行声明:「' + u.arg.message + '」');
    } else {
      dt.rank -= Math.trunc(dt.rank / 2);
      ret = dts.shopname + 'の悪い噂を流す作戦が失敗しました';
      log(g, 0, dt.id, ret);
      log(g, 3, 0, dt.shopname + 'が' + dts.shopname + 'の悪い噂を流そうと画策していたようです', true);
    }
    return ret;
  },

  // 禁断の書 万引きする
  'badgossip:_local_2'(g, dt, u, { dts }) {
    if (!dts) return '';
    const robot = ROBOT();
    let rate = g.shopIndex(dt.id) - g.shopIndex(dts.id);
    if (rate < 0) rate = -rate * 2;
    if (rate < 1.5) rate = 1.5;
    const proba = 1000 / rate;
    let ret = '万引きは失敗し、お店の人気が下がりました';
    if (g.rand(1000) < proba) {
      if (dts.item[robot - 1]) {
        dt.rank -= Math.trunc(dt.rank / 2);
        if (g.rand(1000) < 700) {
          dts.item[robot - 1]--;
          log(g, 3, 0, `${dt.shopname}が${dts.shopname}へ万引きに入り${g.items[robot].name}を破壊しましたが結局捕まりました`, true);
          log(g, 0, dts.id, `${dt.shopname}が万引きに入り、${g.items[robot].name}が1${g.items[robot].scale}壊れました (犯人は捕まりました)`);
        } else {
          log(g, 3, 0, `${dt.shopname}が${dts.shopname}へ万引きに入りましたが${g.items[robot].name}に捕まりました`, true);
        }
      } else {
        const { yen: manbikiCount, taken } = takeFromShelves(g, dts, 4, dt);
        ret = '万引きは成功しました';
        // 動いた品を両方の明細に残す (2.12.1)。盗まれた側には誰の仕業かを書かない (街の出来事と同じ)
        const what = itemsText(g, taken);
        if (what) {
          ret += ` (${what}を手に入れました)`;
          log(g, 0, dts.id, `万引きに入られ、${what}を盗まれました (計￥${manbikiCount})`);
        }
        if (manbikiCount) log(g, 2, 0, `${dts.shopname}が総額￥${manbikiCount}の万引き被害に遭いました`, true);
        if (u.arg.message && manbikiCount) log(g, 2, 0, dt.shopname + 'からの犯行声明:「' + u.arg.message + '」');
        if (!manbikiCount) log(g, 2, 0, dts.shopname + 'に入った万引き犯は何も取らずに逃げました', true);
      }
    } else {
      dt.rank -= Math.trunc(dt.rank / 3);
      log(g, 3, 0, `${dt.shopname}が${dts.shopname}へ万引きに入りましたが失敗しました`, true);
    }
    log(g, 0, dt.id, ret);
    return ret;
  },

  // 禁断の書 業種の悪い噂を流す
  'badgossip:_local_3'(g, dt, u, { dts }) {
    if (!dts) return '';
    const category: Record<number, string> = { 4: 'ken', 5: 'yoroi', 6: 'tate', 7: 'tue', 8: 'acce' }; // 8 は v0.3.0 で追加 (反アクセサリ運動)
    const itemno = dts.showcase[Math.trunc(g.rand(dts.showcasecount))] ?? 0;
    const itemtype = itemno ? g.items[itemno].type : 0;
    const cat = category[itemtype];
    const eventkey = 'kill-' + cat;
    if (!cat || eventkey in g.world.events) return '噂を流すのに失敗しました';
    g.world.events[eventkey] = g.now + 3 * 60 * 60;
    log(g, 2, 0, CATALOG.itemTypes[itemtype] + '市場の悪い噂が広まっているようです');
    if (u.arg.message) log(g, 2, 0, dt.shopname + 'からの犯行声明:「' + u.arg.message + '」');
    return CATALOG.itemTypes[itemtype] + '市場の悪い噂が広まったようです';
  },

  // 禁断の書 使いたくないので警察に届け出を出す (Muse 追加・目安箱 #6)。本は use の消費でなくなる。
  // 人気は params[0] (100 = 1%) を1回ぶん上げる (所持上限1冊なので1回きり)
  'badgossip:_local_4'(g, dt, u, { count }) {
    if (!count) return '';
    const up = Math.trunc(Number(u.params[0] ?? 0)) * count;
    dt.rank += up;
    capRank(dt);
    const ret = '禁断の書を警察に引き渡しました：人気' + Math.trunc(up / 100) + '%アップ';
    log(g, 0, dt.id, ret);
    log(g, 3, 0, dt.shopname + 'が禁断の書を警察に届け出ました');
    return ret;
  },

  // 転職のススメ
  'port-exp:_local_1'(g, dt, u) {
    let ret = '';
    const plan = jobChangePlan(dt, u);
    if (plan.target) {
      for (const l of plan.lost) {
        delete dt.exp[l.item];
        const msg = g.items[l.item].name + 'の熟練度  ' + Math.trunc(l.exp / 10) + '%  が  0%  になりました';
        ret += msg + '<br>';
        log(g, 0, dt.id, msg);
      }
      const msg =
        g.items[plan.target].name + 'の熟練度  ' + Math.trunc(plan.before / 10) + '%  が  ' + Math.trunc(plan.after / 10) + '%  になりました';
      ret += msg + '<br>';
      log(g, 0, dt.id, msg);
      dt.exp[plan.target] = plan.after;
    }
    const p4 = u.params[3] ?? '';
    if (p4 && p4 !== '_default_') {
      dt.job = p4;
      ret += '職業が「' + (CATALOG.jobTypes[p4] ?? '') + '」になりました';
      // 1.0.0 の転職キャンペーン (1店1回)
      const gift = giveJobGift(g, dt, plan.target, p4);
      if (gift) ret += '<br>' + gift;
    }
    if (p4 === '_default_') {
      dt.job = '';
      ret += '職業が「不定」になりました';
    }
    return ret;
  },

  // 2.2.0 ミュートハンマー: 選んだ本・地図 (params[0]) の熟練を 0% にする。職レベル (joblvpt) と他の熟練は触らない
  'mute-hammer:_local_1'(g, dt, u) {
    const key = Number(u.params[0]);
    const exp = dt.exp[key] ?? 0;
    delete dt.exp[key];
    const msg = `${joblvName(key)} (${g.items[key].name}) の熟練度  ${Math.trunc(exp / 10)}%  が  0%  になりました。職業レベルはそのままです`;
    log(g, 0, dt.id, msg);
    return msg;
  },
};

/**
 * 転職のススメで熟練がどう変わるか (実行と確認の両方で使う。1.9.0)。
 * 原作どおり、転職先の熟練の値と品番を比べる「$exps==$exp1」もそのまま再現する
 */
export function jobChangePlan(dt: Shop, u: RtUse): { target: number; lost: { item: number; exp: number }[]; before: number; after: number; overflow: number; job: string } {
  const target = Number(u.params[0] ?? 0);
  const before = target ? dt.exp[target] ?? 0 : 0;
  const lost: { item: number; exp: number }[] = [];
  let moved = 0;
  if (target) {
    for (const s of String(u.params[1] ?? '').split(':')) {
      if (s === '') continue;
      const exps = Number(s);
      const exp = dt.exp[exps] ?? 0;
      if (!exp || exps === before) continue;
      lost.push({ item: exps, exp });
      moved += exp;
    }
  }
  const raw = before + Math.trunc(moved * Number(u.params[2] ?? 0));
  const after = Math.min(1000, raw);
  return { target, lost, before, after, overflow: raw - after, job: String(u.params[3] ?? '') };
}

/** 決算ごとにかかる棚の維持費 */
export function showcaseCost(count: number): number {
  return CATALOG.showcaseCost[count - 1] ?? 0;
}

/** 「棚 5→3: 陳列枠-2、棚の維持費(決算ごと) ￥200000→￥5000」 */
export function showcaseChangeText(oldcnt: number, newcnt: number, dt?: Shop): string {
  const diff = newcnt - oldcnt;
  const cost = (count: number) => dt ? shelfCost(dt, showcaseCost(count)) : showcaseCost(count);
  return `棚 ${oldcnt}→${newcnt}: 陳列枠${diff > 0 ? '+' : ''}${diff}、棚の維持費(決算ごと) ￥${cost(oldcnt)}→￥${cost(newcnt)}`;
}

/** 2.0.0 なんでも屋・職なしへ転職するときの確認に添える文 */
export const JOB_CHANGE_WARN = {
  handy: '今の熟練はそのままで、なんでも屋になります。職ボーナスのある作業がどれも少し速くなり、熟練の合計が400%以下なら熟練が減りにくくなりますが、その効き目は専門の職に大きく劣ります',
  none: '職なしになります。職の恩恵はすべてなくなり、良いことはありません。1つの職に縛られたくないなら、全ての仕事を少しずつ速くこなせる「なんでも屋」があります',
};

/**
 * 使う前の取りやめ判定。文字列を返したら、何も消費せずに NG にする。
 * キーは USE_FUNCS と同じ。
 */
export const USE_CANCEL_CHECKS: Record<string, (g: Game, dt: Shop, u: RtUse, req: { confirm?: boolean }) => string | undefined> = {
  // 転職のススメ: 熟練が消えるので、confirm が無ければ実行せずに見込みだけ返す (1.9.0。use の書き漏れで薬屋になる事故も防ぐ)
  'port-exp:_local_1'(g, dt, u, req) {
    if (req.confirm) return undefined;
    const p = jobChangePlan(dt, u);
    const pct = (e: number) => `${Math.trunc(e / 10)}%`;
    const now = dt.job ? CATALOG.jobTypes[dt.job] ?? dt.job : '職なし';
    const to = p.job === '_default_' ? '職なし' : p.job ? CATALOG.jobTypes[p.job] ?? p.job : now;
    const parts = [`確認: 「${u.name}」で ${now}→${to}`];
    // 2.0.0 なんでも屋・職なしへの転職は、熟練の扱いと効き目を先に伝える (リカさんの叩き台から)
    if (p.job === HANDY) parts.push(JOB_CHANGE_WARN.handy);
    if (p.job === '_default_') parts.push(JOB_CHANGE_WARN.none);
    if (dt.job === HANDY && p.target) parts.push('なんでも屋に戻っても、ここで消えた熟練は戻りません');
    // 転職先の本も一覧に入っていて一度0になるが、すぐ足し直すので「消える」には出さない
    const lost = p.lost.filter((l) => l.item !== p.target);
    parts.push(lost.length ? `消える熟練: ${lost.map((l) => `${g.items[l.item].name} ${pct(l.exp)}`).join('・')}` : '消える熟練: なし');
    if (p.target) {
      parts.push(`増える熟練: ${g.items[p.target].name} ${pct(p.before)}→${pct(p.after)}` + (p.overflow > 0 ? ` (100%を超えた${pct(p.overflow)}は消えます)` : ''));
    }
    parts.push(`職レベルは減りません。${g.items[u.itemno].name}1冊と時間${formatHms(itemUseTime(dt, u))}を使います`);
    return parts.join('。') + '。転職するなら同じ行動に "confirm":true を付けて送り直してください (まだ何も変えていません)';
  },
  // 2.29.0 お年玉ポチ袋: 中の品が全部は持てないなら、開けずに返す (confirm を付けても捨てさせない)
  otoshidama(g, dt, u) {
    for (const line of u.result.create) {
      const it = g.items[line.no];
      const room = Math.max(0, it.limit - dt.item[line.no - 1]);
      if (room < line.count) return `${it.name}が${line.count}${it.scale}入っていますが、所持上限${it.limit}まであと${room}${it.scale}しか持てません。使うなどして空けてから開けてください (袋はそのままです。何も変えていません)`;
    }
    return undefined;
  },
  // 2.2.0 ミュートハンマー: 熟練が消えるので、confirm が無ければ見込みだけ返す。もともと 0% なら何も使わない
  'mute-hammer:_local_1'(g, dt, u, req) {
    const key = Number(u.params[0]);
    const exp = dt.exp[key] ?? 0;
    const label = `${joblvName(key)} (${g.items[key].name})`;
    if (!exp) return `${label} の熟練はもともと0%です。ハンマーも時間も使いませんでした`;
    if (req.confirm) return undefined;
    return `確認: 「${u.name}」で ${label} の熟練 ${Math.trunc(exp / 10)}% が0%になります。ほかの熟練と職業レベルはそのままです。` +
      `${g.items[u.itemno].name}1つと時間${formatHms(itemUseTime(dt, u))}を使います。叩くなら同じ行動に "confirm":true を付けて送り直してください (まだ何も変えていません)`;
  },
  // 陳列棚増築取壊キット: 今と同じ数ならキットもお金も時間も使わない。
  // 費用と時間は変えたあとの棚の数で決まり、減らすときも掛かる (原作どおり。目安箱#90)。どちら向きの見込みにも出す。
  // 増やすとき・減らすときとも、confirm が無ければ実行せずに見込みだけ返す (増やすと維持費が重くなるため。案: リカさんより)
  'edit-showcase:_local_1'(g, dt, u, req) {
    const newcnt = Number(u.params[0]);
    const oldcnt = dt.showcasecount;
    if (newcnt === oldcnt) return `棚は今も${newcnt}個です。変更なし (キャンセル。何も消費していません)`;
    if (newcnt < oldcnt && !req.confirm) {
      const off = [];
      for (let i = newcnt; i < oldcnt; i++) {
        const no = dt.showcase[i] ?? 0;
        if (no) off.push(`棚${i + 1}:${g.items[no].name}`);
      }
      return (
        `確認: ${showcaseChangeText(oldcnt, newcnt, dt)}` +
        (off.length ? ` (外れる: ${off.join(' ')}。在庫は倉庫に残ります)` : '') +
        `、取り壊し費用￥${u.money} 時間${formatHms(u.time)}` +
        '。取り壊すなら同じ行動に "confirm":true を付けて送り直してください。キットはなくなり、戻すには増築の費用と時間が別にかかります (まだ何も変えていません)'
      );
    }
    if (newcnt > oldcnt && !req.confirm) {
      return (
        `確認: ${showcaseChangeText(oldcnt, newcnt, dt)}、増築費用￥${u.money} 時間${formatHms(u.time)}` +
        '。棚の維持費は決算ごとにかかり続けます。増築するなら同じ行動に "confirm":true を付けて送り直してください (まだ何も変えていません)'
      );
    }
    return undefined;
  },
};

// 2.8.2 転職のススメ（無料版）: 中身は転職のススメと同じ (確認・熟練の移し替え・転職のお祝い)
USE_FUNCS['port-exp-free:_local_1'] = USE_FUNCS['port-exp:_local_1'];
USE_CANCEL_CHECKS['port-exp-free:_local_1'] = USE_CANCEL_CHECKS['port-exp:_local_1'];

/**
 * 材料の数が店の状態で変わる使い方 (干し草を与えて搾る: 干し草が1回に頭数ぶん) の材料を、その店の数に直す。
 * 実行前の判定 (USE_BEFORE_FUNCS) と、判定を通さずに材料を見るところ (他店の棚に など) の両方で使う
 */
export function scaleUseMaterials(dt: Shop, u: RtUse): void {
  if (u.itemcode !== 'mino' || u.def.func_before !== '_local_b2') return;
  const line = u.use.find((l) => l.no === HAY);
  if (line) line.count = Math.max(1, dt.item[25 - 1]);
}

/** USE の functionbefore。0=通常 1=使えない 2=表示だけ */
export type UseBeforeFunc = (g: Game, dt: Shop, u: RtUse) => number;

/** 2.14.0 おしごと福袋: params[0] はその開け方で開けられる職コード (カンマ区切り、空=職なし)。分ける前の親の職ならどの子の開け方でもよい */
export function jobBagFits(dt: Shop, u: RtUse): boolean {
  const codes = String(u.params[0] ?? '').split(',');
  return codes.includes(dt.job) || codes.some((c) => JOB_PARENT[c] === dt.job);
}

export const USE_BEFORE_FUNCS: Record<string, UseBeforeFunc> = {
  job_bag(_g, dt, u) {
    return jobBagFits(dt, u) ? 0 : 1;
  },
  // 2.3.0 聖夜の市の季節の行き先・作り方: 期間中 (毎年12/1〜12/25) だけ
  xmas_season(g) {
    return xmasOpen(g) ? 0 : 1;
  },
  // 干し草を与えて搾る: 干し草が1回に頭数ぶん要る (定義には1頭ぶんで書いてあり、使い方を調べるときに頭数ぶんへ直す)
  'mino:_local_b2'(_g, dt, u) {
    scaleUseMaterials(dt, u);
    return 0;
  },
  // 剣市への地図: 1割の確率で収穫が2倍
  'shiire-ken:_local_b1'(g, _dt, u) {
    if (g.rand(1000) > 100) return 0;
    for (const c of u.result.create) c.count *= 2;
    u.result.message.resultok = '今回は収穫がいつもより多かったです';
    return 0;
  },
};

// ---------------------------------------------------------------------------
// ITEM の functurn (売上計算のたびに呼ばれる)

export type TurnFunc = (g: Game, item: RtItem, shops: Shop[], timespan: number) => void;

/** キーは商品コード */
export const TURN_FUNCS: Record<string, TurnFunc> = {
  // 2.3.0 聖夜の市: 季節の品を棚に並べている店の人気を少し上げる。店ごとに1つ分なので、品ごとではなく街で1回 (クリスマスツリーに付けて呼ぶ)
  'xmas-tree'(g, _item, _shops, timespan) {
    xmasDisplayTurn(g, timespan);
  },
  // ナユタの首飾り: 一押し棚に標準価格以下で並べていると人気が上がる
  // 1.9.0: 効いている間は本と同じ耐久の仕組みで首飾りがすり減る。item.param = 1決算あたりの傷み (1000 = 平均1個)。
  // 原作は所持上限1・材料が売値より高く、売れたら効果が止まる「お金で人気を買う」品だったので、効果にだけ値段をつけ直す
  'sousyoku-nayuta'(g, item, shops, timespan) {
    let rankup = timespan / 86.4;
    rankup = rankup < 1 && g.rand(1) < rankup ? 1 : Math.trunc(rankup);
    const wear = ((Number(item.param) || 0) / 1000) * (timespan / g.config.oneDayTime);
    for (const dt of shops) {
      if (dt.showcase[0] !== item.no || dt.price[0] > item.price) continue;
      if (rankup) {
        dt.rank += rankup;
        capRank(dt);
      }
      const lost = wear > 0 ? wearOut(g, dt, item.no, wear, dt.item[item.no - 1]) : 0;
      if (lost) {
        dt.item[item.no - 1] -= lost;
        log(g, 0, dt.id, `${item.name}が${lost}つすり減ってなくなりました`);
      }
    }
  },
};

// ---------------------------------------------------------------------------
// EVENT の startfunc / endfunc / func

/** [ret, msg]。ret が 0 ならイベントは「開始しなかった」扱い (メッセージは出る) */
export type EventFunc = (g: Game, params: string[], timespan: number, at?: number) => [number, string?];

/** 何店につき1軒に当たるか (2.30.0、リカさん)。強盗は「治安がよくなった」ぶん控えめ */
export const SHOPS_PER_HIT = { manbiki: 50, goutou: 100, getmoney: 50, getpop: 50 } as const;

/** 1回に当たる軒数の平均 (下限1)。端数は、その割合の確率で1軒増やす */
export const hitsPerEvent = (g: Game, code: keyof typeof SHOPS_PER_HIT): number => Math.max(1, g.shops.length / SHOPS_PER_HIT[code]);

/**
 * 万引き・強盗・補助金・雑誌が1回に当たる店 (2.30.0)。shops の順に1軒ずつ hitproba (1000 分率) で当たりを引く。
 * 原作は1軒当たれば終わりで、店が増えるほど空気になっていた。店数に合わせた軒数 (hitsPerEvent) に当たるまで続ける。
 * 起きる回数は増やさないので、先頭の店の当たりやすさは店数で変わらない。1回に同じ店へ2度は当たらない
 */
function* visited(g: Game, code: keyof typeof SHOPS_PER_HIT, shops: Shop[], hitproba: number): Generator<Shop> {
  const mean = hitsPerEvent(g, code);
  let left = Math.trunc(mean);
  let extra = mean - left;
  for (const dt of shops) {
    if (g.rand(1000) > hitproba) continue;
    yield dt;
    if (--left > 0) continue;
    if (!extra || g.rand(1) >= extra) return;
    left = 1;
    extra = 0;
  }
}

/** 街の出来事の1行に並べる店の名前の上限。酒場の1回の文字数 (1000) にも収まるように */
const NAMES_MAX = 10;
const namesText = (names: string[]): string =>
  names.slice(0, NAMES_MAX).join('、') + (names.length > NAMES_MAX ? `ほか${names.length - NAMES_MAX}軒` : '');

interface Robbed { name: string; yen: number }

/** 店ごとの被害額「Aで￥1200、Bで￥800」 */
const lossText = (hurt: Robbed[]): string => namesText(hurt.map((r) => `${r.name}で￥${r.yen}`));
const seedOf = (at: number, names: string[]): string => `${at}|${names.join('|')}`;
const robberEmpty = (empty: string[], what: string): string => `${namesText(empty)}に入った${what}犯は何も取らずに逃げました`;

/** 万引きの街の出来事。被害・壊れた・防いだ・空振りで1行ずつ (被害の無い行は酒場に流さない)。文は crime-texts.ts */
function logShoplift(g: Game, at: number, robbed: Robbed[], broken: string[], blocked: string[], robot: string): void {
  const hurt = robbed.filter((r) => r.yen);
  const empty = robbed.filter((r) => !r.yen).map((r) => r.name);
  if (hurt.length) {
    const total = hurt.reduce((n, r) => n + r.yen, 0);
    const names = hurt.map((r) => (hurt.length > 1 ? `${r.name}(￥${r.yen})` : r.name));
    const texts = [
      `${namesText(names)}が総額￥${total}の万引き被害に遭いました`,
      ...SHOPLIFT_INTROS.map((intro) => `${intro}${lossText(hurt)}の万引き被害が出ました。`),
    ];
    log(g, 2, 0, pickText(texts, seedOf(at, names)));
  }
  if (empty.length) log(g, 2, 0, robberEmpty(empty, '万引き'));
  if (broken.length) log(g, 2, 0, `${namesText(broken)}へ万引きが入り${robot}が破壊されました`);
  if (blocked.length) log(g, 2, 0, namesText(blocked) + pickText(BLOCKED_ENDS, seedOf(at, blocked)));
}

/** 強盗の街の出来事。何軒に入っても1行 (リカさん 2027-01-01)。被害が無い回はふだんの文だけ。文は crime-texts.ts */
function logRobbery(g: Game, at: number, robbed: Robbed[], broken: string[], robot: string): void {
  const hurt = robbed.filter((r) => r.yen);
  const empty = robbed.filter((r) => !r.yen).map((r) => r.name);
  const count = robbed.length + broken.length;
  if (!count) return;
  const gang = (intro: string): string =>
    intro +
    (hurt.length ? `${lossText(hurt)}の被害が出ました。` : '') +
    (empty.length ? `${namesText(empty)}では何も取られませんでした。` : '') +
    (broken.length ? `${namesText(broken)}では${robot}が破壊されました。` : '');
  // 1軒だけのときのふだんの文は、原作のまま
  let plain = gang(ROBBERY_INTROS[0]);
  if (count === 1 && hurt.length) plain = `${hurt[0].name}が総額￥${hurt[0].yen}の強盗被害に遭いました`;
  if (count === 1 && empty.length) plain = robberEmpty(empty, '強盗');
  if (count === 1 && broken.length) plain = `${broken[0]}へ強盗が入り${robot}が破壊されました`;
  const texts = hurt.length ? [plain, ...ROBBERY_INTROS.slice(1).map(gang)] : [plain];
  log(g, 2, 0, pickText(texts, seedOf(at, [...robbed.map((r) => r.name), ...broken])));
}

/** startfunc / endfunc。キーは関数名 (共通関数) または "イベントコード:start" */
export const EVENT_FUNCS: Record<string, EventFunc> = {
  // 原作 inc/inc-event.cgi
  stock_le(g, [itemno, count]) {
    return [g.world.wholestore[Number(itemno) - 1] <= Number(count) ? 1 : 0];
  },
  stock_ge(g, [itemno, count]) {
    return [g.world.wholestore[Number(itemno) - 1] >= Number(count) ? 1 : 0];
  },

  'manbiki:start'(g, [hitproba, breakproba], _timespan, at = g.now) {
    const robot = ROBOT();
    const blocked: string[] = [];
    const broken: string[] = [];
    const robbed: Robbed[] = [];
    for (const dt of visited(g, 'manbiki', g.shops, Number(hitproba))) {
      if (dt.item[robot - 1]) {
        if (g.rand(1000) > Number(breakproba)) {
          blocked.push(dt.shopname);
          continue;
        }
        dt.item[robot - 1]--;
        log(g, 0, dt.id, `万引きが入り、${g.items[robot].name}が1${g.items[robot].scale}壊されました`);
        broken.push(dt.shopname);
        continue;
      }
      const { yen, taken } = takeFromShelves(g, dt, 10);
      // 当たった店の明細にも、どの品が何個減ったかを残す (2.12.1。前は街の出来事に総額だけ)
      if (yen) log(g, 0, dt.id, `万引きに入られ、${itemsText(g, taken)}を盗まれました (計￥${yen})`);
      robbed.push({ name: dt.shopname, yen });
    }
    logShoplift(g, at, robbed, broken, blocked, g.items[robot].name);
    return [0];
  },

  'goutou:start'(g, [hitproba], _timespan, at = g.now) {
    const robot = ROBOT();
    const broken: string[] = [];
    const robbed: Robbed[] = [];
    for (const dt of visited(g, 'goutou', g.shops, Number(hitproba))) {
      if (dt.item[robot - 1]) {
        dt.item[robot - 1]--;
        log(g, 0, dt.id, `強盗が入り、${g.items[robot].name}が1${g.items[robot].scale}壊されました`);
        broken.push(dt.shopname);
        continue;
      }
      const down = Math.trunc(dt.rank / 5);
      dt.rank -= down;
      const { yen, taken } = takeFromShelves(g, dt, 4);
      log(g, 0, dt.id, `強盗に入られ、${yen ? `${itemsText(g, taken)}を奪われ (計￥${yen})、` : ''}人気が${Math.trunc(down / 100)}%下がりました`);
      robbed.push({ name: dt.shopname, yen });
    }
    logRobbery(g, at, robbed, broken, g.items[robot].name);
    return [0];
  },

  'getmoney:start'(g, [least]) {
    const names: string[] = [];
    // 額は街の人口 (画面に出る数) と同じ円。params はその下限 (原作の額)。同じ回に当たった店はみな同じ額 (2.30.0)
    const money = Math.max(Number(least), shownPeople(g.world));
    for (const dt of visited(g, 'getmoney', [...g.shops].reverse(), 300)) {
      const before = dt.money;
      dt.money += money;
      if (dt.money > g.maxMoney) dt.money = g.maxMoney;
      log(g, 0, dt.id, `補助金￥${dt.money - before}が資金に入りました`);
      names.push(dt.shopname);
    }
    if (names.length) log(g, 2, 0, `${namesText(names)}へ${names.length > 1 ? 'それぞれ' : ''}￥${money}の補助金が支給されました`);
    return [0];
  },

  'getpop:start'(g, [pop]) {
    const names: string[] = [];
    for (const dt of visited(g, 'getpop', [...g.shops].reverse(), 300)) {
      const before = dt.rank;
      dt.rank += Number(pop);
      capRank(dt);
      log(g, 0, dt.id, `雑誌で紹介され、人気が${Math.trunc((dt.rank - before) / 100)}%上がりました`);
      names.push(dt.shopname);
    }
    if (names.length) log(g, 2, 0, `${namesText(names)}が雑誌で紹介され人気が上がったようです`);
    return [0];
  },

  'loto:start'(g, _params, _timespan, at = g.now) {
    log(g, 2, 0, '宝くじの抽選が行われました');
    const paper = itemNoByName('宝くじ');
    const price = g.items[paper].price;
    const tickets = LOTTERY_ITEMS();
    const rankPerTicket = lotteryRankYen(price);
    const period = g.periodAfter(at);
    const smallEnd = LOTTERY_TIERS[LOTTERY_TIERS.length - 1][0] + LOTTERY_ROLL_MAX / LOTTERY_SMALL_ODDS;
    let paperCount = 0;
    let paperPrizes = 0;
    let misses = 0;
    g.world.lotteryAt = at;
    for (const dt of g.shops) {
      const sum: LotteryResult = { at, tickets: 0, hits: Array(LOTTERY_TIERS.length + 1).fill(0), yen: 0 };
      // 宝くじ (11) と、いいねショップの宝くじ（いいね）(2.17.0) は同じ抽選で同じ当たり方
      for (const itemno of tickets) {
        const count = dt.item[itemno - 1];
        dt.item[itemno - 1] = 0;
        if (!count) continue;
        sum.tickets += count;
        if (itemno === paper) {
          paperCount += count;
          const yen = BigInt(count) * BigInt(rankPerTicket);
          if (yen > 0n) {
            const before = g.newLotteryRanks.get(dt.id);
            g.newLotteryRanks.set(dt.id, {
              period,
              recent: (before?.period === period ? before.recent : 0n) + yen,
              total: (before?.total ?? 0n) + yen,
            });
          }
        }
        let small = 0;
        for (let i = 0; i < count; i++) {
          const rnd = g.rand(LOTTERY_ROLL_MAX);
          const tier = LOTTERY_TIERS.findIndex(([end]) => rnd < end);
          if (tier < 0) {
            if (rnd < smallEnd) small++;
            else misses++;
          } else {
            const hit = tier + 1;
            const getmoney = LOTTERY_TIERS[tier][1];
            if (itemno === paper) paperPrizes += getmoney;
            sum.hits[tier]++;
            sum.yen += getmoney;
            const toMoney = payUntaxed(g, dt, getmoney);
            log(g, 0, dt.id, `${g.items[itemno].name}で${hit}等￥${getmoney}が当たり、` + untaxedWhere(getmoney, toMoney));
            log(g, hit <= 3 ? 1 : 2, 0, `${dt.shopname}が${hit}等￥${getmoney}を当てました！`);
          }
        }
        // 6等はよく当たるので、街の噂には流さず、お店の明細に1行だけまとめる
        if (small) {
          const getmoney = small * price;
          sum.hits[LOTTERY_TIERS.length] += small;
          sum.yen += getmoney;
          if (itemno === paper) paperPrizes += getmoney;
          const toMoney = payUntaxed(g, dt, getmoney);
          log(g, 0, dt.id, `${g.items[itemno].name}で6等が${small}枚当たり、￥${getmoney}が` + untaxedWhere(getmoney, toMoney));
        }
      }
      // 賞金は売上と混ざって資金に入るので、合計を1行にまとめて残す (2.21.1、目安箱#79)
      if (sum.tickets) {
        dt.lottery = sum;
        log(g, 0, dt.id, `宝くじ${lotteryResultText(sum)}`);
      }
    }
    // 店ごと・券ごとではなく、街の抽選1回分で差し引く。赤字は樹に持ち込まない。
    const surplus = paperCount * price - paperPrizes;
    if (surplus > 0) g.world.treeLotteryYen = (g.world.treeLotteryYen ?? 0) + surplus;
    if (misses > 0) g.world.lotteryMisses = (g.world.lotteryMisses ?? 0) + misses;
    return [0];
  },
};

/**
 * 税なしのお金を資金へ (宝くじの当たり・お年玉ポチ袋)。
 * 2.17.0: 宝くじの当たりは税なしで資金へ (原作は入金庫で、決算ごとの入金庫の税と引き出しの時間で目減りしていた)。
 * 資金の上限を超えた分だけ入金庫へ回し、当たりを捨てない。資金に入った額を返す
 */
function payUntaxed(g: Game, dt: Shop, getmoney: number): number {
  const toMoney = Math.min(getmoney, Math.max(0, g.maxMoney - dt.money));
  dt.money += toMoney;
  dt.moneystock += getmoney - toMoney;
  return toMoney;
}
/** 税なしのお金がどこへ入ったか */
const untaxedWhere = (getmoney: number, toMoney: number) =>
  toMoney === getmoney ? '資金に入りました' : `資金に￥${toMoney}、資金の上限を超えた￥${getmoney - toMoney}は入金庫に入りました`;

/** イベント開催中に毎回呼ばれる func。キーはイベントコード */
export const EVENT_NOW_FUNCS: Record<string, EventFunc> = {
  // ハッピー: 全店の人気が少しずつ上がる
  happy(g, _params, timespan) {
    blessShops(g, timespan, 1);
    return [0];
  },
  // 聖夜の輝き (2.11.0): 祝福の光と同じ上がり方に、ツリーへのオーバーランの納品で決まる強さを掛ける
  [XMAS_GLOW_EVENT](g, _params, timespan) {
    blessShops(g, timespan, glowStrength(g.world.xmas));
    return [0];
  },
};

/** 祝福の光の人気UP (区切りごとに 0〜経過秒÷36、10時間で頭打ち) を strength 倍で全店に */
function blessShops(g: Game, timespan: number, strength: number): void {
  let time = timespan;
  if (time > 10 * 3600) time = 10 * 3600;
  time = Math.trunc(time / 36);
  for (const dt of g.shops) {
    dt.rank += Math.trunc(g.rand(time * strength));
    capRank(dt);
  }
}
