// SOLD OUT for Muse 3.0.0 — ダンジョンの数字合わせ。実際の式 (dist の adventure/*) で深さとお金の表を出す。
// 使い方: npm run adventure-balance  (tsc のあとに動く)。乱数は種つきなので毎回同じ表になる。
// This program is free software under the GNU GPL v2 or later. See LICENSE.

import rules from '../../dist/src/data/adventure.json' with { type: 'json' };
import { seededRng } from '../../dist/src/engine/rng.js';
import { power } from '../../dist/src/adventure/power.js';
import { dive } from '../../dist/src/adventure/dive.js';
import { formParties } from '../../dist/src/adventure/party.js';
import { rollRarity, generateLoot } from '../../dist/src/adventure/loot.js';
import { valuation } from '../../dist/src/adventure/auction.js';
import { newChar } from '../../dist/src/adventure/types.js';
import { gears } from '../../dist/src/adventure/data.js';

const N = Number(process.env.N ?? 3000);
const JOBS = Object.keys(rules.jobs);
// 第2回アンケートの職の内訳 (職なし21・なんでも屋1 を含む)
const POP = { mine: 18, drug: 17, book: 16, wood: 12, cow: 8, deco: 8, leather: 7, peddle: 5, mail: 5, staff: 4, woodwork: 3, sword: 2, shield: 2, handy: 1, '': 21 };
const MAGIC = (job, c) => (rules.jobs[job].line === 'choose' ? c.travelerLine : rules.jobs[job].line) === 'magic';

/** 段 tier の店の装備を、その職が着られるいちばん良いもので付ける */
function equip(job, c, tier) {
  const line = rules.jobs[job].line === 'choose' ? c.travelerLine : rules.jobs[job].line;
  for (const slot of ['weapon', 'armor', 'shield']) {
    const cands = Object.entries(gears).filter(([, r]) => r.slot === slot && r.tier <= tier
      && (line === 'both' || ((!r.line || r.line === line) && !(r.heavy && line === 'magic'))));
    cands.sort(([, a], [, b]) => b.tier - a.tier || Number(!!(b.fav ?? []).includes(job)) - Number(!!(a.fav ?? []).includes(job)));
    if (cands.length) c.gear[slot] = { kind: 'shop', itemNo: Number(cands[0][0]), dur: 1, lootId: 0 };
  }
}
function explorer(job, i, { tier = 1, lv = 1, stance = 1, potions = 3, ether = 6, food = 0, line = 'phys', boost = 1 } = {}) {
  const c = newChar(i); c.lv = lv; c.stance = stance; c.travelerLine = line;
  equip(job, c, tier);
  const st = power(job, c, new Map());
  const pow = st.values.map((v) => v * boost);
  return { id: i, name: `${job || '旅人'}${i}`, job, power: pow, special: st.special, solo: false, fame: 0, retreat: 0,
    magic: MAGIC(job, c), supplies: { potion: { 30: potions }, ether: { 32: ether }, food: food ? { 35: food } : {} } };
}
function depths(party, n = N, seed = 1) {
  const rng = seededRng(seed); const r = [];
  for (let i = 0; i < n; i++) r.push(dive(party, rng).floor);
  r.sort((a, b) => a - b);
  const mean = r.reduce((a, b) => a + b, 0) / n;
  return { mean, lo: r[Math.floor(n * 0.1)], hi: r[Math.floor(n * 0.9)] };
}
const fmt = (d) => `${d.mean.toFixed(1).padStart(5)}階 (下1割${d.lo}・上1割${d.hi})`;
const row = (name, party, seed) => console.log(`| ${name} | ${fmt(depths(party, N, seed))} |`);

console.log('## 深さ (段1の装備・Lv1・ポーション3本・エーテル6本)\n\n| PT | 深さ |\n|---|---|');
row('揃い 探鉱夫・薬屋・本屋・革細工屋', ['mine', 'drug', 'book', 'leather'].map((j, i) => explorer(j, i)));
row('揃い 盾屋・装飾細工屋・杖屋・行商人', ['shield', 'deco', 'staff', 'peddle'].map((j, i) => explorer(j, i)));
for (const j of ['book', 'mine', 'drug', 'leather', 'deco', 'cow']) row(`同じ職4 ${j}`, [0, 1, 2, 3].map((i) => explorer(j, i)));
row('なんでも屋4', [0, 1, 2, 3].map((i) => explorer('handy', i)));
row('旅人4', [0, 1, 2, 3].map((i) => explorer('', i)));
row('ソロ 本屋', [explorer('book', 0)]);
row('ソロ 薬屋', [explorer('drug', 0)]);

console.log('\n## 装備の段とLv (揃い: 探鉱夫・薬屋・本屋・装飾細工屋)\n\n| 段 | Lv1 | Lv25 | Lv50 |\n|---|---|---|---|');
for (const tier of [1, 2, 3, 4, 5]) {
  const cells = [1, 25, 50].map((lv) => fmt(depths(['mine', 'drug', 'book', 'deco'].map((j, i) => explorer(j, i, { tier, lv })), 1000)));
  console.log(`| ${tier} | ${cells.join(' | ')} |`);
}
console.log('\n## エンチャントで柱が膨らんだとき (段5・Lv50)\n\n| 柱の倍率 | 深さ |\n|---|---|');
for (const boost of [1, 2, 10, 100]) row(`×${boost}`, ['mine', 'drug', 'book', 'deco'].map((j, i) => explorer(j, i, { tier: 5, lv: 50, boost })));

// くじ引きPTでの職どうしの差 (段・Lv を3つの層で混ぜる)
console.log('\n## くじ引きPT: その職が入ったPTの平均の深さ (段3・Lv25)\n');
{
  const names = Object.keys(POP); const w = names.map((n) => POP[n]); const tot = w.reduce((a, b) => a + b, 0);
  const rng = seededRng(7); const acc = {}; let all = [];
  const pick = () => { let x = rng.next() * tot; for (let i = 0; i < names.length; i++) { x -= w[i]; if (x < 0) return names[i]; } return names.at(-1); };
  for (let t = 0; t < 6000; t++) {
    const m = [0, 1, 2, 3].map((i) => { const j = pick(); return explorer(j, i, { tier: 3, lv: 25, line: rng.next() < 0.5 ? 'phys' : 'magic' }); });
    const f = dive(m, rng).floor; all.push(f);
    for (const j of new Set(m.map((x) => x.job))) (acc[j] ??= []).push(f);
  }
  const mean = (a) => a.reduce((x, y) => x + y, 0) / a.length; const M = mean(all);
  console.log(`全体 ${M.toFixed(1)}階\n\n| 職 | 平均 | 全体との差 |\n|---|---|---|`);
  for (const j of names) if (acc[j]) console.log(`| ${j || '旅人'} | ${mean(acc[j]).toFixed(1)} | ${((mean(acc[j]) / M - 1) * 100).toFixed(1)}% |`);
}

// お金: 130店が4.5回/決算潜る。状態は 浅い(段1 Lv10)3割・中(段3 Lv25)5割・深い(段5 Lv40)2割
console.log('\n## お金 (130店・1決算4.5回・40決算の平均)\n');
{
  const SHOPS = 130, PERIODS = 40, RUNS = 4.5;
  const names = Object.keys(POP); const w = names.map((n) => POP[n]); const tot = w.reduce((a, b) => a + b, 0);
  const rng = seededRng(11);
  const pick = () => { let x = rng.next() * tot; for (let i = 0; i < names.length; i++) { x -= w[i]; if (x < 0) return names[i]; } return names.at(-1); };
  const kinds = [];
  for (let i = 0; i < SHOPS; i++) kinds.push(i < SHOPS * 0.3 ? ['浅い', 1, 10] : i < SHOPS * 0.8 ? ['中', 3, 25] : ['深い', 5, 40]);
  const shops = kinds.map(([k, tier, lv], i) => ({ k, ex: explorer(pick(), i, { tier, lv, line: rng.next() < 0.5 ? 'phys' : 'magic' }) }));
  const income = {}; const floors = {}; const drops = { magic: 0, rare: 0, legend: 0 }; const spent = { rich: 0, common: 0 }; let legendPeriods = [];
  for (let p = 0; p < PERIODS; p++) {
    const listed = []; let leg = 0;
    const runs = Math.floor(RUNS) + (rng.next() < RUNS % 1 ? 1 : 0);
    for (let r = 0; r < runs; r++) {
      for (const party of formParties(shops.map((s) => s.ex), rng)) {
        const f = dive(party, rng).floor;
        for (const m of party) {
          const s = shops[m.id]; (floors[s.k] ??= []).push(f);
          for (let i = 0; i < rules.loot.rolls; i++) {
            const at = Math.max(1, f - i); const rar = rollRarity(at, rng);
            if (rar === 'normal') continue;
            drops[rar]++; if (rar === 'legend') leg++;
            const item = generateLoot({ id: m.id, name: '' }, at, 0, rar, rng);
            // 出品者は評価額を知らない: 最低価格はレア度の幅の中からくじ (幅の下〜真ん中)
            const [lo, hi] = rules.auction.value[rar];
            listed.push({ shop: m.id, rar, val: valuation(item), min: Math.floor(lo + (hi - lo) * rng.next() * 0.5) });
          }
        }
      }
    }
    legendPeriods.push(leg);
    const wallets = { rich: rules.auction.rich.per_shop * SHOPS, common: rules.auction.common.per_shop * SHOPS };
    const got = new Array(SHOPS).fill(0);
    for (const it of listed.sort((a, b) => b.val - a.val)) {
      const npc = rules.auction.common.rarities.includes(it.rar) ? 'common' : 'rich';
      if (it.val >= it.min && wallets[npc] >= it.min) { wallets[npc] -= it.min; spent[npc] += it.min; got[it.shop] += it.min * (1 - rules.auction.fee); }
    }
    for (const s of shops) (income[s.k] ??= []).push(got[s.ex.id] + 4.5 * (floors[s.k]?.at(-1) ?? 0) * rules.loot.coins_per_floor);
  }
  const mean = (a) => a.reduce((x, y) => x + y, 0) / a.length;
  console.log('| 層 | 平均の深さ | 1決算の手取り (薬・修理代は引く前) |\n|---|---|---|');
  for (const k of ['浅い', '中', '深い']) console.log(`| ${k} | ${mean(floors[k]).toFixed(1)}階 | ${(mean(income[k]) / 1e4).toFixed(1)}万円 |`);
  const per = (n) => (n / PERIODS).toFixed(1);
  console.log(`\n1決算に拾う数 (街全体): 良品 ${per(drops.magic)}・逸品 ${per(drops.rare)}・秘宝 ${per(drops.legend)}`);
  console.log(`NPCが使った額 (1決算): 富豪 ${(spent.rich / PERIODS / 1e4).toFixed(0)}万 / 財布 ${(rules.auction.rich.per_shop * SHOPS / 1e4).toFixed(0)}万、庶民 ${(spent.common / PERIODS / 1e4).toFixed(0)}万 / 財布 ${(rules.auction.common.per_shop * SHOPS / 1e4).toFixed(0)}万`);
}
