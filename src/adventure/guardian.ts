import type { Rng } from '../engine/rng.js';
import type { Tactic, Vec4 } from './types.js';
import { GameError } from '../engine/game.js';

export const conditions=['opening','danger','charged','always'] as const;
export const actions=['attack','guard','potion'] as const;
export function parseTactics(value:unknown):Tactic[] {
  if(!Array.isArray(value)||value.length>6)throw new GameError('作戦は6行以内の配列で指定してください');
  return value.map(v=>{
    if(!v||typeof v!=='object'||Object.keys(v).length!==2||
       !conditions.includes(v.when)||!actions.includes(v.action))throw new GameError('作戦の条件 when または行動 action を確認してください');
    return {when:v.when,action:v.action};
  });
}

export const themes=[
  {key:'night',name:'宵闇の大穴',hint:'主の初撃に毒。蝙蝠の魂か魔晶のペンダントで防ぐ。撃破時に余力回復。'},
  {key:'storm',name:'雷鳴の大穴',hint:'会心に落雷が追加。3手ごとの放電は直前3手の会心か防御で防げる。'},
  {key:'mirror',name:'鏡月の大穴',hint:'主が初撃を軽減。鏡蟹の魂かミスリル・オリハルコンの盾で貫通。被弾で反撃を蓄積。'},
  {key:'fire',name:'紅蓮の大穴',hint:'主も一行も残り半分で攻撃強化。星硝子のティアラか巨人の魂で主を鎮める。'}
];
export const forecast=(slot:number)=>themes[(slot%themes.length+themes.length)%themes.length];
// 既存の発見品の土台番号を抽選・互換用のキーとして維持。商品の固定効果は付けない。
const soulKeys:Record<number,number>={67:0,84:1,87:5,86:3,141:6,68:2,130:0,154:4,69:7,155:1,70:5};
const souls=[
  ['蝙蝠','撃破で余力を回復'],['狼','会心率上昇'],['雷鳥','会心に追撃'],['鏡蟹','被弾後に反撃'],
  ['火竜','余力半分以下で強化'],['死神','初撃強化'],['水精','薬を使った手の攻撃を強化'],['巨人','主への与ダメージ増加']
];
export const soulOf=(no:number)=>soulKeys[no]??0;
export const soulName=(no:number)=>souls[soulOf(no)][0]+'の魂';
export const soulEffect=(no:number)=>'主戦・'+souls[soulOf(no)][1];

interface Fighter {
  name:string;
  tactics?:Tactic[];
  souls?:number[];
  ornaments?:number[];
}
const names=['キングスライム','ヒュドラ','古樹の番人','水晶ゴーレム','不死の古王'];
export function fight(group:Fighter[],powers:Vec4[],floor:number,difficulty:number,slot:number,
    hp:number,max:number,rng:Rng,drink:(index:number)=>number) {
  const theme=forecast(slot).key;
  const enemy=names[Math.min(floor/10-1,names.length-1)];
  const total=Math.ceil(difficulty*24);
  let life=total,critical=false;
  const bonus=group.map(()=>0);
  const turns=[];
  // 個人の得意な柱で主にも貢献できる。PTの人数だけで圧勝しないよう人数補正。
  const attacks=powers.map(v=>Math.max(...v)*.55+v.reduce((a,b)=>a+b)*.15);
  const defense=powers.reduce((sum,v)=>sum+v[2]+v[3],0)/group.length;
  for(let t=1;life>0&&hp>0;t++){
    const before=hp,notes:string[]=[];
    const charged=t%3===0;
    let guards=0;
    for(const [i,m] of group.entries()){
      const has=(n:number)=>m.souls?.includes(n);
      let mult=1,act:Tactic['action']='attack';
      for(const r of m.tactics??[]){
        if(!(r.when==='always'||(r.when==='danger'&&hp*2<=max)||
          (r.when==='opening'&&t===1)||(r.when==='charged'&&charged)))continue;
        if(r.action==='potion'){
          if(hp>=max)continue;
          const n=drink(i);
          if(!n)continue;
          hp=Math.min(max,hp+n);
          notes.push(m.name+'が薬を使った');
          if(has(6))bonus[i]+=1;
        }
        act=r.action;break;
      }
      if(act==='guard'){guards++;mult=.65;notes.push(m.name+'が防御');}
      if(t===1&&has(5))mult*=1.5;
      if(has(7))mult*=1.25;
      if(hp*2<=max){if(has(4))mult*=1.7;if(theme==='fire')mult*=1.4;}
      if(theme==='mirror'&&t===1&&!has(3)&&!m.ornaments?.some(n=>n===49||n===50))mult*=.65;
      const crit=rng.next()<(has(1)?.34:.14);
      if(crit){critical=true;mult*=2+(theme==='storm'?.8:0)+(has(2)?1.4:0);}
      const damage=Math.max(1,Math.round((mult+bonus[i])*attacks[i]*10/group.length**.7));
      bonus[i]=0;life=Math.max(0,life-damage);
      notes.push(m.name+(crit?'の会心！':'の攻撃')+damage);
      if(!life)break;
    }
    if(life){
      let hit=Math.ceil((charged?16:8)*Math.min(2, difficulty*2/Math.max(1,defense)));
      if(theme==='storm'&&charged){
        if(critical||guards)notes.push('放電を阻止');else{notes.push('放電！');hit+=10;}
        critical=false;
      }
      const counter=(soul:number,no:number)=>group.some(m=>m.souls?.includes(soul)||m.ornaments?.includes(no));
      if(theme==='night'&&t===1&&!counter(0,130)){notes.push('毒');hit+=6;}
      if(theme==='fire'&&life*2<=total&&!counter(7,155)){notes.push('猛攻');hit+=6;}
      hit=Math.max(1,Math.round(hit/(1+guards)));
      hp=Math.max(0,hp-hit);
      notes.push(enemy+'の反撃 −'+hit);
      group.forEach((m,i)=>{bonus[i]=(theme==='mirror'?.4:0)+(m.souls?.includes(3)?.8:0);});
    }else{
      hp=Math.min(max,hp+4+(theme==='night'?3:0)+(group.some(m=>m.souls?.includes(0))?6:0));
      notes.push('撃破！');
    }
    turns.push({before,after:hp,text:enemy+' HP '+life+'/'+total+'　'+t+'手目　'+notes.join('、')});
  }
  return turns;
}
