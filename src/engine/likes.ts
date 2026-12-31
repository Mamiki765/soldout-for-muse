// SOLD OUT for Muse — 他店への納品いいね。残高だけを使い、記録は減らさない。
// This program is free software under the GNU GPL v2 or later. See LICENSE.

import { BASE_ITEMS, itemNoByName } from '../data/catalog.js';
import { GameError, type Game } from './game.js';
import { CELEBRATION_GOODS, giveCelebration, givePrize } from './prize.js';
import { addItemSub } from './scripts.js';
import type { Shop } from './types.js';

export const LIKE_RULES = {
  price: 5000, perPeriod: 2, winners: 3, mint: itemNoByName('タイムシガレット（ハッカ味）'),
};

/** 景品の1つ: 表示名と [品番, 数] の組 (複数あればそのうち1つをランダム)。 */
type Prize = { name: string; pick: [number, number][] };
const gift = (c: number): Prize => ({ name: `ギフト券${c}枚`, pick: [[itemNoByName('ギフト券'), c]] });
const mints = (c: number): Prize => ({ name: `タイムシガレット（ハッカ味）${c}本`, pick: [[itemNoByName('タイムシガレット（ハッカ味）'), c]] });
const celebrate: Prize = { name: 'お祝いグッズ', pick: CELEBRATION_GOODS.map((no): [number, number] => [no, 1]) };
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
  /** いいねショップで買った回数。p は今期、m は今月の枠ごと (2.15.0) */
  bought: LikeBought;
}

export interface LikeBought { p: Record<string, number>; m: Record<string, number> }

function monthAt(g: Game, at: number): string {
  return new Date((at + g.config.tzOffset) * 1000).toISOString().slice(0, 7);
}

/** 旧版で今期すでに配った本数だけを引き継ぐ。過去の納品には付けない。 */
export function legacyLikes(g: Game, s: Shop): LikeAccount | undefined {
  const stats = g.world.orderStats;
  const used = stats?.thanked?.[s.id];
  if (!stats || !used) return undefined;
  return { total: '0', balance: '0', period: stats.period, periodEarned: '0', exchanged: used,
    month: '', monthEarned: '0', auto: true, flowers: '0', bought: { p: {}, m: {} } };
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
    bought: {
      p: old?.period === period ? { ...old.bought?.p } : {},
      m: old?.month === month ? { ...old.bought?.m } : {},
    },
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

/**
 * 納品ではないいいね (独占販売、2.27.0)。使える残高と累計だけに足し、期・月の納品いいね (順位と賞品) には数えない。
 * 記録の上限を超えるときは足さずに false
 */
export function addBonusLikes(g: Game, s: Shop, amount: bigint, at: number): boolean {
  if (!canEarn(s, amount)) return false;
  const a = account(g, s, at);
  a.total = String(BigInt(a.total) + amount);
  a.balance = String(BigInt(a.balance) + amount);
  save(g, s, a);
  return true;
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
    g.writeLog(1, 0, 0, `納品いいね第${i + 1}位：${s.shopname}さん (${row.likes}いいね)${i === 0 ? ' に記念の花印と' : ' に'}${prize.name}を贈りました。`);
    const head = `納品いいね第${i + 1}位の`;
    if (prize === celebrate) giveCelebration(g, s, head);
    else givePrize(g, s, head, ...prize.pick[Math.trunc(g.rand(prize.pick.length))]);
  }
}

// ---- いいねショップ (2.15.0) ----
// 1いいね = 0.2円相当 (12/17 リカさん決定)。値段は「品の標準価格 × 数 × 1円あたりのいいね」で出し、品ごとに手で書かない。
// 縛りのない品は基準どおり。決算ごと・月ごとに戻る枠の品は基準より安く (ハッカ味と同じ考え)。

/** 1円あたりのいいね。free=0.2円、period=0.4円、month=0.5円相当 */
export const LIKE_SHOP_RATE = { free: 5, period: 2.5, month: 2 } as const;
type Span = keyof typeof LIKE_SHOP_RATE;

/** 品ぞろえの1枠。rotation が2つ以上なら期 (period) か月 (month) ごとに順に入れ替わる */
export interface LikeShopSlot {
  slot: string;
  span: Span;
  /** [品番, 1回に買う数] の並び */
  rotation: [number, number][];
  /** 入れ替えの歩幅とずらし (同じ並びを2枠で分けるとき) */
  step?: number;
  offset?: number;
  /** 1期・1か月に買える回数 (free は所持上限だけ) */
  limit?: number;
  /** 標準価格を持たない品の1個あたりの値打ち (円) */
  yen?: number;
  /** 値段をこのいいねに固定 (ココア味はハッカ味と同じ値段) */
  likes?: number;
  /** この枠だけの1円あたりのいいね */
  rate?: number;
}

const n = itemNoByName;
const fixed = (name: string, count = 1): [number, number][] => [[n(name), count]];
/** 旧版の購入枠 book1/book2 を今月だけ引き継ぐための並び。 */
const LEGACY_MONTH_BOOKS = ['剣の鍛え方', '盾の作り方', '鎧の作り方', '杖の作り方', '調香の手引き', '乳菓のレシピ', '装飾細工の図案集']
  .map((x): [number, number] => [n(x), 1]);
/** 13職の職業用品 (転職のススメで選ぶ本・地図・本執筆キット・ミノタウロス♀) */
export const JOB_GOODS = [...new Set(BASE_ITEMS[n('転職のススメ')].uses.map((u) => Number(u.params[0])).filter((id) => id > 0))];
const ADVANCED_BOOKS = ['調香の手引き', '乳菓のレシピ', '装飾細工の図案集'].map(n);
/** 職業用品は品ごとに「一番高い職業用品×この数」の値段ぶんまで月に買える (2.17.0 リカさん: 高い本は3冊、ミノは21匹) */
export const MONTH_JOB_GOODS_BASIS = 3;
/** 上位本は各品月に何冊まで */
export const MONTH_ADVANCED_BOOK_LIMIT = 3;
const JOB_GOODS_YEN = MONTH_JOB_GOODS_BASIS * Math.max(...JOB_GOODS.map((id) => BASE_ITEMS[id].price));
/** 職業用品1品の月の上限 (品データの値段から決まる) */
export const jobGoodsLimit = (item: number) => Math.max(1, Math.floor(JOB_GOODS_YEN / BASE_ITEMS[item].price));
/** 職業用品と上位本は合わせて月にこのいいねまで (一番高い職業用品×3の値段を月がわりの物差しで。カタログ・福袋・ギフト券は別) */
export const MONTH_JOB_LIKES = Math.ceil(JOB_GOODS_YEN * LIKE_SHOP_RATE.month);
const jobBookSlot = (item: number) => 'jobbook-' + item;
const isJobBookSlot = (slot: string) => slot.startsWith('jobbook-');
/** 日替わり素材: 市場に出にくい・足りないと声が出た品を、標準価格でだいたい1万円ぶん */
const DAILY_MATERIALS: [string, number][] = [
  ['黒玉の原石', 7], ['大理石', 4], ['宝石原石', 20], ['魔石', 10], ['銘木', 2], ['舶来の織物', 1], ['研磨宝石', 4], ['ミスリル線', 3],
];
const CATALOGS = ['家具カタログ1「はじめての店先」', '家具カタログ2「本と星の書斎」', '家具カタログ3「相棒のいる寝室」', '家具カタログ4「縁側と喫茶室」', '家具カタログ5「仕事場」'];

export const LIKE_SHOP: LikeShopSlot[] = [
  // 縛りなし: プレイヤーが作らない (市場から来る)、所持上限の小さい道具・消耗品だけ
  // slot の名前は 2.16 までの並びのまま (本執筆キット free2・地図とミノ free5〜8 は 2.17.0 で月がわりへ移したので欠番)。
  // slot で品を覚えている道具が、別の品にすり替わらないように
  ...([['free1', '解体/梱包キット'], ['free3', '修行キット'], ['free4', '広告パック']] as const)
    .map(([slot, x]): LikeShopSlot => ({ slot, span: 'free', rotation: fixed(x) })),
  // 2.17.0 宝くじ（いいね）: 効果は宝くじと同じで、陳列・郵便・他店からの購入ができない (お金に替えて回せない)。
  // 値段は宝くじの標準価格を基準の物差しで (目安箱#69、限りのある枠を買い切ったあとのいいねの使い道)
  { slot: 'lottery', span: 'free', rotation: fixed('宝くじ（いいね）'), yen: BASE_ITEMS[n('宝くじ')].price },
  // 決算ごと
  { slot: 'cocoa', span: 'period', rotation: fixed('タイムシガレット（ココア味）'), limit: 2, likes: LIKE_RULES.price },
  { slot: 'daily', span: 'period', rotation: DAILY_MATERIALS.map(([x, c]): [number, number] => [n(x), c]), limit: 1 },
  // 月ごと
  ...JOB_GOODS.map((item): LikeShopSlot => ({ slot: jobBookSlot(item), span: 'month', rotation: [[item, 1]], limit: jobGoodsLimit(item) })),
  ...ADVANCED_BOOKS.map((item): LikeShopSlot => ({ slot: jobBookSlot(item), span: 'month', rotation: [[item, 1]], limit: MONTH_ADVANCED_BOOK_LIMIT })),
  { slot: 'catalog', span: 'month', rotation: CATALOGS.map((x): [number, number] => [n(x), 1]), limit: 1 },
  { slot: 'bag', span: 'month', rotation: fixed('おしごと福袋'), limit: 1, yen: 30000 },
  { slot: 'gift', span: 'month', rotation: fixed('ギフト券'), limit: 5, rate: LIKE_SHOP_RATE.period },
];

/** 日本時間の暦月を通し番号に (入れ替えの順番用) */
function monthIndex(month: string): number {
  const [y, m] = month.split('-').map(Number);
  return y * 12 + m - 1;
}

/** 次の月の始まり (日本時間0時) */
function monthEnd(g: Game, month: string): number {
  const [y, m] = month.split('-').map(Number);
  return Date.UTC(y, m, 1) / 1000 - g.config.tzOffset;
}

export interface LikeShopOffer {
  slot: string; span: Span; item: number; name: string; count: number; scale: string;
  likes: number; limit: number | null; resets_at: number | null;
}

export interface LikeShopLine extends LikeShopOffer {
  left: number | null;
}

/** 1回ぶんの値段 (いいね)。切り上げ */
export function slotLikes(g: Game, s: LikeShopSlot, item: number, count: number): number {
  if (s.likes !== undefined) return s.likes;
  return Math.ceil((s.yen ?? g.items[item].price) * count * (s.rate ?? LIKE_SHOP_RATE[s.span]));
}

/** 今の品ぞろえは全店共通。購入履歴・残高を読まず、期と月の番号だけで決める。 */
export function likeShopLineup(g: Game): LikeShopOffer[] {
  const period = g.periodAt(g.now);
  const month = monthAt(g, g.now);
  const periodEnd = g.periodAfter(g.now);
  return LIKE_SHOP.map((s) => {
    const key = s.span === 'month' ? monthIndex(month) : period;
    const [item, count] = s.rotation[((key * (s.step ?? 1) + (s.offset ?? 0)) % s.rotation.length + s.rotation.length) % s.rotation.length];
    const it = g.items[item];
    return {
      slot: s.slot, span: s.span, item, name: it.name, count, scale: it.scale, likes: slotLikes(g, s, item, count),
      limit: s.limit ?? null,
      resets_at: s.span === 'free' ? null : s.span === 'period' ? periodEnd : monthEnd(g, month),
    };
  });
}

/** 月の記録 (bought.m) に、職業用品・上位本に実際に払ったいいねの合計を残す欄。slot 名ではない (jobbook- で始めない) */
export const JOB_LIKES_SPENT = 'job_likes_spent';
/**
 * 2.16 までに月の本の枠 (book1/book2・jobbook-) で買った本の、そのときの標準価格。2.17.0 で値段が変わった本だけ書く
 * (装飾細工の図案集は 2.17.0 で値上げ)。切り替え前に買った分を今の値段で数え直さないための記録で、バランスの数字ではない
 */
const PRICE_BEFORE_2170 = new Map<number, number>([[n('装飾細工の図案集'), 80000]]);
/** 2.16 までの月の本の枠 (book1/book2) に、その月に並んでいた本 */
export function legacyMonthBooks(month: string): number[] {
  return [0, 1].map((i) => LEGACY_MONTH_BOOKS[(monthIndex(month) * 2 + i) % LEGACY_MONTH_BOOKS.length][0]);
}

/** 買ったときの1冊のいいね (2.16 までの月がわりの物差し) */
const likesBefore2170 = (g: Game, item: number, count: number) =>
  Math.ceil((PRICE_BEFORE_2170.get(item) ?? g.items[item].price) * count * LIKE_SHOP_RATE.month);

/**
 * 今月 jobbook- の枠に払ったいいね。2.17.0 からは JOB_LIKES_SPENT に足していく。
 * その欄がまだ無い月 (2.16 のうちに jobbook- で本を買った月) は、買った冊数を 2.16 の値段で数えて始まりにする
 * (2.16 の jobbook- 枠は本だけ・各1冊・月がわりの物差し)
 */
function jobLikesSpent(g: Game, a: LikeAccount): number {
  const spent = a.bought.m[JOB_LIKES_SPENT];
  if (spent !== undefined) return spent;
  let sum = 0;
  for (const [slot, count] of Object.entries(a.bought.m)) {
    if (isJobBookSlot(slot) && count) sum += likesBefore2170(g, Number(slot.slice('jobbook-'.length)), count);
  }
  return sum;
}

/**
 * 今月の職業用品・上位本に使ったいいね。2.17.0 からの購入は払ったいいねの記録 (JOB_LIKES_SPENT) で、
 * 旧版の book1/book2 は買ったときの値段 (月がわりの物差し) で数える。値段が変わっても、買った分を今の値段で数え直さない
 */
function usedJobLikes(g: Game, a: LikeAccount): { used: number; legacy: { item: number; count: number }[] } {
  const legacy = legacyMonthBooks(a.month).map((item, i) => ({ item, count: a.bought.m['book' + (i + 1)] ?? 0 }));
  let used = jobLikesSpent(g, a);
  for (const x of legacy) {
    if (x.count) used += likesBefore2170(g, x.item, x.count);
  }
  return { used, legacy };
}

/** 店ごとの残り回数は認証済みの表示・購入でだけ使う。 */
function lineup(g: Game, a: LikeAccount): LikeShopLine[] {
  const offers = likeShopLineup(g);
  const { used: usedLikes, legacy } = usedJobLikes(g, a);
  const jobLeft = Math.max(0, MONTH_JOB_LIKES - usedLikes);
  return offers.map(({ resets_at, ...offer }) => {
    const used = offer.span === 'free' ? 0 : (offer.span === 'period' ? a.bought.p : a.bought.m)[offer.slot] ?? 0;
    const jobBook = isJobBookSlot(offer.slot);
    const oldUsed = jobBook ? legacy.find((x) => x.item === offer.item)?.count ?? 0 : 0;
    const sharedLeft = jobBook ? Math.floor(jobLeft / offer.likes) : Infinity;
    return { ...offer, left: offer.limit === null ? null : Math.max(0, Math.min(offer.limit - used - oldUsed, sharedLeft)), resets_at };
  });
}

/** GET /likes/shop。読むだけでは保存しない */
export function likeShopData(g: Game, s: Shop) {
  const a = account(g, s, g.now);
  const used = Math.min(MONTH_JOB_LIKES, usedJobLikes(g, a).used);
  return {
    balance: a.balance, yen_per_like: 1 / LIKE_SHOP_RATE.free, month_key: a.month,
    job_likes: { limit: MONTH_JOB_LIKES, used, left: MONTH_JOB_LIKES - used },
    items: lineup(g, a),
  };
}

/** 月がわりの職業用品・上位本の決まり (文字版・観戦画面で共用)。先に残り/上限を見せ、上限のわけは補足に */
export const JOB_GOODS_RULE = `月の上限は、いちばん高い職業用品${MONTH_JOB_GOODS_BASIS}個分。13職の職業用品と上位本で共通で、どれを組み合わせてもかまいません (品ごとの回数の上限もあります。家具カタログ・福袋・ギフト券は別)。`;
export const jobLikesLine = (left: number | null) =>
  `今月、職業用品に使えるいいね: ${left === null ? '' : `残り${left.toLocaleString('ja-JP')} / `}上限${MONTH_JOB_LIKES.toLocaleString('ja-JP')}`;

export function likeShopText(d: ReturnType<typeof likeShopData>): string {
  const head = { free: '■ いつでも (所持上限まで)', period: '■ 決算ごとに戻る枠', month: `■ 月がわり (${d.month_key})` };
  const out = [`所持${d.balance}いいね。1いいね = ${d.yen_per_like}円相当。買う {"type":"likes_buy","item":品番,"count":回数} (時間はかかりません)`];
  for (const span of ['free', 'period', 'month'] as const) {
    out.push(head[span]);
    if (span === 'month') out.push(jobLikesLine(d.job_likes.left), JOB_GOODS_RULE);
    for (const x of d.items.filter((l) => l.span === span)) {
      out.push(`${x.item} ${x.name}×${x.count}${x.scale} ${x.likes}いいね` + (x.left === null ? '' : ` 残り${x.left}/${x.limit}回`));
    }
  }
  out.push('ハッカ味の交換は GET /api/v1/likes (自動交換をオフにすると、いいねを貯めてここで使えます)');
  return out.join('\n') + '\n';
}

/** 所持いいねから払い、残りを返す。足りなければ何も変えない (品でないもの = いいね家具の支払い。2.26.0) */
export function spendLikes(g: Game, s: Shop, likes: number, what: string): string {
  const a = account(g, s, g.now);
  const left = BigInt(a.balance) - BigInt(likes);
  if (left < 0n) throw new GameError(`いいねが足りません (${what}は${likes}いいね、所持${a.balance})`);
  a.balance = String(left);
  save(g, s, a);
  return a.balance;
}

/** いいねで買う。回数は枠の残り・所持いいね・所持上限 (1回ぶんが丸ごと入る数) のうち少ないほうまで */
export function buyLikeShop(g: Game, s: Shop, item: unknown, count: unknown = 1): string[] {
  if (typeof item !== 'number' || !Number.isSafeInteger(item)) throw new GameError('likes_buy は item (品番) を指定してください。品ぞろえは GET /api/v1/likes/shop');
  if (typeof count !== 'number' || !Number.isSafeInteger(count) || count < 1 || count > 999) throw new GameError('count は 1〜999 (回数) で指定してください');
  const a = account(g, s, g.now);
  const line = lineup(g, a).find((x) => x.item === item);
  if (!line) throw new GameError(`品番${item}は今のいいねショップにありません。品ぞろえは GET /api/v1/likes/shop`);
  let times = count;
  if (line.left !== null) {
    if (!line.left) throw new GameError(`${line.name}は今の枠を買い切りました (${line.span === 'period' ? '次の決算' : '来月'}に戻ります)`);
    times = Math.min(times, line.left);
  }
  const afford = BigInt(a.balance) / BigInt(line.likes);
  if (afford < BigInt(times)) times = Number(afford);
  if (!times) throw new GameError(`いいねが足りません (${line.name}×${line.count}${line.scale}は${line.likes}いいね、所持${a.balance})`);
  const it = g.items[item];
  times = Math.min(times, Math.floor((it.limit - s.item[item - 1]) / line.count));
  if (times <= 0) throw new GameError(`${it.name}は所持上限のため入りません`);
  addItemSub(g, s, item, times * line.count);
  const spent = BigInt(line.likes) * BigInt(times);
  a.balance = String(BigInt(a.balance) - spent);
  if (line.span !== 'free') {
    const box = line.span === 'period' ? a.bought.p : a.bought.m;
    // 払ったいいねを先に記録 (2.16 のうちに買った分があれば、その始まりの値に足す。冊数を足す前に読む)
    if (isJobBookSlot(line.slot)) a.bought.m[JOB_LIKES_SPENT] = jobLikesSpent(g, a) + Number(spent);
    box[line.slot] = (box[line.slot] ?? 0) + times;
  }
  save(g, s, a);
  const msg = `いいねショップで${it.name}を${times * line.count}${it.scale}買いました (${spent}いいね)`;
  g.writeLog(0, s.id, 0, msg);
  return [msg + `。残り${a.balance}いいね` + (line.left === null ? '' : `、この枠は残り${line.left - times}回`)];
}
