// SOLD OUT for Muse — 他店への納品いいね。残高だけを使い、記録は減らさない。
// This program is free software under the GNU GPL v2 or later. See LICENSE.

import { itemNoByName } from '../data/catalog.js';
import { GameError, type Game } from './game.js';
import { addItemSub } from './scripts.js';
import type { Shop } from './types.js';

export const LIKE_RULES = {
  price: 5000, perPeriod: 2, winners: 3, mint: itemNoByName('タイムシガレット（ハッカ味）'),
};

/** 景品の1つ: 表示名と [品番, 数] の組 (複数あればそのうち1つをランダム)。 */
type Prize = { name: string; pick: [number, number][] };
const gift = (c: number): Prize => ({ name: `ギフト券${c}枚`, pick: [[itemNoByName('ギフト券'), c]] });
const mints = (c: number): Prize => ({ name: `タイムシガレット（ハッカ味）${c}本`, pick: [[itemNoByName('タイムシガレット（ハッカ味）'), c]] });
const celebrate: Prize = { name: 'お祝いグッズ', pick: ['七面鳥の丸焼き', 'こだわりのラム酒', 'おしゃれブーツ'].map((n): [number, number] => [itemNoByName(n), 1]) };
/** 当たり枠: 開けたときの職で中身が変わる袋 (2.14.0) */
const jobBag: Prize = { name: 'おしごと福袋', pick: [[itemNoByName('おしごと福袋'), 1]] };
/** 納品いいね上位3店の景品 (12/17 リカさん決定)。各順位の一覧からランダムに1つ */
export const LIKE_PRIZES: Prize[][] = [
  [gift(5), gift(3), mints(6), celebrate, { name: '家具カタログ引換券', pick: [[itemNoByName('家具カタログ引換券'), 1]] }],
  [gift(3), gift(2), mints(4), celebrate, jobBag],
  [gift(2), mints(3), mints(2), celebrate, jobBag],
];
const COST = BigInt(LIKE_RULES.price);
const MAX = (1n << 63n) - 1n;

/** 店主ごとに1行。SQLiteでは整数。メモリ・APIでは桁を失わないよう10進文字列。 */
export interface LikeAccount {
  total: string;
  balance: string;
  period: number;
  periodEarned: string;
  exchanged: number;
  month: string;
  monthEarned: string;
  auto: boolean;
  flowers: string;
}

function monthAt(g: Game, at: number): string {
  return new Date((at + g.config.tzOffset) * 1000).toISOString().slice(0, 7);
}

/** 旧版で今期すでに配った本数だけを引き継ぐ。過去の納品には付けない。 */
export function legacyLikes(g: Game, s: Shop): LikeAccount | undefined {
  const stats = g.world.orderStats;
  const used = stats?.thanked?.[s.id];
  if (!stats || !used) return undefined;
  return { total: '0', balance: '0', period: stats.period, periodEarned: '0', exchanged: used,
    month: '', monthEarned: '0', auto: true, flowers: '0' };
}

/** 時間を追いかける計算では g.now でなく実際の納品時刻。読むだけでは保存対象にしない。 */
function account(g: Game, s: Shop, at: number): LikeAccount {
  const old = s.likes ?? legacyLikes(g, s);
  const period = g.periodAt(at);
  const month = monthAt(g, at);
  return {
    total: old?.total ?? '0', balance: old?.balance ?? '0',
    period, periodEarned: old?.period === period ? old.periodEarned : '0',
    exchanged: old?.period === period ? old.exchanged : 0,
    month, monthEarned: old?.month === month ? old.monthEarned : '0',
    auto: old?.auto ?? true, flowers: old?.flowers ?? '0',
  };
}

function save(g: Game, s: Shop, a: LikeAccount): void {
  // 毎時00分の取引は決算処理より先。境界ぴったりの納品は新しい期に入れ、
  // 今から表彰する旧期の点だけ、同じ時間計算の中で退避する。
  const old = s.likes;
  if (old && old.period < a.period) g.closingLikes.set(s.id, { period: old.period, earned: old.periodEarned });
  s.likes = a;
  g.changedLikes.set(s.id, a);
}

export function likeData(g: Game, s: Shop) {
  const a = account(g, s, g.now);
  return {
    balance: a.balance, period: a.periodEarned, month: a.monthEarned, month_key: a.month,
    total: a.total, flowers: a.flowers, auto: a.auto, price: LIKE_RULES.price,
    left: Math.max(0, LIKE_RULES.perPeriod - a.exchanged),
  };
}

export function standardLikes(price: number, count: number): bigint {
  if (!Number.isSafeInteger(price) || !Number.isSafeInteger(count) || price < 0 || count < 0) {
    throw new GameError('いいねの標準価格または個数が正しくありません');
  }
  return BigInt(price) * BigInt(count);
}

export function canEarn(s: Shop, amount: bigint): boolean {
  // 残高・期・月はどれも累計以下。自動納品は上限を超えるとき時間を使う前に飛ばす。
  return amount >= 0n && BigInt(s.likes?.total ?? 0) + amount <= MAX;
}

/** 入る本数だけ交換し、実際に増えたぶんだけ残高と枠を使う。 */
function exchange(g: Game, s: Shop, a: LikeAccount, requested = LIKE_RULES.perPeriod): string | null {
  const item = g.items[LIKE_RULES.mint];
  const room = item.limit - s.item[item.no - 1];
  const limit = Math.min(room, requested, LIKE_RULES.perPeriod - a.exchanged);
  const afford = BigInt(a.balance) / COST;
  if (limit <= 0 || !afford) return null;
  const got = addItemSub(g, s, item.no, afford >= BigInt(limit) ? limit : Number(afford));
  a.balance = String(BigInt(a.balance) - COST * BigInt(got));
  a.exchanged += got;
  return `${item.name}を${got}本交換 (今期あと${LIKE_RULES.perPeriod - a.exchanged}本)`;
}

export function earnLikes(g: Game, s: Shop, amount: bigint, at = g.now): string {
  if (!canEarn(s, amount)) throw new GameError('いいねの記録上限を超えるため納品できません');
  const a = account(g, s, at);
  a.total = String(BigInt(a.total) + amount);
  a.balance = String(BigInt(a.balance) + amount);
  a.periodEarned = String(BigInt(a.periodEarned) + amount);
  a.monthEarned = String(BigInt(a.monthEarned) + amount);
  const got = a.auto ? exchange(g, s, a) : null;
  save(g, s, a);
  return `納品で＋${amount}いいね${got ? '、' + got : ''}。残り${a.balance}いいね`;
}

/** 操作は /actions 経由に限る。読み取りでは在庫・残高とも動かさない。 */
export function changeLikes(g: Game, s: Shop, auto: unknown, count: unknown): string[] {
  const a = account(g, s, g.now);
  let msg: string;
  if (typeof auto === 'boolean' && count === undefined) {
    a.auto = auto;
    const got = auto ? exchange(g, s, a) : null;
    msg = `ハッカ味の自動交換を${auto ? 'オン' : 'オフ'}にしました${got ? '。' + got : ''}`;
  } else if (auto === undefined && typeof count === 'number' && Number.isSafeInteger(count) && count > 0 && count <= LIKE_RULES.perPeriod) {
    const got = exchange(g, s, a, count);
    if (!got) throw new GameError('交換できません。所持いいね・今期の残り本数・倉庫の空きを確かめてください');
    msg = got;
  } else {
    throw new GameError(`likes は auto (true / false) または count (1〜${LIKE_RULES.perPeriod}本) のどちらかを指定してください`);
  }
  save(g, s, a);
  g.writeLog(0, s.id, 0, msg);
  return [msg + `。残り${a.balance}いいね`];
}

/** 持ち越し分は通常の決算の生存店ループ内でだけ再試行。通常の tick では全店を回らない。 */
export function exchangeCarried(g: Game, s: Shop, at: number): void {
  if (!s.status || !s.likes?.auto || BigInt(s.likes.balance) < COST) return;
  const a = account(g, s, at);
  const got = exchange(g, s, a);
  if (!got) return;
  save(g, s, a);
  g.writeLog(0, s.id, 0, `いいねの繰り越し分で${got}。残り${a.balance}いいね`, false, true);
}

export function periodEarned(g: Game, s: Shop, at = g.now): string {
  const period = g.periodAt(at);
  if (s.likes?.period === period) return s.likes.periodEarned;
  const closing = g.closingLikes.get(s.id);
  return closing?.period === period ? closing.earned : '0';
}

/** 月間・累計は表示だけ。正の獲得数、同点なら店idの小さい順で必ず最大3店。 */
export function likeRanking(g: Game, span: 'period' | 'month' | 'total', at = g.now) {
  const month = monthAt(g, at);
  const rows: { shop_id: number; shop: string; likes: string }[] = [];
  for (const s of g.shops) {
    if (!s.status || !s.likes) continue;
    const value = span === 'period' ? periodEarned(g, s, at)
      : span === 'total' ? s.likes.total : s.likes.month === month ? s.likes.monthEarned : '0';
    if (value === '0') continue;
    rows.push({ shop_id: s.id, shop: s.shopname, likes: value });
    // 上位の短いリストだけを持つ。非負・先頭ゼロ無しの10進文字列は桁数→辞書順。
    rows.sort((a, b) => b.likes.length - a.likes.length || (a.likes === b.likes ? a.shop_id - b.shop_id : a.likes > b.likes ? -1 : 1));
    if (rows.length > LIKE_RULES.winners) rows.pop();
  }
  return rows;
}

/** 全店の決算だけで呼ぶ (改装開始時の店ごとの仮決算では表彰しない)。1位に花印 (名誉)、3位まで景品。 */
export function awardLikes(g: Game, at: number): void {
  const period = g.periodAt(at - 1);
  if (period <= (g.world.likesSettledThrough ?? -Infinity)) return;
  const top = likeRanking(g, 'period', at - 1);
  g.world.likesSettledThrough = period;
  g.closingLikes.clear();
  for (const [i, row] of top.entries()) {
    const s = g.shopById(row.shop_id)!;
    if (i === 0) {
      const old = s.likes!;
      save(g, s, { ...old, flowers: String(BigInt(old.flowers) + 1n) });
    }
    const list = LIKE_PRIZES[i];
    const prize = list[Math.trunc(g.rand(list.length))];
    const [itemno, count] = prize.pick[Math.trunc(g.rand(prize.pick.length))];
    const item = g.items[itemno];
    const got = g.addItem(s, itemno, count);
    g.writeLog(1, 0, 0, `納品いいね第${i + 1}位：${s.shopname}さん (${row.likes}いいね)${i === 0 ? ' に記念の花印と' : ' に'}${prize.name}を贈りました。`);
    g.writeLog(0, s.id, 0, `納品いいね第${i + 1}位の賞品として${item.name}を${count}${item.scale}獲得しました` +
      (got < count ? ` (最大所持数を超えた${count - got}${item.scale}は破棄)` : ''));
  }
}
