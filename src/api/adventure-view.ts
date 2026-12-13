import rules from '../data/adventure.json' with { type: 'json' };
import { publicListings } from '../adventure/auction.js';
import type { Shop } from '../engine/types.js';
import { itemData, milestone } from './adventure-api.js';
import { slotNames, slots } from '../adventure/data.js';
import { lootName } from '../adventure/loot.js';
import { departure } from '../adventure/schedule.js';
import type { AdventureStore } from '../adventure/store.js';
import type { Game } from '../engine/game.js';
import { forecast } from '../adventure/guardian.js';
import { drawCostume } from '../adventure/costume.js';
import { shopLabel, titleOf } from '../adventure/text.js';
import { jst } from './views.js';
import { esc } from './viewer.js';

export function adventurePage(store: AdventureStore,g: Game,inShop=false,displayName?: (id:number)=>string|undefined) {
  const shops = g.allShops.filter(s => s.status).map(s => ({ dt:s,c:store.char(s.id),name:shopLabel(s.shopname,displayName?.(s.id)) })).filter(s => s.c.dives);
  const deep = [...shops].sort((a,b) => b.c.deepest-a.c.deepest || a.dt.id-b.dt.id);
  const since = g.now-rules.schedule.keep_days*86400;
  const mentors = store.db.prepare("SELECT shop_id, count(*) AS n FROM adv_rescues WHERE at>=? GROUP BY shop_id ORDER BY n DESC,shop_id").all(since);
  const discoveries = store.db.prepare("SELECT id FROM adv_loot WHERE found_at>=? AND json_extract(json,'$.rarity')='legend' ORDER BY found_at DESC,id DESC LIMIT 20").all(since);
  const lots = publicListings(store).map(l => ({...l,item:itemData(g,l.item)}));
  function section(title: string, headers: string[], rows: string[][], empty: string) {
    const content = rows.length ? '<table><thead><tr>'+headers.map(s => '<th scope="col">'+esc(s)+'</th>').join('')
      +'</tr></thead><tbody>'+rows.map(cells => '<tr>'+cells.map(s => '<td>'+esc(s)+'</td>').join('')+'</tr>').join('')+'</tbody></table>'
      : '<p>'+esc(empty)+'</p>';
    return '<section><h2>'+esc(title)+'</h2>'+content+'</section>';
  }
  return '<h1>'+esc(rules.names.dungeon)+'</h1><p>次の出発 '+esc(jst(departure(g.now).next))+'</p>'
    +(inShop ? '<p><a href="/view/adventure/status">[ステータス]</a> <a href="/view/adventure/runs">[自分の店の冒険の記録]</a></p>' : '')
    +section('最深の順位',['順位','店','最深'],deep.map((x,i) => [String(i+1),[titleOf(x.c),x.name].filter(Boolean).join(' '),'地下'+x.c.deepest+'階']),'最初の帰還を待っています。')
    +section('頼れる先輩',['店','最近の救援'],mentors.flatMap(row => {
      const x=shops.find(s => s.dt.id===row.shop_id);
      return x ? [[[titleOf(x.c),x.name].filter(Boolean).join(' '),row.n+'回']] : [];
    }),'この14日間の救援記録はありません。')
    +section('最近の大発見',['秘宝','発見者','発見場所'],discoveries.map(row => {
      const i=store.item(Number(row.id))!;
      return [lootName(i,g),i.finder,rules.names.layers[i.layer as keyof typeof rules.names.layers]+' 地下'+i.floor+'階'];
    }),'この14日間に持ち帰った秘宝はありません。')
    +section('オークション',['品','枠','効果','状態','最低価格','最高入札'],lots.map(l => [
      '#'+l.loot_id+' '+rules.names.rarity[l.item.rarity]+' '+l.item.name,
      l.item.slots.map(s => slotNames[s]).join('／'),l.item.effects.join('、'),
      l.state==='open' ? '入札受付中':'次の決算で出品',l.min_price.toLocaleString('ja-JP')+'円',
      l.top_bid ? l.top_bid.toLocaleString('ja-JP')+'円':'入札なし']),'出品はありません。');
}

/** 見学用リンクで入った自店の記録。参加店はセッションから決める。 */
export function journalPage(store: AdventureStore,g: Game,shop: Shop,owner?: string,portrait?:(id:number)=>string|undefined) {
  const runs = store.runs(shop.id,g.now);
  const c = store.char(shop.id);
  const header = `<h1>${esc(shopLabel(shop.shopname,owner))}の冒険の記録</h1>
    <a href="/view/adventure/status">[ステータスを見る]</a>
    <p>Lv${c.lv}　最深 ${c.deepest}階　次の出発 ${jst(departure(g.now).next)}（日本時間）</p>`;
  if (!runs.length) return header+'<p>最近の冒険の記録はありません。</p>';
  const rows = runs.map((run,index) => {
    const prev = runs[index+1];
    const diff = prev ? run.floor-prev.floor : 0;
    const mark = milestone(run).trim();
    const name = rules.names.layers[run.layer as keyof typeof rules.names.layers] ?? run.layer;
    const reward = run.rewards.find(r => r.shopId===shop.id)!;
    const changes = new Map(run.spirit?.changes.map(s => [s.line,s]));
    const highlights = new Set<number>();
    if (run.spirit) {
      const { changes } = run.spirit;
      const last = changes.at(-1)?.line;
      // 最初の一幕、苦戦、持ち直した場面、最後の一幕と帰還を拾う。
      for (const [i,s] of changes.entries()) {
        const prev = changes[i-1];
        if (!i || s.after<s.before || (prev && prev.after<prev.before && s.after>s.before) || s.line===last)
          highlights.add(s.line);
      }
      if (last!==undefined) highlights.add(last+1);
    }
    const events = run.lines.map((line,i) => {
      const change = changes.get(i);
      if (!change || !run.spirit) return '<li class="note">'+esc(line)+'</li>';
      const parts = /^地下(\d+)階　(.*)$/u.exec(line);
      const {before,after} = change;
      const tone = after<=run.spirit.max/4 ? 'low' : after<=run.spirit.max/2 ? 'mid' : '';
      return `<li><b>${parts ? parts[1]+'階' : ''}</b><span>${esc(parts?.[2] ?? line)}</span>
        <span class="hp ${tone}"><small>余力 ${before===after ? after : before+'→'+after}</small>
        <span><i style="width:${100*after/run.spirit.max}%"></i></span></span></li>`;
    });
    const short = highlights.size && highlights.size < events.length;
    const items = Object.entries(reward.materials).map(([no,n]) => g.items[+no].name+'×'+n);
    const treasures = reward.loot.map(id => {
      const drop = store.item(id);
      if (!drop) return '発見品 #'+id;
      const item = itemData(g,drop);
      return '<div><b>【'+esc(item.rarity_name)+'】'+esc(item.name)+'</b>　'+esc(item.effects.join('、'))+'</div>';
    }).join('');
    const equipment = run.personal?.gear;
    const gear = equipment && slots.filter(slot => equipment[slot]).map(slot => {
      const old = prev?.personal?.gear[slot];
      const label = esc(equipment[slot]!);
      return old && old!==equipment[slot] ? esc(old)+' → <strong>'+label+'</strong>' : label;
    });
    const theme=forecast(run.slot);
    const caption=run.lines[0]?.startsWith(theme.name)?esc(run.lines[0]):'';
    const team=run.party.map((member,i)=>{
      const url=portrait?.(member.id);
      let layers='';
      if(!url)drawCostume(i,(x,y,w,h,c)=>{layers+=`<rect x="${x}" y="${y}" width="${w}" height="${h}" fill="${c}"/>`;});
      return `<span style="display:inline-block;position:relative;width:24%;max-width:96px" title="${esc(member.name)}">
        <img loading="lazy" style="width:100%;display:block;image-rendering:pixelated" src="${esc(url??'/view/home/static/jolly-96.webp')}" alt="${esc(member.name)}">
        ${url?'':'<svg style="position:absolute;inset:0;width:100%" viewBox="0 0 96 96" aria-hidden="true">'+layers+'</svg>'}</span>`;
    }).join('');
    return `<details${index===0?' open':''}><summary>${jst(run.at)}
      <b>地下${run.floor}階　${esc(name)}</b> ${prev ? '（前回比 '+(diff>0?'+':'')+diff+'階）' : ''}
      ${mark ? '<strong>'+esc(mark)+'</strong>' : ''}</summary>
      <div class="crew"><b>${caption}</b><div>${team}</div>${esc(run.party.map(m => m.name).join('・'))}
      ${run.spirit ? '　出発時の余力 '+run.spirit.max : ''}
      ${gear ? '<br>装備　'+(gear.join('、') || 'なし') : ''}</div>
      <ol>${events.filter((_,i) => !short || highlights.has(i)).join('')}</ol>
      ${short ? '<details class="all"><summary>全ての出来事を見る</summary><ol>'+events.join('')+'</ol></details>' : ''}
      <div class="haul"><b>持ち帰り</b>　${reward.coins.toLocaleString('ja-JP')}円${reward.service?'（うち装備手当 '+reward.service+'円）':''}　経験値 +${reward.exp}　${esc(items.join('、'))}${treasures}</div>
    </details>`;
  }).join('');
  return `<style>
  .journal{max-width:780px;line-height:1.55;overflow-wrap:anywhere;padding:2px 0}
  .journal h1{font-size:19px;margin:.4em 0}.journal p{margin:.4em 0}
  .journal details{border:1px solid #bccfed;margin:7px 0}
  .journal .all{border:0;margin:0}.journal .all summary{font-size:13px;color:#334a96;background:#f6f9ff}
  .journal summary{cursor:pointer;background:#eef4ff;padding:7px 10px}
  .journal summary:hover{background:#e1ecff}.journal strong{color:#9c4405}
  .journal .crew,.journal .haul{padding:6px 10px}.journal .haul{background:#fff6db}
  .journal ol{padding:0;margin:0;list-style:none}
  .journal li{display:grid;grid-template-columns:3em 1fr 6.4em;align-items:center;gap:8px;border-top:1px solid #e0e8f4;padding:4px 10px}
  .journal li>b{color:#405988}.journal .note{display:block;background:#f7f9ff;color:#495475}
  .journal .hp{text-align:right;line-height:1.25;font-variant-numeric:tabular-nums}
  .journal .hp>span,.journal .hp i{display:block;height:5px;background:#e1e6ef;border-radius:2px}
  .journal .hp i{background:#338556}.journal .mid i{background:#cb830f}.journal .low i{background:#c13b40}
  .journal .low small{color:#a22632}.journal .hp small{font-size:12px;white-space:nowrap}
  @media(max-width:550px){.journal li{padding:6px;gap:5px;grid-template-columns:2.5em 1fr 6em;font-size:13px}.journal summary strong{display:block}}
  </style><section class="journal">${header}<p>過去${rules.schedule.keep_days}日分。日付を押すと開きます。余力は仲間で共有し、0になると帰還します。</p>${rows}</section>`;
}
