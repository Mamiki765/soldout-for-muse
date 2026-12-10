import test from 'node:test';
import assert from 'node:assert/strict';
import { startServer, registerShop } from './helpers.js';
import { equip, wear, generateLoot } from '../src/adventure/loot.js';
import { gears } from '../src/adventure/data.js';
import { seededRng } from '../src/engine/rng.js';
import rules from '../src/data/adventure.json' with { type: 'json' };

test('装備は倉庫から移り、系統・重さ・USED・耐久を付け替え後も守る', async t => {
  const { app,base,server,store } = await startServer();
  t.after(() => { server.close(); store.db.close(); });
  const {shopId} = await registerShop(base,'装備の店');
  const g = app.viewerGame(), dt = g.shopById(shopId)!, c = app.adventure.char(shopId);
  const heavy = +Object.entries(gears).find(([,x]) => x.slot === 'armor' && x.heavy)![0];
  const sword = +Object.entries(gears).find(([,x]) => x.slot === 'weapon' && x.line === 'phys')![0];
  dt.job = 'staff';
  dt.item[heavy-1] = dt.item[sword-1] = 1;
  assert.throws(() => equip(app.adventure,g,dt,c,'armor',heavy));
  assert.throws(() => equip(app.adventure,g,dt,c,'weapon',sword));
  dt.job = 'handy';
  equip(app.adventure,g,dt,c,'armor',heavy);
  equip(app.adventure,g,dt,c,'weapon',sword);
  assert.equal(dt.item[heavy-1],0);
  const id = c.gear.armor!.lootId;
  assert.equal(app.adventure.item(id)!.used,false);
  wear(app.adventure,g,c,1,[]);
  equip(app.adventure,g,dt,c,'armor');
  const kept = app.adventure.item(id)!;
  assert.ok(kept.used && kept.dur < rules.loot.durability && kept.state === 'bag');
  assert.equal(dt.item[heavy-1],0);
  equip(app.adventure,g,dt,c,'armor',undefined,id);
  assert.equal(app.adventure.item(id)!.dur,kept.dur);
  wear(app.adventure,g,c,Math.ceil(1/rules.gear.wear_per_floor),[]);
  assert.equal(c.gear.armor,undefined);
  assert.equal(app.adventure.item(id)!.state,'gone');
});
test('秘宝は発見者・層・階・時刻、固有効果と重複のないエンチャントを持つ', () => {
  for (let seed=0; seed<100; seed++) {
    const floor = rules.layers.at(-1)!.from;
    const item = generateLoot({id:12,name:'発見者'},floor,123,'legend',seededRng(seed));
    assert.ok(item.legendKey && rules.loot.legend_effects.some(l => l.key === item.legendKey));
    assert.equal(item.finder,'発見者');
    assert.equal(item.floor,floor);
    assert.equal(item.foundAt,123);
    assert.equal(item.layer,rules.layers.at(-1)!.key);
    assert.equal(new Set(item.affixes.map(a => a.key)).size,item.affixes.length);
  }
});
