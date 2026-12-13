import rules from '../data/adventure.json' with {type:'json'};
import type {Game} from '../engine/game.js';
import type {Shop} from '../engine/types.js';
import {periodCharge} from '../engine/period.js';
import {periodEstimate} from '../engine/watch.js';
import {getWholeStore} from '../engine/market.js';
import {getResaleStore} from '../engine/resale.js';
import {departure} from './schedule.js';
import {forecast} from './guardian.js';
import {mainSlots} from './outfit.js';
import {slotNames} from './data.js';
import {supplyKinds} from './supplies.js';
import type {AdvChar} from './types.js';
import type {AdventureStore} from './store.js';

export function reminder(store:AdventureStore,g:Game,dt:Shop,c=store.char(dt.id)) {
  const {slot,next}=departure(g.now);
  if(dt.rest||c.preparedSlot===slot+1)return null;
  return {key:'adventure_prep:'+next,at:next,
    message:'次は'+forecast(slot+1).name+'。支度は任意。GET /adventure で1件だけ確認し、見送りでも settings に ready_for='+next+' を送ったら次の出発まで終了。'};
}

function sources(g:Game,dt:Shop,no:number,budget:number) {
  const offers:{from:number;price:number;stock:number;seconds:number;bargain?:boolean}[]=[];
  function add(from:number,price:number,stock:number,bargain?:boolean){
    if(price<=0||stock<=0||price>budget)return;
    const seconds=g.buyTime(no,price,from===0);
    if(seconds>g.usableTime(dt))return;
    offers.push({from,price,stock,seconds,bargain});
  }
  if(dt.item[no-1]>=g.items[no].limit)return offers;
  for(const [k,list] of [getWholeStore(g),getResaleStore(g)].entries()){
    const x=list.find(v=>v.itemno===no);
    if(x)add(0,x.price,x.stock,k===1);
  }
  if(!g.itemFlag(no,'nobuy'))for(const s of g.shops){
    if(!s.status||s.id===dt.id||!s.item[no-1])continue;
    for(let i=0;i<s.showcasecount;i++)if(s.showcase[i]===no)add(s.id,s.price[i],s.item[no-1]);
  }
  // 最安値でも長時間かかる取引がある。最安と最短を分けて比較できるようにする。
  const cheapest=offers.sort((a,b)=>a.price-b.price||a.seconds-b.seconds)[0];
  const fastest=offers.sort((a,b)=>a.seconds-b.seconds||a.price-b.price)[0];
  return !cheapest?[]:cheapest===fastest?[cheapest]:[cheapest,fastest];
}

export function preparation(store:AdventureStore,g:Game,dt:Shop,c:AdvChar,lastFloor:number) {
  const next=reminder(store,g,dt,c);
  const estimate=periodEstimate(g,dt);
  const due=periodCharge(g,dt)+estimate.cost_projected-estimate.cost_so_far;
  const budget=Math.max(0,Math.min(dt.money,dt.money+dt.moneystock-due));
  const result=(kind:string,message:string,item?:number,missing?:number)=>({
    kind,message,key:next?.key??null,budget,seconds:g.usableTime(dt),item,missing,
    offers:item?sources(g,dt,item,budget):[]
  });
  if(!next)return result('stop',dt.rest?'改装中です。':'確認済み。次の出発まで通常の商売へ。');
  if(!budget)return result('skip','決算資金を優先。買い足さずに出発できます。');
  const w=store.warehouse(dt.id);
  if(w.recommend)return result('auction','魂の倉庫を確認。未使用の不要品だけが競売の候補です。');
  const wear=(c.scout?Math.min(10,lastFloor):lastFloor)*rules.gear.wear_per_floor*rules.loot.durability;
  for(const slot of mainSlots){
    const r=c.gear[slot];
    if(r?.kind!=='shop'||r.dur>wear)continue;
    const name=g.items[r.itemNo].name;
    if(dt.item[r.itemNo-1])return result('stock',name+'が前回の深さで壊れる見込み。自店の在庫から1個送ると耐久+100%。');
    return result('wear',name+'の残り耐久に注意。予備装備を先に確認。',r.itemNo,1);
  }
  for(const k of supplyKinds)for(const [id,qty] of Object.entries(c.supplies[k])){
    const no=+id;
    const missing=qty-dt.item[no-1]-(c.carried[no]??0);
    if(missing>0)return result('supply',g.items[no].name+'が予定より'+missing+'個不足。取引時間は1回分。少量の反復購入は避け、見送りも可。',no,missing);
  }
  const empty=mainSlots.filter(slot=>!c.gear[slot]);
  if(empty.length)return result('empty',empty.map(k=>slotNames[k]).join('・')+'が空き。予備か店の在庫を確認。無装備でも自動出発します。');
  return result('ready','急ぎの補充なし。次回テーマに合う作戦を確認するか、そのまま商売へ。');
}
