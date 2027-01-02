import layout from './layout.json' with { type: 'json' };
import { BASE_ITEMS } from '../data/catalog.js';
import { Game, GameError } from '../engine/game.js';
import type { Shop } from '../engine/types.js';
import type { Store } from '../store.js';
import { FIXED, RANK_COST, RANK_ITEMS, HOUSING_OPEN, rank, rankAlt, roomTaxData, roomTaxWords, vanityMinutes, othersAverage, VANITY_STEP, type FixedId, type Ranks } from './fixed.js';

/**
 * limited: 配る店を決めている限定の配布品。持っていない店には、あることも知らせない (2.24.1)。
 * likes: いいねショップで売る「いいね家具」の値段 (いいね。2.26.0)。13職では作れない、変わった家具の枠。
 * 増やすときは layout.json の家具に、limited・gift (作れない印) と一緒に likes を書くだけで、一覧・購入・観戦画面に並ぶ
 */
const catalog: (typeof layout.furniture[number] & { limited?: boolean; likes?: number })[] = layout.furniture;
/**
 * 家具カタログ (2.13.0 で中身を並べ替え: 1「はじめての店先」、2「本と星の書斎」、3「相棒のいる寝室」、4「縁側と喫茶室」、5「仕事場」。名前は仮)。
 * 家具ごとに layout.json の catalog で決まる。書架の家財ではどれも1冊として数える
 */
export const CATALOG_ITEMS = [145, 148, 149, 159, 170] as const;
/** 家具カタログ引換券 (2.13.0)。1枚で好きなカタログ1冊と引き換える補填専用の品。書架の家財には数えない */
export const CATALOG_TICKET = 171;
const catalogItem = CATALOG_ITEMS[0];
const catalogWear = 30;
type Owned = ReturnType<Store['homeItems']>;
type Design = typeof catalog[number];
type Slot = typeof layout.slots[number];

export const isLimited = (id: string) => catalog.some(f => f.limited && f.id === id);
/** 限定の家具の絵 (kit/home/art/) */
export const limitedArt = catalog.flatMap(f => f.limited && f.file ? [f.file] : []);
/** public/home に置いた飾り家具の絵。file のある家具 (追加家具) は kit/home/art/ の絵を配る */
export const decorFiles = [...catalog.flatMap(f => [...(f.file ? [] : [f.id + '.png']), ...(f.across ? [f.across] : [])]), 'sofa-front.png'];

function fits(design: Design, slot: Slot) {
  if (slot.mount === 'tabletop' && design.mount === 'surface') return slot.width >= 16;
  return (slot.mount === design.mount || (slot.mount === 'floor' && design.mount === 'surface'))
    && slot.width >= design.size[0];
}

function slotsFor(owned: Owned) {
  const slots = layout.slots.map(slot => ({...slot, support: null as number | null, depth: slot.y}));
  for (const base of layout.slots.filter(s => s.mount === 'floor')) {
    const table = catalog.find(f => f.id === owned.find(i => i.slot === base.no)?.design);
    if (!table?.topHeight || !table.topWidth) continue;
    slots.push({no: base.no + layout.supportedSlotOffset, name: base.name + 'の天板', mount: 'tabletop',
      x: base.x, y: base.y - table.topHeight, depth: base.y + 1, width: table.topWidth, support: base.no});
  }
  return slots;
}

/**
 * どの枠にも置けないとき、何があれば置けるか (2.4.1、目安箱#46: 天板の家具は fits が空としか見えず、
 * 「データが無い」のか「幅が足りない」のか分からなかった)。置ける枠があれば null
 */
function fitNote(design: Design, slots: ReturnType<typeof slotsFor>): string | null {
  if (slots.some(s => fits(design, s))) return null;
  const w = design.size[0];
  if (design.mount === 'tabletop') {
    const tables = catalog.filter(t => t.topWidth && t.topWidth >= w)
      .map(t => `${t.name}${t.catalog ? ` (${BASE_ITEMS[t.catalog].name})` : ''}`);
    return `幅${w}の天板の家具です。今ある天板の枠は幅が足りません` + (tables.length ? `。${tables.join('・')}を床に置くと、その天板に置けます` : '');
  }
  return `幅${w}の家具です。今ある枠には幅が足りません`;
}

/** 作れず、管理人が配る記念品の家具 */
export function giftDesigns() {
  return catalog.filter(f => f.gift).map(f => ({id: f.id, name: f.name, gift: f.gift!}));
}

/** いいねショップで売る家具。並びは安い順 (2.26.0) */
export function likeFurniture() {
  return catalog.flatMap(f => f.likes === undefined ? [] : [{design: f.id, name: f.name, likes: f.likes, size: f.size, file: f.file}])
    .sort((a, b) => a.likes - b.likes);
}

/**
 * 部屋に出ている自由家具の名前を、自分で手に入れた家具 (made) と配布品 (gifts) に分ける。並びは layout.json の順 (2.22.0)。
 * いいね家具は作れない印 (gift) も付いているが、いいねを払って買うものなので、作った家具と同じ made に数える (2.30.0)。
 * 買ったか配られたかの記録は無いので、家具の種類 (likes の有無) だけで見分ける
 */
export function displayedFurniture(ids: readonly string[]): { made: string[]; gifts: string[] } {
  const set = new Set(ids);
  const list = catalog.filter(f => set.has(f.id));
  const isGift = (f: Design) => !!f.gift && f.likes === undefined;
  return {made: list.filter(f => !isGift(f)).map(f => f.name), gifts: list.filter(isGift).map(f => f.name)};
}

export function decorData(store: Store, som: string, url: string, now: number) {
  const owned = store.homeItems(som);
  const slots = slotsFor(owned);
  const designs = catalog.filter(f => !f.limited || owned.some(i => i.design === f.id)).map(f => ({
    id: f.id, name: f.name, mount: f.mount, size: f.size, feet: f.feet,
    url: url + '/' + (f.file ?? f.id + '.png'), seconds: f.seconds,
    // 作るのに要るカタログ (null は作れない記念品。gift はどの版の記念か)
    catalog_item: f.catalog ?? null, catalog_name: f.catalog ? BASE_ITEMS[f.catalog].name : null, gift: f.gift ?? null,
    across_url: f.across ? url + '/' + f.across : null,
    materials: f.materials.map(([item,count]) => ({item,name:BASE_ITEMS[item].name,count})),
    fits: slots.filter(s => fits(f,s)).map(s => s.no),
    fits_note: fitNote(f, slots),
  }));
  const layers = owned.flatMap(item => {
    const design = designs.find(f => f.id === item.design);
    const slot = slots.find(s => s.no === item.slot);
    if (!design || !slot) return [];
    return [{id:design.id,name:design.name,url:item.direction === 'across' ? design.across_url ?? design.url : design.url,size:design.size,feet:design.feet,x:slot.x,y:slot.y,depth:slot.depth}];
  });
  layers.push({id:'sofa-front',name:'',url:url + '/sofa-front.png',x:290,y:202,
    size:[101,69],feet:[0,0],depth:270});
  const work = owned.find(item => item.ready_at > now) ?? null;
  return {version: layout.version, catalog_item:catalogItem, catalog_items:[...CATALOG_ITEMS], catalog: designs, owned, slots, layers, work, now};
}

/** 家財の品番が、納品リストの1行 (品番か 'catalog') に当たるか */
const matches = (want: number | 'catalog', item: number) => want === 'catalog' ? (CATALOG_ITEMS as readonly number[]).includes(item) : want === item;
const wantName = (want: number | 'catalog') => want === 'catalog' ? '家具カタログ (1〜5のどれでも)' : BASE_ITEMS[want].name;
const wantPrice = (want: number | 'catalog') => BASE_ITEMS[want === 'catalog' ? catalogItem : want].price;

/** 「1個ぶんをラメのチョーカー6個でも可」。代わりの品が無い行は空 */
const altNote = (id: FixedId, want: number | 'catalog') => {
  const alt = rankAlt(id, want);
  return alt ? `1個ぶんを${BASE_ITEMS[alt.item].name}${alt.per}個でも可` : '';
};

export function fixedData(store: Store, som: string) {
  const rows = store.homeFixed(som);
  const ranks: Ranks = Object.fromEntries(rows.map(r => [r.design,r.rank]));
  return FIXED.map(f => {
    const level = ranks[f.id] ?? 0;
    const row = rows.find(r => r.design === f.id);
    const delivered: Record<string, number> = row?.delivered ? JSON.parse(row.delivered) : {};
    // 次のランクに納める品と数 (リカさん 12/01「指定の品を指定数」)。少しずつ納めてよい
    const list = RANK_ITEMS[f.id][level] ?? [];
    const needs = list.map(([want,count]) => {
      const done = Math.min(count, delivered[String(want)] ?? 0);
      const alt = rankAlt(f.id, want);
      return {item: want, name: wantName(want), count, delivered: done, left: count - done,
        // 代わりに納められる品 (2.30.0)。per 個で1個ぶん、left = 残り全部をこちらにしたときの数
        ...(alt ? {alt: {item: alt.item, name: BASE_ITEMS[alt.item].name, per: alt.per, left: (count - done) * alt.per}} : {}),
        ...(want === 'catalog' ? {items: [...CATALOG_ITEMS]} : {})};
    });
    const target = list.reduce((a,[want,count]) => a + wantPrice(want) * count, 0);
    const progress = needs.reduce((a,n) => a + wantPrice(n.item) * n.delivered, 0);
    const effect = (n: number) => {
      const value = f.id === 'vanity' ? vanityMinutes({...ranks, vanity:n}) : n * f.step;
      let label = f.effect + ' ' + Math.round(value * 100) / 100 + f.unit;
      if (f.id === 'hearth') label += '／製作職 ' + (n*4/10) + '%';
      if (f.id === 'books') label += '、本業熟練 +' + (6*n) + '%';
      if (f.id === 'bed') label += '、熟練減少 −' + (10*n) + '%';
      // 鏡台は内訳を出す (12/13 リカさん「その説明も残す」)。(ほかの12家具の平均ランク＋鏡台のランク)×30分
      if (f.id === 'vanity') {
        const avg = Math.round(othersAverage(ranks) * 100) / 100;
        label += n ? ` ((ほかの12家具の平均ランク${avg}＋鏡台のランク${n})×${VANITY_STEP}分)`
          : ` (ランク1から、(ほかの12家具の平均ランク＋鏡台のランク)×${VANITY_STEP}分)`;
      }
      return label;
    };
    const open = level < HOUSING_OPEN.rank && list.length > 0;
    // accepts は今納められる品 (品番ごと。limit = 残りの数)。カタログの行は1〜5のそれぞれを並べ、残りは共通。
    // 代わりの品 (2.30.0) にだけ per が付き、その倍数で納める
    const accepts = open ? needs.filter(n => n.left > 0).flatMap((n): {item: number; name: string; value: number; limit: number; need: string; per?: number}[] => [
      ...(n.item === 'catalog' ? [...CATALOG_ITEMS] : [n.item]).map(item => ({
        item, name: BASE_ITEMS[item].name, value: BASE_ITEMS[item].price, limit: n.left, need: String(n.item),
      })),
      ...(n.alt ? [{item: n.alt.item, name: n.alt.name, value: BASE_ITEMS[n.alt.item].price, limit: n.alt.left, need: String(n.item), per: n.alt.per}] : []),
    ]) : [];
    return {id:f.id,name:f.name,job:f.job,rank:level,max_rank:HOUSING_OPEN.rank,now:effect(level),next:level<5 ? effect(level+1) : null,
      needs: open ? needs : [], progress, target, fee:(RANK_COST[level] ?? 0) / 5, accepts, delivered};
  });
}

/**
 * digest に出す固定家具の「納め途中」(2.11.0、第2回アンケート)。次のランクの品を1つでも納めていて、まだランクを上げていないものだけ。
 * 何も納めていない固定家具は出さない (digest を長くしないため。一覧は GET /api/v1/home)。
 * 全部納め終わったものは left が空で、工賃 fee を払えば上げられる
 */
export function fixedInProgress(store: Store, som: string) {
  return fixedData(store, som)
    .filter((f) => f.needs.some((n) => n.delivered > 0))
    .map((f) => ({
      id: f.id,
      name: f.name,
      rank: f.rank,
      next_rank: f.rank + 1,
      left: f.needs.filter((n) => n.left > 0).map((n) => ({ item: n.item, name: n.name, left: n.left, ...(n.alt ? { alt: n.alt } : {}) })),
      fee: f.fee,
    }));
}

/** 工賃の払い方: 入金庫から先に、足りない分を資金から。両方合わせても足りなければ undefined */
export function feeSplit(shop: Pick<Shop,'money'|'moneystock'>, fee: number): { stock: number; money: number } | undefined {
  const stock = Math.min(fee, Math.max(0, shop.moneystock));
  const money = fee - stock;
  if (money > Math.max(0, shop.money)) return undefined;
  return { stock, money };
}

/** 所有・位置は結果を指定。親の移動前に天板を空にして同じトランザクションで確定する。 */
export function planFurniture(store: Store, som: string, body: Record<string,unknown>, shop: Shop, g: Game) {
  const owned = store.homeItems(som);
  const design = catalog.find(f => f.id === body.id);
  if (!design || (design.limited && !owned.some(i => i.design === design.id))) throw new GameError('家具IDが見つかりません');
  const item = owned.find(i => i.design === design.id);

  if (body.action === 'craft') {
    if (item) return null;
    if (owned.some(i => i.ready_at > g.now)) throw new GameError('相棒が別の家具を製作中です');
    const need = design.catalog;
    if (!need) throw new GameError('この家具は作れません (記念品として配られます)');
    // 2.13.0: カタログが無くても引換券があれば、その冊に替えて使う (並べ替えで替わった引換券に気づかなくても作れるように)
    const fromTicket = !shop.item[need-1] && (shop.item[CATALOG_TICKET-1] ?? 0) > 0;
    if (!shop.item[need-1] && !fromTicket) throw new GameError(BASE_ITEMS[need].name + 'が必要です');
    for (const [no,n] of design.materials) {
      if ((shop.item[no-1] ?? 0) < n) throw new GameError(BASE_ITEMS[no].name + 'が足りません');
    }
    const readyAt = g.now + design.seconds;
    return {pay: () => {
      if (fromTicket) {
        shop.item[CATALOG_TICKET-1]--;
        shop.item[need-1]++;
        g.writeLog(0,shop.id,0,`${BASE_ITEMS[CATALOG_TICKET].name}を${BASE_ITEMS[need].name}に引き換えました (${design.name}を作るため)`);
      }
      for (const [no,n] of design.materials) shop.item[no-1] -= n;
      // 材料が倉庫から減るので明細に残す (2.12.1、固定家具の納めと同じく、使ったのを忘れないように)
      const mats = design.materials.map(([no,n]) => `${BASE_ITEMS[no].name}${n}${BASE_ITEMS[no].scale}`).join('・');
      const h = Math.floor(design.seconds/3600), m = Math.round(design.seconds%3600/60);
      g.writeLog(0,shop.id,0,`${design.name}を作り始めました (材料: ${mats || 'なし'}、できあがりまで${h ? `${h}時間` : ''}${m || !h ? `${m}分` : ''})`);
      if (g.rand(1000) < catalogWear * (100-5*rank(shop,'armor')) / 100) {
        shop.item[need-1]--;
        g.writeLog(1,shop.id,0,'家具を作るうちに' + BASE_ITEMS[need].name + 'がすり切れました');
      }
    }, write: () => store.putHomeItem(som,design.id,null,readyAt)};
  }

  if (body.action !== 'place' || !item) throw new GameError('所有している家具を指定してください');
  if (item.ready_at > g.now) throw new GameError('相棒がこの家具を製作中です');
  const destination = body.slot;
  const direction = body.direction ?? item.direction;
  if (direction !== 'along' && (direction !== 'across' || !design.across)) {
    throw new GameError('その家具で選べる向きを指定してください');
  }
  if (destination !== null) {
    const slot = slotsFor(owned).find(s => s.no === destination);
    if (!slot || !fits(design,slot)) {
      const why = slot && slot.width < design.size[0] ? ` (枠${slot.no}「${slot.name}」は幅${slot.width}、${design.name}は幅${design.size[0]})` : '';
      const note = fitNote(design, slotsFor(owned));
      throw new GameError('その家具を置ける枠を指定してください' + why + (note ? `。${note}` : ''));
    }
    const occupant = owned.find(i => i.slot === destination && i.design !== design.id);
    if (occupant) {
      // どの家具が置いてあるか、どうすれば空くかも書く (アンケート2回目「枠が埋まっているときの理由が分かりにくい」)
      const name = catalog.find(f => f.id === occupant.design)?.name ?? occupant.design;
      throw new GameError(`枠${destination}には${name}が置いてあります。先に {"action":"place","id":"${occupant.design}","slot":null} で収納するか、空いている枠 (decor.catalog[].fits のうち、ほかの家具が無い枠) を選んでください`);
    }
  }
  if (destination === item.slot && direction === item.direction) return null;
  return {write: () => {
    if (item.slot !== null && destination !== item.slot && design.topHeight) {
      const child = owned.find(i => i.slot === item.slot! + layout.supportedSlotOffset);
      if (child) store.putHomeItem(som,child.design,null,child.ready_at,child.direction);
    }
    store.putHomeItem(som,design.id,destination as number | null,item.ready_at,direction);
  }};
}

export function planUpgrade(store: Store, som: string, body: Record<string,unknown>, shop: Shop, g: Game) {
  const now = g.now;
  const f = fixedData(store,som).find(f => f.id === body.id);
  if (!f || !f.next) throw new GameError('強化できる固定家具を指定してください');
  if (f.rank >= HOUSING_OPEN.rank) throw new GameError(`固定家具はいまランク${HOUSING_OPEN.rank}までです`);
  if (body.action === 'contribute') {
    const material = f.accepts.find(m => m.item === body.item);
    const n = body.count;
    if (!material || typeof n !== 'number' || !Number.isSafeInteger(n) || n < 1 || n > material.limit) {
      throw new GameError('納品リストにある品番と、残りの数以下の個数を指定してください');
    }
    const per = material.per ?? 1;
    const need = f.needs.find(x => String(x.item) === material.need)!;
    if (n % per) throw new GameError(`${material.name}は${need.name}1個の代わりに${per}個ずつ納めます。個数は${per}の倍数にしてください (あと${material.limit}個まで)`);
    if ((shop.item[material.item-1] ?? 0) < n) throw new GameError('家財の在庫が足りません');
    // 代わりの品は、元の品の何個ぶんかに直して数える
    const units = n / per;
    const delivered = {...f.delivered, [material.need]: (f.delivered[material.need] ?? 0) + units};
    // 納めも明細に残す (2.11.2)。残りが無くなったかは在庫からは分からず、ミュートが納めを見失った (12/13)
    const left = f.needs.filter(x => x.left > 0).reduce((a,x) => a + (String(x.item) === material.need ? x.left - units : x.left), 0);
    return {pay: () => {
      shop.item[material.item-1] -= n;
      g.writeLog(0,shop.id,0,`${f.name}に${BASE_ITEMS[material.item].name}を${n}個納めました (${per > 1 ? `${need.name}${units}個ぶん。` : ''}ランク${f.rank+1}へ、${left ? `残り${left}個` : `そろいました。工賃￥${f.fee}で強化できます`})`);
    },
      write: () => store.putHomeFixed(som,f.id,f.rank,f.progress + wantPrice(need.item)*units,JSON.stringify(delivered))};
  }
  if (body.action !== 'upgrade' || body.rank !== f.rank+1) throw new GameError('次のランクを指定してください');
  if (!f.needs.length || f.needs.some(x => x.left > 0)) throw new GameError('納品リストの品がまだそろっていません');
  // 工賃は入金庫から先に払い、足りない分を資金 (手持ち) から払う (2.2.4、アンケート2回目でリカさん決定)
  const split = feeSplit(shop, f.fee);
  if (!split) throw new GameError(`工賃が足りません (工賃￥${f.fee}、入金庫￥${Math.max(0, shop.moneystock)}＋資金￥${Math.max(0, shop.money)})`);
  return {pay: () => {
    shop.moneystock -= split.stock;
    shop.money -= split.money;
    // 工賃は経費として今期の支払いに入れる (2.8.1、リカさん 12/10)。基本の売上税率を決める利益から引かれる
    shop.paytoday += f.fee;
    const next = f.rank+1 < HOUSING_OPEN.rank ? RANK_ITEMS[f.id][f.rank+1] ?? [] : [];
    const nextText = next.length ? `。次のランク${f.rank+2}に納めるのは ${next.map(([want,count]) => `${wantName(want)}${count}個${altNote(f.id,want) && ` (${altNote(f.id,want)})`}`).join('・')}` : '';
    const room = roomTaxWords(roomTaxData({...store.homeRanks(som), [f.id]: f.rank+1}));
    g.writeLog(0,shop.id,0,`${f.name}をランク${f.rank+1}に強化しました (工賃￥${f.fee})。${room}${nextText}`);
    if (f.id === 'bed') shop.user._housing_bed_since = String(now);
  }, write: () => {
    store.putHomeFixed(som,f.id,f.rank+1,0,'{}');
    shop.housingRanks = store.homeRanks(som);
  }};
}

/** ハウジングガイド (public/home/HOUSING-BETA.md) の「固定家具を育てる」の2つの表。RANK_ITEMS から作る。
 * ガイドの表はこれと同じでなければならない (test/home-furniture.test.ts)。直すときは tools/housing/rank-table.mjs で書き直す */
export function rankTableMarkdown() {
  const cell = (id: FixedId, list: readonly (readonly [number | 'catalog', number])[]) => list.map(([want,count]) =>
    wantName(want).replace(' (','(') + count + (altNote(id,want) && `(${altNote(id,want)})`)).join('・');
  const table = (from: number, to: number) => {
    const head = '| 家具 | ' + Array.from({length: to-from}, (_,i) => 'ランク' + (from+i+1)).join(' | ') + ' |';
    const sep = '|---|' + '---|'.repeat(to-from);
    const rows = FIXED.map(f => '| ' + f.name + ' | ' + RANK_ITEMS[f.id].slice(from,to).map(list => cell(f.id,list)).join(' | ') + ' |');
    return [head, sep, ...rows].join('\n');
  };
  return [table(0,2), table(2,5)];
}

/**
 * ハウジングガイド (public/home/HOUSING-BETA.md) の「相棒に飾り家具を頼む」の、カタログごとの家具の表 (2.13.0)。layout.json から作る。
 * ガイドの表はこれと同じでなければならない (test/home-furniture.test.ts)。直すときは tools/housing/rank-table.mjs で書き直す
 */
export function catalogTableMarkdown() {
  const where: Record<string,string> = {floor:'床', wall:'壁', tabletop:'天板', surface:'床・天板'};
  const time = (s: number) => s % 3600 ? `${Math.round(s/60)}分` : `${s/3600}時間`;
  return CATALOG_ITEMS.map(no => [
    `### ${BASE_ITEMS[no].name}`,
    '',
    '| 家具 | 材料 | 完成まで | 置ける場所 |',
    '|---|---|---:|---|',
    ...catalog.filter(f => f.catalog === no).map(f =>
      `| ${f.name} | ${f.materials.map(([m,n]) => BASE_ITEMS[m].name + n).join('・')} | ${time(f.seconds)} | ${where[f.mount]} |`),
  ].join('\n')).join('\n\n');
}
