import rules from '../data/adventure.json' with {type:'json'};
import { BASE_ITEMS } from '../data/catalog.js';
import { GameError } from '../engine/game.js';
import type { Shop } from '../engine/types.js';
import { fits, gears, jobOf, lineOf } from './data.js';
import type { AdvChar, LootItem } from './types.js';
import type { AdventureStore } from './store.js';

export const mainSlots=['weapon','armor','shield'] as const;
type Main=typeof mainSlots[number];
const full=rules.loot.durability;
const kit=39;
// 1セットあたりの中身は解体/梱包キットの梱包レシピに従う。革製に武器はない。
export function contents(no:number):number[] {
  if(!BASE_ITEMS[no]?.code.startsWith('soubiset-'))return [];
  const recipe=BASE_ITEMS[kit].uses.find(u=>u.get.length===1&&u.get[0].item_no===no);
  if(!recipe)return [];
  const parts=recipe.use.filter(i=>i.item_no!==kit);
  if(!parts.every(p=>p.count===recipe.get[0].count&&mainSlots.some(k=>k===gears[p.item_no]?.slot)))return [];
  return parts.map(p=>p.item_no);
}
export function reinforce(store:AdventureStore,c:AdvChar,slot:Main,no:number):boolean {
  const ref=c.gear[slot];
  if(ref?.kind!=='shop'||ref.itemNo!==no)return false;
  const item=store.item(ref.lootId)!;
  if(item.dur>full)throw new GameError('耐久が100%を超えています。減ってから補充してください');
  item.dur=Math.round((item.dur+full)*1000)/1000;
  ref.dur=item.dur;
  store.saveItem(item);
  return true;
}
export function equipSet(store:AdventureStore,dt:Shop,c:AdvChar,no:number,now:number) {
  const parts=contents(no);
  if(!parts.length||!(dt.item[no-1]>0))throw new GameError('店の在庫にある装備一式を指定してください');
  const job=jobOf(dt);
  const chosen=new Map<Main,number>();
  const spare:number[]=[];
  for(const part of parts){
    const gear=gears[part], slot=gear.slot as Main;
    const ref=c.gear[slot];
    const line=ref?.kind==='shop'?gears[ref.itemNo].line:undefined;
    if(!fits(job,c,slot,gear)||(slot==='weapon'&&lineOf(job,c)==='both'&&gear.line!==(line??'phys'))){
      spare.push(part);
    } else chosen.set(slot,part);
  }
  if(!chosen.size)throw new GameError('今の職と系統で使える部位がありません');
  let need=spare.length;
  for(const [slot,part] of chosen){
    const old=c.gear[slot];
    if(old?.kind==='shop'&&old.itemNo===part){
      if(old.dur>full)throw new GameError('同じ品の耐久が100%を超えています');
    }else if(old)need++;
  }
  if(need>store.bagSpace(dt.id))throw new GameError('予備と外す品に荷物の空きが'+need+'枠必要です');
  const insert=(baseItemNo:number,state:LootItem['state'])=>store.insert({
    ownerShop:dt.id,origin:'shop',baseItemNo,rarity:'normal',affixes:[],dur:full,
    used:false,finder:dt.shopname,foundAt:now,floor:0,layer:'',state
  });
  dt.item[no-1]--;
  for(const part of spare)insert(part,'bag');
  for(const [slot,part] of chosen){
    if(reinforce(store,c,slot,part))continue;
    const ref=c.gear[slot];
    if(ref){
      const old=store.item(ref.lootId)!;
      old.state='bag';store.saveItem(old);
    }
    const item=insert(part,'equipped');
    c.gear[slot]={kind:'shop',itemNo:part,dur:item.dur,lootId:item.id};
  }
}

// 商店の実売価格や買った回数には連動させず、今回実際に減る耐久だけを対象にする。
export function serviceReward(c:AdvChar,floor:number) {
  let total=0;
  for(const slot of mainSlots){
    const ref=c.gear[slot];
    if(ref?.kind!=='shop')continue;
    const rate=rules.gear.service_per_floor[gears[ref.itemNo].tier];
    const usable=Math.min(floor,ref.dur/(full*rules.gear.wear_per_floor));
    total+=rate*usable;
  }
  return Math.floor(total+1e-8);
}
