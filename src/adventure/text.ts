import rules from '../data/adventure.json' with { type: 'json' };

export type Layer = keyof typeof rules.text.trials;
export function trialLine(layer: Layer, index: number, success: boolean, who: string): string {
  const trial = rules.text.trials[layer][index];
  return (success ? trial.success : trial.failure).replace('{who}', () => who);
}
export function floorLine(floor: number, text: string): string {
  return `地下${floor}階　${text}`;
}
