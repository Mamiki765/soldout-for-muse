import type { AdvChar } from './types.js';
import rules from '../data/adventure.json' with { type: 'json' };

export function shopLabel(shop: string, owner?: string): string {
  return owner && owner !== shop ? shop+'（'+owner+'）' : shop;
}

export type Layer = keyof typeof rules.text.trials;
export function trialLine(layer: Layer, index: number, success: boolean, who: string): string {
  const trial = rules.text.trials[layer][index];
  return (success ? trial.success : trial.failure).replace('{who}', () => who);
}
export function floorLine(floor: number, text: string): string {
  return `地下${floor}階　${text}`;
}

export function titleOf(c: AdvChar): string {
  const i = rules.fame.thresholds.findLastIndex(t => c.fame >= t);
  return rules.names.titles[i] ?? '';
}
