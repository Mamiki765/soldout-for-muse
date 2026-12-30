// SOLD OUT for Muse — 決算。原作 auto/period.cgi と商品データの @@FUNCUPDATE の移植。
// Copyright (C) 2001-2004 MUTOYS (original), SOLD OUT for Muse contributors (port)
// This program is free software under the GNU GPL v2 or later. See LICENSE.

import { shelfCost, rank } from '../home/fixed.js';
import { CATALOG, itemNoByName } from '../data/catalog.js';
import { recordCostReport, resetTracking } from './costs.js';
import type { Game } from './game.js';
import type { Shop } from './types.js';
import { onTutorialPeriod } from './tutorial.js';
import { HANDY, HANDY_EXP_SUM_MAX } from './jobs.js';
import { collectPeriodSales } from './prices.js';
import { settleJoblv } from './joblv.js';
import { settleMerchant } from './merchant.js';
import { awardLikes, exchangeCarried } from './likes.js';
import { cancelOrdersToPay } from './orders.js';
import { giveCelebration, givePrize } from './prize.js';
import { settleSolo } from './solo-likes.js';
import { closePeriodShops } from './shop-history.js';
import { settleTree, treeExpDownCut } from './tree.js';

/** 原作 TurnPeriod */
export function turnPeriod(g: Game, at: number = g.now): void {
  g.periodMode = true;
  g.world.periodLog = [];
  // 値動きの記録 (0.6.0)。店の今期売上数が前期へ移る前に、街全体の売れ数を数えておく (1行にするのは turnProc で市場在庫を動かしたあと)
  collectPeriodSales(g, at);
  // 店の決算記録 (2.1.0) に書く店。この決算で倒れた店は並べ直しで街から外れるので、ここで掴んでおく
  const openAtStart = g.allShops.filter((s) => s.status);
  const shops = g.shops;

  if (shops[0]) {
    const dt = shops[0];
    dt.rankingcount++;
    const count = dt.rankingcount === 1 ? '初優勝' : dt.rankingcount + '度目の優勝';
    g.writeLog(1, 0, 0, `「今期の優勝店は${dt.shopname}さんでした。${count}おめでとうございます。」`);
    let msg = '「点数は' + dt.point + '点';
    if (shops[1]) msg += 'で、2位との差は' + (dt.point - shops[1].point) + '点';
    msg += 'でした。」';
    g.writeLog(1, 0, 0, msg);
  }

  awardLikes(g, at);
  updateResetBefore(g);

  let dtcount = 0;
  for (const dt of g.shops) {
    dtcount++;
    settleShop(g, dt, at, dtcount);
    settleSolo(g, dt, at);
    exchangeCarried(g, dt, at);
  }
  // 2.2.0 ミューズの樹: この決算に街が納めた税で育つ
  settleTree(g, at);
  for (const dt of g.allShops) {
    if (!dt.status) continue;
    settleJoblv(dt, at);
    settleMerchant(dt, at);
  }

  g.sortShops();
  updateResetAfter(g);
  closePeriodShops(g, at, openAtStart);
  g.periodMode = false;
}


/**
 * 1店ぶんの決算 (原作 TurnPeriod のループの中身)。改装中 (休業) に入るときも、この店だけこれを行う (engine/rest.ts)。
 * rankNo: 前期の順位として残す番号 (1 始まり)
 */
export function settleShop(g: Game, dt: Shop, at: number, rankNo: number): void {
  const cfg = g.config;
  dt.rankingyesterday = rankNo;
  dt.pointyesterday = dt.point;
  // 歴代最高点 (2.11.1)。点数の式には触らず、決算で付いた点数を比べて残すだけ
  if (dt.point > (dt.bestpoint ?? 0)) {
    dt.bestpoint = dt.point;
    dt.bestpointat = at;
  }

  const [taxtoday] = g.taxToday(dt);
  dt.profitstock = Math.trunc(
    (dt.profitstock * cfg.profitDayCount + dt.saletoday - dt.paytoday) / (cfg.profitDayCount + 1),
  );
  // 手引き5「決算をまたいでみよう」: 売上のある状態で決算を越えたら、その場で記録する (前期の売上は次の決算で上書きされるため)
  onTutorialPeriod(dt);
  dt.saleyesterday = dt.saletoday;
  dt.saletoday = 0;
  dt.timeyesterday = dt.timetoday ?? 0;
  dt.timetoday = Math.max(0, dt.timepending ?? 0);
  delete dt.timepending;
  dt.timesinceprev = dt.timesince;
  dt.timesince = at;
  dt.payyesterday = dt.paytoday;
  dt.paytoday = 0;
  dt.itemyesterday = dt.itemtoday;
  dt.itemtoday = {};
  // 売上税は売れるたびに引いてある。決算の出来事に出すので控えておく (2.1.0)
  const saleTax = dt.taxtoday;
  dt.taxyesterday = taxtoday + dt.taxtoday;
  dt.taxtoday = 0;

  for (let cnt = 1; cnt <= g.maxItem; cnt++) {
    if (dt.item[cnt - 1] > g.items[cnt].limit) dt.item[cnt - 1] = g.items[cnt].limit;
    dt.item[cnt - 1] = Math.trunc(dt.item[cnt - 1]);
  }

  // 維持費
  let cost = Math.trunc(dt.costtoday);
  const showcaseCost = shelfCost(dt, CATALOG.showcaseCost[dt.showcasecount - 1] ?? 0);
  cost += showcaseCost;
  // 資金と入金庫で払いきれないなら、先に自分の募集を取り下げて預かり金を戻す (2.0.2)
  const guildPenalty = dt.guild === '' && cfg.guildUnattachPenalty ? Math.trunc((dt.saleyesterday * cfg.guildUnattachPenalty) / 1000) : 0;
  cancelOrdersToPay(g, dt, cost + taxtoday + guildPenalty);
  // 引く額の明細を残す (原作にない追加。合計は cost と同じ)
  recordCostReport(dt, at, showcaseCost, taxtoday);
  dt.money -= cost;
  dt.paytoday += cost;
  // 入金庫の残高にかかる税
  dt.money -= taxtoday;
  g.recordDepositTax(dt, taxtoday);

  // ギルドはこの移植では未実装。無所属ペナルティだけ設定があれば適用する
  if (dt.guild === '' && cfg.guildUnattachPenalty) {
    const money = Math.trunc((dt.saleyesterday * cfg.guildUnattachPenalty) / 1000);
    dt.money -= money;
    g.writeLog(2, 0, 0, dt.shopname + 'がギルド無所属ペナルティを受けました。-\\' + money);
  }

  if (dt.money < 0) {
    dt.moneystock += dt.money;
    dt.money = 0;
  }
  if (dt.moneystock < 0) {
    dt.money += dt.moneystock;
    dt.moneystock = 0;
  }
  if (dt.money < 0) {
    g.closeShop(dt.id, '資金不足倒産', at);
    g.writeLog(1, 0, 0, dt.shopname + 'が資金不足により倒産しました');
    decayExp(g, dt);
  } else {
    // 資金・売上はその店だけのもの。順位表の「前回の決算」(periodLog) には載せない
    g.writeLog(0, dt.id, 0, settleLogText(cost, showcaseCost, taxtoday, guildPenalty, dt.saleyesterday, saleTax, dt, decayExp(g, dt)), false, true);
  }

  dt.costyesterday = cost;
  dt.costtoday = 0;
  resetTracking(dt);
}

/** 熟練の合計 (1000 が 100%) */
const expSum = (dt: Shop): number => Object.values(dt.exp).reduce((a, b) => a + b, 0);

/** 決算での熟練の減り。減る前と後の合計を返す (決算の出来事に出す。2.27.0、第3回アンケート) */
function decayExp(g: Game, dt: Shop): { before: number; after: number } {
  const cfg = g.config;
  // 熟練度の自然減少。なんでも屋は熟練の合計が4000以下なら減りが軽い (2.0.0、寝台とは掛け算)
  const expsum = expSum(dt);
  const handyRate = dt.job === HANDY && expsum <= HANDY_EXP_SUM_MAX ? CATALOG.handyDecayRate : 1000;
  const treeCut = treeExpDownCut(g.world);
  for (const key of Object.keys(dt.exp)) {
    const k = Number(key);
    const loss = Math.trunc((dt.exp[k] * cfg.expDownRate) / 1000) + cfg.expDownPoint;
    // 寝台 (1ランク −10%)・なんでも屋・ミューズの樹の節目の恵み (2.2.0) は掛け算
    dt.exp[k] -= Math.trunc(Math.trunc(Math.trunc(loss * (100 - 10 * rank(dt, 'bed')) / 100) * handyRate / 1000) * (1 - treeCut));
    if (dt.exp[k] <= 0) delete dt.exp[k];
  }
  return { before: expsum, after: expSum(dt) };
}

/**
 * 決算で引いた額を自分の出来事に残す1行 (2.1.0、目安箱 #34「何の引き落としか追えない」)。
 * 金庫が決算で減るのは維持費・入金庫の税 (と設定があればギルド無所属の罰) だけ。品物ごとの内訳は GET /api/v1/costs。
 */
export function settleLogText(cost: number, showcase: number, depositTax: number, penalty: number, sale: number, saleTax: number, dt: Shop, exp?: { before: number; after: number }): string {
  const parts = [`維持費￥${cost} (棚￥${showcase}・品物￥${cost - showcase})`, `入金庫の税￥${depositTax}`];
  if (penalty) parts.push(`ギルド無所属の罰￥${penalty}`);
  return `決算: ${parts.join('・')}を引きました。残りは資金￥${dt.money}・入金庫￥${dt.moneystock}。` +
    `今期の売上￥${sale} (売上税￥${saleTax} は売れるたびに引き済み)。維持費の品物ごとの内訳は GET /api/v1/costs` +
    (exp && exp.after < exp.before ? `。熟練は合計${(exp.before / 10).toFixed(1)}%から${(exp.after / 10).toFixed(1)}%に下がりました` : '');
}

/** 決算で引かれる額 (維持費・棚・入金庫の税)。倒産しないかの確認用 */
export function periodCharge(g: Game, dt: Shop): number {
  const [taxtoday] = g.taxToday(dt);
  const cfg = g.config;
  // ギルド無所属ペナルティ (設定があるときだけ。settleShop と同じく今期の売上から)
  const guild = dt.guild === '' && cfg.guildUnattachPenalty ? Math.trunc((dt.saletoday * cfg.guildUnattachPenalty) / 1000) : 0;
  return Math.trunc(dt.costtoday) + (shelfCost(dt, CATALOG.showcaseCost[dt.showcasecount - 1] ?? 0)) + taxtoday + guild;
}

/** 点数ランキングの賞品の1枠: 出来事に出す名前と、渡す品 [品番, 数]。'celebration' は渡すときに3種から選ぶ */
type Prize = [string, [number, number] | 'celebration'];
const one = (name: string, item: string, count: number): Prize => [name, [itemNoByName(item), count]];
const gift = (c: number): Prize => one('ギフト券', 'ギフト券', c);
const ads = one('広告パック', '広告パック', 1);
// 2.27.0: 七面鳥・ラム酒・ブーツの3枠を「お祝いグッズ」1つの判定にまとめた (当たる確率は3枠の合計のまま。12/29 リカさん)
const celebrate: Prize[] = Array<Prize>(3).fill(['お祝いグッズ', 'celebration']);

/**
 * 賞品の値打ちを順位で比べるときの、タイムシガレット（ココア味）1本の換算額 (標準価格の1,800円では比べない)。
 * 最低職の時給の半分 (12/29 リカさん)。1本で30分なので、その30分に稼げる額にあたる。時給は 2.22.0 の試算の本屋
 * (職レベル3・棚4・27.5時間) の税引き前 約3.92万円。職バランスが大きく変わったら見直す
 */
export const COCOA_PRIZE_YEN = 19600;

/** 順位ごとのくじ。一覧からランダムに1枠 */
export const RANK_PRIZES = {
  first: [gift(5), gift(4), gift(3), gift(2), gift(1), one('ロボット', '店番ロボット', 1), ...celebrate],
  // 1.0.0: 2位の禁断の書 (15万円) をシガレット16本 (8時間) に
  second: [gift(3), gift(3), gift(2), gift(2), gift(1), one('タイムシガレット（ココア味）', 'タイムシガレット（ココア味）', 16), ...celebrate],
  third: [gift(2), gift(2), gift(2), gift(1), gift(1), ads, ...celebrate],
  /** 2.27.0: 4〜9位。お祝いグッズの当たりやすさは上位と同じにして、下を狙うほうが得にならないようにする。
   * おしごと福袋は入れない (職なし・なんでも屋の中身がハッカ味8本で、3位の賞品よりずっと高くなるため) */
  runnerUp: [
    gift(2), gift(1), gift(1), gift(1),
    one('タイムシガレット（ココア味）', 'タイムシガレット（ココア味）', 1), ads,
    ...celebrate,
  ],
  /** 10位・20位・30位… */
  special: [gift(2), gift(1), gift(1), ads, ads, ads, ...celebrate],
} satisfies Record<string, Prize[]>;

/** @@FUNCUPDATE UpdateResetBefore: 決算直前の処理 (上位店への賞品) */
function updateResetBefore(g: Game): void {
  const shops = g.shops;
  if (shops[0]) topGetItem(g, shops[0], RANK_PRIZES.first, '今回優勝の');
  if (shops[1]) topGetItem(g, shops[1], RANK_PRIZES.second, '惜しくも2位の');
  if (shops[2]) topGetItem(g, shops[2], RANK_PRIZES.third, '見事3位の');
  for (let i = 3; i < Math.min(9, shops.length); i++) topGetItem(g, shops[i], RANK_PRIZES.runnerUp, `${i === 8 ? 'ぎりぎり' : ''}${i + 1}位入賞の`);
  // 原作: for($i=9; $i<$#DT; $i+=10)
  for (let i = 9; i < shops.length - 1; i += 10) {
    if (shops[i]) topGetItem(g, shops[i], RANK_PRIZES.special, '特別賞として' + (i + 1) + '位の');
  }
}

function topGetItem(g: Game, dt: Shop, list: Prize[], head: string): void {
  const [name, item] = list[Math.trunc(g.rand(list.length))];
  g.writeLog(2, 0, 0, head + dt.shopname + 'さんには' + name + 'が贈られました');
  if (item === 'celebration') giveCelebration(g, dt, head);
  else givePrize(g, dt, head, ...item);
}

/** @@FUNCUPDATE UpdateResetAfter: 決算直後の処理 (熟練度の合計が多すぎると技術書を失う) */
export function updateResetAfter(g: Game): void {
  const techs = ['鍛冶屋の技術', '魔法の知識', '解体屋の魂', '目利きの真髄'].map(itemNoByName);
  for (const dt of g.shops) {
    let expsum = 0;
    for (const v of Object.values(dt.exp)) expsum += v;
    if (expsum <= 4000) continue;
    expsum -= 4000;
    for (const itemno of techs) {
      if (dt.item[itemno - 1] && g.rand(14000) < expsum) {
        g.writeLog(2, 0, 0, '初心を忘れ、' + dt.shopname + 'さんの' + g.items[itemno].name + 'が失われました');
        g.writeLog(0, dt.id, 0, g.items[itemno].name + 'を失いました');
        dt.item[itemno - 1]--;
      }
    }
  }
}
