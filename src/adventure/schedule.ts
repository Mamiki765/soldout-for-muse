import rules from '../data/adventure.json' with { type: 'json' };

const HOUR = 3600;
const DAY = 24 * HOUR;
const JST = 9 * HOUR;

/** 街の時計は Unix 秒。slot は JST の日付と、その日の何回目の出発かで一意。 */
export function departure(now: number): { slot: number; next: number } {
  const hours = rules.schedule.dive_hours_jst;
  const day = Math.floor((now + JST) / DAY);
  const hour = (now + JST - day * DAY) / HOUR;
  const index = hours.findLastIndex(h => h <= hour);
  const nextHour = hours[index + 1] ?? 24 + hours[0];
  return { slot: day * hours.length + index, next: day * DAY + nextHour * HOUR - JST };
}
