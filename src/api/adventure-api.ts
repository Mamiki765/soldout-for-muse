import rules from '../data/adventure.json' with { type: 'json' };
import { preparation } from '../adventure/prep.js';
import { equipSet } from '../adventure/outfit.js';
import { bid, listItem, publicListings } from '../adventure/auction.js';
import { artifactSlots, gears, gearSlots, jobOf, pillars, slotNames, slots } from '../adventure/data.js';
import { equip, lootName } from '../adventure/loot.js';
import { power } from '../adventure/power.js';
import { forecast,parseTactics,soulName,soulEffect } from '../adventure/guardian.js';
import { titleOf } from '../adventure/text.js';
import { departure } from '../adventure/schedule.js';
import type { AdventureStore } from '../adventure/store.js';
import { supplyKinds } from '../adventure/supplies.js';
import type { AdvChar, LootItem, PersonalRun, RunRecord, Slot } from '../adventure/types.js';
import { GameError, type Game } from '../engine/game.js';
import type { Shop } from '../engine/types.js';
import { jst } from './views.js';

type Body = Record<string, unknown>;
function integer(x: unknown, label: string, min = 1, max = Number.MAX_SAFE_INTEGER): number {
  if (typeof x !== 'number' || !Number.isSafeInteger(x) || x < min || x > max) throw new GameError(label+'を範囲内の整数で指定してください');
  return x;
}
const tags: Record<string,string> = {
  beast:'魔物', spore:'胞子', rock:'落石', flood:'濁流', root:'根', poison:'毒', trap:'仕掛け',
};
function effectLabel(effect: { pillar?: string; tag?: string }, value: number) {
  const target = effect.pillar ? rules.names.pillars[effect.pillar as keyof typeof rules.names.pillars]
    : tags[effect.tag!]+'の試練';
  return target+' +'+Number((value*100).toFixed(1))+'%';
}
export function itemData(g: Game,item: LootItem) {
  const gear = gears[item.baseItemNo];
  const effects = item.origin === 'shop'
    ? Object.entries(gear.bonus ?? {}).map(([pillar,value]) => effectLabel({pillar},value))
    : item.affixes.map(a => {
      const effect = rules.loot.affixes.find(e => e.key === a.key);
      return effect ? effectLabel(effect,a.value) : a.key;
    });
  if(item.origin==='dungeon')effects.unshift(soulEffect(item.baseItemNo)+(item.legendKey?'（'+soulName(item.baseItemNo)+'）':''));
  const legend = rules.loot.legend_effects.find(e => e.key === item.legendKey);
  if (legend) effects.push(legend.special === 'fame' ? '救援時の名声 +'+legend.value : effectLabel(legend,legend.value));
  return { ...item, name: lootName(item,g), rarity_name: rules.names.rarity[item.rarity], effects,
    slots: item.origin==='dungeon'?[...artifactSlots]:gearSlots(gear), unbreakable: gear.slot === 'acc' };
}
function itemLine(item: ReturnType<typeof itemData>): string {
  const effects = item.effects.join('、');
  const condition = item.unbreakable ? (item.used ? '壊れない・出品不可' : '壊れない・装備すると出品不可')
    : '耐久'+Math.ceil(item.dur)+(item.used ? ' USED' : ' 未使用');
  return `#${item.id} ${rules.names.rarity[item.rarity]} ${item.name}（${item.slots.map(s => s+' '+slotNames[s]).join('／')}）　${condition}　${effects}　${item.finder}${item.floor ? ' 地下'+item.floor+'階' : ' 店の装備'}`;
}
export function milestone(run: RunRecord & { personal?: PersonalRun }): string {
  const best = run.personal?.previousBest;
  if (best === undefined || best >= run.floor) return '';
  const layer = rules.layers.find(l => l.key === run.layer);
  const first = layer && layer.from > best ? rules.names.layers[layer.key as keyof typeof rules.names.layers]+'に初到達！' : '';
  return (best ? '最深更新！ '+best+'階→'+run.floor+'階　' : '') + first;
}
export function summary(run: RunRecord & { personal?: PersonalRun }, shopId: number) {
  const goods = run.rewards.find(r => r.shopId === shopId)!;
  const count = goods.loot.length + Object.values(goods.materials).reduce((a,b) => a+b,0);
  const mark = milestone(run).trim();
  return `前回の冒険：地下${run.floor}階まで（${rules.names.layers[run.layer as keyof typeof rules.names.layers] ?? run.layer}、PT：${run.party.map(m => m.name).join('・')}）、拾った物 ${count}個` + (mark ? '　'+mark : '');
}
export function lastSummary(store: AdventureStore,shopId: number,now: number) {
  const r = store.runs(shopId,now,undefined,true)[0];
  if(!r)return null;
  const w=store.warehouse(shopId);
  return summary(r,shopId)+((w.recommend||!w.space)?'　'+warehouseText(w):'');
}
function warehouseText(w:ReturnType<AdventureStore['warehouse']>){
  return 'アーティファクト倉庫 '+w.count+'/'+w.capacity+'　空き '+w.space+'　入札予約 '+w.reserved+
    (w.recommend?'　未使用品'+w.eligible+'個から不要な品の出品をおすすめします。':w.space?'':'　空きがありません。');
}
export function profile(store: AdventureStore, g: Game, dt: Shop) {
  const c=store.char(dt.id), job=jobOf(dt);
  const bag=new Map(store.items(dt.id).map(i => [i.id,i]));
  const stats=power(job,c,bag);
  const role=rules.names.roles[job as keyof typeof rules.names.roles];
  const stance=c.stance===2 ? rules.names.stance2[job as keyof typeof rules.names.stance2] ?? role : role;
  const abilities: Record<string,number> = {};
  for (const [i,p] of pillars.entries()) {
    const labels=rules.abilities[p];
    for (const label of labels) abilities[label]=stats.values[i]/labels.length;
  }
  const last=store.runs(dt.id,g.now,undefined,true)[0];
  const previous=last ? summary(last,dt.id) : null;
  const gear=Object.fromEntries(Object.entries(c.gear).map(([slot,r]) => [slot,itemData(g,bag.get(r.lootId)!)]));
  const {preparedSlot,...visible}=c;
  const prep=preparation(store,g,dt,c,last?.floor??0);
  const json={ ...visible, gear, prep, job, role, stance_name: stance, title: titleOf(c),
    pillars: Object.fromEntries(pillars.map((p,i) => [p,stats.values[i]])), abilities,
    forecast:forecast(departure(g.now).slot+1), warehouse:store.warehouse(dt.id),
    next_departure: departure(g.now).next, last_run: previous };
  const lines=[`${rules.names.dungeon}　${dt.shopname}　${json.title} ${role} Lv${c.lv}（経験値${c.exp}）`,
    `最深${c.deepest}階　名声${c.fame}　冒険${c.dives}回　次の出発 ${jst(json.next_departure)}`,
    '次回予告 '+json.forecast.name+'　'+json.forecast.hint,
    '支度 '+prep.message,
    ...prep.offers.map(x=>'候補 '+(x.from?'店'+x.from:x.bargain?'掘り出し物':'市場')+' 品番'+prep.item+' 単価'+x.price+'円・在庫'+x.stock+'・取引'+x.seconds+'秒/回'),
    ...(prep.key?['見送りでも POST /adventure/settings {"ready_for":'+json.next_departure+'} で今回の確認を終えます。']:[]),
    '預かり素材（受け取るまで維持費なし） '+JSON.stringify(c.materials),
    (c.scout?'10階まで下見':'通常遠征')+'　主戦の作戦 '+JSON.stringify(c.tactics),warehouseText(json.warehouse),
    pillars.map((p,i) => rules.names.pillars[p]+' '+stats.values[i].toFixed(2)).join('　'),
    Object.entries(abilities).map(([k,v]) => k+' '+v.toFixed(2)).join('　'),
    `構え ${stance}　${c.solo ? 'ソロ':'仲間と組む'}　帰還目安 ${c.retreat}%　旅人の系統 ${c.travelerLine}`,
    ...slots.map(slot => slot+' '+slotNames[slot]+' '+(gear[slot] ? itemLine(gear[slot]) : '空き')),
    ...supplyKinds.map(k => k+' '+JSON.stringify(c.supplies[k])), '持ち物の残り '+JSON.stringify(c.carried)];
  if (previous) lines.push(previous);
  return reply(json,lines);
}
function reply<T>(json: T, lines: string[]) { return { status: 200, json, text: lines.join('\n')+'\n' }; }
export function bagView(store: AdventureStore,g: Game,dt: Shop) {
  const items=store.items(dt.id).filter(i => i.state==='bag').map(i => itemData(g,i));
  const {carried,materials}=store.char(dt.id);
  const warehouse=store.warehouse(dt.id);
  return reply({items,carried,materials,materials_max:rules.gear.materials_max,warehouse,space:Math.max(0,store.bagSpace(dt.id))},[warehouseText(warehouse),'預かり素材 '+JSON.stringify(materials)+'（合計上限'+rules.gear.materials_max+'個）',...items.map(i => itemLine(i)), '持ち物 '+JSON.stringify(carried)]);
}
export function runView(store: AdventureStore,g: Game,dt: Shop,id?: number) {
  const rows=store.runs(dt.id,g.now,id);
  if (id===undefined) return reply({runs:rows.map(r => ({id:r.id,at:r.at,floor:r.floor,party:r.party,summary:summary(r,dt.id)}))},
    rows.length ? rows.map(r => '#'+r.id+' '+jst(r.at)+' '+summary(r,dt.id)) : ['冒険の記録はまだありません']);
  const r=rows[0];
  if (!r) return { status:404,json:{ok:false,error:'記録がありません'},text:'NG 記録がありません\n' };
  const spirit = new Map(r.spirit?.changes.map(c => [c.line,c]));
  const log = r.lines.map((line,i) => {
    const c = spirit.get(i);
    return c ? line+'　余力 '+c.before+'→'+c.after : line;
  });
  return reply(r,[jst(r.at)+' '+r.party.map(m => m.name).join('・'), ...log,
    ...r.rewards.map(x => `店${x.shopId}　経験値${x.exp}　${x.coins}円　発見品 ${x.loot.join(',') || 'なし'}　素材 ${JSON.stringify(x.materials)}`)]);
}
export function auctionView(store: AdventureStore,g: Game) {
  const listings=publicListings(store).map(l => ({...l,item:itemData(g,l.item)}));
  return reply({listings},listings.length ? listings.map(l =>
    `${l.state === 'open' ? '出品中':'次回出品'}　${itemLine(l.item)}　最低${l.min_price}円　最高${l.top_bid}円`) : ['出品はありません']);
}
export type Operation = 'claim'|'settings'|'supplies'|'equip'|'discard'|'list'|'bid';
const inputs: Record<Operation,readonly string[]> = {
  claim:['item_no','count'],settings:['ready_for','scout','tactics','stance','retreat','solo','traveler_line'], supplies:supplyKinds, equip:['slot','item_no','loot_id'],
  discard:['loot_id'], list:['loot_id','min_price'], bid:['loot_id','amount'],
};
export function change(store: AdventureStore,g: Game,dt: Shop,op: Operation,b: Body) {
  const unknown = Object.keys(b).filter(k => k !== 'request_id' && !inputs[op].includes(k));
  if (unknown.length) throw new GameError('認識できない欄です：'+unknown.join('、'));
  const c=store.char(dt.id);
  switch(op) {
    case 'claim': {
      const no=integer(b.item_no,'品番',1,g.maxItem);
      const count=integer(b.count,'受取数');
      const cache=c.materials!;
      if(!(cache[no]>=count))throw new GameError('預かり素材が足りません');
      if(dt.item[no-1]+count>g.items[no].limit)throw new GameError('店の所持上限を超えます');
      dt.item[no-1]+=count;
      cache[no]-=count;
      if(!cache[no])delete cache[no];
      break;
    }
    case 'settings': {
      if(b.ready_for!==undefined){
        const d=departure(g.now);
        if(b.ready_for!==d.next)throw new GameError('出発時刻が変わりました。GET /adventure を確認してください');
        c.preparedSlot=d.slot+1;
      }
      if (b.scout!==undefined) {
        if(typeof b.scout!=='boolean')throw new GameError('scout は true または false です');
        c.scout=b.scout;
      }
      if (b.tactics!==undefined)c.tactics=parseTactics(b.tactics);
      if (b.stance !== undefined) c.stance=integer(b.stance,'構え',1,2) as 1|2;
      if (b.retreat !== undefined) c.retreat=integer(b.retreat,'帰る目安',0,100);
      if (b.solo !== undefined) {
        if (typeof b.solo!=='boolean') throw new GameError('solo は true または false です');
        c.solo=b.solo;
      }
      if (b.traveler_line !== undefined) {
        if (b.traveler_line!=='phys' && b.traveler_line!=='magic') throw new GameError('系統は phys または magic です');
        c.travelerLine=b.traveler_line;
      }
      break;
    }
    case 'supplies': {
      for (const k of supplyKinds) {
        const v=b[k];
        if (v===undefined) continue;
        if (!v || typeof v!=='object' || Array.isArray(v)) throw new GameError('持ち物は品番と個数の組で指定します');
        c.supplies[k]={};
        for (const [key,n] of Object.entries(v)) {
          if (!Object.hasOwn(rules.supplies[k].items,key)) throw new GameError('この種類の持ち物に使えない品です');
          const count=integer(n,'個数',0,g.items[+key].limit);
          if (count) c.supplies[k][+key]=count;
        }
      }
      break;
    }
    case 'equip': {
      if(b.slot==='set'){
        if(b.loot_id!==undefined)throw new GameError('装備一式は item_no で送ってください');
        equipSet(store,dt,c,integer(b.item_no,'品番'),g.now);
        break;
      }
      if (!slots.includes(b.slot as Slot)) throw new GameError('装備する枠を指定してください');
      equip(store,g,dt,c,b.slot as Slot,b.item_no===undefined ? undefined : integer(b.item_no,'品番'),
        b.loot_id===undefined ? undefined : integer(b.loot_id,'荷物番号'));
      break;
    }
    case 'discard': {
      const item=store.item(integer(b.loot_id,'荷物番号'));
      if (!item || item.ownerShop!==dt.id || item.state!=='bag') throw new GameError('自分の荷物にある品を指定してください');
      item.state='gone';
      store.saveItem(item);
      break;
    }
    case 'list': listItem(store,g,dt,integer(b.loot_id,'荷物番号'),integer(b.min_price,'最低価格')); break;
    case 'bid': bid(store,g,dt,integer(b.loot_id,'荷物番号'),integer(b.amount,'入札額')); break;
  }
  if (op==='claim' || op==='settings' || op==='supplies' || op==='equip') store.saveChar(c,g.now);
}
