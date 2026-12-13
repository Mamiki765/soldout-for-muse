import assert from 'node:assert/strict';
import {newShop,depart,dive,purchase,send,reuse,socket,themeAt,themes,remove,jewels,goods,traits,stats,maxPotions,maxFloor,sale} from './engine.mjs';

const shop=newShop();
const first=depart(shop);
const original=structuredClone(shop);
assert.deepEqual(dive(shop,first.seed),dive(shop,first.seed));
assert.deepEqual(shop,original,'試し斬りは状態を変えない');
const no=goods[0].id+goods[0].price.length-1;
assert.ok(!send(shop,no));
assert.ok(purchase(shop,no));
assert.equal(shop.shelf[no],original.shelf[no]-1);
assert.deepEqual(shop.gear,original.gear);
assert.equal(shop.sales[goods[0].shop],original.cash-shop.cash);
assert.ok(send(shop,no)&&!send(shop,no));
assert.ok(reuse(shop,0));assert.deepEqual(shop.dur,original.dur);
assert.ok(reuse(shop,0));
while(purchase(shop,30)){}
assert.ok(socket(shop,0,first.found[0].id));
assert.ok(socket(shop,1,first.found[1].id));
assert.deepEqual(shop.jewelry,original.jewelry);
const tried=dive(shop,first.seed);
assert.ok(tried.f>first.f);
assert.ok(tried.rows[first.f-1].steps.length<first.rows.at(-1).steps.length);
const second=depart(shop);
assert.ok(second.f>first.f);
assert.ok(purchase(shop,jewels[1][0])&&send(shop,jewels[1][0]));
assert.deepEqual(shop.slots.slice(0,2),first.found.map(x=>x.id));
assert.ok(!socket(shop,2,shop.slots[0]),'同種の重複不可');
assert.ok(!remove(shop,shop.slots[0]),'装備中の破棄不可');
const bound=shop.slots[0];shop.slots[0]=0;
assert.ok(!sale(shop.bag.find(x=>x.id===bound)));
const cash=shop.cash;
assert.ok(remove(shop,bound));
assert.equal(shop.cash,cash);
assert.ok(!remove(shop,bound));
const fresh=shop.bag.find(x=>!x.bound);
assert.ok(remove(shop,fresh.id));
assert.equal(shop.cash,cash+sale(fresh));
shop.scout=true;
purchase(shop,30);
const before=structuredClone(shop);
const scout=depart(shop);
assert.deepEqual([shop.dur,shop.gear,shop.bottles],[before.dur,before.gear,before.bottles]);
assert.ok(scout.f<=10&&!scout.clear&&scout.found.length<first.found.length);
shop.scout=false;shop.dur.fill(1);depart(shop);
assert.ok(shop.gear.every(t=>t===0));
shop.cash=0;
assert.ok(!purchase(shop,30)&&!purchase(shop,no));
assert.ok(depart(shop).coins>0,'貸出装備でも再出発できる');

const N=1000;
const base=newShop();
base.bottles=maxPotions/2;
for(const tier of [1,2,3]){
  const ds=[];
  for(let seed=1;seed<=N;seed++){
    const s=structuredClone(base);s.turn=seed-1;s.gear[0]=tier;
    const r=depart(s);ds.push(r.f);
    assert.ok(themeAt(seed)[2].includes(r.found[0].type));
    assert.ok(r.used<=base.bottles&&s.bottles>=0);
    assert.ok(r.rows.every(row=>row.steps.every(st=>st.hp>=0&&st.hp<=r.max&&st.enemy>=0)));
    assert.ok(r.rows.filter(x=>x.join).length<4);
  }
  console.log(goods[0].id+tier,'平均到達階',ds.reduce((a,b)=>a+b,0)/N,'最低',Math.min(...ds),'最高',Math.max(...ds));
}
function setup(ids){
  const s=newShop();
  s.gear.fill(3);s.jewelry.fill(true);s.bottles=maxPotions;s.xp=510;
  s.bag=ids.map((type,j)=>({id:j+1,type,value:Math.round(traits[type][3]*1.45)}));
  s.bag.forEach(({id},i)=>assert.ok(socket(s,i,id)));
  return s;
}
for(const [ids,plan] of [[[0,1,2,7],0],[[0,3,6,4],0],[[0,3,6,4],1],[[1,2,4,5],0]]){
  const s=setup(ids);s.plan=plan;
  const clears=themes.map(()=>0);
  for(let seed=1;seed<=N;seed++){
    const r=dive(s,seed);
    if(r.clear){assert.equal(r.cleared,maxFloor);clears[(seed-1)%themes.length]++}
  }
  assert.ok(clears.some(n=>n>0),'古王を実際に倒せる');
  console.log(ids.map(i=>traits[i][0]).join('・'),'Lv'+stats(s).lv,plan?'薬を温存':'標準','テーマ順の制覇回数',clears,'各'+N/themes.length+'回');
}
console.log('初回',first.f,'試し斬り',tried.f,'次回',second.f,'最大ダメージ',first.peak,'→',second.peak);
