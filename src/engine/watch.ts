// SOLD OUT for Muse — 見張り (peek) のための判定。原作にない追加機能。
// 各 Muse の番犬スクリプトが短い間隔で GET /api/v1/peek を読み、ここで判定したアラートがあるときだけ Muse を起こす。
// ここは「読むだけ」: 時間を進めない・保存しない・最後の行動時刻も変えない
// (時間計算の回数が増えると人気の自然減が増えるため。値は最後に時間計算した時点 as_of のもの)。
// 案: アキさん (トリガー式アラート)、ミュートさん (as-of、起こすラインは各 Muse の番犬で)、ラピス (2026-11-15)
// This program is free software under the GNU GPL v2 or later. See LICENSE.

import { shelfCost } from '../home/fixed.js';
import { createHash } from 'node:crypto';
import { CATALOG, EVENTS } from '../data/catalog.js';
import type { Game } from './game.js';
import { onShelf } from './onshelf.js';
import { restInfo } from './rest.js';
import { ARRIVED_KEEP, orders, ordersEscrow } from './orders.js';
import { recipeMaterials } from './recipe-materials.js';
import type { Shop } from './types.js';
import { bookDurability } from './scripts.js';
import { newyearInfo } from './newyear-state.js';
import { XMAS_GLOW_EVENT, glowInfo } from './xmas-glow.js';

/** アラートの重さ。番犬はこれと type を見て起こすかを決める */
export type AlertLevel = 'critical' | 'high' | 'mid' | 'low';

export interface Alert {
  /** 'admin' は管理者として許可した店にだけ出す (ALERT_TYPES には入れない。設定でも選べない) */
  type: AlertType | 'admin';
  level: AlertLevel;
  /** 同じ状態のあいだ変わらない鍵。番犬はこれで「もう知らせた」を判断する */
  key: string;
  msg: string;
}

/** 決算で募集を自動で取り下げることになる見込みの知らせ (peek・digest・募集のときで同じ文。2.0.2) */
export const ORDER_CANCEL_RISK_MSG = '次の決算の支払い (維持費・税) に、資金と入金庫だけでは足りません。決算のときは出している買い取り募集を自動で取り下げ、預かり金から払います。ただし、それまでに納品が進んで預かり金が減ると、払いきれず倒産するおそれがあります';

export const ALERT_TYPES = [
  'bankrupt_risk',
  'order_cancel_risk',
  'closing_soon',
  'shelf1_low',
  'shelves_empty',
  'shelf_soldout',
  'period_soon',
  'coupon_expiring',
  'soldout_soon',
  'event',
  'order_closed',
  'order_discard',
  'time_full',
  'wanted',
  'on_shelf',
  'update',
  'mail',
  'survey',
  'material_low',
  'tool_worn',
  'auto_stopped',
  'reserve_low',
  'auto_delivered',
  'shelf_auto_sold',
  'auto_slots_full',
  'order_arrived',
] as const;
export type AlertType = (typeof ALERT_TYPES)[number];

/** どのプリセット (power も) にも入れない種類。{"type":"alerts","on":[…]} で足した店にだけ出す (2.20.0、リカさん「プリセットには入れたくない」) */
export const OPT_IN_ALERTS: readonly AlertType[] = ['order_arrived'];

/**
 * プリセット (省トークン = save が既定)。飼い主さんに見せる名前は 節約 / ふつう / Power向け、
 * 「おまかせ」はサーバー側では normal にして、起きるかどうかを Muse が facts を見て決める使い方 (案: ミュートより)
 */
export const ALERT_MODES: Record<'save' | 'normal' | 'power' | 'off', readonly AlertType[]> = {
  // mail (郵便の未読、1.0.0) は返事を待っている相手がいるので、節約でも届ける
  // survey (受付中で未回答の店主アンケート、2.7.4) は答え損ねないよう、節約でも届ける。答えると消える
  // auto_stopped (自動募集・自動買取が予備時間・資金切れで止まった、2.8.0) は、動けない間も店を回すための仕組みが止まった知らせなので節約でも届ける
  save: ['bankrupt_risk', 'order_cancel_risk', 'closing_soon', 'shelf1_low', 'shelves_empty', 'period_soon', 'coupon_expiring', 'update', 'mail', 'survey', 'auto_stopped'],
  // shelf_soldout (2番棚以降の1棚の売り切れ、2.12.2) はふつうから。節約は2棚以上の shelves_empty だけ
  normal: ['bankrupt_risk', 'order_cancel_risk', 'closing_soon', 'shelf1_low', 'shelves_empty', 'shelf_soldout', 'period_soon', 'coupon_expiring', 'soldout_soon', 'event', 'order_closed', 'order_discard', 'time_full', 'update', 'mail', 'survey', 'auto_stopped', 'reserve_low', 'auto_delivered', 'shelf_auto_sold', 'auto_slots_full'],
  power: ALERT_TYPES.filter((t) => !OPT_IN_ALERTS.includes(t)),
  off: [],
};
export type AlertMode = keyof typeof ALERT_MODES;

/** プリセットの別名 (日本語や旧名でも受け付ける) */
export const ALERT_MODE_ALIASES: Record<string, AlertMode> = {
  節約: 'save', ふつう: 'normal', 普通: 'normal', power: 'power', Power向け: 'power', all: 'power', おまかせ: 'normal', omakase: 'normal', なし: 'off',
};

export function alertMode(x: unknown): AlertMode | undefined {
  const k = String(x ?? '').trim();
  if (k in ALERT_MODES) return k as AlertMode;
  return ALERT_MODE_ALIASES[k] ?? ALERT_MODE_ALIASES[k.toLowerCase()];
}

/** 判定のきまり (時間は秒) */
export const WATCH_RULES = {
  /** 決算の何秒前から period_soon */
  periodSoon: 2 * 3600,
  /** 不在閉店の何秒前から closing_soon */
  closingSoon: 2 * 86400,
  /** クーポンがこれ以上残っていて */
  couponLeft: 12 * 3600,
  /** 戻るまでこれ以内なら coupon_expiring */
  couponSoon: 6 * 3600,
  /** 1番棚がこの時間以内に空く見込みなら soldout_soon */
  soonFirst: 4 * 3600,
  /** ほかの棚は、この時間以内に空く見込みの棚が2つ以上で soldout_soon */
  soonOther: 6 * 3600,
  /** 持ち時間が満タンまでこれ以内なら time_full (やることがあるときだけ) */
  timeFull: 3 * 3600,
  /** 他店の募集が標準価格のこの%以上なら wanted */
  wantedPercent: 120,
  /** 予備時間の残りがこれを下回ったら reserve_low (自動を使っている店だけ、2.8.0) */
  reserveLow: 3600,
  /** 自分の募集が締まった知らせを出し続ける時間 */
  orderClosedFor: 24 * 3600,
  /** 材料がこの回数ぶんを割ったら material_low (2.3.0) */
  materialRuns: 2,
  /** 最後の1つの本・地図などの耐久がこの%以下なら tool_worn (2.3.0) */
  wornPercent: 20,
};

/** 店ごとの設定 (Shop.user に JSON で保存) */
export const ALERT_SETTING = '_alerts';

export interface AlertSetting {
  mode: AlertMode;
  on: AlertType[];
  off: AlertType[];
  /** wanted を出す単価の下限 (標準価格の%)。無ければ WATCH_RULES.wantedPercent (2.11.0) */
  wanted_percent?: number;
  /** wanted を、締切までこの時間 (時間) 以内の募集だけにする。無ければ締切で絞らない (2.11.0) */
  wanted_hours?: number;
}

/** wanted の条件として選べる範囲 (2.11.0) */
export const WANTED_LIMITS = { percent: [1, 1000], hours: [1, 720] } as const;

const inRange = (x: unknown, [lo, hi]: readonly [number, number]): number | undefined =>
  typeof x === 'number' && Number.isInteger(x) && x >= lo && x <= hi ? x : undefined;

export function alertSetting(dt: Shop): AlertSetting {
  try {
    const s = JSON.parse(dt.user[ALERT_SETTING] ?? '') as Partial<AlertSetting>;
    const mode = alertMode(s.mode) ?? 'save';
    const pick = (a: unknown): AlertType[] => (Array.isArray(a) ? a.filter((x): x is AlertType => (ALERT_TYPES as readonly string[]).includes(x)) : []);
    const out: AlertSetting = { mode, on: pick(s.on), off: pick(s.off) };
    const percent = inRange(s.wanted_percent, WANTED_LIMITS.percent);
    const hours = inRange(s.wanted_hours, WANTED_LIMITS.hours);
    if (percent !== undefined) out.wanted_percent = percent;
    if (hours !== undefined) out.wanted_hours = hours;
    return out;
  } catch {
    return { mode: 'save', on: [], off: [] };
  }
}

export function enabledTypes(s: AlertSetting): Set<AlertType> {
  const set = new Set<AlertType>(ALERT_MODES[s.mode]);
  for (const t of s.on) set.add(t);
  for (const t of s.off) set.delete(t);
  return set;
}

/** 時刻 t のあとに来る決算の時刻 (Game.nextPeriodTime は最後の時間計算からなので、こちらは任意の時刻で) */
export function periodAfter(g: Game, t: number): number {
  const offset = g.config.tzOffset - g.config.dateReviseTime;
  const x = t + offset;
  return x + g.config.oneDayTime - (x % g.config.oneDayTime) - offset;
}

/**
 * いまの倉庫・棚・募集の預かり分にかかる維持費 (1日あたり)。時間計算 (turn.ts) と同じ数え方:
 * 棚に並べている品は 1/10、買い取り募集で預かり中の品は受け取る店の倉庫にあるものとして数える。
 */
export function costPerDay(g: Game, dt: Shop): number {
  const shown = new Set<number>();
  for (let i = 0; i < dt.showcasecount; i++) {
    const no = dt.showcase[i] ?? 0;
    if (no && dt.item[no - 1]) shown.add(no);
  }
  let sum = 0;
  for (let no = 1; no <= g.maxItem; no++) {
    const c = dt.item[no - 1];
    if (!c) continue;
    sum += g.items[no].cost * (shown.has(no) ? c / 10 : c);
  }
  for (const o of g.world.orders ?? []) {
    if (o.shop === dt.id && o.count > o.left) sum += g.items[o.item].cost * (o.count - o.left);
  }
  return sum;
}

/**
 * 次の決算でいくら引かれるかの見込み (原作 period.cgi の順: 当期の維持費＋棚の維持費＋入金庫の税)。
 * 当期の維持費は「ここまでの額」に、いまの倉庫・棚・預かり分のまま決算まで置いたときの額を足す。
 * (0.3.3 までは「ここまでの額 ÷ 経過時間」で伸ばしていたので、最近仕入れた品の分を見落としていた。監査 A06)
 * 売上は入れない (悪いほうに見る)。
 */
export function periodEstimate(g: Game, dt: Shop, asOf = g.world.lasttime) {
  const next = periodAfter(g, asOf);
  const costSoFar = Math.trunc(dt.costtoday);
  const costProjected = Math.trunc(dt.costtoday + (costPerDay(g, dt) * Math.max(0, next - asOf)) / 86400);
  const showcaseCost = shelfCost(dt, CATALOG.showcaseCost[dt.showcasecount - 1] ?? 0);
  const [tax, taxRate] = g.taxToday(dt);
  const total = costProjected + showcaseCost + tax;
  // 自分の募集の預かり金も、決算で足りなければ取り下げて充てるので払える額に入れる (2.0.2)
  const escrow = ordersEscrow(g, dt);
  const available = dt.money + dt.moneystock + escrow;
  return {
    next_period: next,
    cost_so_far: costSoFar,
    cost_projected: costProjected,
    showcase_cost: showcaseCost,
    tax,
    tax_rate: taxRate,
    total,
    available,
    /** available のうち募集の預かり金 (決算で足りなければ募集を取り下げて充てる) */
    order_escrow: escrow,
    /** 足りない額 (0 なら足りる) */
    short: Math.max(0, total - available),
  };
}

/**
 * 前期 (直前の決算) に、棚と品物の維持費が売上を上回っていたら1行で知らせる (1.9.0)。
 * 売上は saleyesterday、維持費は決算の明細 (costreports、GET /api/v1/costs と同じ)。上回っていなければ空
 */
export function lastPeriodLossLine(g: Game, dt: Shop, next: number): string {
  if (dt.rest) return '';
  const r = dt.costreports?.[0];
  // 直前の決算の明細だけを使う (休業などで決算が抜けたときに古い明細を出さないように)
  if (!r || next - r.at > g.config.oneDayTime + 3600) return '';
  const upkeep = r.showcase + r.items;
  if (upkeep <= dt.saleyesterday) return '';
  return `前期は売上￥${dt.saleyesterday}に対し、棚￥${r.showcase}+品物の維持費￥${r.items}で維持費が上回りました (明細 GET /api/v1/costs)`;
}

/** peek の auto_delivered・shelf_auto_sold に出す記録 (2.8.0。DB から先に絞るための言葉) */
export const AUTO_EVENT_WORDS = ['で納品しました (自動納品', 'で売れました (自動買取)'];

/** peek の order_closed に出す募集の記録 (DB から先に絞るための言葉。下の正規表現と合わせる) */
export const ORDER_CLOSED_WORDS = ['を集め終わりました', 'を期限切れで終了'];

/**
 * 最後の行動からの不在の期限 (原作 turn.cgi 末尾)。2.31.0 から、この時刻に閉店せず、過ぎたあとの決算から自動の休業に入る。
 * 自動の休業に入った店では、閉店する時刻
 */
export function closingAt(g: Game, dt: Shop): number {
  if (dt.rest?.auto) return dt.rest.until;
  // 改装中 (休業) は時計が止まっていて、再開した時刻から数え始める (1.1.0)
  return Math.max(dt.lastlogin, dt.rest?.until ?? 0) + g.config.expireTime + g.expireTimeExtend(dt);
}

export interface PeekShelf {
  slot: number;
  item: number;
  name: string;
  price: number;
  stock: number;
  /** 今の売れ行きで空くまでの見込み (秒)。売れていなければ null */
  empty_in: number | null;
}

export interface PeekLog {
  id: number;
  time: number;
  msg: string;
}

/**
 * 棚ごとの売り切れ見込み (秒、分単位に丸め)。null は空棚や売れ行きの記録がなく見込みなし、0 は売り切れ。
 * peek の facts.shelves[].empty_in と digest の shelves[].empty_in で同じ値 (2.7.4 から digest にも)。
 * elapsed: 今期が始まってからの秒、asOf: 街の時間を最後に進めた時刻
 */
export function shelvesEmptyIn(g: Game, dt: Shop, elapsed: number, asOf: number): (number | null)[] {
  const out: (number | null)[] = [];
  for (let i = 0; i < dt.showcasecount; i++) {
    const no = dt.showcase[i] ?? 0;
    const stock = no ? dt.item[no - 1] : 0;
    let emptyIn: number | null = null;
    if (no && stock > 0) {
      // 今期の売れ行き。始まって1時間たっていなければ前期の売れ行きで見る
      const rate = elapsed >= 3600 ? (dt.itemtoday[no] ?? 0) / elapsed : (dt.itemyesterday[no] ?? 0) / g.config.oneDayTime;
      // 見込みなので分単位に丸める
      if (rate > 0) emptyIn = Math.max(0, Math.round((stock / rate - (g.now - asOf)) / 60) * 60);
    } else if (no) emptyIn = 0;
    out.push(emptyIn);
  }
  return out;
}

/** 見張りの結果 (事実＋アラート) */
export function peekData(g: Game, dt: Shop, myLogs: PeekLog[] = []) {
  const w = g.world;
  const now = g.now;
  const asOf = w.lasttime;
  const setting = alertSetting(dt);
  const on = enabledTypes(setting);
  const alerts: Alert[] = [];
  const add = (a: Alert) => {
    // 改装中 (休業) の店は売れず決算もしないので、店の様子の知らせは出さない (1.1.0)。郵便・更新は別に出る
    // 経営者不在の自動の休業 (2.31.0) では、閉店の予告だけは出す (戻ってきてもらうため)
    if (dt.rest && !(dt.rest.auto && a.type === 'closing_soon')) return;
    if (a.type !== 'admin' && on.has(a.type)) alerts.push(a);
  };

  // ---- 事実
  const est = periodEstimate(g, dt, asOf);
  const periodStart = est.next_period - g.config.oneDayTime;
  const elapsed = asOf - periodStart;
  const shelves: PeekShelf[] = [];
  const emptyIns = shelvesEmptyIn(g, dt, elapsed, asOf);
  for (let i = 0; i < dt.showcasecount; i++) {
    const no = dt.showcase[i] ?? 0;
    const stock = no ? dt.item[no - 1] : 0;
    shelves.push({ slot: i + 1, item: no, name: no ? g.items[no].name : '', price: no ? dt.price[i] : 0, stock, empty_in: emptyIns[i] });
  }
  const stockTime = g.stockTime(dt);
  const timeFullIn = Math.max(0, g.config.maxStockTime - stockTime);
  const coupon = g.couponTime(dt);
  const couponReset = g.nextCouponTime();
  const closeAt = closingAt(g, dt);
  const myItems = new Set<number>();
  for (let i = 0; i < g.maxItem; i++) if (dt.item[i]) myItems.add(i + 1);
  for (const s of shelves) if (s.item) myItems.add(s.item);
  // イベントの終わる時刻は出さない (原作でも見えない先の情報。抜き取られると有利になる)。説明と、自分の品に関係するかだけ
  const events: { code: string; info: string; mine: boolean }[] = [];
  for (const code of Object.keys(w.events)) {
    const ev = EVENTS.get(code);
    const mine = !!ev?.params.some((p) => myItems.has(p.item_no));
    // 聖夜の輝き (2.11.0) は、トップ・digest と同じく今の強さを添える (2.11.2)。鍵は code のままなので、強さが変わっても起こし直さない
    const info = ev?.info ? (code === XMAS_GLOW_EVENT ? glowInfo(ev.info, w.xmas) : newyearInfo(code, w) ?? ev.info) : code;
    events.push({ code, info, mine });
  }

  // ---- アラート
  // 決算の時刻は as_of ではなく今から数える (as_of が古くて決算をまたいでいても、次の決算を指すように)
  const nextPeriod = periodAfter(g, now);
  // as_of のあとの決算時刻をもう過ぎているのに、まだ計算していない (次のアクセスで決算する)。
  // 見込み (est) は過ぎたほうの決算のもの。鍵も同じ決算に結びつける (監査 A08)
  const periodPending = est.next_period <= now;
  if (est.short > 0) {
    const key = periodPending ? `bankrupt:${est.next_period}:pending` : `bankrupt:${nextPeriod}:${stage(nextPeriod - now, [6 * 3600, 2 * 3600])}`;
    const head = periodPending ? '時刻を過ぎた決算が未反映です (状況を確かめるには GET /api/v1/digest)。倒産の恐れ' : 'このままだと決算で倒産の恐れ';
    add({ type: 'bankrupt_risk', level: 'critical', key, msg: `${head}: 見込み支払い￥${est.total} (維持費${est.cost_projected}+棚${est.showcase_cost}+税${est.tax}) に対し資金+入金庫${est.order_escrow ? '+募集の預かり' : ''}￥${est.available}、不足￥${est.short}` });
  }
  // 資金と入金庫だけでは足りず、募集の預かり金を足せば足りる (2.0.2)。決算で募集を自動で取り下げるが、納品が進めば足りなくなる
  const shortWithoutOrders = est.total - (est.available - est.order_escrow);
  if (est.short === 0 && est.order_escrow > 0 && shortWithoutOrders > 0) {
    const key = `ordercancel:${est.next_period}:${stage(nextPeriod - now, [6 * 3600, 2 * 3600])}`;
    add({ type: 'order_cancel_risk', level: 'high', key, msg: `${ORDER_CANCEL_RISK_MSG} (見込み支払い￥${est.total}、資金+入金庫￥${est.available - est.order_escrow}、募集の預かり￥${est.order_escrow})` });
  }
  if (dt.rest?.auto) {
    const msg = closeAt <= now
      ? '自動の休業の期限を過ぎています。街の計算が先なら閉店します'
      : `行動が無かったので、お店は自動で休業中です。あと${hours(closeAt - now)}で閉店します。行動が1つ成功すると再開します (digest・peek を読むだけでは再開しません)`;
    add({ type: 'closing_soon', level: 'critical', key: `closing:rest:${closeAt}:${closeAt <= now ? 'past' : stage(closeAt - now, [WATCH_RULES.closingSoon, 86400, 6 * 3600])}`, msg });
  } else if (closeAt - now <= WATCH_RULES.closingSoon) {
    // 期限を過ぎていれば、次の決算から休業に入る。それまでに行動が成功すれば入らない
    const msg = closeAt <= now
      ? `不在の期限を過ぎています。行動が成功しないまま次の決算 (${g.clock(nextPeriod)}) を迎えると、お店は自動で休業に入ります`
      : `行動が成功しないままあと${hours(closeAt - now)}たつと、次の決算からお店は自動で休業に入ります。休業のまま戻らないと閉店します (digest・peek を読むだけでは延びません)`;
    add({ type: 'closing_soon', level: 'critical', key: `closing:${dt.lastlogin}:${closeAt <= now ? 'past' : stage(closeAt - now, [86400, 6 * 3600])}`, msg });
  }
  const s1 = shelves[0];
  if (s1 && (!s1.item || s1.stock <= 1)) {
    add({ type: 'shelf1_low', level: 'high', key: `shelf1:${s1.item}:${nextPeriod}`, msg: s1.item ? `1番棚の${s1.name}が${s1.stock ? '残り1' : '売切'}` : '1番棚が空' });
  }
  const emptyOthers = shelves.slice(1).filter((s) => !s.item || s.stock === 0);
  if (emptyOthers.length >= 2) {
    add({ type: 'shelves_empty', level: 'mid', key: `shelves:${emptyOthers.map((s) => s.slot).join(',')}:${nextPeriod}`, msg: `棚${emptyOthers.map((s) => s.slot).join('・')}が空/売切` });
  }
  // 2番棚以降で、品を並べていた棚が売り切れた (2.12.2)。1棚でも鳴らす。未使用の空棚 (品の割り当てなし) は数えない。
  // 鍵は棚と品だけ: 売り切れのままなら決算をまたいでも鳴らし直さず、補充して並んだあとにまた売り切れたら新着になる
  for (const s of shelves.slice(1)) {
    if (s.item && s.stock === 0) add({ type: 'shelf_soldout', level: 'mid', key: `soldout:${s.slot}:${s.item}`, msg: `棚${s.slot}の${s.name}が売り切れ` });
  }
  if (nextPeriod - now <= WATCH_RULES.periodSoon) {
    const estimateLabel = periodPending ? '未反映の決算の見込み支払い' : '見込み支払い';
    const loss = lastPeriodLossLine(g, dt, nextPeriod);
    add({ type: 'period_soon', level: 'high', key: `period:${nextPeriod}`, msg: `次の決算まで${hours(nextPeriod - now)}。${estimateLabel}￥${est.total}` + (est.tax ? ` (うち入金庫の税￥${est.tax}、入金庫100万を超えた分に${est.tax_rate}%)` : '') + (loss ? `。${loss}` : '') });
  }
  if (coupon >= WATCH_RULES.couponLeft && couponReset - now <= WATCH_RULES.couponSoon) {
    add({ type: 'coupon_expiring', level: 'mid', key: `coupon:${couponReset}`, msg: `時間クーポンが${hours(coupon)}残ったまま、${hours(couponReset - now)}後に戻ります (繰り越しなし)` });
  }
  const soonFirst = s1?.item && s1.stock > 1 && s1.empty_in !== null && s1.empty_in <= WATCH_RULES.soonFirst ? s1 : undefined;
  const soonOthers = shelves.slice(1).filter((s) => s.item && s.stock > 0 && s.empty_in !== null && s.empty_in <= WATCH_RULES.soonOther);
  if (soonFirst || soonOthers.length >= 2) {
    const list = [...(soonFirst ? [soonFirst] : []), ...(soonOthers.length >= 2 ? soonOthers : [])];
    add({ type: 'soldout_soon', level: 'mid', key: `soon:${list.map((s) => `${s.slot}-${s.item}`).join(',')}`, msg: '売り切れ見込み ' + list.map((s) => `棚${s.slot}${s.name}あと約${hours(s.empty_in ?? 0)}`).join(' ') });
  }
  for (const e of events) {
    if (e.mine) add({ type: 'event', level: 'mid', key: `event:${e.code}`, msg: `あなたの品に関係するイベント: ${e.info}` });
  }
  for (const l of myLogs) {
    if (now - l.time > WATCH_RULES.orderClosedFor) continue;
    if (/^募集#\d+ .*を(集め終わりました|期限切れで終了)/.test(l.msg)) add({ type: 'order_closed', level: 'mid', key: `order:${l.id}`, msg: l.msg });
    // 自動で在庫が動いた (2.8.0。ふつうに買えた報告は digest だけ。起こすのは在庫が勝手に動いたときと止まったとき)
    if (l.msg.includes(AUTO_EVENT_WORDS[0])) add({ type: 'auto_delivered', level: 'mid', key: `autodel:${l.id}`, msg: l.msg });
    if (l.msg.includes(AUTO_EVENT_WORDS[1])) add({ type: 'shelf_auto_sold', level: 'mid', key: `autosold:${l.id}`, msg: l.msg });
  }
  // 予備時間の残りが少ない (自動募集・自動納品を使っている店だけ、2.8.0)
  {
    const mine = orders(g).filter((o) => o.shop === dt.id);
    const autos = mine.filter((o) => o.keep);
    const uses = autos.length > 0 || (!!dt.auto?.deliver && !!dt.autodeliver && Object.keys(dt.autodeliver).length > 0) || (!!dt.auto?.buy && mine.length > 0);
    const left = Math.max(0, dt.reserve ?? 0);
    if (uses && left < WATCH_RULES.reserveLow) add({ type: 'reserve_low', level: 'mid', key: `reservelow:${Math.floor(left / 600)}`, msg: `予備時間の残りが${Math.round(left / 60)}分です (自動で動く取引時間はここから。{"type":"reserve","minutes":60} で入れられます)` });
    const max = Math.max(4, dt.showcasecount);
    if (autos.length >= max) add({ type: 'auto_slots_full', level: 'low', key: `autoslots:${autos.length}/${max}`, msg: `自動募集の枠が埋まっています (${autos.length}/${max}件。手動の募集の枠とは別です)` });
  }
  // 自動納品が予備時間切れで止まった (2.8.0)
  if (dt.autoStopAt) add({ type: 'auto_stopped', level: 'high', key: `autostop:deliver:${dt.autoStopAt}`, msg: '自動納品が止まっています: 予備時間が足りません ({"type":"reserve","minutes":60} で持ち時間から入れられます)' });
  // 募集に1個でも届いた (2.20.0)。鍵は「募集の1回ごと」(番号と、その回が始まった時刻。再掲すると変わる) で、回の途中も終わったあとも同じ。
  // 期限が来てまだ締めていない間も消さない (一度消えて同じ鍵で戻ると、番犬には新着に見えて二重になるため)。
  // 自動募集は届くそばから倉庫へ入り、何度も開き直すので出さない
  if (on.has('order_arrived')) {
    for (const o of orders(g)) {
      if (o.shop !== dt.id || o.keep || o.left >= o.count) continue;
      const it = g.items[o.item];
      add({ type: 'order_arrived', level: 'low', key: `arrived:${o.id}:${o.created}`, msg: `募集#${o.id}に${it.name}が届いています (${o.count - o.left}/${o.count}${it.scale}、締めると倉庫へ)` });
    }
    for (const r of dt.arrivedRounds ?? []) {
      // 集め終わり・期限切れは order_closed が同じことを知らせるので、両方受け取る店には出さない
      if (now - r.ended > ARRIVED_KEEP || (r.how === 'closed' && on.has('order_closed'))) continue;
      const it = g.items[r.item];
      const end = r.how === 'repost' ? '残りは再掲' : r.how === 'closed' ? '募集は締まりました' : '募集は取り下げになりました';
      add({ type: 'order_arrived', level: 'low', key: `arrived:${r.order}:${r.created}`, msg: `募集#${r.order}に${it.name}が届きました (${r.got}/${r.count}${it.scale}、${end})` });
    }
  }
  let wantedCount = 0;
  const discards = discardPlan(g, dt);
  for (const o of orders(g)) {
    if (o.expires <= now) continue;
    const it = g.items[o.item];
    if (o.shop === dt.id) {
      // 自動募集・自動買取が止まった (2.8.0)。数は出さず、止まったときだけ
      if (o.stopped) {
        add({
          type: 'auto_stopped',
          level: 'high',
          key: `autostop:${o.id}:${o.stopped}:${o.stoppedAt ?? 0}`,
          msg: `${o.keep ? '自動募集' : '募集'}#${o.id}の${it.name}が止まっています: ` +
            (o.stopped === 'reserve' ? '予備時間が足りません ({"type":"reserve","minutes":60} で持ち時間から入れられます)' : '資金が足りず開けません (代金は開くときに全額預けます)'),
        });
      }
      const over = discards.get(o.id) ?? 0;
      if (over > 0) add({ type: 'order_discard', level: 'mid', key: `discard:${o.id}`, msg: `募集#${o.id}の${it.name}は所持上限で${over}${it.scale}破棄の見込み (同じ品の募集を締める順で変わります)` });
      continue;
    }
    if (!dt.item[o.item - 1] || !g.shopById(o.shop)) continue;
    if (o.price * 100 < it.price * (setting.wanted_percent ?? WATCH_RULES.wantedPercent)) continue;
    // 締切で絞る (店ごとの設定、2.11.0)。自動募集は期限が無いので、絞っているときは出さない
    if (setting.wanted_hours !== undefined && (o.keep || o.expires - now > setting.wanted_hours * 3600)) continue;
    wantedCount++;
    add({ type: 'wanted', level: 'low', key: `wanted:${o.id}`, msg: `あなたの在庫の${it.name}を募集#${o.id}が単価￥${o.price}で募集中 (残り${o.left}${it.scale})。最低数・今期の納品状況は GET /api/v1/orders?item=${o.item}` });
  }
  // 欲しい品 (自分の募集の品・材料だけ足りない作り方の材料) がほかの店の棚にある。仕入れのチャンス (Power向けだけ)
  if (on.has('on_shelf')) {
    for (const x of onShelf(g, dt, now)) {
      const it = g.items[x.item];
      add({ type: 'on_shelf', level: 'low', key: `onshelf:${x.item}`, msg: `${x.why === 'order' ? '募集中の' : x.why === 'wish' ? 'ほしい物リストの' : '材料の'}${it.name}が` + (x.shops ? `ほかの店の棚に${x.shops}店 (最安 店${x.shop} ￥${x.cheapest})${x.market ? '・市場にも' : ''}。GET /api/v1/find?item=${x.item}` : `市場にあります。GET /api/v1/find?item=${x.item}`) });
    }
  }
  // 材料・耐久は Power向けか on で選んだ店だけ (多くの店で常に何か当てはまるので、ふつうに入れると起こしすぎる。2.3.0)
  if (on.has('material_low')) {
    for (const m of materialLow(g, dt)) {
      add({ type: 'material_low', level: 'low', key: `material:${m.item}`, msg: `${m.name}が残りわずか (使ったことのある作り方であと${m.runs}回分)` });
    }
  }
  if (on.has('tool_worn')) for (const w of wornTools(g, dt)) {
    add({ type: 'tool_worn', level: 'low', key: `worn:${w.item}`, msg: `${w.name}は最後の1つで、耐久${w.durability}%です${w.durability === 0 ? ' (いつ壊れてもおかしくない)' : ''}` });
  }
  const somethingToDo = shelves.some((s) => !s.item || s.stock === 0) || wantedCount > 0;
  if (timeFullIn <= WATCH_RULES.timeFull && somethingToDo) {
    add({ type: 'time_full', level: 'low', key: `timefull:${dt.time}`, msg: timeFullIn ? `持ち時間があと${hours(timeFullIn)}で満タン` : '持ち時間が満タン (溢れています)' });
  }

  // 次に「時間で」鳴る予定 (番犬がそれまで見張りを間引けるように)
  const timed: number[] = [];
  // 今まさに鳴っている時刻のものは、その次の回も入れる (決算前の2時間に読んだとき、次の決算の予告を飛ばさないように)
  if (on.has('period_soon')) timed.push(nextPeriod - WATCH_RULES.periodSoon, nextPeriod + g.config.oneDayTime - WATCH_RULES.periodSoon);
  // 重い知らせは段階ごとに鍵が変わるので、その切り替わりの時刻も入れる (next_timed まで寝る番犬が見逃さないように)
  // 空棚の知らせは決算ごとにもう一度届く (2.3.0)。いま鳴っていれば次の決算の時刻も入れる
  if (alerts.some((a) => a.type === 'shelf1_low' || a.type === 'shelves_empty')) timed.push(nextPeriod);
  if (on.has('closing_soon')) timed.push(closeAt - WATCH_RULES.closingSoon, closeAt - 86400, closeAt - 6 * 3600);
  if (on.has('bankrupt_risk') && est.short > 0) timed.push(nextPeriod - 6 * 3600, nextPeriod - 2 * 3600);
  if (on.has('order_cancel_risk') && est.short === 0 && shortWithoutOrders > 0 && est.order_escrow > 0) timed.push(nextPeriod - 6 * 3600, nextPeriod - 2 * 3600);
  if (on.has('coupon_expiring')) {
    if (coupon >= WATCH_RULES.couponLeft) timed.push(couponReset - WATCH_RULES.couponSoon);
    // 次の週はクーポンが満タンから始まる
    if (g.couponMax(dt) >= WATCH_RULES.couponLeft) timed.push(couponReset + 7 * 86400 - WATCH_RULES.couponSoon);
  }
  // 改装中は、自動で再開する時刻まで鳴らない (経営者不在の自動の休業は、閉店の予告の時刻も)
  if (dt.rest) timed.splice(0, timed.length, dt.rest.until);
  if (dt.rest?.auto && on.has('closing_soon')) timed.push(closeAt - WATCH_RULES.closingSoon, closeAt - 86400, closeAt - 6 * 3600);
  const nextTimed = timed.filter((t) => t > now).sort((a, b) => a - b)[0] ?? null;

  return {
    as_of: asOf,
    now,
    /** as_of から何秒たっているか (値の古さ) */
    age: now - asOf,
    alerts,
    next_timed: nextTimed,
    setting: { mode: setting.mode, on: setting.on, off: setting.off, enabled: [...on] },
    facts: {
      // digest・me と同じ整数の% (内部の細かい値は出さない)
      popularity: Math.trunc(dt.rank / 100),
      money: dt.money,
      moneystock: dt.moneystock,
      time: stockTime,
      time_full_in: timeFullIn,
      coupon,
      coupon_reset: couponReset,
      closing_at: closeAt,
      /** 改装中 (休業) なら {since, reopen_from, until, auto}。営業中は null (1.1.0) */
      rest: restInfo(dt),
      /** pending: 決算の時刻を過ぎたが、まだ計算していない (この見込みは過ぎたほうの決算のもの) */
      period: { ...est, pending: periodPending },
      shelves,
      events,
    },
  };
}

/** アラートの鍵の短い印 (cursor 用) */
export function alertMark(key: string): string {
  return createHash('sha1').update(key).digest('base64url').slice(0, 6);
}

/**
 * 自分の募集を締めたときに、所持上限を超えて捨てられる数 (募集ごと)。
 * 同じ品の募集が複数あれば、締まる順 (並び順) に前の募集の預かり分を足して数える
 */
export function discardPlan(g: Game, dt: Shop): Map<number, number> {
  const held = new Map<number, number>();
  const out = new Map<number, number>();
  for (const o of orders(g)) {
    if (o.shop !== dt.id) continue;
    const got = o.count - o.left;
    if (got <= 0) continue;
    const before = held.get(o.item) ?? 0;
    held.set(o.item, before + got);
    const room = g.items[o.item].limit - dt.item[o.item - 1] - before;
    const over = Math.min(got, got - Math.max(0, room));
    if (over > 0) out.set(o.id, over);
  }
  return out;
}

/**
 * 重いアラートの段階。残り時間が区切り (降順) を下回るたびに段階が上がり、鍵が変わるので、番犬にはもう一度「新着」として届く
 * (例: 不在閉店は 2日前 → 1日前 → 6時間前。案: GPT レビューより)
 */
function stage(left: number, marks: number[]): number {
  return marks.filter((m) => left <= m).length;
}

function hours(sec: number): string {
  const s = Math.max(0, Math.round(sec));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  if (h >= 48) return `${Math.floor(h / 24)}日${h % 24}時間`;
  return h ? `${h}時間${m}分` : `${m}分`;
}

/**
 * 材料が残りわずかな品 (2.3.0、アンケートの声)。倉庫にある本・地図などのうち、一度でも使ったことがあり
 * (熟練 > 0) 今の熟練で使える作り方の材料で、あと WATCH_RULES.materialRuns 回ぶんを割ったもの。品番順。
 * runs は今の在庫で何回ぶんか (同じ材料を複数の作り方で使うなら、いちばん少ない回数)
 */
export function materialLow(g: Game, dt: Shop): { item: number; name: string; runs: number }[] {
  const low = new Map<number, number>();
  for (const m of recipeMaterials(g, dt)) {
    // proba 0 は使っても減らない道具 (本執筆キットの入門書など)。何回でも使えるので数えない
    if (m.proba === 0 || m.item === m.tool) continue;
    const runs = Math.floor(m.stock / m.count);
    // 0回分 (もう切れている) は出さない: digest の「他店の棚に」と on_shelf が受け持つ。ここは切れる前の知らせ
    if (runs < 1 || runs >= WATCH_RULES.materialRuns) continue;
    low.set(m.item, Math.min(low.get(m.item) ?? runs, runs));
  }
  return [...low].sort((a, b) => a[0] - b[0]).map(([item, runs]) => ({ item, name: g.items[item].name, runs }));
}

/** 最後の1つになっていて、耐久が WATCH_RULES.wornPercent 以下の本・地図・道具 (耐久の記録があるもの。2.3.0)。品番順 */
export function wornTools(g: Game, dt: Shop): { item: number; name: string; durability: number }[] {
  const out: { item: number; name: string; durability: number }[] = [];
  for (let no = 1; no <= g.maxItem; no++) {
    // 耐久の記録があるもの (本・地図のほか、ツルハシ・オノ・飼い葉桶など作り方を持たない道具も)
    if (dt.item[no - 1] !== 1 || !dt.bookwear?.[no]) continue;
    const d = bookDurability(dt, no);
    if (d !== undefined && d <= WATCH_RULES.wornPercent) out.push({ item: no, name: g.items[no].name, durability: d });
  }
  return out;
}
