// 出発前にPTを決めない場合の比較用。ゲーム本体からは呼ばない。
// node tools/adventure-balance/encounters.mjs （npm run build 後）
import assert from 'node:assert/strict';
import rules from '../../dist/src/data/adventure.json' with {type:'json'};
import { seededRng } from '../../dist/src/engine/rng.js';
import { difficulty, layerAt, rollTrial } from '../../dist/src/adventure/dive.js';
import { partyPower, drawIndex } from '../../dist/src/adventure/party.js';
import { POP, explorer } from './explorers.mjs';

const d = rules.dive, sup = rules.supplies;
const trials = 400;
const rng = seededRng(11);
const town = Array.from({length:130},(_,i)=>{
  const tier = i<39 ? 1 : i<104 ? 3 : 5;
  const job = Object.keys(POP)[drawIndex(Object.values(POP),rng)];
  return explorer(job,i+1,{tier,lv:tier===1?10:tier===3?25:40,line:rng.next()<0.5?'phys':'magic'});
});
function shuffled(list,rng) {
  for (let i=list.length-1;i>0;i--) {
    const j = Math.floor(rng.next()*(i+1));
    [list[i],list[j]] = [list[j],list[i]];
  }
  return list;
}
const strength = group => group.members.reduce((a,m)=>a+m.power.reduce((s,x)=>s+x,0),0)/group.members.length;
const ratio = (g,pillar) => partyPower(g.members.map(m =>
  m.power.map(x => x*(m.empty?sup.ether.empty_rate:1))))[pillar]/difficulty(g.floor);

function expedition(scenario,start,seed,shops,late=start) {
  const rng = seededRng(seed);
  let groups = shops.map(m=>({members:[{...m,pots:m.supplies.potion[30],ether:m.supplies.ether[32],empty:false}],
    floor:1,spirit:d.spirit,battle:false,first:null}));
  const caught = new Set();
  const early = [0,0,0,0,0];
  let joined = 0, solo = 0, full = 0, total = 0, depth = 0, first = 0, ticks = 0;
  while (groups.length) {
    assert.ok(++ticks<=d.safety_floor_cap*2);
    // 同じtickでの全員の位置を確定してから抽選。合流するとそのtickは1組として行動。
    const byFloor = new Map();
    for (const g of groups) {
      if (!byFloor.has(g.floor)) byFloor.set(g.floor,[]);
      byFloor.get(g.floor).push(g);
    }
    const absorbed = new Set();
    for (const [floor,here] of byFloor) {
      const chance = floor>=6 && floor<=10 ? late : Math.min(0.6,start+0.1*Math.floor((floor-1)/10));
      // 出会いを望んだ組だけが相手候補。戦闘中は相手を待ち、追いついた側だけが抽選。
      const waiting = here.filter(g=>g.battle && g.members.length<rules.party.max);
      const arrivals = shuffled(here.filter(g=>!g.battle && g.members.length<rules.party.max && rng.next()<chance),rng);
      const occupied = new Set();
      for (const a of arrivals) {
        if (occupied.has(a)) continue;
        const fits = b => a!==b && !occupied.has(b) && a.members.length+b.members.length<=rules.party.max;
        let choices = waiting.filter(fits);
        if (!choices.length && scenario==='both') choices = arrivals.filter(fits);
        if (!choices.length) continue;
        const weights = choices.map(b=>1/(1+Math.abs(Math.log(strength(a)/strength(b)))*rules.party.near_weight_k));
        const b = choices[drawIndex(weights,rng)];
        occupied.add(a); occupied.add(b); absorbed.add(a);
        if (b.battle) {
          for (const m of [...a.members,...b.members]) caught.add(m.id);
        }
        for (const party of [a,b]) if (party.first===null) {
          party.first=floor; joined+=party.members.length; first+=floor*party.members.length;
        }
        b.spirit = (b.spirit*b.members.length+a.spirit*a.members.length)/(a.members.length+b.members.length);
        b.members.push(...a.members);
      }
    }
    const next = [];
    for (const g of groups) {
      if (absorbed.has(g)) continue;
      const f = g.floor;
      const wasBattle = g.battle;
      const pillar = wasBattle ? rules.pillars.indexOf('attack') : drawIndex(layerAt(f).weights,rng);
      const r = ratio(g,pillar);
      const {success,extra} = r>=d.skip_ratio ? {success:true,extra:0} : rollTrial(r,rng);
      // 魔物に苦戦したら一度だけ同じ階で次のtickに再挑戦。再挑戦時にエーテルを二重消費しない。
      g.battle = !wasBattle && !success && rules.pillars[pillar]==='attack';
      if (!success) {
        const actor = g.members.reduce((a,b)=>a.power[pillar]*(a.empty?sup.ether.empty_rate:1)>=b.power[pillar]*(b.empty?sup.ether.empty_rate:1)?a:b);
        const user = actor.pots ? actor : g.members.find(m=>m.pots);
        if (user) user.pots--;
        g.spirit -= d.fail_cost-(user ? sup.potion.items[30]*(user.job==='drug'?sup.potion.drug_bonus:1) : 0);
      }
      const end = Math.min(f+extra,d.safety_floor_cap);
      for (const m of g.members) if (m.magic && !m.empty) {
        const used = Math.floor(end/sup.ether.floors_per)-Math.floor((wasBattle?f:f-1)/sup.ether.floors_per);
        if (used>m.ether) m.empty=true;
        m.ether-=used;
      }
      g.spirit=Math.min(d.spirit,g.spirit+d.regen);
      // 初めて10階を越えるか、それ以前に帰還したときの人数。近道で10階を飛ばす組も一度だけ数える。
      if (f<=10 && (g.spirit<=0 || (!g.battle && end>=10))) early[g.members.length]+=g.members.length;
      if (g.spirit>0 && end<d.safety_floor_cap) {
        if (!g.battle) g.floor=end+1;
        next.push(g);
      } else {
        const n=g.members.length;
        if (n===1) solo++;
        if (n===rules.party.max) full+=n;
        total+=n; depth+=end*n;
      }
    }
    groups=next;
  }
  assert.equal(total,shops.length);
  assert.equal(early.reduce((a,b)=>a+b),total);
  assert.equal(solo+joined,total);
  return {joined,first,full,depth,ticks,caught:caught.size,early};
}
console.log('# 1回の出発の中で全員を1tickずつ動かす試算（未採用）\n');
console.log('全店ソロ開始、1組1tick1行動。失敗した魔物戦は次のtickまで1回だけ継続。追いついた組が遭遇抽選に通れば、その戦闘に合流して再判定。通常合流ありでは同じ階で抽選に通った組同士も組む。戦闘を優先し、合流は1組1回/tick、4人まで。余力は人数で加重平均。\n');
console.log('10階ごとに10ポイント上昇、60%で頭打ち。割合の分母は全参加店。戦闘合流は追いついた側と戦闘中だった側を含む。130店・段1/3/5が3:5:2の固定の街と、そこから10店おきに抜いた13店。各400出発、装飾品・食事・名声なし、ポーション3本、エーテル6本。報酬・消耗費の試算は含まない。\n');
console.log('| 店数 | 合流方法 | 浅層 | 合流した店 | 戦闘合流を経験 | 4人で帰還 | 初合流階の平均 | 平均到達階 | 全員帰還までの平均tick |\n|---|---|---|---|---|---|---|---|---|');
for (const shops of [town,town.filter((_,i)=>i%10===0)]) {
  for (const mode of ['battle','both']) for (const chance of [0.1,0.2]) {
    const sums = {joined:0,caught:0,first:0,full:0,depth:0,ticks:0};
    for (let i=0;i<trials;i++) {
      const r = expedition(mode,chance,80000+i,shops);
      for (const k of Object.keys(sums)) sums[k]+=r[k];
    }
    const n = trials*shops.length;
    const pct = key => (100*sums[key]/n).toFixed(1)+'%';
    console.log('| '+[shops.length,mode==='battle'?'戦闘のみ':'戦闘＋通常',chance*100+'%',pct('joined'),pct('caught'),pct('full'),
      (sums.first/sums.joined).toFixed(1),(sums.depth/n).toFixed(1),(sums.ticks/trials).toFixed(1)].join(' | ')+' |');
  }
}

console.log('\n## 10階までに集まれるか（戦闘と道中の両方で合流）\n');
console.log('10階を抜けるときの人数を店ごとに集計。途中帰還なら帰ったとき、近道で飛ばしたら飛び越えたときの人数。全て11階からは30%で再開し、以後10階ごとに10ポイント増、最大60%。\n');
console.log('| 店数 | 1〜5階 | 6〜10階 | 2人以上 | 3人以上 | 4人 | 平均到達階 |\n|---|---|---|---|---|---|---|');
for (const shops of [town,town.filter((_,i)=>i%10===0)]) {
  for (const late of [0.2,0.4,0.6,0.8]) {
    const early=[0,0,0,0,0];
    let depth=0;
    for(let i=0;i<trials;i++) {
      const r=expedition('both',0.2,80000+i,shops,late);
      depth+=r.depth;
      r.early.forEach((n,k)=>early[k]+=n);
    }
    const n=trials*shops.length;
    const atLeast=k=>(100*early.slice(k).reduce((a,b)=>a+b)/n).toFixed(1)+'%';
    console.log('| '+[shops.length,'20%',late*100+'%',atLeast(2),atLeast(3),atLeast(4),(depth/n).toFixed(1)].join(' | ')+' |');
  }
}
