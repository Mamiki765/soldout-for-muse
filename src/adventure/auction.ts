import { periodEstimate } from '../engine/watch.js';
import { periodCharge } from '../engine/period.js';
import { GameError, type Game } from '../engine/game.js';
import type { Shop } from '../engine/types.js';
import rules from '../data/adventure.json' with { type: 'json' };
import type { AdventureStore } from './store.js';
import type { LootItem } from './types.js';

const a = rules.auction;
interface Listing {
  loot_id: number; seller: number; registered_period: number; opened_period: number | null;
  min_price: number; top_bid: number; top_bidder: number | null; valuation: number;
  state: 'waiting' | 'open' | 'sold' | 'returned';
}
export function auctionPeriod(g: Game, at: number): number {
  return Math.floor((at + g.config.tzOffset - g.config.dateReviseTime) / g.config.oneDayTime);
}
export function valuation(item: Pick<LootItem,'rarity'|'affixes'|'floor'>): number {
  if (item.rarity === 'normal') return 0;
  const [lo,hi] = a.value[item.rarity];
  const enchants = item.affixes.map(affix => {
    const rule = rules.loot.affixes.find(r => r.key === affix.key)!;
    return (affix.value-rule.min)/(rule.max-rule.min);
  });
  const quality = enchants.reduce((sum,x) => sum+x,0) / Math.max(1,enchants.length);
  return Math.floor(lo+(hi-lo)*Math.min(1,Math.max(0,(item.floor/(item.floor+rules.loot.depth_scale)+quality)/2)));
}
export function listItem(store: AdventureStore, g: Game, seller: Shop, id: number, price: number): void {
  if (!Number.isSafeInteger(price) || price < 1) throw new GameError('最低価格は正の整数です');
  const item = store.item(id);
  if (!item || item.ownerShop !== seller.id || item.state !== 'bag' || item.used || item.origin !== 'dungeon') {
    throw new GameError('荷物にある自分の未使用の発見品だけ登録できます');
  }
  store.db.prepare(`INSERT INTO auctions(loot_id,seller,min_price,registered_period,state,valuation)
    VALUES(?,?,?,?,'waiting',?) ON CONFLICT(loot_id) DO UPDATE SET seller=excluded.seller,
    min_price=excluded.min_price, registered_period=excluded.registered_period, state='waiting',
    opened_period=NULL, top_bid=0, top_bidder=NULL, sold_price=NULL, buyer=NULL, settled_at=NULL`)
    .run(id,seller.id,price,auctionPeriod(g,g.now),valuation(item));
  item.state = 'listed';
  store.saveItem(item);
}
function refund(store: AdventureStore, g: Game, row: Listing, closed: Shop[]): void {
  if (row.top_bidder === null) return;
  const held = store.db.prepare('SELECT amount FROM auction_holds WHERE shop_id=? AND loot_id=?').get(row.top_bidder,row.loot_id);
  const shop = closed.find(s => s.id === row.top_bidder) ?? g.shopById(row.top_bidder);
  if (!held || !shop || Number(held.amount) !== row.top_bid) throw new Error('入札の預かり額または返却先が一致しません');
  shop.money += row.top_bid;
  store.db.prepare('DELETE FROM auction_holds WHERE loot_id=?').run(row.loot_id);
  store.db.prepare('UPDATE auctions SET top_bid=0,top_bidder=NULL WHERE loot_id=?').run(row.loot_id);
}
export function bid(store: AdventureStore, g: Game, dt: Shop, id: number, amount: number): void {
  const row = store.db.prepare('SELECT * FROM auctions WHERE loot_id=?').get(id) as unknown as Listing | undefined;
  if (!row || row.state !== 'open') throw new GameError('入札を受け付けていません');
  if (row.seller === dt.id || row.top_bidder === dt.id) throw new GameError('自分の品や自分が最高額の品には入札できません');
  const min = row.top_bidder === null ? row.min_price : row.top_bid+a.bid_step;
  if (!Number.isSafeInteger(amount) || amount < min || amount > dt.money) throw new GameError('最低入札額・刻み・資金を確かめてください');
  const estimate = periodEstimate(g,dt);
  const charge = dt.rest ? 0 : periodCharge(g,dt) + estimate.cost_projected - estimate.cost_so_far;
  const maxBid = Math.max(0, Math.min(dt.money, dt.money + dt.moneystock - charge));
  if (amount > maxBid) throw new GameError(`決算の支払い見込み${charge}円を残すため、今の入札上限は${maxBid}円です`);
  if (store.warehouse(dt.id).space <= 0) throw new GameError('落札品を受け取る空きがありません');
  refund(store,g,row,[]);
  dt.money -= amount;
  store.db.prepare('INSERT INTO auction_holds(shop_id,loot_id,amount) VALUES(?,?,?)').run(dt.id,id,amount);
  store.db.prepare('UPDATE auctions SET top_bid=?,top_bidder=? WHERE loot_id=?').run(amount,dt.id,id);
}
export function releaseBidsForCharge(store: AdventureStore,g: Game,dt: Shop,charge: number,at: number): void {
  const rows = store.db.prepare("SELECT * FROM auctions WHERE state='open' AND top_bidder=? ORDER BY top_bid DESC,loot_id")
    .all(dt.id) as unknown as Listing[];
  for (const row of rows) {
    if (dt.money + dt.moneystock >= charge) break;
    refund(store,g,row,[]);
    const message = `決算の支払いのため、入札 #${row.loot_id} を取り消し、${row.top_bid}円を資金に戻しました`;
    g.writeLog(0,dt.id,0,message,false,true);
    store.event(dt.id,at,'bid_returned',message);
  }
}
function returnToBag(store: AdventureStore, row: Listing, at: number): void {
  const item = store.item(row.loot_id)!;
  item.state = 'bag';
  store.saveItem(item);
  store.db.prepare("UPDATE auctions SET state='returned',settled_at=? WHERE loot_id=?").run(at,item.id);
}
export function cancelClosed(store: AdventureStore, g: Game, closed: Shop[]): void {
  for (const shop of closed) {
    const rows = store.db.prepare("SELECT * FROM auctions WHERE state IN ('waiting','open') AND (seller=? OR top_bidder=?)")
      .all(shop.id,shop.id) as unknown as Listing[];
    for (const row of rows) {
      refund(store,g,row,closed);
      if (row.seller === shop.id) returnToBag(store,row,shop.closed?.at ?? g.now);
    }
  }
}
export function settleAuction(store: AdventureStore, g: Game, at: number): void {
  const period = auctionPeriod(g,at);
  if (!store.advance('last_auction_period',period)) return;
  cancelClosed(store,g,g.closedShops);
  const active = g.shops.filter(s => s.status).length;
  const wallets = { rich: a.rich.per_shop*active, common: a.common.per_shop*active };
  const popularity = new Map<number,number>();
  const rows = store.db.prepare("SELECT * FROM auctions WHERE state='open' AND opened_period < ? ORDER BY valuation DESC,loot_id")
    .all(period) as unknown as Listing[];
  for (const row of rows) {
    const item = store.item(row.loot_id)!;
    const seller = g.shopById(row.seller)!;
    const npc = a.common.rarities.includes(item.rarity) ? 'common'
      : item.rarity === 'rare' || item.rarity === 'legend' ? 'rich' : null;
    const next = row.top_bidder === null ? row.min_price : row.top_bid + a.bid_step;
    const npcWins = npc && row.valuation > row.top_bid && row.valuation >= row.min_price && wallets[npc] >= next;
    let price: number;
    let buyer: string;
    if (npc && npcWins) {
      refund(store,g,row,[]);
      price = next;
      wallets[npc] -= price;
      item.state = 'sold';
      buyer = rules.names.buyers[npc];
      if (npc === 'rich' && (item.rarity === 'rare' || item.rarity === 'legend')) {
        const gained = popularity.get(seller.id) ?? 0;
        const up = Math.max(0,Math.min(Math.floor(a.pop[item.rarity]*(2-seller.rank/a.pop.rank_scale)),
          a.pop.cap_per_period-gained, 2*a.pop.rank_scale-seller.rank));
        seller.rank += up;
        popularity.set(seller.id,gained+up);
      }
    } else if (row.top_bidder !== null) {
      buyer = g.shopById(row.top_bidder)!.shopname;
      price = row.top_bid;
      store.db.prepare('DELETE FROM auction_holds WHERE loot_id=?').run(item.id);
      item.ownerShop = row.top_bidder;
      item.state = 'bag';
    } else {
      returnToBag(store,row,at);
      continue;
    }
    const fee = Math.floor(price*a.fee);
    seller.money += price-fee;
    g.world.treetax = (g.world.treetax ?? 0)+fee;
    store.saveItem(item);
    store.db.prepare("UPDATE auctions SET state='sold',sold_price=?,buyer=?,settled_at=? WHERE loot_id=?").run(price,buyer,at,item.id);
    store.event(seller.id,at,'auction',`出品 #${item.id} が${price}円で落札されました（${buyer}）`);
  }
  store.db.prepare("UPDATE auctions SET state='open',opened_period=? WHERE state='waiting' AND registered_period < ?").run(period,period);
}
export function publicListings(store: AdventureStore) {
  return store.db.prepare(`SELECT loot_id,seller,min_price,registered_period,opened_period,state,top_bid FROM auctions
    WHERE state IN ('waiting','open') ORDER BY CASE state WHEN 'open' THEN 0 ELSE 1 END,loot_id`).all()
    .map(row => ({ loot_id: Number(row.loot_id), seller: Number(row.seller), min_price: Number(row.min_price),
      registered_period: Number(row.registered_period), opened_period: row.opened_period === null ? null : Number(row.opened_period),
      state: String(row.state), top_bid: Number(row.top_bid), item: store.item(Number(row.loot_id))! }));
}
