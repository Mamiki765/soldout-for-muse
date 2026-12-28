// SOLD OUT for Muse — 住民 (NPC) の注文 (原作にない追加、2.27.0。目安箱 #89)。
// 街の住民が完成品を少しだけ欲しがる。どの店でも、作っても買ってもよく、納めると代金と納品いいねが付く。
// 枠は店の数で決まる数だけいつも開いていて、納品か期限切れで空くとすぐ次の注文が入る (リカさん 2026-12-29)。
// 目的は、納品いいねが届く店を増やすこと。稼ぎの柱ではないので、1店主が1期に納められる件数を絞る。
// プレイヤーの募集 (orders.ts) とは別に持つ。買い手の店が無いので、期限切れ・再掲・自動取引の処理には入れない。
// This program is free software under the GNU GPL v2 or later. See LICENSE.

import { doorTime } from '../home/fixed.js';
import { CATALOG, itemNoByName } from '../data/catalog.js';
import { GameError, type Game } from './game.js';
import { assertNotKept, isKept } from './keep.js';
import { canEarn, earnLikes, standardLikes } from './likes.js';
import type { NpcOrder, NpcOrderState, Shop } from './types.js';

export const NPC_ORDER_RULES = {
  /** 店の数 ÷ これ (切り上げ) の枠がいつも開いている */
  shopsPerSlot: 10,
  /** 1店主が1期に納められる件数 */
  perPeriod: 2,
  /** 1件の大きさの目安 (標準価格の合計)。1個でこれを超える品は1個 */
  targetStd: 10_000,
  /** 単価の幅 (標準価格に対する %) */
  minPercent: 100,
  maxPercent: 150,
  /** 期限の幅 (期の長さに対する倍率) */
  minPeriods: 1,
  maxPeriods: 2,
  /** 同じ品をプレイヤーが募集していて、残りが標準価格でこれ以上なら、その品の注文は新しく出さない */
  yieldStd: 5_000,
};

/** 決まりの一文 (一覧の住民の注文の段の頭) */
export const NPC_ORDER_LINE =
  `住民の注文: どの職でも、作った品でも買った品でも納められます。1店主1期${NPC_ORDER_RULES.perPeriod}件まで、数は全部まとめて {"type":"deliver","order":番号}。` +
  '代金は入金庫へ、いいね・税・時間は店への納品と同じ。埋まるか期限が来ると、次の注文が入ります';

/**
 * 職ごとの、住民が欲しがる品。ほかの品の材料にならない完成品だけ。
 * 材料にならない完成品が無い職 (探鉱夫・木こり・行商人) は、飾り家具に使う品を1つずつ
 */
export const NPC_GOODS: Readonly<Record<string, readonly number[]>> = Object.fromEntries(
  Object.entries({
    leather: ['ヒョウ柄ミニスカート', '厚底ブーツ', 'ルーズソックス', '革のロングコート'],
    woodwork: ['寄木の髪飾り', '漆塗りの小箱', '揺り椅子', '木のリュート'],
    deco: ['オリハルコンの腕輪', 'ラメのチョーカー', '宝石のブローチ', '魔晶のペンダント', '黒玉のブローチ', '硝子細工の燭台', '宝石と硝子の髪飾り', '星硝子のティアラ'],
    sword: ['短剣', '宝飾の細剣'],
    staff: ['香木の杖', '霊草の杖', '宝珠の杖'],
    shield: ['鋲打ちの革盾', '木枠の円盾', '紋章の盾', '魔晶の結界盾'],
    mail: ['綿入れの鎧下', '革の鎧', '鎖帷子', 'ミスリルの鎖帷子'],
    drug: ['エリ草', '香水', 'エリクシル'],
    cow: ['ミノヨーグルト', 'ミノ・ジェラート', 'ロイヤルチーズケーキ', '固めプリン', 'ミノバター'],
    book: [
      '剣の鍛え方', '盾の作り方', '鎧の作り方', '杖の作り方',
      '家具カタログ1「はじめての店先」', '家具カタログ2「本と星の書斎」', '家具カタログ3「相棒のいる寝室」', '家具カタログ4「縁側と喫茶室」', '家具カタログ5「仕事場」',
    ],
    mine: ['大理石'],
    wood: ['銘木'],
    peddle: ['舶来の織物'],
  }).map(([job, names]) => [job, names.map(itemNoByName)]),
);

/** 住民の名前 (仮。肩書き×名前)。店やスペースの名前と間違えないように、必ず (NPC) を付けて出す */
const TITLES = ['パン屋の', '花売りの', '仕立て屋の', '灯台守の', '船乗りの', '郵便配達の', '図書館の', '学者の', '旅芸人の', '宿屋の', '見習い騎士の', '丘の上の'];
const NAMES = ['モモ', 'ハンス', 'リゼ', 'トム', 'ベル', 'オットー', 'ニナ', 'カイ', 'マルタ', 'ルカ', 'ソフィ', 'グレン', 'ミミ', 'ヨハン', 'エマ', 'テオ'];

/** 注文と今期の回数 (古い保存データには無いので、無ければ作る)。期が変わっていれば回数を空にする */
function state(g: Game): NpcOrderState {
  const s = (g.world.npcOrders ??= { list: [], period: g.periodAt(g.now), filled: {} });
  const period = g.periodAt(g.now);
  if (s.period < period) {
    s.period = period;
    s.filled = {};
  }
  return s;
}

/** いま納められる注文 (読むだけ) */
export function npcOrders(g: Game): NpcOrder[] {
  return (g.world.npcOrders?.list ?? []).filter((o) => o.expires > g.now);
}

/** 今期に納めた件数 (読むだけ) */
export function npcFilled(g: Game, dt: Shop): number {
  const s = g.world.npcOrders;
  return s && s.period >= g.periodAt(g.now) ? (s.filled[dt.id] ?? 0) : 0;
}

/** 開いておく枠の数。改装中の店は数えない */
export function npcSlots(g: Game): number {
  return Math.ceil(g.shops.length / NPC_ORDER_RULES.shopsPerSlot);
}

/** 1件の個数 */
function countOf(g: Game, no: number): number {
  const it = g.items[no];
  return Math.max(1, Math.min(it.limit, Math.round(NPC_ORDER_RULES.targetStd / it.price)));
}

/**
 * 次に出る品と、その出やすさ。職は店の数に比例し、職の中では1件の標準価格に反比例する (高い品ほどまれ)。
 * 高い品しか無い職 (本屋) は、いちばん安い1件の額が目安 (targetStd) を超えるぶんだけ、職ごとまれにする。
 * こうしないと、職の中でいくらまれにしても、その職の番には必ず高い品が出る (2.27.0、レビュー指摘)。
 * プレイヤーが募集している品は、残りが標準価格で yieldStd 以上なら外す
 */
export function npcCandidates(g: Game): { item: number; weight: number }[] {
  const shops: Record<string, number> = {};
  for (const s of g.shops) shops[s.job] = (shops[s.job] ?? 0) + 1;
  const wanted = new Map<number, number>();
  for (const o of g.world.orders ?? []) {
    if (o.left > 0 && o.expires > g.now) wanted.set(o.item, (wanted.get(o.item) ?? 0) + o.left * g.items[o.item].price);
  }
  const out: { item: number; weight: number }[] = [];
  for (const [job, goods] of Object.entries(NPC_GOODS)) {
    const inv = goods.map((no) => 1 / (countOf(g, no) * g.items[no].price));
    const sum = inv.reduce((a, b) => a + b, 0);
    const scale = Math.min(1, NPC_ORDER_RULES.targetStd * Math.max(...inv));
    // その職の店が1つも無くても、ほかの店が仕入れて納められるので、1店ぶんは出す
    goods.forEach((item, i) => {
      if ((wanted.get(item) ?? 0) < NPC_ORDER_RULES.yieldStd) out.push({ item, weight: (Math.max(1, shops[job] ?? 0) * scale * inv[i]) / sum });
    });
  }
  return out;
}

function draw(g: Game): NpcOrder | undefined {
  const list = npcCandidates(g);
  if (!list.length) return undefined;
  let r = g.rand(list.reduce((a, c) => a + c.weight, 0));
  const { item } = list.find((c) => (r -= c.weight) < 0) ?? list[list.length - 1];
  const R = NPC_ORDER_RULES;
  const between = (lo: number, hi: number) => lo + g.rand(hi - lo);
  const w = g.world;
  return {
    id: (w.orderSeq = (w.orderSeq ?? 0) + 1),
    item,
    count: countOf(g, item),
    price: Math.max(1, Math.round((g.items[item].price * between(R.minPercent, R.maxPercent)) / 100)),
    name: `${TITLES[Math.trunc(g.rand(TITLES.length))]}${NAMES[Math.trunc(g.rand(NAMES.length))]} (NPC)`,
    created: g.now,
    expires: g.now + Math.round(g.config.oneDayTime * between(R.minPeriods, R.maxPeriods)),
  };
}

/**
 * 期限の来た注文を消し、空いた枠に次の注文を入れる。街の時間を進める処理 (turn.ts) の最後と、納品のあとに呼ぶ。
 * 長くアクセスが無かったときも、過ぎた期のぶんはさかのぼって出さず、今の枠の数だけ入れる
 */
export function refillNpcOrders(g: Game): void {
  const slots = npcSlots(g);
  if (!slots && !g.world.npcOrders) return;
  const s = state(g);
  if (s.list.some((o) => o.expires <= g.now)) s.list = s.list.filter((o) => o.expires > g.now);
  while (s.list.length < slots) {
    const o = draw(g);
    if (!o) break;
    s.list.push(o);
  }
}

/** この店がいま手持ちで納められる住民の注文 (読むだけ)。1期の件数を使い切っていれば空 */
export function npcDeliverable(g: Game, dt: Shop): NpcOrder[] {
  if (npcFilled(g, dt) >= NPC_ORDER_RULES.perPeriod) return [];
  return npcOrders(g).filter((o) => dt.item[o.item - 1] >= o.count && !isKept(dt, o.item));
}

/** 住民の注文に納める。1件ずつ、数は全部まとめて。count は省ける (書くなら注文の数と同じか、それより多い数) */
export function deliverNpc(g: Game, dt: Shop, id: number, count?: number): string {
  const s = state(g);
  const o = s.list.find((x) => x.id === id && x.expires > g.now);
  if (!o) throw new GameError('その募集はありません (終わったかもしれません)');
  const max = NPC_ORDER_RULES.perPeriod;
  const done = s.filled[dt.id] ?? 0;
  if (done >= max) throw new GameError(`上限: 今期納めた住民の注文 ${done}/${max}件。決算で戻ります`);
  assertNotKept(g, dt, o.item, '納品する');
  const item = g.items[o.item];
  if (count !== undefined && !(Math.trunc(count) >= o.count)) throw new GameError(`住民の注文#${id}は、1回で全部 (${o.count}${item.scale}) 納めてください`);
  const have = dt.item[o.item - 1];
  if (have < o.count) throw new GameError(`住民の注文#${id}: ${item.name}の在庫が足りません (在庫${have}、注文${o.count}${item.scale})`);
  const likes = standardLikes(item.price, o.count);
  if (!canEarn(dt, likes)) throw new GameError('いいねの記録上限を超えるため納品できません');

  // 売り手の手間・税・売上は、店への納品 (orders.ts の fillOrder) と同じ
  g.useTime(doorTime(dt, CATALOG.timeEditShowcase));
  const amount = o.count * o.price;
  const [, tax] = g.saleTax(o.item, o.count, amount, g.userTaxRate(dt));
  dt.item[o.item - 1] -= o.count;
  dt.itemtoday[o.item] = (dt.itemtoday[o.item] ?? 0) + o.count;
  dt.moneystock += amount - tax;
  dt.saletoday += amount;
  g.recordSaleTax(dt, tax, amount);
  s.filled[dt.id] = done + 1;
  s.list.splice(s.list.indexOf(o), 1);
  const msg = `住民の注文#${id} ${o.name}に${item.name}を${o.count}${item.scale}@￥${o.price}(計￥${amount}、税￥${tax})で納品しました。${earnLikes(g, dt, likes)}`;
  g.writeLog(0, dt.id, 0, msg);
  refillNpcOrders(g);
  return `${msg}。住民の注文は今期あと${max - done - 1}件`;
}

/** 同じ期に建て直した店 (to) に、前の店 (from) がその期に納めた件数を移す (店id で数えているため) */
export function carryNpcFilled(g: Game, from: number, to: number): void {
  const s = g.world.npcOrders;
  if (s && s.period === g.periodAt(g.now) && s.filled[from]) s.filled[to] = (s.filled[to] ?? 0) + s.filled[from];
}
