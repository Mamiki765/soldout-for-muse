// 深さ・収支・買い替えの試算に共通の支度。
import rules from '../../dist/src/data/adventure.json' with { type: 'json' };
import { soulOf } from '../../dist/src/adventure/guardian.js';
import { power } from '../../dist/src/adventure/power.js';
import { BASE_ITEMS } from '../../dist/src/data/catalog.js';
import { newChar } from '../../dist/src/adventure/types.js';
import { gears } from '../../dist/src/adventure/data.js';

// 第2回アンケートの職の内訳 (職なし21・なんでも屋1 を含む)
export const POP = { mine: 18, drug: 17, book: 16, wood: 12, cow: 8, deco: 8, leather: 7, peddle: 5, mail: 5, staff: 4, woodwork: 3, sword: 2, shield: 2, handy: 1, '': 21 };
const MAGIC = (job, c) => (rules.jobs[job].line === 'choose' ? c.travelerLine : rules.jobs[job].line) === 'magic';

/** 段 tier の店の装備を、その職が着られるいちばん良いもので付ける */
function equip(job, c, tier, weaponTier) {
  const line = rules.jobs[job].line === 'choose' ? c.travelerLine : rules.jobs[job].line;
  for (const slot of ['weapon', 'armor', 'shield']) {
    const cands = Object.entries(gears).filter(([, r]) => r.slot === slot && r.tier <= (slot === 'weapon' ? weaponTier : tier)
      && (line === 'both' || ((!r.line || r.line === line) && !(r.heavy && line === 'magic'))));
    cands.sort(([, a], [, b]) => b.tier - a.tier || Number(!!(b.fav ?? []).includes(job)) - Number(!!(a.fav ?? []).includes(job)));
    if (cands.length) c.gear[slot] = { kind: 'shop', itemNo: Number(cands[0][0]), dur: 1, lootId: 0 };
  }
}
export function explorer(job, i, { tier = 1, weaponTier = tier, lv = 1, stance = 1, potions = 3, ether = 6, food = 0, line = 'phys', boost = 1, accessories = [] } = {}) {
  const c = newChar(i); c.lv = lv; c.stance = stance; c.travelerLine = line;
  equip(job, c, tier, weaponTier);
  const replacement = Object.values(c.gear).reduce((sum,ref) => sum+BASE_ITEMS[ref.itemNo].price,0);
  const loot = new Map();
  for (const [index,item] of accessories.entries()) {
    loot.set(index+1,item);
    c.gear['art'+(index+1)] = { kind:'loot', lootId:index+1 };
  }
  const st = power(job, c, loot);
  const pow = st.values.map((v) => v * boost);
  return { souls:accessories.map(a=>soulOf(a.baseItemNo)),ornaments:Object.values(c.gear).filter(a=>a.kind==='shop').map(a=>a.itemNo),
    replacement, id: i, name: `${job || '旅人'}${i}`, job, power: pow, special: st.special, solo: false, fame: 0, retreat: 0,
    magic: MAGIC(job, c), supplies: { potion: { 30: potions }, ether: { 32: ether }, food: food ? { 35: food } : {} } };
}
