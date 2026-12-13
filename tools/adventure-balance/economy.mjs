// npm run build 後に node tools/adventure-balance/economy.mjs
import { DatabaseSync } from 'node:sqlite';
import assert from 'node:assert/strict';
import rules from '../../dist/src/data/adventure.json' with { type:'json' };
import { BASE_ITEMS as base, MAX_ITEM } from '../../dist/src/data/catalog.js';
import { DEFAULT_CONFIG as cfg } from '../../dist/src/config.js';
import { Game } from '../../dist/src/engine/game.js';
import { newWorld,newShop } from '../../dist/src/engine/types.js';
import { seededRng } from '../../dist/src/engine/rng.js';
import { enterShop,buy } from '../../dist/src/engine/actions.js';
import { getWholeStore } from '../../dist/src/engine/market.js';
import { AdventureStore } from '../../dist/src/adventure/store.js';
import { serviceReward } from '../../dist/src/adventure/outfit.js';
import { dive } from '../../dist/src/adventure/dive.js';
import { collectLoot } from '../../dist/src/adventure/loot.js';
import { formParties, drawIndex } from '../../dist/src/adventure/party.js';
import { listItem,settleAuction } from '../../dist/src/adventure/auction.js';
import { explorer,POP } from './explorers.mjs';

const N=Number(process.env.PERIODS??80), shops=130;
const marketWorld=newWorld(0,MAX_ITEM);
const customer=newShop(1,MAX_ITEM),merchant=newShop(2,MAX_ITEM);
marketWorld.shops.push(customer,merchant);
Object.assign(customer,{job:'sword',status:1});
Object.assign(merchant,{status:1,shopname:'仕入先',showcasecount:1});
const market=new Game(marketWorld,cfg,seededRng(44),cfg.maxStockTime*3);
const memo=new Map();
// 取引先の棚と市場に所定の数量を置き、buy に価格・所持上限・持ち時間を計算させる。
function order(no,count,source) {
  const key=[no,count,source].join('/');
  if(memo.has(key))return memo.get(key);
  const item=base[no],whole=source==='市場';
  if(whole){
    assert.ok(item.wslimit>0);
    marketWorld.wholestore[no-1]=Math.max(count,Math.round(item.pricebase*market.marketUsers()/cfg.marketUserBase));
  }
  const price=whole?getWholeStore(market).find(x=>x.itemno===no).price:Math.round(item.price*source);
  merchant.showcase[0]=no;merchant.price[0]=price;merchant.item[no-1]=count;
  customer.item[no-1]=0;customer.money=1e8;customer.time=market.now-cfg.maxStockTime;
  enterShop(market,customer,false);
  const before=customer.time;
  buy(market,customer,{from:whole?0:merchant.id,itemno:no,count,expectPrice:price});
  assert.equal(customer.item[no-1],count);
  const result={yen:1e8-customer.money,seconds:customer.time-before};
  memo.set(key,result);
  return result;
}
const policies=[
  ['無装備・出品',0,0,1,0],
  ['鋼鉄・単品',3,1,1,36],
  ['鋼鉄・単品まとめ',3,1,2,36],
  ['鋼鉄一式',3,1,1,36,74],
  ['オリハルコン・都度',5,1,1,3],
  ['オリハルコン・単品',5,1,1,36],
  ['オリハルコン・単品まとめ',5,1,2,36],
  ['オリハルコン・市場',5,'市場',2,36],
  ['オリハルコン・高値',5,1.5,2,36],
  ['オリハルコン一式',5,1,1,36,76],
];
const sample=8;
const W=newWorld(0,MAX_ITEM),db=new DatabaseSync(':memory:'),store=new AdventureStore(db);
const rng=seededRng(291);
const people=Array.from({length:shops},(_,i)=>{
  const dt=newShop(i+1,MAX_ITEM);Object.assign(dt,{rank:5010,status:1,shopname:'店'+dt.id});W.shops.push(dt);
  const k=i<sample*policies.length?i%policies.length:-1;
  const tier=k<0&&process.env.CROWD==='high'?5:k<0?[1,3,5][i%3]:policies[k][1];
  const job=k<0?Object.keys(POP)[drawIndex(Object.values(POP),rng)]:'sword';
  const member=explorer(job,dt.id,{tier,lv:25,potions:tier?3:0});
  return {dt,member,k,tier,remaining:0,drugs:0,results:[]};
});
const itemPeriod=new Map();
let slot=0;
for(let p=0;p<N+2;p++){
  const now=(p+1)*cfg.oneDayTime, g=new Game(W,cfg,rng,now);
  for(const s of people)s.results.push({f:0,n:0,coins:0,sales:0,legend:0,service:0,fees:0,spent:0,time:0,supplies:0});
  const runs=4+p%2;
  for(let r=0;r<runs;r++){
    slot++;
    for(const party of formParties(people.map(s=>s.member),seededRng(slot))){
      const random=seededRng(slot*100003+party[0].id);
      const {floor,remaining}=dive(party,random,{slot,scout:false});
      for(const [i,m] of party.entries()){
        const s=people[m.id-1],row=s.results[p];
        row.f+=floor;row.n++;
        row.coins+=floor*rules.loot.coins_per_floor;
        if(s.k>=0&&policies[s.k][1]){
          const [,tier,source,qty,batch,kit]=policies[s.k];
          const pay=(no,n)=>{
            const {yen,seconds}=order(no,n,source);
            row.spent+=yen;row.time+=seconds;
          };
          if(s.remaining<=0){
            for(const no of kit?[kit]:[39+tier,51+tier,45+tier])pay(no,qty);
            s.remaining=qty;
          }
          // 一度に2個送れば残り耐久を次の1個に繰り越せる。破損した回の端数は失う。
          const gear=Object.fromEntries(['weapon','armor','shield'].map((slot,index)=>[slot,{
            itemNo:[39,51,45][index]+tier,kind:'shop',dur:s.remaining*rules.loot.durability
          }]));
          row.service+=serviceReward({gear},floor);
          s.remaining=Math.max(0,s.remaining-floor*rules.gear.wear_per_floor);
          if(s.drugs<3){pay(30,batch-s.drugs);s.drugs=batch;}
          s.drugs-=3-(remaining[i].potion[30]??0);
          row.fees+=s.drugs*base[30].cost/4;
        }
        const found=collectLoot(store,g,s.dt,floor,random,[],s.dt.shopname);
        for(const id of found.loot){
          const item=store.item(id);
          const [lo,hi]=rules.auction.value[item.rarity];
          listItem(store,g,s.dt,id,Math.floor(lo+(hi-lo)*rng.next()*.5));
          itemPeriod.set(id,{row,legend:item.rarity==='legend'});
        }
      }
    }
  }
  const end=now+cfg.oneDayTime;
  settleAuction(store,g,end);
  for(const x of db.prepare('SELECT loot_id,state,sold_price FROM auctions WHERE settled_at=?').all(end)){
    const a=itemPeriod.get(x.loot_id);
    if(x.state==='sold'){
      const net=x.sold_price-Math.floor(x.sold_price*rules.auction.fee);
      a.row.sales+=net;if(a.legend)a.row.legend+=net;
    } else {
      const item=store.item(x.loot_id);item.state='gone';store.saveItem(item);
    }
    itemPeriod.delete(x.loot_id);
  }
}
db.close();
const avg=(a,fn)=>a.reduce((n,x)=>n+fn(x),0)/a.length;
const timeValue=rules.auction.baseline_business/cfg.oneDayTime;
const fmt=n=>Math.round(n).toLocaleString('ja-JP');
console.log('各条件 '+sample+'店 × '+N+'決算（初回購入を含む）。金額は1店・1決算の円、時間は分。');
console.log('\n| 支度 | 階 | 小銭 | 競売手取 | うち秘宝 | 仕入・維持 | 分 | 時間換算 | 旧差引 | 手当 | 新差引 | 中央値 | 赤字率 |');
console.log('|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|');
for(const [k,[name]] of policies.entries()){
  const rows=people.filter(s=>s.k===k).flatMap(s=>s.results.slice(0,N));
  const net=x=>x.coins+x.sales-x.fees-x.spent-x.time*timeValue;
  const after=x=>net(x)+x.service;
  const median=rows.map(after).sort((a,b)=>a-b)[Math.floor(rows.length/2)];
  console.log('| '+[name,avg(rows,x=>x.f/x.n).toFixed(1),...[x=>x.coins,x=>x.sales,x=>x.legend,x=>x.spent+x.fees,x=>x.time/60,x=>x.time*timeValue,net,x=>x.service,after].map(fn=>fmt(avg(rows,fn))),fmt(median),(100*avg(rows,x=>Number(after(x)<0))).toFixed(1)+'%'].join(' | ')+' |');
}
