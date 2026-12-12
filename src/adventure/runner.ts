import type { Game } from '../engine/game.js';
import { seededRng } from '../engine/rng.js';
import rules from '../data/adventure.json' with { type: 'json' };
import { titleOf } from './text.js';
import { jobOf, jobs, lineOf } from './data.js';
import { addExperience, dive } from './dive.js';
import { formParties } from './party.js';
import { collectLoot, prepareGear, wear } from './loot.js';
import { power } from './power.js';
import { departure } from './schedule.js';
import { AdventureStore } from './store.js';
import { packSupplies, returnStock, supplyKinds } from './supplies.js';
import type { RunRecord } from './types.js';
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
    return { notes, id: dt.id, name: dt.shopname, dt, c, job, power: stats.values, special: stats.special,
      fameBonus: stats.fameBonus, solo: c.solo, fame: c.fame, retreat: c.retreat,
      magic: lineOf(job,c) === 'magic', supplies: packSupplies(g,dt,c) };
  });
  for (const members of formParties(candidates, seededRng(slot))) {
    const rng = seededRng(slot * 100003 + members[0].id);
    const result = dive(members, rng);
    const party = members.map(({id,name,c}) => ({ id, name: [titleOf(c),name].filter(Boolean).join(' ') }));
    const lines = members.flatMap(m => m.notes);
    if (party.length > 1) lines.push(rules.text.meeting.replace('{names}', () => party.map(m => m.name).join('、')));
    for (const [i,m] of members.entries()) {
      for (const other of members.slice(i+1)) {
        if (m.c.metCount[other.id]) lines.push(rules.text.again.replace('{a}', () => m.name).replace('{b}', () => other.name));
      }
    }
    lines.push(...result.lines);
    const run: RunRecord = { slot, at: g.now, floor: result.floor, layer: result.layer, party, lines, rewards: [] };
    for (const [i,m] of members.entries()) {
      const { c, dt } = m;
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
      const coins = result.floor * rules.loot.coins_per_floor;
      dt.money += coins;
      wear(store,g,c,result.floor,lines);
      const found = collectLoot(store,g,dt,result.floor,rng,lines,displayName?.(dt.id) ?? dt.shopname);
      run.rewards.push({ shopId: dt.id, exp, coins, ...found });
      c.dives++;
    }
    // 救援の判定では全員ぶん、出発前の最深を使う。
    for (const m of members) {
      m.c.deepest = Math.max(m.c.deepest,result.floor);
      store.saveChar(m.c,g.now);
    }
    store.addRun(run);
  }
  if (candidates.length) checkWholeStore(g);
}
