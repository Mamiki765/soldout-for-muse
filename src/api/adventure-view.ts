import rules from '../data/adventure.json' with { type: 'json' };
import { publicListings } from '../adventure/auction.js';
import { itemData } from './adventure-api.js';
import { slotNames } from '../adventure/data.js';
import { lootName } from '../adventure/loot.js';
import { departure } from '../adventure/schedule.js';
import type { AdventureStore } from '../adventure/store.js';
import type { Game } from '../engine/game.js';
import { titleOf } from '../adventure/text.js';
import { jst } from './views.js';
import { esc } from './viewer.js';

export function adventurePage(store: AdventureStore,g: Game) {
  const shops = g.allShops.filter(s => s.status).map(s => ({ dt:s,c:store.char(s.id) })).filter(s => s.c.dives);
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
    +section('最深の順位',['順位','店','最深'],deep.map((x,i) => [String(i+1),[titleOf(x.c),x.dt.shopname].filter(Boolean).join(' '),'地下'+x.c.deepest+'階']),'最初の帰還を待っています。')
    +section('頼れる先輩',['店','最近の救援'],mentors.flatMap(row => {
      const x=shops.find(s => s.dt.id===row.shop_id);
      return x ? [[[titleOf(x.c),x.dt.shopname].filter(Boolean).join(' '),row.n+'回']] : [];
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
