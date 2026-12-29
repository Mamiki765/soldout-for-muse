// SOLD OUT for Muse — イベントの目録 (2.21.0)。開催中のイベントで品がどう変わっているかと、全部のイベントの対象・倍率。原作にない追加機能。
// This program is free software under the GNU GPL v2 or later. See LICENSE.
//
// - 倍率はここに書かない。イベントの定義 (items.json の params) を、ゲームと同じ計算 (applyParam) で品に当てて出す。
// - くじで始まるイベントの起きやすさ・起きる条件・終わる時刻は出さない (seasons.ts と同じ決まり)。
//   終わりを出すのは、日付で決まっている聖夜の市・聖夜の輝き・お正月の納品・お年玉減税だけ。
// - 隠した品 (item-ref.json) は名前を ？？？ にし、効き目も出さない。予告の品は名前だけ。

import { BASE_ITEMS, EVENTS, HIDDEN_NAME, isPublicItem, itemVisibility, itemVisibilityVersion, type EventDef } from '../data/catalog.js';
import { applyParam, type Game } from './game.js';
import { XMAS_EVENT } from './xmas.js';
import { XMAS_GLOW_EVENT, glowShown } from './xmas-glow.js';
import { NEWYEAR, NEWYEAR_EVENT, NEWYEAR_TAX_EVENT, NEWYEAR_TIMES, lastDay, newyearInfo, taxStepWords } from './newyear-state.js';

/** イベントの名前 (原作の定義には文しか無いので、ここで付ける)。続く時間のあるイベントを足したらここにも足す */
const NAMES: Record<string, string> = {
  happy: '祝福の光',
  'boom-posyon': 'ポーションブーム',
  'ken-sale': '剣の特需',
  'tate-sale': '盾の特需',
  'yoroi-sale': '鎧の特需',
  'tue-sale': '杖の特需',
  'priceup-yakusou': '薬不足',
  'priceup-tetu': '鉄不足',
  'priceup-misuriru': 'ミスリル不足',
  'priceup-oriharukon': 'オリハルコン不足',
  'plusdown-yakusou': '薬草の卸止め',
  'plusup-tetu': '鉄の新鉱脈',
  'plusup-misuriru': 'ミスリルの新鉱脈',
  'plusup-oriharukon': 'オリハルコンの新鉱脈',
  'boom-fashion': 'ファッションブーム',
  'boom-book': '読書週間',
  'boom-milk': '乳製品ブーム',
  'boom-wood': '城壁の修理',
  'plusdown-seni': '繊維草の不作',
  'plusup-import': '交易船の入港',
  'priceup-spice': '交易品の品薄',
  coldwave: '寒波',
  [XMAS_EVENT]: '聖夜の市',
  [XMAS_GLOW_EVENT]: '聖夜の輝き',
  [NEWYEAR_EVENT]: `お正月の納品「${NEWYEAR.name}」`,
  [NEWYEAR_TAX_EVENT]: NEWYEAR.tax.name,
  'kill-ken': '反剣運動',
  'kill-yoroi': '反鎧運動',
  'kill-tate': '反盾運動',
  'kill-tue': '反杖運動',
  'kill-acce': '反アクセサリ運動',
};

/** 終わる日が決まっていて、告知しているイベント */
const DATED: ReadonlySet<string> = new Set([XMAS_EVENT, XMAS_GLOW_EVENT, NEWYEAR_EVENT, NEWYEAR_TAX_EVENT]);

const ALL_SHOPS = '営業中の全店の人気が少しずつ上がる';
/** 品の倍率では表せないこと */
const NOTES: Record<string, string> = {
  happy: ALL_SHOPS,
  [XMAS_EVENT]: '毎年12/1〜12/25。街のクリスマスツリーへの納品もできる',
  [XMAS_GLOW_EVENT]: `${ALL_SHOPS}。ツリーの全段がそろうと始まり、12/25まで。納めるほど強くなる。開いている間は祝福の光は新しく始まらない (先に始まっていれば重なる)`,
  [NEWYEAR_EVENT]: `${lastDay(NEWYEAR_TIMES.start + 1)}〜${lastDay(NEWYEAR_TIMES.end)}。街がどの職の品もふだんの標準価格の${NEWYEAR.pay_percent / 100}倍で買い取る`,
  [NEWYEAR_TAX_EVENT]: `${lastDay(NEWYEAR_TIMES.start + 1)}〜${lastDay(NEWYEAR_TIMES.taxEnd)}。お正月の納品が目標に届くと${lastDay(NEWYEAR_TIMES.taxEndCleared)}まで。基本の売上税率が${taxStepWords(NEWYEAR.tax.yen_per_percent)}`,
};
const RUMOR_NOTE = '「禁断の書」で業種の悪い噂を流されると起きる';

/** 続く時間が無く、その場で終わる出来事 (万引き・宝くじの抽選など) は目録に載せない */
const INSTANT = (e: EventDef) => e.auto_start && !(e.basetime + e.plustime);
/** 自然には起きず、禁断の書で起こされるもの */
const RUMOR = (e: EventDef) => e.code.startsWith('kill-');

/** 載せるイベント。くじ・日付で起きるものが先、噂で起きるものが後 (それぞれ定義順) */
export const LISTED_EVENTS: readonly EventDef[] = [...EVENTS.values()].filter((e) => !INSTANT(e)).sort((a, b) => Number(RUMOR(a)) - Number(RUMOR(b)));

export function eventName(code: string): string {
  return NAMES[code] ?? EVENTS.get(code)?.info ?? code;
}

/** 品の変わり方。どれも、変わらない欄は入れない */
export interface EventEffect {
  /** 標準価格の倍率 (ふだんを1とする) */
  price?: number;
  /** 買いに来るお客 (住民) の数の倍率 */
  customers?: number;
  /**
   * お客に売れたときの店の人気の上がり方のうち、イベントが品の point を変えるぶんの倍率。0 は上がらない、マイナスは下がる。
   * 標準価格 (popPoint) と需給 (uppoint は popular に比例) でも上がり方は変わるが、値段の高騰では互いに打ち消す向きで、
   * 需給は街の在庫しだいなので、片方だけ掛けた数は出さない (docs/API.md にも書いてある)
   */
  popularity?: number;
  /** 市場の在庫の動き。in = ふだん入ってこない品が入ってくる、out = 入荷が止まって減っていく */
  supply?: 'in' | 'out';
}

type Stats = { price: number; popular: number; point: number; plus: number };
const round2 = (n: number) => Math.round(n * 100) / 100;

/** ふだん (base) と今 (now) の差を倍率にする */
export function effectOf(base: Stats, now: Stats): EventEffect {
  const e: EventEffect = {};
  if (now.price !== base.price && base.price) e.price = round2(now.price / base.price);
  if (now.popular !== base.popular && base.popular && now.popular) e.customers = round2(base.popular / now.popular);
  if (now.point !== base.point && base.point) e.popularity = round2(now.point / base.point) + 0;
  if (now.plus !== base.plus) e.supply = now.plus > 0 ? 'in' : 'out';
  return e;
}

/** 1つのイベントだけが起きたときの、品ごとの変わり方 */
function effectsOfEvent(ev: EventDef): Map<number, EventEffect> {
  const now = new Map<number, Record<string, number>>();
  for (const p of ev.params) {
    const base = BASE_ITEMS[p.item_no];
    if (!base) continue;
    const it = now.get(p.item_no) ?? now.set(p.item_no, { ...(base as unknown as Record<string, number>) }).get(p.item_no)!;
    applyParam(it, p);
  }
  return new Map([...now].map(([no, it]) => [no, effectOf(BASE_ITEMS[no], it as unknown as Stats)]));
}

export interface EventItem {
  item: number;
  name: string;
  hidden?: true;
}
const itemRef = (no: number): EventItem =>
  itemVisibility(no) === 'hidden' ? { item: no, name: HIDDEN_NAME, hidden: true } : { item: no, name: BASE_ITEMS[no].name };

export interface EventEntry {
  code: string;
  name: string;
  /** 始まったときに街の出来事に出る文 */
  start_message: string | null;
  note: string | null;
  /** 同じ変わり方の品をまとめたもの。effect が null の組は、まだ効き目を出せない品 */
  effects: { effect: EventEffect | null; items: EventItem[] }[];
  /** 同じ組で、同時には来ないイベント */
  never_with: { code: string; name: string }[];
  /** 同時に来ることがあり、同じ品に効くイベントと、その品 (倍率は掛け算になる) */
  overlaps: { code: string; name: string; items: EventItem[] }[];
}

const ref = (e: EventDef) => ({ code: e.code, name: eventName(e.code) });
/**
 * くじで始まるイベントどうしで、同じ組か (くじは、同じ組が開いている間は始まらない)。
 * 噂で起きるものと聖夜の輝き (ツリーがそろうと、祝福の光が開いていても始まる) は、組に関係なく重なる
 */
const sameGroup = (a: EventDef, b: EventDef) => a !== b && a.group === b.group && a.auto_start && b.auto_start;

let book: { list: EventEntry[]; version: number } | undefined;

/** イベントの目録。定義だけから決まる (品の公開範囲が変わったら作り直す) */
export function eventBook(): EventEntry[] {
  if (book?.version === itemVisibilityVersion()) return book.list;
  const effects = new Map(LISTED_EVENTS.map((e) => [e, effectsOfEvent(e)]));
  const list = LISTED_EVENTS.map((e): EventEntry => {
    const groups = new Map<string, { effect: EventEffect | null; items: EventItem[] }>();
    for (const [no, eff] of effects.get(e)!) {
      const effect = isPublicItem(no) ? eff : null;
      const key = JSON.stringify(effect);
      (groups.get(key) ?? groups.set(key, { effect, items: [] }).get(key)!).items.push(itemRef(no));
    }
    const overlaps = LISTED_EVENTS.filter((o) => o !== e && !sameGroup(e, o)).flatMap((o) => {
      const items = [...effects.get(e)!.keys()].filter((no) => isPublicItem(no) && effects.get(o)!.has(no)).map(itemRef);
      return items.length ? [{ ...ref(o), items }] : [];
    });
    return {
      ...ref(e),
      start_message: e.startmsg,
      note: RUMOR(e) ? RUMOR_NOTE : NOTES[e.code] ?? null,
      effects: [...groups.values()],
      never_with: LISTED_EVENTS.filter((o) => sameGroup(e, o)).map(ref),
      overlaps,
    };
  });
  book = { list, version: itemVisibilityVersion() };
  return list;
}

export interface EventsNow {
  /** 開催中のイベント */
  events: { code: string; name: string; info: string | null; ends_at?: number; strength?: number }[];
  /** 変わっている品。重なったイベントの分も掛けた、今の値 */
  items: { item: number; name: string; price_std: number; price_now: number; effect: EventEffect; events: { code: string; name: string }[] }[];
}

/** 開催中のイベントと、それで今どの品がどう変わっているか */
export function eventsNow(g: Game): EventsNow {
  const open = Object.keys(g.world.events).filter((code) => EVENTS.has(code));
  const byItem = new Map<number, { code: string; name: string }[]>();
  for (const code of open) {
    const ev = EVENTS.get(code)!;
    for (const no of new Set(ev.params.map((p) => p.item_no))) {
      if (BASE_ITEMS[no] && isPublicItem(no)) byItem.set(no, [...(byItem.get(no) ?? []), ref(ev)]);
    }
  }
  return {
    events: open.map((code) => ({
      ...ref(EVENTS.get(code)!),
      info: newyearInfo(code, g.world) ?? EVENTS.get(code)!.info,
      ...(DATED.has(code) ? { ends_at: g.world.events[code] } : {}),
      ...(code === XMAS_GLOW_EVENT ? { strength: glowShown(g.world.xmas) } : {}),
    })),
    items: [...byItem]
      .map(([no, events]) => ({
        item: no,
        name: BASE_ITEMS[no].name,
        price_std: BASE_ITEMS[no].price,
        price_now: Math.round(g.items[no].price),
        effect: effectOf(BASE_ITEMS[no], g.items[no]),
        events,
      }))
      .sort((a, b) => BASE_ITEMS[a.item].sort - BASE_ITEMS[b.item].sort || a.item - b.item),
  };
}

/** 変わり方の言葉。例「値段1.95倍」「お客さん0.51倍」 */
export function effectWords(e: EventEffect | null): string[] {
  if (!e) return [];
  const out: string[] = [];
  if (e.price !== undefined) out.push(`値段${e.price}倍`);
  if (e.customers !== undefined) out.push(`お客さん${e.customers}倍`);
  if (e.popularity !== undefined) {
    out.push(e.popularity > 0 ? `売れたときの人気の上がり方${e.popularity}倍` : e.popularity === 0 ? '売れても人気が上がらない' : '売れると人気が下がる');
  }
  if (e.supply) out.push(e.supply === 'in' ? '市場に入ってくる' : '市場の入荷が止まり在庫が減っていく');
  return out;
}

/** 言葉にすると同じになる変わり方をまとめる (下がり方の細かい違いは JSON の popularity で見られる) */
export function effectRows(effects: EventEntry['effects']): EventEntry['effects'] {
  const rows = new Map<string, EventEntry['effects'][number]>();
  for (const x of effects) {
    const key = effectWords(x.effect).join(' ');
    const row = rows.get(key);
    if (row) row.items = [...row.items, ...x.items];
    else rows.set(key, { ...x });
  }
  return [...rows.values()];
}

/** 重なる品の書き方。そのイベントの品ぜんぶに重なるなら、品名を並べない */
export function overlapWord(e: EventEntry, o: EventEntry['overlaps'][number]): string {
  const all = e.effects.reduce((n, x) => n + x.items.length, 0);
  return all > 1 && o.items.length === all ? '対象の品ぜんぶ' : o.items.map((i) => i.name).join('・');
}

export interface EventsData {
  now: EventsNow;
  /** 目録。?all=1 か ?item= のときだけ */
  events?: EventEntry[];
}

/** GET /api/v1/events。items で絞ると、その品の今と、その品に効くイベントだけ */
export function eventsData(g: Game, opt: { all?: boolean; items?: ReadonlySet<number> } = {}): EventsData {
  const now = eventsNow(g);
  const { items } = opt;
  if (items) {
    const events = eventBook().filter((e) => e.effects.some((x) => x.items.some((i) => items.has(i.item))));
    return { now: { ...now, items: now.items.filter((i) => items.has(i.item)) }, events };
  }
  return opt.all ? { now, events: eventBook() } : { now };
}

const itemsWord = (l: readonly EventItem[]) => l.map((i) => `${i.name}(${i.item})`).join('・');

export function eventsText(d: EventsData, opt: { items?: ReadonlySet<number> } = {}): string {
  const lines = ['# 開催中 ' + (d.now.events.map((e) => e.name + (e.strength ? `(強さ×${e.strength.toFixed(2)})` : '')).join('・') || 'なし')];
  if (d.now.items.length) {
    lines.push('# 今変わっている品 品番 名前 標準価格 ふだん→今 | 変わり方 (ふだんを1とした倍率。重なった分も掛けた値) | イベント');
    for (const i of d.now.items) {
      const price = i.price_now === i.price_std ? String(i.price_std) : `${i.price_std}→${i.price_now}`;
      lines.push(`${i.item} ${i.name} ${price} | ${effectWords(i.effect).join(' ')} | ${i.events.map((e) => e.name).join('+')}`);
    }
  } else if (opt.items) lines.push('この品は今、イベントで変わっていません');
  if (d.events) {
    lines.push(opt.items ? '# この品に効くイベント' : '# イベントの目録');
    for (const e of d.events) {
      lines.push(`${e.name}${e.note ? ` (${e.note})` : ''}`);
      for (const x of effectRows(e.effects)) {
        const shown = opt.items ? x.items.filter((i) => opt.items!.has(i.item)) : x.items;
        if (shown.length) lines.push(`  ${effectWords(x.effect).join(' ') || '？？？'}: ${itemsWord(shown)}`);
      }
      if (e.never_with.length) lines.push('  同時に来ない: ' + e.never_with.map((o) => o.name).join('・'));
      // 品で絞ったときは、その品に重なるものがそのまま並ぶので書かない
      if (!opt.items && e.overlaps.length) lines.push('  同じ品に重なることがある: ' + e.overlaps.map((o) => `${o.name}(${overlapWord(e, o)})`).join('、'));
    }
  } else lines.push('全部のイベントの対象と倍率は ?all=1、品ごとは ?item=品番');
  return lines.join('\n') + '\n';
}
