import rules from '../data/adventure.json' with { type: 'json' };
import type { Rng } from '../engine/rng.js';
import { drawIndex, partyPower, type Candidate } from './party.js';
import { floorLine, trialLine, type Layer } from './text.js';
import { fight } from './guardian.js';
import type { Tactic } from './types.js';
import { BASE_ITEMS } from '../data/catalog.js';
import type { Stock, Supplies, Vec4, AdvChar, SpiritChange } from './types.js';

export interface Explorer extends Candidate {
  name: string;
  job: string;
  magic: boolean;
  tactics?: Tactic[];
  souls?: number[];
  ornaments?: number[];
  retreat: number;
  supplies: Supplies;
  /** 試練の種類にだけ効く装備の倍率。 */
  special: Record<string, number>;
}
export function layerAt(floor: number) {
  return rules.layers.findLast(l => l.from <= floor)!;
}
export function difficulty(floor: number): number {
  return rules.dive.d0 * rules.dive.step ** floor;
}
export function chance(ratio: number): number {
  return 1 / (1 + (1 / ratio) ** rules.dive.k);
}
export function rollTrial(ratio: number, rng: Rng): { success: boolean; extra: number } {
  const success = rng.next() < chance(ratio);
  const extra = success && ratio > 1 ? Math.round(rng.next() * rules.dive.shortcut_max * (1 - 1 / ratio)) : 0;
  return { success, extra };
}
function consume(stock: Stock, effects: Record<string, number>, onUse?: (no: number) => void): number {
  // 効き目の大きいものから1個使う。
  const available = Object.keys(stock).filter(k => stock[+k] > 0);
  const best = available.sort((a,b) => effects[b] - effects[a] || +a - +b)[0];
  if (!best) return 0;
  stock[+best]--;
  onUse?.(+best);
  return effects[best];
}
export function levelCost(lv: number): number {
  return Math.round(rules.level.first_exp * rules.level.curve ** (lv - 1));
}
export function addExperience(c: AdvChar, gained: number): void {
  c.exp += gained;
  while (c.lv < rules.level.max) {
    const needed = levelCost(c.lv);
    if (c.exp < needed) break;
    c.exp -= needed;
    c.lv++;
  }
  if (c.lv >= rules.level.max) c.exp = 0;
}

/** 与えられた遠征分の荷物だけを消費する。在庫・DBは呼び出し側で一度に確定。 */
export function dive(party: Explorer[], rng: Rng, options?:{slot:number;scout:boolean}) {
  const d = rules.dive;
  const { food, potion, ether } = rules.supplies;
  const members = party.map(member => ({ ...member, supplies: structuredClone(member.supplies), charges: 0, empty: false }));
  let maximum = d.spirit;
  for (const m of members) {
    for (let i = 0; i < food.max_per_dive; i++) maximum += consume(m.supplies.food, food.items);
  }
  let spirit = maximum;
  const retreat = Math.max(...members.map(m => m.retreat));
  const lines: string[] = [];
  const rescues = new Set<number>();
  let floor = d.start_floor - 1;
  const changes: SpiritChange[] = [];
  let skipped = 0, beforeSkip = 0;
  function flushSkipped() {
    if (skipped) {
      changes.push({ line:lines.length, before:beforeSkip, after:spirit });
      lines.push(floorLine(skipped, rules.text.skipped));
    }
    skipped = 0;
  }
  const cap=options?.scout?10:d.safety_floor_cap;
  while (floor < cap) {
    const previous = floor++;
    const layer = layerAt(floor);
    const key = layer.key as Layer;
    const pillar = drawIndex(layer.weights, rng);
    const tag = rules.text.trials[key][pillar].tag;
    const powers = members.map(m => m.power.map(v =>
      v * (m.empty ? ether.empty_rate : 1) * (1 + (m.special[tag] ?? 0))) as Vec4);
    const ratio = partyPower(powers)[pillar] / difficulty(floor);
    const actor = members[powers.findIndex(p => p[pillar] === Math.max(...powers.map(v => v[pillar])))];
    const before = spirit;
    const guardian=options&&floor%10===0;
    if (guardian) {
      flushSkipped();
      const turns=fight(members,powers,floor,difficulty(floor),options.slot,spirit,maximum,rng,i=>{
        const m=members[i];
        return consume(m.supplies.potion,potion.items)*(m.job==='drug'?potion.drug_bonus:1);
      });
      for(const turn of turns){
        changes.push({line:lines.length,before:turn.before,after:turn.after});
        lines.push(floorLine(floor,turn.text));
        spirit=turn.after;
      }
    } else if (ratio >= d.skip_ratio) {
      if (!skipped) beforeSkip = before;
      skipped = floor;
    } else {
      flushSkipped();
      const { success, extra } = rollTrial(ratio, rng);
      const eventFloor = floor;
      let event = trialLine(key, pillar, success, actor.name);
      if (success && ratio > 1) {
        if (extra) {
          // 近道で主のいる階を飛び越さない。
          floor = Math.min(cap, floor + extra, options ? Math.ceil(floor/10)*10-1 : cap);
          if (floor>eventFloor) event += '　'+rules.text.shortcut+' 地下'+floor+'階へ！';
        }
      } else if (!success) {
        let mitigation = 0;
        for (const m of [actor, ...members.filter(m => m !== actor)]) {
          mitigation = consume(m.supplies.potion, potion.items, no => {
            event += '　'+rules.text.potion.replace('{item}',BASE_ITEMS[no].name).replace('{who}', () => m.name);
          });
          if (mitigation) {
            if (m.job === 'drug') mitigation *= potion.drug_bonus;
            if (members.length > 1 && spirit <= d.fail_cost && spirit > d.fail_cost - mitigation) rescues.add(m.id);
            break;
          }
        }
        spirit -= Math.max(0, d.fail_cost - mitigation);
      }
      lines.push(floorLine(eventFloor,event));
    }
    // 近道や素通りで越えた階も魔法の消耗に含める。
    const boundaries = Math.floor(floor / ether.floors_per) - Math.floor(previous / ether.floors_per);
    for (const m of members) {
      if (!m.magic || m.empty) continue;
      for (let i = 0; i < boundaries; i++) {
        if (!m.charges) m.charges = consume(m.supplies.ether, ether.items);
        if (!m.charges) { m.empty = true; break; }
        m.charges--;
      }
    }
    if (guardian) {
      if (spirit<=0 || spirit*100<maximum*retreat) break;
      continue;
    }
    spirit = Math.min(maximum, spirit + d.regen);
    if (!skipped) changes.push({ line:lines.length-1, before, after:Math.max(0,spirit) });
    if (spirit <= 0) break;
    if (spirit * 100 < maximum * retreat) break;
  }
  flushSkipped();
  if (spirit <= 0) lines.push(rules.names.fairy[Math.floor(rng.next() * rules.names.fairy.length)]);
  else lines.push(rules.text.return);
  return { floor, layer: layerAt(floor).key, lines, spirit: { max:maximum, changes }, rescues, remaining: members.map(m => m.supplies) };
}
