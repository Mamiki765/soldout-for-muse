import test from 'node:test';
import assert from 'node:assert/strict';
import { startServer, registerShop } from './helpers.js';
import { layerAt } from '../src/adventure/dive.js';
import { trialLine } from '../src/adventure/text.js';
import { collectLoot, equip, wear, generateLoot } from '../src/adventure/loot.js';
import { listItem } from '../src/adventure/auction.js';
import { bagView } from '../src/api/adventure-api.js';
import { power } from '../src/adventure/power.js';
import { gears, gearSlots } from '../src/adventure/data.js';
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

test('全5層の試練・素材と装飾品の抽選表が揃い、武器・鎧・盾は出ない', () => {
  for (const [floor,key] of [[1,'mine'],[11,'canal'],[21,'forest'],[31,'crystal'],[41,'ruins']] as const) {
    assert.equal(layerAt(floor).key,key);
    assert.equal(layerAt(floor+9).key,key);
    assert.equal(rules.text.trials[key].length,rules.pillars.length);
    for (const [i,trial] of rules.text.trials[key].entries()) {
      assert.ok(rules.loot.affixes.some(a => a.tag === trial.tag));
      for (const success of [true,false]) assert.ok(trialLine(key,i,success,'店主').includes('店主'));
    }
    assert.ok(rules.loot.materials[key].every(no => !gears[no]));
    for (const entry of rules.loot.bases[key]) {
      assert.equal(gears[entry.item].slot,'acc');
      assert.ok(entry.weight > 0);
    }
    for (const rarity of ['magic','rare','legend'] as const) {
      const item = generateLoot({id:1,name:'店主'},floor,123,rarity,seededRng(floor));
      assert.equal(item.layer,key);
      assert.equal(gears[item.baseItemNo].slot,'acc');
      assert.ok(item.affixes.length > 0);
    }
  }
  assert.equal(layerAt(rules.dive.safety_floor_cap).key,'ruins');
  assert.deepEqual(rules.layers.map(l => l.key),Object.keys(rules.text.trials));
});

test('拾った装飾品は店の剣と併用でき、並品の抽選は素材になる', async t => {
  const { app,base,server,store } = await startServer();
  t.after(() => { server.close(); store.db.close(); });
  const {shopId} = await registerShop(base,'遺跡の店');
  const g = app.viewerGame(), dt = g.shopById(shopId)!, c = app.adventure.char(shopId);
  dt.job = 'sword';
  dt.item[44-1] = 1;
  equip(app.adventure,g,dt,c,'weapon',44);
  const found = collectLoot(app.adventure,g,dt,41,{next:()=>0},[],'公開名');
  const item = app.adventure.item(found.loot[0])!;
  assert.equal(item.finder,'公開名');
  assert.equal(item.layer,'ruins');
  assert.throws(() => equip(app.adventure,g,dt,c,'weapon',undefined,item.id));
  equip(app.adventure,g,dt,c,'acc1',undefined,item.id);
  assert.equal(c.gear.weapon?.kind,'shop');
  assert.equal(c.gear.acc1?.kind,'loot');
  equip(app.adventure,g,dt,c,'acc1');
  assert.equal(app.adventure.item(item.id)!.used,true);
  assert.throws(() => listItem(app.adventure,g,dt,item.id,100),/未使用/);
  const view = bagView(app.adventure,g,dt);
  assert.ok(view.text.includes('壊れない・出品不可'));
  assert.ok(view.text.includes('装備すると出品不可'));
  assert.equal(view.json.items[0].effects.length,item.affixes.length+1);
  equip(app.adventure,g,dt,c,'acc4',undefined,item.id);
  dt.item[68-1] = 1;
  equip(app.adventure,g,dt,c,'acc1',68);
  for (let i=0;i<100;i++) wear(app.adventure,g,c,41,[]);
  assert.equal(c.gear.weapon,undefined);
  for (const ref of [c.gear.acc1!,c.gear.acc4!]) {
    const kept = app.adventure.item(ref.lootId)!;
    assert.equal(kept.state,'equipped');
    assert.equal(kept.dur,rules.loot.durability);
    assert.equal(kept.used,true);
  }
  const normal = collectLoot(app.adventure,g,dt,43,{next:()=>0.99},[],'公開名');
  assert.deepEqual(normal.loot,[]);
  assert.deepEqual(normal.materials,{[rules.loot.materials.ruins.at(-1)!]:rules.loot.rolls});
});

test('装飾品は専用3枠と自由枠。重ねた効果が残り、武器・鎧・盾だけ壊れる', async t => {
  const { app,base,server,store } = await startServer();
  t.after(() => { server.close(); store.db.close(); });
  const {shopId} = await registerShop(base,'細工の店');
  const g = app.viewerGame(), dt = g.shopById(shopId)!, c = app.adventure.char(shopId);
  dt.job = 'handy';
  for (const gear of Object.values(gears)) {
    if (gear.slot === 'acc') assert.equal(gearSlots(gear).length,2);
  }
  const initial = power(dt.job,c,new Map()).values;
  dt.item[68-1] = 2;
  assert.throws(() => equip(app.adventure,g,dt,c,'acc2',68));
  assert.equal(dt.item[68-1],2);
  for (const [slot,no] of [['acc1',68],['acc2',67],['acc3',86],['acc4',68]] as const) {
    if (no !== 68) dt.item[no-1] = 1;
    equip(app.adventure,g,dt,c,slot,no);
  }
  const heal = rules.pillars.indexOf('heal');
  const expected = initial[heal] * (1+gears[68].bonus!.heal!) ** 2;
  assert.ok(Math.abs(power(dt.job,c,new Map()).values[heal]-expected)<1e-10);
  for (const [slot,no] of [['weapon',44],['shield',50],['armor',56]] as const) {
    dt.item[no-1] = 1;
    equip(app.adventure,g,dt,c,slot,no);
  }
  for (let i=0; i<Math.ceil(1/rules.gear.wear_per_floor); i++) wear(app.adventure,g,c,1,[]);
  assert.deepEqual(Object.keys(c.gear).sort(),['acc1','acc2','acc3','acc4']);
  assert.equal(app.adventure.events(shopId,g.now).filter(e => e.kind==='gear').length,3);
  assert.ok(Math.abs(power(dt.job,c,new Map()).values[heal]-expected)<1e-10);
});

test('大穴の魔物名は街の表記に合わせる', () => {
  const lines=Object.values(rules.text.trials).flat().flatMap(x=>[x.success,x.failure]);
  for (const line of lines) assert.doesNotMatch(line,/ミノタウロス(?!♂)|(?<!レッサー)(?:サキュバス|インキュバス)/);
});
