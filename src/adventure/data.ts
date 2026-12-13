import raw from '../data/adventure.json' with { type: 'json' };
import { JOB_CHILDREN } from '../engine/jobs.js';
import type { Shop } from '../engine/types.js';
import type { AdvChar, Line, Pillar, Slot } from './types.js';

interface JobRule {
  line: Line | 'choose' | 'both';
  base: number[];
  stance2?: { from: string; to: string };
  exp_rate?: number;
}
export interface GearRule {
  slot: 'weapon' | 'armor' | 'shield' | 'acc';
  part?: 'acc2' | 'acc3' | 'acc4';
  line?: Line;
  tier: number;
  heavy?: boolean;
  fav?: string[];
  bonus?: Partial<Record<Pillar, number>>;
}
export const jobs: Record<string, JobRule> = raw.jobs as Record<string, JobRule>;
export const gears: Record<number, GearRule> = raw.gear.items as Record<number, GearRule>;
export const tiers: Record<number, number> = raw.gear.tiers;
export const artifactSlots = ['art1','art2','art3','art4'] as const;
export const slotNames: Record<Slot,string> = {
  weapon:'武器', armor:'鎧', shield:'盾', acc1:'自由', acc2:'頭・耳', acc3:'首・胸', acc4:'指・腕',
  art1:'魂1',art2:'魂2',art3:'魂3',art4:'魂4',
};
export const slots = Object.keys(slotNames) as Slot[];
export function gearSlots(gear: GearRule): Slot[] {
  if (gear.slot !== 'acc') return [gear.slot];
  return gear.part ? [gear.part,'acc1'] : ['acc1'];
}
export const pillars = raw.pillars as Pillar[];
export function jobOf(dt: Pick<Shop,'job'|'exp'>): string {
  const children = JOB_CHILDREN[dt.job];
  if (!children) return dt.job;
  // 最大値が同じ親職も冒険では一役が必要。本の並び順を同点時の順序にする。
  const sorted = [...children].sort(([a],[b]) => (dt.exp[b] ?? 0) - (dt.exp[a] ?? 0));
  return sorted[0][1];
}
export function lineOf(job: string, c: AdvChar) {
  const line = jobs[job].line;
  return line === 'choose' ? c.travelerLine : line;
}
export function fits(job: string, c: AdvChar, slot: Slot, gear: GearRule): boolean {
  if (!gearSlots(gear).includes(slot)) return false;
  const line = lineOf(job,c);
  if (line === 'both') return true;
  if (gear.heavy && line === 'magic') return false;
  return !gear.line || gear.line === line;
}
