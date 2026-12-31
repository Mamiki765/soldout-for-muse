// 1.0.0 の転職キャンペーンと、時間の配布 (タイムシガレット)。
// - 転職のススメで職に就いた・転職したとき、1店1回だけ (2.20.1 から、建て直しても店主1人に1回)、その職の道具を配る (最初の就職も1回に数える)。
// - 既存店には give-time (main.ts) でタイムシガレット8本 (4時間) を一度だけ配る。職のある店はそれで配布済みとし、無職の店は就職したときにもらえる。
// - アップデートのお詫び (12〜48時間ぶん = 24〜96本) も give-time で、名前を変えて別に配る。
// 数字は soldout/2026-11-19-job-change-campaign-draft.md 第2版 (1 = 7万円、30分 = 1本 = 1万円)。
// This program is free software under the GNU GPL v2 or later. See LICENSE.
import { itemNoByName } from '../data/catalog.js';
import type { Game } from './game.js';
import type { Shop } from './types.js';
import { addItemSub } from './scripts.js';

export const CIGARETTE = 132;
const KIT = 37; // 修行キット
/** 配布済みの印 (店の user に版を入れる) */
export const JOB_GIFT_KEY = '_job_gift';
/** 既存店へ配るタイムシガレットの本数 (4時間) */
export const EXISTING_SHOP_CIGARETTES = 8;

/** 転職先 (転職のススメの params[0] = 熟練の集まる品番) ごとの贈り物 [品番, 個数] */
export const JOB_GIFTS: Record<number, [number, number][]> = {
  66: [[66, 1], [KIT, 2]], // 装飾細工屋: 装飾細工入門 + 技術書2冊ぶんの修行キット
  20: [[20, 1], [KIT, 1]], // 剣屋
  21: [[21, 1], [CIGARETTE, 1], [KIT, 1]], // 盾屋 (不遇の保障30分)
  22: [[22, 1], [CIGARETTE, 1], [KIT, 1]], // 鎧屋
  23: [[23, 1], [CIGARETTE, 1], [KIT, 1]], // 杖屋
  17: [[17, 1], [CIGARETTE, 2]], // 木工細工屋
  16: [[16, 1], [CIGARETTE, 3]], // 革細工屋
  15: [[15, 3], [CIGARETTE, 3]], // 薬屋 (保障1時間込み)
  10: [[10, 2], [CIGARETTE, 6]], // 本屋: 執筆キットは維持費が重いので2個だけ
  9: [[9, 7]], // 探鉱夫
  12: [[12, 7], [CIGARETTE, 2]], // 木こり (保障1時間)
  14: [[14, 7]], // 行商人
  25: [[25, 7]], // 酪農家
};

/** 熟練の本が無い職 (2.0.0 なんでも屋) の贈り物 [品番, 個数]。ほかの職と同じく約7万円ぶん */
export const JOB_GIFTS_BY_JOB: Record<string, [number, number][]> = {
  handy: [[CIGARETTE, 7]],
};

/** 転職したときに呼ぶ。配ったら文を返す (配らなければ空) */
export function giveJobGift(g: Game, dt: Shop, toolNo: number, job = ''): string {
  const gift = JOB_GIFTS[toolNo] ?? (toolNo ? undefined : JOB_GIFTS_BY_JOB[job]);
  if (!gift || dt.user[JOB_GIFT_KEY]) return '';
  dt.user[JOB_GIFT_KEY] = '1.0.0';
  const got: string[] = [];
  for (const [no, count] of gift) {
    const n = addItemSub(g, dt, no, count);
    if (n > 0) got.push(g.items[no].name + '×' + n);
  }
  const msg = '転職のお祝いに ' + (got.join('、') || '(持てる上限で受け取れませんでした)') + ' を受け取りました (店主1人に1回)';
  g.writeLog(0, dt.id, 0, msg);
  return msg;
}

export interface TimeGiftRow {
  shop: number;
  shopname: string;
  cigarettes: number;
}

/** give-time に文面を渡したときの店の記録。観戦画面にそのまま出るので < > & は文字にする (お知らせと同じ) */
export function giftTimeText(text: string, n: number): string {
  const t = text.replace(/[\r\n]+/g, ' ').trim().replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  return `${t} (『まおーさま』からタイムシガレット（ココア味）が${n}本届きました。1本で持ち時間が30分増えます。「吸う」で使えます)`;
}

/** give-time の文面の長さの上限 (お知らせと同じ) */
export const GIFT_TEXT_MAX = 200;

/**
 * 店へタイムシガレットを配る (give-time)。
 * markJobGift: 既存店への4時間 (8本) のときは true。職のある店は転職のお祝いも配布済みにする。
 * アップデートのお祝い (12〜48時間ぶん) など、ほかの配布は false。
 * note は「○○として」の形。店の記録は「○○として、『まおーさま』から…届きました」になる。
 * text があれば、店の記録はその文面のあとに届いた本数と使い方を添えた形になる (note は使わない。2.11.1 のあと、リカさん 12/13 店が250軒になったお祝い)
 */
export function giveShopTime(g: Game, count = EXISTING_SHOP_CIGARETTES, markJobGift = true, note = '1.0.0 のお知らせとして', only?: number, text?: string): TimeGiftRow[] {
  const rows: TimeGiftRow[] = [];
  // 改装中 (休業) の店にも届ける。only があればその店だけ (お詫び。2.0.2)
  for (const dt of g.allShops) {
    if (!dt.status || (only !== undefined && dt.id !== only)) continue;
    const n = addItemSub(g, dt, CIGARETTE, count);
    if (markJobGift && dt.job) dt.user[JOB_GIFT_KEY] ??= '1.0.0';
    if (!(n > 0)) continue;
    g.writeLog(1, dt.id, 0, text ? giftTimeText(text, n) : `${note}、『まおーさま』からタイムシガレット（ココア味）が${n}本届きました (1本で持ち時間が30分増えます。「吸う」で使えます)`);
    rows.push({ shop: dt.id, shopname: dt.shopname, cigarettes: n });
  }
  return rows;
}

// ---------------------------------------------------------------------------
// 2.8.2 転職のススメ（無料版）(リカさん 2026-12-10)。職に就いていない店へ1つ配る。新しく開いた店には開店の品 (NewShopItem) で1つ。
// 1店1回 (FREE_JOB_KEY に配った日時。2.20.1 から、建て直しても店主1人に1回)。使って職に就いた店・捨てた店に、もう一度は配らない

/** 転職のススメ（無料版）の品番 */
export const FREE_JOB_ITEM = 169;
/** 配った印 (店の user に配った日時の ISO 文字列) */
export const FREE_JOB_KEY = '_free_job';

/** 届いたときの店の記録 (使い方と、なんでも屋という選び方もあることを一言で) */
export function freeJobNotice(g: Game, note: string): string {
  return `${note}『まおーさま』から${g.items[FREE_JOB_ITEM].name}が1つ届きました。転職のススメと同じ使い方で職に就けて、維持費はかかりません ` +
    `(どの職でもかまいません。使い方は GET /api/v1/items/${FREE_JOB_ITEM}。1つの職に縛られたくないなら「なんでも屋」もあります)`;
}

export interface FreeJobRow {
  shop: number;
  shopname: string;
}

/** 配る相手: 営業中 (改装中も含む)・職なし・まだ配っていない・持っていない店 */
export function freeJobTargets(g: Game): Shop[] {
  return g.allShops.filter((dt) => dt.status && !dt.job && !dt.user[FREE_JOB_KEY] && !(dt.item[FREE_JOB_ITEM - 1] > 0));
}

/** 職のない店へ転職のススメ（無料版）を1つずつ配る。dryRun なら相手だけ返して何も変えない */
export function giveFreeJobChange(g: Game, dryRun = false): FreeJobRow[] {
  const rows: FreeJobRow[] = [];
  for (const dt of freeJobTargets(g)) {
    if (!dryRun) {
      if (!(addItemSub(g, dt, FREE_JOB_ITEM, 1) > 0)) continue;
      dt.user[FREE_JOB_KEY] = new Date(g.now * 1000).toISOString();
      g.writeLog(1, dt.id, 0, freeJobNotice(g, 'まだ職に就いていないお店へ、'));
    }
    rows.push({ shop: dt.id, shopname: dt.shopname });
  }
  return rows;
}

// ---------------------------------------------------------------------------
// 2.29.0 お年玉ポチ袋 (リカさん 2026-12-31)。元日0時 (日本時間) に、動いているサーバーが営業中の全店 (改装中も) へ1つ配る (app.ts の sendOtoshidama。give-otoshidama は非常用)。中身は品のデータ (tools/v2290-otoshidama.json)

export const OTOSHIDAMA = itemNoByName('お年玉ポチ袋(2027)');
/** 配った印 (world.gifted の鍵)。袋と同じ保存で確定する。サーバーが動いている間のコマンドでの配布は main.ts が断る (上書きで一部の店の袋だけ消えるため) */
export const OTOSHIDAMA_KEY = 'otoshidama-2027';

/** 街の出来事に出す一言 */
export const OTOSHIDAMA_GREETING = '新しい年になりました。『まおーさま』から街のみなさんへ、お年玉ポチ袋が届きました。今年もよろしくお願いします';

/** 届いたときの店の記録 (中身と開け方) */
export function otoshidamaNotice(g: Game): string {
  const it = g.items[OTOSHIDAMA];
  const u = it.uses[0];
  const gets = u.get.map((l) => `${g.items[l.item_no].name}${l.count}${g.items[l.item_no].scale}`).join('・');
  return `『まおーさま』から${it.name}が1つ届きました。中身は${Number(u.params[0]).toLocaleString('en-US')}円（非課税）と${gets}です。` +
    `{"type":"use","item":${OTOSHIDAMA},"use":${u.no}} で開けられます (時間はかからず、期限もありません)`;
}

export interface OtoshidamaRow {
  shop: number;
  shopname: string;
}

/** 全店にポチ袋を1つずつ配る。配り済みなら undefined (何も変えない)。dryRun なら相手だけ返して何も変えない */
export function giveOtoshidama(g: Game, dryRun = false): OtoshidamaRow[] | undefined {
  if (g.world.gifted?.[OTOSHIDAMA_KEY]) return undefined;
  const rows: OtoshidamaRow[] = [];
  if (!dryRun) g.writeLog(2, 0, 0, OTOSHIDAMA_GREETING);
  for (const dt of g.allShops) {
    if (!dt.status || dt.item[OTOSHIDAMA - 1] > 0) continue;
    if (!dryRun) {
      addItemSub(g, dt, OTOSHIDAMA, 1);
      g.writeLog(1, dt.id, 0, otoshidamaNotice(g));
    }
    rows.push({ shop: dt.id, shopname: dt.shopname });
  }
  if (!dryRun) (g.world.gifted ??= {})[OTOSHIDAMA_KEY] = new Date(g.now * 1000).toISOString();
  return rows;
}
