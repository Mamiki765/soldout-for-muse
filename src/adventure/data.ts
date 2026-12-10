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
  line?: Line;
  tier: number;
  heavy?: boolean;
  fav?: string[];
  bonus?: Partial<Record<Pillar, number>>;
}
export const jobs: Record<string, JobRule> = raw.jobs as Record<string, JobRule>;
export const gears: Record<number, GearRule> = raw.gear.items as Record<number, GearRule>;
export const tiers: Record<number, number> = raw.gear.tiers;
export const slots: Slot[] = ['weapon', 'armor', 'shield', 'acc1', 'acc2'];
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
  if ((slot === 'acc1' || slot === 'acc2' ? 'acc' : slot) !== gear.slot) return false;
  const line = lineOf(job,c);
  if (line === 'both') return true;
  if (gear.heavy && line === 'magic') return false;
  return !gear.line || gear.line === line;
}
