import type { Game } from '../engine/game.js';
import { seededRng } from '../engine/rng.js';
import rules from '../data/adventure.json' with { type: 'json' };
import { shopLabel, titleOf } from './text.js';
import { jobOf, jobs, lineOf } from './data.js';
import { addExperience, dive } from './dive.js';
import { formParties } from './party.js';
import { collectLoot, lootName, prepareGear, wear } from './loot.js';
import { serviceReward } from './outfit.js';
import { forecast, soulOf } from './guardian.js';
import { power } from './power.js';
import { departure } from './schedule.js';
import { AdventureStore } from './store.js';
import { packSupplies, returnStock, supplyKinds } from './supplies.js';
import type { RunRecord, PersonalRun } from './types.js';
import { checkWholeStore } from '../engine/market.js';

export function runDue(store: AdventureStore, g: Game, displayName?: (shopId: number) => string | undefined): void {
  const slot = departure(g.now).slot;
  if (!store.advance('last_slot', slot)) return;
  store.sweep(g.now);
  const candidates = g.shops.filter(dt => dt.status).map(dt => {
    const c = store.char(dt.id);
    const job = jobOf(dt);
    const notes: string[] = [];
    const gear = prepareGear(store,g,dt,c,notes);
    const stats = power(job, c, gear);
    const equipment = Object.fromEntries(Object.entries(c.gear).map(([slot,ref]) =>
      [slot,lootName(gear.get(ref.lootId)!,g)]));
    const owner = displayName?.(dt.id);
    const worn=[...gear.values()].filter(x=>x.state==='equipped');
    return { notes, equipment, owner, tactics:c.tactics,
      souls:worn.filter(x=>x.origin==='dungeon').map(x=>soulOf(x.baseItemNo)),
      ornaments:worn.filter(x=>x.origin==='shop').map(x=>x.baseItemNo), id: dt.id, name: shopLabel(dt.shopname,owner), dt, c, job, power: stats.values, special: stats.special,
      fameBonus: stats.fameBonus, solo: c.solo, fame: c.fame, retreat: c.retreat,
      magic: lineOf(job,c) === 'magic', supplies: packSupplies(g,dt,c) };
  });
  const groups=[false,true].flatMap(scout=>formParties(candidates.filter(m=>!!m.c.scout===scout),seededRng(slot)));
  for (const members of groups) {
    const rng = seededRng(slot * 100003 + members[0].id);
    const result = dive(members, rng, {slot,scout:!!members[0].c.scout});
    const party = members.map(({id,name,c}) => ({ id, name: [titleOf(c),name].filter(Boolean).join(' ') }));
    const lines = [forecast(slot).name+(members[0].c.scout?'（下見）':''), ...members.flatMap(m => m.notes)];
    if (party.length > 1) lines.push(rules.text.meeting.replace('{names}', () => party.map(m => m.name).join('、')));
    const reunited = members.filter(m => members.some(other => m.c.metCount[other.id]));
    if (reunited.length > 1) lines.push(rules.text.again.replace('{names}', () => reunited.map(m => m.name).join('、')));
    const spirit = { max:result.spirit.max,
      changes:result.spirit.changes.map(change => ({...change,line:change.line+lines.length})) };
    lines.push(...result.lines);
    const personal: Record<number,PersonalRun> = {};
    const run: RunRecord = { slot, at: g.now, floor: result.floor, layer: result.layer, party, lines, spirit, rewards: [] };
    for (const [i,m] of members.entries()) {
      const { c, dt } = m;
      personal[dt.id] = { previousBest:c.deepest, gear:m.equipment };
      const strength = m.power.reduce((a,b) => a+b, 0);
      const mentor = members.some(n => n.id !== m.id && strength >= rules.fame.mentor_ratio * n.power.reduce((a,b) => a+b, 0)
        && result.floor > n.c.deepest);
      if (mentor || result.rescues.has(m.id)) {
        lines.push(rules.text.rescue.replace('{who}', () => m.name));
        store.db.prepare('INSERT INTO adv_rescues(shop_id,at) VALUES(?,?)').run(m.id,g.now);
        c.fame += rules.fame.rescue + m.fameBonus;
      }
      for (const other of members) if (other.id !== m.id) c.metCount[other.id] = (c.metCount[other.id] ?? 0) + 1;
      const used: string[] = [];
      for (const k of supplyKinds) {
        for (const [no,count] of Object.entries(m.supplies[k])) {
          const spent = count - (result.remaining[i][k][+no] ?? 0);
          if (spent) used.push(g.items[+no].name+'×'+spent);
        }
        returnStock(g, dt, c, result.remaining[i][k]);
      }
      if (used.length) lines.push(m.name+'が使った品：'+used.join('、'));
      const exp = Math.floor(result.floor * rules.level.exp_per_floor * (jobs[m.job].exp_rate ?? 1));
      addExperience(c, exp);
      const service=serviceReward(c,result.floor);
      const coins = result.floor * rules.loot.coins_per_floor+service;
      dt.money += coins;
      wear(store,g,c,result.floor,lines);
      const found = collectLoot(store,g,dt,result.floor,rng,lines,m.owner ?? dt.shopname,c);
      run.rewards.push({ shopId: dt.id, exp, coins, service, ...found });
      c.dives++;
    }
    // 救援の判定では全員ぶん、出発前の最深を使う。
    for (const m of members) {
      m.c.deepest = Math.max(m.c.deepest,result.floor);
      store.saveChar(m.c,g.now);
    }
    store.addRun(run,personal);
  }
  if (candidates.length) checkWholeStore(g);
}
