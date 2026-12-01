import layout from './layout.json' with { type: 'json' };
import { BASE_ITEMS } from '../data/catalog.js';
import { Game, GameError } from '../engine/game.js';
import type { Shop } from '../engine/types.js';
import type { Store } from '../store.js';
import { FIXED, RANK_COST, HOUSING_OPEN, rank, vanityRank, type Ranks } from './fixed.js';

const catalog = layout.furniture;
const catalogItem = 145;
const catalogWear = 30;
type Owned = ReturnType<Store['homeItems']>;
type Design = typeof catalog[number];
type Slot = typeof layout.slots[number];

export const decorFiles = [...catalog.flatMap(f => [f.id + '.png', ...(f.across ? [f.across] : [])]), 'sofa-front.png'];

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

export function decorData(store: Store, som: string, url: string, now: number) {
  const owned = store.homeItems(som);
  const slots = slotsFor(owned);
  const designs = catalog.map(f => ({
    id: f.id, name: f.name, mount: f.mount, size: f.size, feet: f.feet,
    url: url + '/' + f.id + '.png', seconds: f.seconds,
    across_url: f.across ? url + '/' + f.across : null,
    materials: f.materials.map(([item,count]) => ({item,name:BASE_ITEMS[item].name,count})),
    fits: slots.filter(s => fits(f,s)).map(s => s.no),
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
  return {version: layout.version, catalog_item:catalogItem, catalog: designs, owned, slots, layers, work, now};
}

export function fixedData(store: Store, som: string) {
  const rows = store.homeFixed(som);
  const ranks: Ranks = Object.fromEntries(rows.map(r => [r.design,r.rank]));
  return FIXED.map(f => {
    const level = ranks[f.id] ?? 0;
    const progress = rows.find(r => r.design === f.id)?.progress ?? 0;
    const target = RANK_COST[level] ?? 0;
    // 本屋の家財。高ランクでは所定の冊数を先に納め、残額は執筆キットで埋める。
    const catalogTarget = f.id === 'books' ? ([0,0,2,5,10][level] ?? 0) * BASE_ITEMS[catalogItem].price : 0;
    const currentTarget = progress < catalogTarget ? catalogTarget : target;
    let allowed: readonly number[] = f.accepts;
    if (f.id === 'books' && progress < catalogTarget) allowed = [catalogItem];
    if (f.id === 'hearth' && level < 2) allowed = allowed.filter(no => no < 146);
    const effect = (n: number) => {
      const effective = f.id === 'vanity' ? vanityRank({...ranks, vanity:n}) : n;
      const value = Math.round(effective * f.step * 100) / 100;
      let label = f.effect + ' ' + value + f.unit;
      if (f.id === 'hearth') label += '／製作職 ' + (n*4/10) + '%';
      if (f.id === 'books') label += '、本業熟練 +' + (6*n) + '%';
      if (f.id === 'bed') label += '、熟練減少 −' + (10*n) + '%';
      return label;
    };
    const open = level < HOUSING_OPEN.rank;
    return {id:f.id,name:f.name,job:f.job,rank:level,max_rank:HOUSING_OPEN.rank,now:effect(level),next:level<5 ? effect(level+1) : null,
      progress, target, fee:target / 5, accepts:open && progress < target ? allowed.map(item => ({
        item,name:BASE_ITEMS[item].name,value:BASE_ITEMS[item].price,
        limit:Math.ceil((currentTarget-progress)/BASE_ITEMS[item].price),
      })) : []};
  });
}

/** 所有・位置は結果を指定。親の移動前に天板を空にして同じトランザクションで確定する。 */
export function planFurniture(store: Store, som: string, body: Record<string,unknown>, shop: Shop, g: Game) {
  const owned = store.homeItems(som);
  const design = catalog.find(f => f.id === body.id);
  if (!design) throw new GameError('家具IDが見つかりません');
  const item = owned.find(i => i.design === design.id);

  if (body.action === 'craft') {
    if (item) return null;
    if (owned.some(i => i.ready_at > g.now)) throw new GameError('相棒が別の家具を製作中です');
    if (!shop.item[catalogItem-1]) throw new GameError(BASE_ITEMS[catalogItem].name + 'が必要です');
    for (const [no,n] of design.materials) {
      if ((shop.item[no-1] ?? 0) < n) throw new GameError(BASE_ITEMS[no].name + 'が足りません');
    }
    const readyAt = g.now + design.seconds;
    return {pay: () => {
      for (const [no,n] of design.materials) shop.item[no-1] -= n;
      if (g.rand(1000) < catalogWear * (100-5*rank(shop,'armor')) / 100) {
        shop.item[catalogItem-1]--;
        g.writeLog(1,shop.id,0,'家具を作るうちに家具カタログ1がすり切れました');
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
    if (!slot || !fits(design,slot)) throw new GameError('その家具を置ける枠を指定してください');
    if (owned.some(i => i.slot === destination && i.design !== design.id)) throw new GameError('その枠には既に家具があります');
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

export function planUpgrade(store: Store, som: string, body: Record<string,unknown>, shop: Shop, now: number) {
  const f = fixedData(store,som).find(f => f.id === body.id);
  if (!f || !f.next) throw new GameError('強化できる固定家具を指定してください');
  if (f.rank >= HOUSING_OPEN.rank) throw new GameError(`固定家具はいまランク${HOUSING_OPEN.rank}までです`);
  if (body.action === 'contribute') {
    const material = f.accepts.find(m => m.item === body.item);
    const n = body.count;
    if (!material || typeof n !== 'number' || !Number.isSafeInteger(n) || n < 1 || n > material.limit) {
      throw new GameError('家財の品番と残り必要額に合う個数を指定してください');
    }
    if ((shop.item[material.item-1] ?? 0) < n) throw new GameError('家財の在庫が足りません');
    return {pay: () => { shop.item[material.item-1] -= n; },
      // 最後の1個で必要額を超えた分は、次のランクへ持ち越す (2.0.0-beta)
      write: () => store.putHomeFixed(som,f.id,f.rank,f.progress + material.value*n)};
  }
  if (body.action !== 'upgrade' || body.rank !== f.rank+1) throw new GameError('次のランクを指定してください');
  if (f.progress < f.target || shop.moneystock < f.fee) throw new GameError('家財または入金庫の工賃が足りません');
  return {pay: () => {
    shop.moneystock -= f.fee;
    if (f.id === 'bed') shop.user._housing_bed_since = String(now);
  }, write: () => {
    store.putHomeFixed(som,f.id,f.rank+1,f.progress - f.target);
    shop.housingRanks = store.homeRanks(som);
  }};
}
