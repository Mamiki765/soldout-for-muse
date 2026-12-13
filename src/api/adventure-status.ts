// SOLD OUT for Muse — 店長室で見られる冒険者のステータス
import rules from '../data/adventure.json' with { type:'json' };
import { gears, pillars, slotNames, slots, tiers } from '../adventure/data.js';
import { levelCost } from '../adventure/dive.js';
import { supplyKinds } from '../adventure/supplies.js';
import { shopLabel } from '../adventure/text.js';
import type { AdventureStore } from '../adventure/store.js';
import type { Game } from '../engine/game.js';
import type { Shop } from '../engine/types.js';
import { profile } from './adventure-api.js';
import { esc } from './viewer.js';
import { jst } from './views.js';

const style = `
.adv{max-width:800px;line-height:1.5;color:#172948;overflow-wrap:anywhere;font-variant-numeric:tabular-nums}
.adv *{box-sizing:border-box}
.adv h1,.adv h2,.adv p{margin:0}
.adv h1{font-size:18px}.adv h2{font-size:14px;padding:5px 10px;background:#e7efff;color:#294777}
.adv small{font-size:12px;color:#536585}
.adv header,.adv .spread{display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:4px}
.adv header{border-bottom:2px solid #576fa1;padding:5px 0}
.adv .identity{display:flex;align-items:center;gap:15px;padding:12px 0}
.adv .portrait{flex:none;width:104px;height:104px;background:linear-gradient(#dfedff,#f5f9ff 76%,#d1e4ef 76%);border:1px solid #adbfdf;box-shadow:inset 0 0 0 3px white;display:grid;place-items:center}
.adv .portrait img{width:96px;height:96px;object-fit:contain}
.adv img{image-rendering:pixelated;vertical-align:middle}
.adv .bio{flex:1;min-width:0}.adv .name{font-size:20px;line-height:1.3}
.adv .xp{max-width:320px;margin-top:6px}
.adv .meter{display:block;background:#e4eaf4;height:7px;overflow:hidden}
.adv .meter i{display:block;background:#528057;height:100%}
.adv .record{display:flex;gap:20px;text-align:center}
.adv .record b{font-size:20px;display:block}
.adv .cols{display:grid;grid-template-columns:minmax(0,37fr) minmax(0,63fr);gap:12px}
.adv section{border:1px solid #c5d5f1;margin-bottom:10px}
.adv .pad{padding:9px 11px}
.adv .stat+.stat{margin-top:10px}
.adv .stat b:first-child{color:var(--tone)}
.adv .stat .meter{margin:2px 0}.adv .stat i{background:var(--tone)}
.adv .gear{display:grid;align-items:center;grid-template-columns:4.4em 34px minmax(0,1fr) auto;gap:6px;min-height:49px;padding:6px 10px}
.adv .gear+.gear{border-top:1px solid #dde6f7}
.adv .gear img{width:32px;height:32px}
.adv .gear small{display:block}
.adv .life{min-width:65px;text-align:right}.adv .life .meter{height:4px;margin-top:3px}
.adv .rare,.adv .legend{color:#924d06}.adv .magic{color:#3154ad}
.adv .bag{border-top:1px solid #dde6f7;padding:6px 10px}
.adv .supply{margin-top:5px}.adv .supply img{width:24px;height:24px;margin-right:5px}
.adv .warn{color:#9c3218}
@media(max-width:640px){
  .adv .cols{grid-template-columns:1fr;gap:0}.adv .identity{flex-wrap:wrap;gap:9px}
  .adv .record{width:100%;justify-content:space-around}.adv .record b{display:inline;font-size:15px;margin-left:5px}
  .adv .name{font-size:17px}.adv .gear{grid-template-columns:3.6em 28px minmax(0,1fr) auto;gap:4px;padding:6px}
  .adv .gear img{width:26px;height:26px}.adv .gear .life{min-width:54px}
  .adv .stats{display:grid;grid-template-columns:1fr 1fr;gap:10px}.adv .stat+.stat{margin:0}
}
`;

function meter(value:number, max:number) {
  const percent = max>0 ? Math.min(100,Math.max(0,value/max*100)) : 0;
  return `<span class="meter" aria-hidden="true"><i style="width:${percent}%"></i></span>`;
}
function icon(g: Game, no:number) {
  return `<img src="/images/item-no-${no}.png" alt="" onerror="this.onerror=null;this.src='/images/item-type${g.items[no].type}.png'">`;
}

export function statusPage(store:AdventureStore,g:Game,shop:Shop,owner?:string,sprite?:string|null) {
  const p=profile(store,g,shop).json;
  const need=levelCost(p.lv);
  const conditions={danger:'余力半分以下',charged:'強打の手',opening:'初手',always:'常に'};
  const actions={attack:'攻撃',guard:'防御',potion:'薬を使い攻撃'};
  const plan=p.tactics?.map((r,i)=>(i+1)+'. '+conditions[r.when]+' → '+actions[r.action]).join('<br>');
  const colors={attack:'#ab4a3e',guard:'#3d66a4',heal:'#277b57',cope:'#78569d'};
  const labels={attack:'攻撃',guard:'防御',heal:'回復',cope:'対処'};
  const peak=Math.max(...Object.values(p.pillars));
  const stats=pillars.map(key=>{
    const value=p.pillars[key];
    const detail=rules.abilities[key].map(a=>a+' '+p.abilities[a].toFixed(1)).join('　');
    return `<div class="stat" style="--tone:${colors[key]}">
      <div class="spread"><b>${rules.names.pillars[key]}　${labels[key]}</b><b>${value.toFixed(2)}</b></div>
      ${meter(value,peak)}<small>${detail}</small></div>`;
  }).join('');
  const equipment=slots.map(slot=>{
    const item=p.gear[slot];
    const start=(slot==='art1'?'<h2>アーティファクト</h2>':'')+'<div class="gear"><small>'+slotNames[slot]+'</small>';
    if (!item) return start+'<span></span><small>空き</small></div>';
    const gear=gears[item.baseItemNo];
    const fav=gear.fav?.includes(p.job);
    const effects=item.effects.slice();
    if (gear.slot!=='acc') {
      effects.unshift('段'+gear.tier+'　×'+tiers[gear.tier]+(fav?'　得意武器':''));
    }
    const grade=item.origin==='shop'?'':'【'+item.rarity_name+'】';
    const life=item.unbreakable?'<small>壊れない</small>':
      `<div class="life"><small>耐久 ${Math.ceil(100*item.dur/rules.loot.durability)}%</small>${meter(item.dur,rules.loot.durability)}</div>`;
    return `${start}${item.origin==='dungeon'?'<span style="color:#965bd2;font-size:22px">◆</span>':icon(g,item.baseItemNo)}<div><b class="${item.rarity}">${esc(grade+item.name)}</b>
      <small>${esc(effects.join('、'))}</small></div>${life}</div>`;
  }).join('');
  const supplies=supplyKinds.flatMap(k=>Object.entries(p.supplies[k])).map(([no,n])=>{
    const available=shop.item[+no-1]+(p.carried[+no]??0);
    return `<div class="spread supply"><span>${icon(g,+no)}${esc(g.items[+no].name)}</span>
      <span class="${available<n?'warn':''}">${Math.min(available,n)} / ${n}${available<n?'　不足':''}</span></div>`;
  }).join('');
  const last=store.runs(shop.id,g.now,undefined,true)[0];
  const space=Math.max(0,store.bagSpace(shop.id));
  const party=last?.party.filter(m=>m.id!==shop.id).map(m=>esc(m.name)).join('、');
  return `<style>${style}</style><article class="adv">
    <header><h1>冒険者のステータス</h1><a href="/view/adventure/runs">[冒険の記録を見る]</a></header>
    <div class="identity">
      ${sprite?'<div class="portrait"><img src="'+esc(sprite)+'" alt=""></div>':''}
      <div class="bio">
        ${p.title?'<small>〈'+esc(p.title)+'〉</small><br>':''}
        <b class="name">${esc(shopLabel(shop.shopname,owner))}</b>
        <p><b>Lv${p.lv}　${esc(p.role)}</b>${p.stance===2?'　'+esc(p.stance_name):''}</p>
        <div class="xp">${p.lv>=rules.level.max?'最高レベル':`<small class="spread">経験値 <span>${p.exp} / ${need}</span></small>${meter(p.exp,need)}`}</div>
      </div>
      <div class="record"><div>最深<b>${p.deepest}階</b></div><div>冒険<b>${p.dives}回</b></div><div>名声<b>${p.fame}</b></div></div>
    </div>
    <div class="cols">
      <div><section><h2>4つの柱</h2><div class="pad stats">${stats}</div></section>
        <section><h2>次の冒険</h2><div class="pad">
          <b>${shop.rest?'改装中のため休み':jst(p.next_departure)+' 出発（日本時間）'}</b>
          <p><b>${esc(p.forecast.name)}</b>　${esc(p.forecast.hint)}</p>
          <p>${p.scout?'10階まで下見　':''}${p.solo?'ソロ':'仲間と組む'}　${p.retreat?'余力'+p.retreat+'%未満で帰還希望':'余力が尽きるまで'}</p>
          <p style="margin:6px 0">主との戦い<br>${plan||'通常攻撃'}</p>
          <small>持ち物　準備できる数 / 予定数</small>${supplies||'<p>持ち物の指定なし</p>'}</div></section></div>
      <div><section><h2>装備</h2>${equipment}
        <div class="bag">冒険の荷物　空き ${space} / ${rules.gear.bag_max}<br>
          魂の倉庫 ${p.warehouse.count} / ${p.warehouse.capacity}　空き ${p.warehouse.space}
          ${p.warehouse.recommend?'<b class="warn">未使用品の出品をおすすめします</b>':''}</div></section></div>
    </div>
    ${last?`<section><h2>前回の冒険　${jst(last.at)}</h2><div class="pad">地下${last.floor}階　${esc(rules.names.layers[last.layer as keyof typeof rules.names.layers]??last.layer)}<br>
      ${party?'同行　'+party:'単独で冒険'}</div></section>`:''}
  </article>`;
}
