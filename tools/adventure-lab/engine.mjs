// この試遊での1手は仲間全員の行動と、生き残った魔物の反撃。
import rules from '../../src/data/adventure.json' with {type:'json'};
export const capacity=rules.gear.artifact_max,warning=rules.gear.artifact_warn;
export const goods = [
  {slot:'武器',name:'剣',shop:'東の鉱山',id:41,price:[0,650,1460,3200],value:[20,42,77,137]},
  {slot:'鎧',name:'鎧',shop:'木の葉工房',id:53,price:[0,540,1200,2260],value:[85,135,215,350]},
  {slot:'盾',name:'盾',shop:'木の葉工房',id:47,price:[0,420,910,1830],value:[0,16,32,50]},
];
export const materials=['鉄','鋼鉄','ミスリル','オリハルコン'];
export const jewels=[
  [68,'ミスリルの指輪',0,'会心率 +8%'],[155,'星硝子のティアラ',680,'最大HP +25'],
  [130,'魔晶のペンダント',820,'回復量 +25%'],[69,'オリハルコンの腕輪',1540,'攻撃 +15%']
];
export const themes=[
  ['宵闇の大穴','魔物を倒すたびHPを3回復（ペンダントで4）',[0,5],'主の初撃に毒。吸収の力かペンダントで防ぐ'],
  ['雷鳴の大穴','会心の一撃に攻撃力の80%の落雷が追加',[1,2],'主が3手ごとに放電。その3手の間に会心を出すと阻止'],
  ['鏡月の大穴','被弾すると次の一撃に最大HPの25%を加算',[3,6],'主は初撃を35%軽減。盾がミスリル以上か、鏡の甲羅で貫通'],
  ['紅蓮の大穴','HPが半分以下になると攻撃力が50%上昇',[4,7],'主はHP半分以下で猛攻。ティアラか門破りで鎮める'],
];
export const themeAt=seed=>themes[(seed-1)%themes.length];
export const scoutCost=65;
export const party=['星見堂（ルナ）','こむぎ薬局（セラ）','木の葉工房（ミナ）','東の鉱山（ガルド）'];
export const layers=['廃坑','地下水路','地下樹海','水晶洞','古王の遺跡'];
export const bosses=['キングスライム','ヒュドラ','古樹の番人','水晶ゴーレム','不死の古王'];
export const traits=[
  ['蝙蝠','血の契り','撃破時、最後の一撃の{n}%を吸収（最大HPの8%まで）',5],
  ['狼','獣の牙','会心率が{n}ポイント上がる',20],
  ['雷鳥','雷の追撃','会心時、攻撃力の{n}%で追撃',165],
  ['鏡蟹','鏡の甲羅','被弾後、最大HPの{n}%を次の攻撃に加算',45],
  ['火竜','逆鱗','HPが半分以下のとき、攻撃力が{n}%上がる',95],
  ['死神','首狩り','各階の最初の一撃が{n}%強くなる',60],
  ['水精','薬の魔法','ポーション使用時、回復量の{n}%を次の攻撃に加算',510],
  ['巨人','門破り','10階ごとの主への攻撃力が{n}%上がる',45],
];
export const potionCost=85, maxPotions=4, maxFloor=50;
export const ranks=['並','上質','逸品','秘宝'];
export const layer=f=>Math.floor((f-1)/10);
export const effect=x=>traits[x.type][2].replace('{n}',x.value);
export const sale=x=>x.bound?0:100*(1+x.rank)**2;
export const gearName=(i,t)=>t?materials[t]+'の'+goods[i].name:'貸出の鉄の'+goods[i].name;
export const wear=f=>6+Math.floor(f/6);
export function newShop() {
  const s={stock:{},sales:{},reserve:[],cash:2400,turn:0,best:0,gear:[1,1,1],dur:[100,100,100],bottles:2,
    jewelry:[true,false,false,false],slots:[0,0,0,0],scout:false,bag:[],history:[],plan:0,xp:0};
  restock(s);return s;
}
export function stats(s) {
  const lv=1+Math.floor(Math.sqrt(s.xp/15));
  const [weapon,armor,shield]=goods.map((g,i)=>g.value[s.gear[i]]);
  const has=i=>s.jewelry[i];
  const active=s.slots.map(id=>id?s.bag.find(x=>x.id===id):null).filter(Boolean);
  const v=traits.map((_,i)=>active.find(x=>x.type===i)?.value??0);
  const attack=Math.round((s.scout?32:weapon)*(1+0.035*(lv-1))*(has(3)?1.15:1));
  return {lv,attack,max:(s.scout?110:armor)+(lv-1)*4+(has(1)?25:0),shield:s.scout?8:shield,heal:has(2)?1.25:1,crit:12+(has(0)?8:0)+v[1],v};
}
// 個別の座標から乱数を得る。手数が変わっても次の階の相手や出会いはずれない。
function roll(seed,f,t=0,k=0) {
  let a=(Math.imul(seed,3571)+f*17713+t*433+k*101)|0;
  a=Math.imul(a^(a>>>16),0x7feb352d);
  a=Math.imul(a^(a>>>15),0x846ca68b);
  return ((a^(a>>>16))>>>0)/4294967296;
}
export function dive(s,seed=s.turn+1) {
  const {attack,max,shield,heal,crit,v}=stats(s);
  const rows=[],theme=(seed-1)%themes.length;
  const cap=s.scout?10:maxFloor;
  let hp=max, team=1, bottles=s.scout?0:s.bottles, peak=0, stored=0;
  for(let f=1;f<=cap;f++) {
    const zone=layer(f), boss=f%10===0;
    const species=boss?zone:Math.floor(roll(seed,f,0,12)*Math.min(zone+1,4));
    const name=boss?bosses[zone]:['スライム','毒ヘビ','マンドラゴラ','岩人形'][species];
    const join=team<party.length && roll(seed,f,0,1)<(f<=5?.20:f<=10?.6:.18)?party[team++]:'';
    const life=Math.ceil(20*1.105**Math.min(f,30)*1.069**Math.max(f-30,0)*(boss?3.2:.91+.18*roll(seed,f,0,2)));
    const power=7*1.061**Math.min(f,30)*1.036**Math.max(f-30,0)*(boss?1.25:1);
    let enemy=life,silenced=false;
    const row={f,name,species,boss,join,team,life,before:hp,steps:[]};
    rows.push(row);
    for(let t=1;enemy>0&&hp>0;t++) {
      const tags=[];
      const action=boss?s.tactics?.find(r=>
        (r.when==='always'||(r.when==='danger'&&hp*2<=max)||(r.when==='charged'&&t%3===0)||(r.when==='opening'&&t===1))&&
        (r.action!=='potion'||(hp<max&&bottles>0)))?.action:'attack';
      let base=attack,pre=0;
      if(action==='guard'){tags.push('防御');base*=.65}
      if(action==='potion'){
        bottles--;
        pre=Math.min(max-hp,Math.round((team>=2?54:43)*heal));
        hp+=pre;tags.push('作戦で薬 +'+pre);
        if(v[6])stored+=Math.round(pre*v[6]/100);
      }
      if(hp*2<=max&&theme===3) {base*=1.5;tags.push('紅蓮');}
      if(hp*2<=max && v[4]) {base*=1+v[4]/100;tags.push('逆鱗');}
      if(t===1&&v[5]) {base*=1+v[5]/100;tags.push('首狩り');}
      if(boss&&v[7]) {base*=1+v[7]/100;tags.push('門破り');}
      const critical=roll(seed,f,t,3)*100<crit;
      if(critical) {tags.push('会心');silenced=true;}
      const extra=critical?Math.round(base*v[2]/100):0;
      if(extra) tags.push('雷の追撃 +'+extra);
      if(stored) tags.push('反撃 +'+stored);
      const bolt=critical&&theme===1?Math.round(base*.8):0;
      if(bolt) tags.push("落雷 +"+bolt);
      let damage=bolt+Math.round(base*(critical?2:1))+(team-1)*6+extra+stored;
      if(theme===2&&boss&&t===1){
        if(shield>=goods[2].value[2]||v[3])tags.push('鏡を貫通');
        else {damage=Math.max(1,Math.floor(damage*.65));tags.push('鏡で軽減');}
      }
      stored=0;
      peak=Math.max(peak,damage);
      enemy=Math.max(0,enemy-damage);
      let hit=0,recover=0;
      if(enemy) {
        const heavy=boss&&t%3===0;
        if(heavy) tags.push('主の強打');
        hit=Math.max(1,Math.round(power*(heavy?1.55:1)*(1-shield/100)*(team>=3?.91:1)));
        if(boss&&theme===0&&t===1){
          if(v[0]||s.jewelry[2])tags.push('毒を無効化');
          else {hit+=Math.ceil(power*.4);tags.push('毒');}
        }
        if(heavy&&theme===1){
          if(silenced||action==='guard')tags.push('放電を阻止');
          else {hit+=Math.ceil(hit*.35);tags.push('放電');}
          silenced=false;
        }
        if(boss&&theme===3&&enemy*2<=life){
          if(v[7]||s.jewelry[1])tags.push('鎮火');
          else {hit=Math.ceil(hit*1.25);tags.push('猛攻');}
        }
        if(action==='guard')hit=Math.ceil(hit/2);
        hp=Math.max(0,hp-hit);
        if(hp&&theme===2){stored=Math.round(max*.25);tags.push("鏡月");}
        if(hp&&v[3]) {stored+=Math.round(max*v[3]/100);tags.push('鏡の甲羅');}
        const threshold=[.55,.3,.8][s.plan];
        if(hp && bottles && hp<=max*threshold&&!(boss&&s.tactics?.length)) {
          bottles--;
          recover=Math.min(max-hp,Math.round((team>=2?54:43)*heal));
          tags.push((team>=2?'セラ':'ルナ')+'のポーション');
          if(v[6]) {stored+=Math.round(recover*v[6]/100);tags.push('薬の魔法');}
        }
      } else if(v[0]&&hp<max) {
        recover=Math.min(max-hp,Math.min(Math.floor(max*.08),Math.ceil(damage*v[0]/100*heal)));
        tags.push('血の契り');
      }
      if(!enemy&&theme===0&&hp+recover<max){recover+=Math.min(Math.round(3*heal),max-hp-recover);tags.push("宵闇");}
      hp+=recover;
      row.steps.push({damage,enemy,hit,recover,hp,tags});
    }
    if(!hp) break;
  }
  const f=rows.at(-1).f,clear=hp>0&&!s.scout,scout=s.scout;
  return {seed,rows,f,clear,scout,max,peak,used:scout?0:s.bottles-bottles,cleared:f-(hp>0?0:1),
    sword:scout?"木刀":gearName(0,s.gear[0]),coins:scout?320+f*12-scoutCost:700+f*18+(clear?500:0)};
}
function drops(run) {
  const {seed,f}=run;
  const pool=traits.map((_,i)=>i);
  return Array.from({length:run.scout?1:f>=31?3:2},(_,i)=>{
    // 初回は吸収と会心を比較できるようにする。
    const j=seed===1?0:i===0?themeAt(seed)[2][Math.floor(2*roll(seed,f,i,7))]:Math.floor(roll(seed,f,i,7)*pool.length);
    const type=pool.splice(j,1)[0];
    const luck=roll(seed,f,i,8)+f/320;
    const rank=run.scout?Number(luck>.55):luck>1.07?3:luck>.86?2:luck>.52?1:0;
    const value=Math.round(traits[type][3]*(.85+rank*.22+roll(seed,f,i,9)*.3));
    return {id:seed*10+i,type,rank,value,bound:false};
  });
}
export const bagCount=s=>s.bag.filter(x=>!s.slots.includes(x.id)).length;
export function depart(s) {
  const r=dive(s);
  r.found=drops(r);
  const free=Math.max(0,capacity-bagCount(s));
  if (r.found.length>free){
    r.found.sort((a,b)=>b.rank-a.rank);
    r.lost=r.found.splice(free);
  }
  r.previous=s.best;
  s.turn++;restock(s);
  s.xp+=r.cleared;
  s.bottles-=r.used;
  s.cash+=r.coins;
  s.best=Math.max(s.best,r.f);
  if(!r.scout)s.dur=s.dur.map((d,i)=>{
    const next=Math.max(0,d-wear(r.f));
    if(!next) s.gear[i]=0;
    return next;
  });
  s.bag.push(...r.found.map(x=>({...x})));
  s.history.unshift(r);
  s.history.length=Math.min(8,s.history.length);
  return r;
}
// 模擬店の棚と自店の在庫は別。店から送った装備を商品へ戻すことはできない。
export const listings=[
  ...goods.flatMap((g,index)=>[1,2,3].map(t=>({no:g.id+t,name:gearName(index,t),shop:g.shop,
    index,t,price:g.price[t],qty:4-t}))),
  ...jewels.slice(1).map(([no,name,price],j)=>({no,name,shop:'星硝子の宝飾店',jewel:j+1,price,qty:1})),
  {no:30,name:'ポーション',shop:'こむぎ薬局',price:potionCost,qty:maxPotions}
];
export function restock(s){
  s.shelf=Object.fromEntries(listings.map(x=>[x.no,x.qty]));
}
export function purchase(s,no) {
  const x=listings.find(x=>x.no===no);
  if(!x||s.cash<x.price||!s.shelf[no])return false;
  if(x.jewel&&(s.jewelry[x.jewel]||s.stock[no]))return false;
  if(no===30&&s.bottles>=maxPotions)return false;
  s.cash-=x.price;s.shelf[no]--;
  s.sales[x.shop]=(s.sales[x.shop]??0)+x.price;
  if(no===30)s.bottles++; // 薬の在庫は出発時に自動で持たせる
  else s.stock[no]=(s.stock[no]??0)+1;
  return true;
}
function swap(s,x,dur){
  const i=x.index,t=s.gear[i];
  if(t)s.reserve.push({no:goods[i].id+t,dur:s.dur[i]});
  s.gear[i]=x.t;s.dur[i]=dur;
}
export function send(s,no) {
  const x=listings.find(x=>x.no===no);
  if(!x||!s.stock[no]||no===30)return false;
  if(x.jewel)s.jewelry[x.jewel]=true;
  else swap(s,x,100);
  s.stock[no]--;return true;
}
export function reuse(s,index) {
  const gear=s.reserve[index];
  if(!gear)return false;
  s.reserve.splice(index,1);
  swap(s,listings.find(x=>x.no===gear.no),gear.dur);
  return true;
}
export function socket(s,i,id) {
  const x=s.bag.find(x=>x.id===id);
  if(!x||s.slots[i]==null)return false;
  if(s.slots.some((n,j)=>j!==i&&s.bag.find(y=>y.id===n)?.type===x.type))return false;
  s.slots[i]=id;x.bound=true;return true;
}
export function remove(s,id) {
  if(s.slots.includes(id))return false;
  const i=s.bag.findIndex(x=>x.id===id);
  if(i<0)return false;
  s.cash+=sale(s.bag[i]);s.bag.splice(i,1);return true;
}
