import type { Rng } from '../engine/rng.js';
import rules from '../data/adventure.json' with { type: 'json' };
import type { Vec4 } from './types.js';

export function drawIndex(weights: number[], rng: Rng): number {
  let n = rng.next() * weights.reduce((a, b) => a + b, 0);
  for (let i = 0; i < weights.length; i++) {
    n -= weights[i];
    if (n < 0) return i;
  }
  return weights.length - 1;
}

export function partyPower(members: Vec4[]): Vec4 {
  function column(index: number): number {
    const values = members.map(v => v[index]);
    const best = Math.max(...values);
    return best + rules.party.rest_weight * (values.reduce((a, b) => a + b, 0) - best);
  }
  return [column(0), column(1), column(2), column(3)];
}

export interface Candidate {
  id: number;
  power: Vec4;
  solo: boolean;
  fame: number;
}
export function formParties<T extends Candidate>(members: T[], rng: Rng): T[][] {
  const strength = (m: T) => m.power.reduce((a,b) => a+b, 0);
  // 弱い店から誘う。名声のある先輩も、遠い強さの相手も候補に残す。
  const sorted = [...members].sort((a,b) => strength(a)-strength(b) || a.id-b.id);
  const waiting = sorted.filter(m => !m.solo);
  const parties = sorted.filter(m => m.solo).map(m => [m]);
  while (waiting.length) {
    const leader = waiting.shift()!;
    const group = [leader];
    while (waiting.length && group.length < rules.party.max) {
      const weights = waiting.map(other => {
        const ratio = strength(other) / strength(leader);
        const mentor = ratio > 1 ? 1 + Math.min(rules.party.mentor_cap, other.fame * rules.party.mentor_rate) : 1;
        return mentor / (1 + Math.abs(Math.log(ratio)) * rules.party.near_weight_k);
      });
      group.push(waiting.splice(drawIndex(weights, rng), 1)[0]);
    }
    parties.push(group);
  }
  return parties;
}
