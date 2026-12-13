import rules from '../data/adventure.json' with { type: 'json' };
import type { Game } from '../engine/game.js';
import { GameError } from '../engine/game.js';
import type { Shop } from '../engine/types.js';
import type { Rng } from '../engine/rng.js';
import { artifactSlots, fits, gears, jobOf } from './data.js';
import { reinforce } from './outfit.js';
import { soulName } from './guardian.js';
import { layerAt } from './dive.js';
import { drawIndex } from './party.js';
import type { AdventureStore } from './store.js';
import type { AdvChar, LootItem, Rarity, Slot, Stock } from './types.js';

export function unequip(store: AdventureStore, c: AdvChar, slot: Slot, forced = false): void {
  const ref = c.gear[slot];
  if (!ref) return;
  const item = store.item(ref.lootId)!;
  if (!forced && (item.origin==='dungeon'?store.warehouse(c.shopId).space:store.bagSpace(c.shopId))<=0)
    throw new GameError('荷物がいっぱいです');
  if (gears[item.baseItemNo].slot === 'acc') item.used = true;
  item.state = 'bag';
  store.saveItem(item);
  delete c.gear[slot];
}
export function equip(store: AdventureStore, g: Game, dt: Shop, c: AdvChar, slot: Slot, no?: number, lootId?: number): void {
  if (no === undefined && lootId === undefined) return unequip(store,c,slot);
  if (no !== undefined && lootId !== undefined) throw new GameError('item_no と loot_id はどちらか1つです');
  let item = lootId === undefined ? undefined : store.item(lootId);
  if (lootId !== undefined && (!item || item.ownerShop !== dt.id || item.state !== 'bag')) throw new GameError('自分の荷物にある品を指定してください');
  const base = item?.baseItemNo ?? no!;
  if (!gears[base] || !(item?.origin==='dungeon'
      ? artifactSlots.some(s=>s===slot) : fits(jobOf(dt),c,slot,gears[base]))) throw new GameError('今の職・系統・枠には装備できません');
  if (no !== undefined && !(dt.item[no-1] > 0)) throw new GameError('店に在庫がありません');
  if (no!==undefined&&(slot==='weapon'||slot==='armor'||slot==='shield')&&reinforce(store,c,slot,no)){
    dt.item[no-1]--;
    return;
  }
  if (item) {
    if (gears[base].slot === 'acc') item.used = true;
    item.state = 'equipped';
    store.saveItem(item);
  }
  unequip(store,c,slot);
  if (!item) {
    dt.item[base-1]--;
    item = store.insert({ ownerShop: dt.id, origin: 'shop', baseItemNo: base, rarity: 'normal',
      affixes: [], dur: rules.loot.durability, used: gears[base].slot === 'acc', finder: dt.shopname, foundAt: g.now,
      floor: 0, layer: '', state: 'equipped' });
  }
  c.gear[slot] = item.origin === 'shop' ? { kind: 'shop', itemNo: base, dur: item.dur, lootId: item.id }
    : { kind: 'loot', lootId: item.id };
}
export function prepareGear(store: AdventureStore, g: Game, dt: Shop, c: AdvChar, notes: string[]) {
  const items = new Map(store.items(dt.id).map(x => [x.id,x]));
  for (const [slot, ref] of Object.entries(c.gear)) {
    const item = items.get(ref.lootId)!;
    if (item.origin==='shop' && !fits(jobOf(dt),c,slot as Slot,gears[item.baseItemNo])) {
      unequip(store,c,slot as Slot,true);
      notes.push(dt.shopname + '：' + rules.text.remove.replace('{item}',g.items[item.baseItemNo].name));
    }
  }
  return items;
}
export function wear(store: AdventureStore, g: Game, c: AdvChar, floor: number, lines: string[]): void {
  for (const [slot,ref] of Object.entries(c.gear)) {
    const item = store.item(ref.lootId)!;
    if (gears[item.baseItemNo].slot === 'acc') continue;
    const remaining = item.dur - floor * rules.gear.wear_per_floor * rules.loot.durability;
    item.dur = Math.max(0,Math.round(remaining * 1000) / 1000);
    item.used = true;
    if (item.dur <= 0) {
      item.state = 'gone';
      delete c.gear[slot as Slot];
      const message = rules.text.break.replace('{item}',lootName(item,g));
      lines.push(message);
      store.event(c.shopId,g.now,'gear',message);
    } else if (ref.kind === 'shop') ref.dur = item.dur;
    store.saveItem(item);
  }
}

export function rollRarity(floor: number, rng: Rng): Rarity {
  const odds = rules.loot.by_floor.findLast(x => x.from <= floor)!;
  const draw = rng.next() * 1000;
  if (draw < odds.legend) return 'legend';
  if (draw < odds.legend + odds.rare) return 'rare';
  if (draw < odds.legend + odds.rare + odds.magic) return 'magic';
  return 'normal';
}
export function generateLoot(dt: Pick<Shop,'id'|'name'>, floor: number, now: number, rarity: Rarity, rng: Rng): Omit<LootItem,'id'> {
  const layer = layerAt(floor).key as keyof typeof rules.loot.bases;
  const pool = rules.loot.bases[layer];
  const baseItemNo = pool[drawIndex(pool.map(b => b.weight),rng)].item;
  const available = [...rules.loot.affixes];
  const [min,max] = rarity === 'normal' ? [0,0] : rules.loot.affix_count[rarity];
  const count = min + Math.floor(rng.next() * (1+max-min));
  const affixes: LootItem['affixes'] = [];
  for (let i = 0; i < count; i++) {
    const [a] = available.splice(drawIndex(available.map(a => a.weight),rng),1);
    const quality = (rng.next() + floor/(floor+rules.loot.depth_scale))/2;
    affixes.push({ key: a.key, value: Math.round((a.min+(a.max-a.min)*quality)*1000)/1000 });
  }
  const legends = rules.loot.legend_effects;
  return { ownerShop: dt.id, origin: 'dungeon', baseItemNo, rarity, affixes,
    ...(rarity === 'legend' ? { legendKey: legends[Math.floor(rng.next()*legends.length)].key } : {}),
    dur: rules.loot.durability, used: false, finder: dt.name, foundAt: now, floor, layer, state: 'bag' };
}
export function lootName(item: Pick<LootItem,'legendKey'|'baseItemNo'|'origin'>, g: Game): string {
  const i = rules.loot.legend_effects.findIndex(x => x.key === item.legendKey);
  return rules.names.legends[i] ?? (item.origin==='dungeon'?soulName(item.baseItemNo):g.items[item.baseItemNo].name);
}
export function collectLoot(store: AdventureStore, g: Game, dt: Shop, floor: number, rng: Rng, lines: string[], finder: string, participant?: AdvChar) {
  const loot: number[] = [];
  const materials: Stock = {};
  const c=participant??store.char(dt.id);
  const cache=c.materials??={};
  let space=rules.gear.materials_max-Object.values(cache).reduce((n,v)=>n+v,0);
  const rolls = [];
  for (let i = 0; i < rules.loot.rolls; i++) {
    const at = Math.max(rules.dive.start_floor,floor-i);
    const rarity = rollRarity(at,rng);
    if (rarity !== 'normal') {
      rolls.push(generateLoot({ id: dt.id, name: finder },at,g.now,rarity,rng));
    } else {
      const pool = rules.loot.materials[layerAt(at).key as keyof typeof rules.loot.materials];
      const no = pool[Math.floor(rng.next()*pool.length)];
      if (space>0) {
        space--;
        cache[no]=(cache[no]??0)+1;
        materials[no] = (materials[no] ?? 0) + 1;
      }
    }
  }
  const rarityOrder = ['normal','magic','rare','legend'];
  rolls.sort((a,b) => rarityOrder.indexOf(b.rarity)-rarityOrder.indexOf(a.rarity));
  for (const drop of rolls) {
    if (store.warehouse(dt.id).space <= 0) {
      lines.push(`${dt.shopname}のアーティファクト倉庫が満杯で、${lootName(drop,g)}を持ち帰れなかった。`);
      continue;
    }
    const item = store.insert(drop);
    loot.push(item.id);
    if (item.rarity === 'legend') g.writeLog(3,0,0,`${dt.shopname}が地下${item.floor}階で秘宝「${lootName(item,g)}」を掘り当てた！`,true);
  }
  if(!participant)store.saveChar(c,g.now);
  return { loot, materials };
}
