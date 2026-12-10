import test from 'node:test';
import assert from 'node:assert/strict';
import rules from '../src/data/adventure.json' with { type: 'json' };
import { registerShop, startServer } from './helpers.js';
import { auctionPeriod, bid, cancelClosed, listItem, publicListings, settleAuction } from '../src/adventure/auction.js';
import { generateLoot, equip } from '../src/adventure/loot.js';
import { seededRng } from '../src/engine/rng.js';
import type { Rarity } from '../src/adventure/types.js';

test('次の決算で公開し、その次で落札。預かり金・樹の税・店間の人気と点を保存する', async t => {
  const {app,store,server,base} = await startServer();
  t.after(() => { server.close(); store.db.close(); });
  const ids = await Promise.all(['出す店','買う店','競る店'].map((name,i) => registerShop(base,name,String(i))));
  const g=app.viewerGame(), [seller,first,second]=ids.map(r => g.shopById(r.shopId)!);
  const adv=app.adventure, item=adv.insert(generateLoot(seller,1,g.now,'normal',seededRng(1)));
  const min=rules.auction.bid_step, final=min*2;
  first.money=second.money=final*2;
  first.moneystock=second.moneystock=100000;
  const original=[first.money,second.money,seller.money,seller.rank,g.getPoint(seller),g.world.treetax??0];
  listItem(adv,g,seller,item.id,min);
  assert.throws(() => equip(adv,g,seller,adv.char(seller.id),'weapon',undefined,item.id));
  assert.throws(() => bid(adv,g,first,item.id,min));
  const next=g.periodAfter(g.now);
  settleAuction(adv,g,next);
  assert.equal(publicListings(adv)[0].state,'open');
  assert.throws(() => bid(adv,g,seller,item.id,min));
  bid(adv,g,first,item.id,min);
  assert.equal(first.money,original[0]-min);
  bid(adv,g,second,item.id,final);
  assert.equal(first.money,original[0]);
  settleAuction(adv,g,g.periodAfter(next));
  settleAuction(adv,g,g.periodAfter(next));
  const fee=Math.floor(final*rules.auction.fee);
  assert.equal(seller.money,original[2]+final-fee);
  assert.equal(second.money,original[1]-final);
  assert.equal(seller.rank,original[3]);
  assert.equal(g.getPoint(seller),original[4]);
  assert.equal(g.world.treetax,original[5]+fee);
  assert.equal(adv.item(item.id)!.ownerShop,second.id);
  assert.equal(adv.item(item.id)!.state,'bag');
  assert.equal(publicListings(adv).length,0);
  const used=adv.item(item.id)!;
  used.used=true;
  adv.saveItem(used);
  assert.throws(() => listItem(adv,g,second,item.id,min));
});
test('財布は富豪・庶民それぞれ決算限り、人気の上限は出品者ごと。閉店では入札を全額返す', async t => {
  const {app,store,server,base} = await startServer();
  t.after(() => { server.close(); store.db.close(); });
  const s=await registerShop(base,'売り手','s'), b=await registerShop(base,'買い手','b');
  const g=app.viewerGame(), seller=g.shopById(s.shopId)!, buyer=g.shopById(b.shopId)!, adv=app.adventure;
  const before=seller.rank;
  for (const rarity of ['magic','rare','legend'] as Rarity[]) {
    for (let i=0;i<20;i++) {
      const item=adv.insert(generateLoot(seller,20,g.now,rarity,seededRng(i)));
      listItem(adv,g,seller,item.id,rules.auction.value.magic[0]);
    }
  }
  const heldItem=adv.insert(generateLoot(seller,1,g.now,'normal',seededRng(3)));
  listItem(adv,g,seller,heldItem.id,1);
  const next=g.periodAfter(g.now);
  settleAuction(adv,g,next);
  buyer.money=rules.auction.bid_step;
  buyer.moneystock=100000;
  bid(adv,g,buyer,heldItem.id,buyer.money);
  g.closeShop(buyer.id,'倒産');
  cancelClosed(adv,g,g.closedShops);
  assert.equal(g.closedShops[0].money,rules.auction.bid_step);
  assert.equal(store.db.prepare('SELECT count(*) n FROM auction_holds').get()!.n,0);
  settleAuction(adv,g,g.periodAfter(next));
  for (const key of ['rich','common'] as const) {
    const spent=Number(store.db.prepare('SELECT sum(sold_price) n FROM auctions WHERE buyer=?').get(rules.names.buyers[key])!.n);
    assert.ok(spent>0 && spent<=rules.auction[key].per_shop*g.shops.length);
  }
  assert.ok(seller.rank>before && seller.rank-before<=rules.auction.pop.cap_per_period);
  assert.equal(adv.item(heldItem.id)!.state,'bag');
  assert.equal(adv.last('last_auction_period'),auctionPeriod(g,g.periodAfter(next)));
});
test('入札で決算資金を使い切れず、後から費用が増えたときも落札前に必要な入札だけ取り消す', async t => {
  let now=Date.parse('2026-12-10T12:00:00+09:00')/1000;
  const {app,store,base,server}=await startServer({clock:() => now});
  t.after(() => {server.close();store.db.close();});
  const seller=await registerShop(base,'品の店','seller'), buyer=await registerShop(base,'応札の店','buyer');
  let g=app.viewerGame();
  const ids=[0,1].map(seed => {
    const s=g.shopById(seller.shopId)!;
    const item=app.adventure.insert(generateLoot(s,1,now,'normal',seededRng(seed)));
    listItem(app.adventure,g,s,item.id,1);
    return item.id;
  });
  now=g.nextPeriodTime();
  g=app.viewerGame();
  const shop=g.shopById(buyer.shopId)!;
  shop.item.fill(0); shop.moneystock=0; shop.money=100000; shop.costtoday=10000;
  const big=Math.floor(shop.money/2), small=Math.floor(big/5);
  assert.throws(() => bid(app.adventure,g,shop,ids[0],shop.money),/入札上限/);
  assert.equal(app.adventure.held(shop.id),0);
  bid(app.adventure,g,shop,ids[0],big);
  bid(app.adventure,g,shop,ids[1],small);
  shop.costtoday=shop.money+Math.floor(big/2);
  store.saveWorld(app.world,[],now,100);
  now=g.nextPeriodTime();
  g=app.viewerGame();
  assert.ok(g.shopById(shop.id),'取り消した入札額で決算を払えて店が残る');
  assert.equal(app.adventure.item(ids[0])!.ownerShop,seller.shopId);
  assert.equal(app.adventure.item(ids[1])!.ownerShop,buyer.shopId);
  assert.equal(app.adventure.held(shop.id),0);
  assert.equal(app.adventure.events(shop.id,now).filter(e => e.kind==='bid_returned').length,1);
});
