import rules from '../data/adventure.json' with { type: 'json' };
import { gears, jobs, pillars, tiers } from './data.js';
import type { AdvChar, LootItem, Slot, Vec4 } from './types.js';

export function power(job: string, c: AdvChar, loot: ReadonlyMap<number,LootItem>) {
  const def = jobs[job];
  const values = [...def.base] as Vec4;
  if (c.stance === 2 && def.stance2) {
    const from = rules.pillars.indexOf(def.stance2.from);
    const to = rules.pillars.indexOf(def.stance2.to);
    const move = values[from] / 2;
    values[from] -= move;
    values[to] += move;
  }
  const gearAt = (s: Slot) => {
    const ref = c.gear[s];
    const no = ref?.kind === 'shop' ? ref.itemNo : ref && loot.get(ref.lootId)?.baseItemNo;
    return no ? gears[no] : undefined;
  };
  const tier = (s: Slot) => {
    const gear = gearAt(s);
    return gear ? tiers[gear.tier] : rules.gear.bare;
  };
  const weapon = tier('weapon') * (gearAt('weapon')?.fav?.includes(job) ? rules.gear.fav_bonus : 1);
  const armor = (tier('shield') + tier('armor')) / 2;
  const level = 1 + rules.level.per_level * (c.lv - 1);
  for (const [i, name] of pillars.entries()) {
    values[i] *= level * (name === 'cope' || name === 'attack' ? weapon : armor);
  }
  const special: Record<string,number> = {};
  let fameBonus = 0;
  function apply(pillar: string | undefined, tag: string | undefined, value: number) {
    if (pillar) values[rules.pillars.indexOf(pillar)] *= 1 + value;
    if (tag) special[tag] = (1 + (special[tag] ?? 0)) * (1 + value) - 1;
  }
  for (const [slot,ref] of Object.entries(c.gear)) {
    if (ref.kind === 'shop' || loot.get(ref.lootId)?.origin === 'shop') {
      for (const [pillar, value] of Object.entries(gearAt(slot as Slot)?.bonus ?? {})) apply(pillar, undefined, value);
      continue;
    }
    const item = loot.get(ref.lootId);
    if (!item) continue;
    for (const affix of item.affixes) {
      const a = rules.loot.affixes.find(a => a.key === affix.key);
      if (a) apply(a.pillar, a.tag, affix.value);
    }
    const effect = rules.loot.legend_effects.find(l => l.key === item.legendKey);
    if (effect) {
      apply(effect.pillar, effect.tag, effect.value);
      if (effect.special === 'fame') fameBonus += effect.value;
    }
  }
  return { values, special, fameBonus };
}
