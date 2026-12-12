// SOLD OUT for Muse 3.0.0 — ダンジョンの数字合わせ。実際の式 (dist の adventure/*) で深さとお金の表を出す。
// 使い方: npm run adventure-balance  (tsc のあとに動く)。乱数は種つきなので毎回同じ表になる。
// This program is free software under the GNU GPL v2 or later. See LICENSE.

import rules from '../../dist/src/data/adventure.json' with { type: 'json' };
import { seededRng } from '../../dist/src/engine/rng.js';
import { power } from '../../dist/src/adventure/power.js';
import { dive, addExperience } from '../../dist/src/adventure/dive.js';
import { formParties, drawIndex } from '../../dist/src/adventure/party.js';
import { collectLoot, generateLoot } from '../../dist/src/adventure/loot.js';
import { DatabaseSync } from 'node:sqlite';
import { newWorld, newShop } from '../../dist/src/engine/types.js';
import { MAX_ITEM, BASE_ITEMS } from '../../dist/src/data/catalog.js';
import { DEFAULT_CONFIG } from '../../dist/src/config.js';
import { Game } from '../../dist/src/engine/game.js';
import { AdventureStore } from '../../dist/src/adventure/store.js';
import { listItem, settleAuction } from '../../dist/src/adventure/auction.js';
import { newChar } from '../../dist/src/adventure/types.js';
import { gears, gearSlots } from '../../dist/src/adventure/data.js';

const N = Number(process.env.N ?? 3000);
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
function explorer(job, i, { tier = 1, lv = 1, stance = 1, potions = 3, ether = 6, food = 0, line = 'phys', boost = 1, accessories = [] } = {}) {
  const c = newChar(i); c.lv = lv; c.stance = stance; c.travelerLine = line;
  equip(job, c, tier);
  const replacement = Object.values(c.gear).reduce((sum,ref) => sum+BASE_ITEMS[ref.itemNo].price,0);
  const loot = new Map();
  for (const [index,item] of accessories.entries()) {
    loot.set(index+1,item);
    c.gear['acc'+(index+1)] = { kind:'loot', lootId:index+1 };
  }
  const st = power(job, c, loot);
  const pow = st.values.map((v) => v * boost);
  return { replacement, id: i, name: `${job || '旅人'}${i}`, job, power: pow, special: st.special, solo: false, fame: 0, retreat: 0,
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

console.log('\n## 装備の段とLv (揃い: 探鉱夫・薬屋・本屋・革細工屋)\n\n| 段 | Lv1 | Lv25 | Lv50 |\n|---|---|---|---|');
for (const tier of [1, 2, 3, 4, 5]) {
  const cells = [1, 25, 50].map((lv) => fmt(depths(['mine', 'drug', 'book', 'leather'].map((j, i) => explorer(j, i, { tier, lv })), 1000)));
  console.log(`| ${tier} | ${cells.join(' | ')} |`);
}
console.log('\n## エンチャントで柱が膨らんだとき (段5・Lv50)\n\n| 柱の倍率 | 深さ |\n|---|---|');
for (const boost of [1, 2, 10, 100]) row(`×${boost}`, ['mine', 'drug', 'book', 'leather'].map((j, i) => explorer(j, i, { tier: 5, lv: 50, boost })));

// くじ引きPTでの職どうしの差 (段3・Lv25)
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

function crystalAccessories(job,id,count,gearRng) {
  return Array.from({length: count}, (_,index) => {
    for (let attempt=0;attempt<1000;attempt++) {
      const item = generateLoot({id,name:job},35,0,'rare',gearRng);
      if (count !== 4 || gearSlots(gears[item.baseItemNo]).includes('acc'+(index+1))) return item;
    }
    throw new Error('水晶洞の抽選表で装飾品の枠を埋められません');
  });
}

// 装飾品は未採用の枠数も含め、出発前の power にだけ仮の枠を渡す。
console.log('\n## 装飾品の枠数の比較（試案）\n');
console.log('探鉱夫・薬屋・本屋・革細工屋、Lv50。各自が水晶洞で拾った逸品を全枠に装備した仮定。4枠では専用枠に合う品を引くまで抽選。2・6枠は部位制限なしの比較用。効果の厳選なし。\n');
console.log('| 武器・鎧・盾 | 装飾品 | 平均 | 41階以上 |\n|---|---|---|---|');
for (const tier of [4,5]) {
  for (const count of [0,2,4,6]) {
    let total = 0, ruins = 0;
    for (let t = 0; t < N; t++) {
      const party = ['mine','drug','book','leather'].map((job,id) => {
        const accessories = crystalAccessories(job,id,count,seededRng(10000+t*4+id));
        return explorer(job,id,{tier,lv:50,accessories});
      });
      const f = dive(party,seededRng(40000+t)).floor;
      total += f;
      if (f >= 41) ruins++;
    }
    console.log(`| 段${tier} | ${count} | ${(total/N).toFixed(1)}階 | ${(100*ruins/N).toFixed(1)}% |`);
  }
}

const leveling = newChar(1);
let dives = 0;
while (leveling.lv < rules.level.max) {
  addExperience(leveling, 25*rules.level.exp_per_floor);
  dives++;
}
console.log(`\n毎回25階、経験値補正なしならLv${rules.level.max}まで${dives}回。1日4回・30日を1か月として約${(dives/120).toFixed(1)}か月。`);

// 実際の荷物と競売をインメモリDBで進める。決算ごとに全店分を合算。
console.log('\n## お金（130店・準備4決算の後、40決算を集計）\n');
console.log('浅・中・深は段1/Lv10、段3/Lv25、段5/Lv40の3:5:2。4回と5回の出発を交互に実施。新たに拾う装飾品は全て登録し、売れ残りを処分。最低額は価格帯の下半分から一様に選択。店同士の入札なし。');
console.log('収入は手数料控除後の落札代金と小銭。標準価格で消費した薬・エーテルと壊れた武器・鎧・盾を補充する想定。初期装備代と素材の売却益・維持費を除く。\n');
for (const count of [0,4]) {
  console.log(count ? '\n### 各店が水晶洞の逸品を4枠に装備済みの想定（入手費用を除く）\n' : '### 装飾品なし\n');
  const SHOPS = 130, PERIODS = 40;
  const names = Object.keys(POP);
  const rng = seededRng(11);
  const world = newWorld(0,MAX_ITEM);
  const db = new DatabaseSync(':memory:');
  const store = new AdventureStore(db);
  const groups = ['浅い','中','深い'];
  const shops = Array.from({length:SHOPS},(_,i) => {
    const kind = i < SHOPS*0.3 ? 0 : i < SHOPS*0.8 ? 1 : 2;
    const dt = newShop(i+1,MAX_ITEM);
    Object.assign(dt,{status:1,rank:5010,shopname:'店'+dt.id});
    world.shops.push(dt);
    const job = names[drawIndex(Object.values(POP),rng)];
    const accessories = crystalAccessories(job,dt.id,count,seededRng(80000+i));
    const ex = explorer(job,dt.id,{accessories,tier:[1,3,5][kind],lv:[10,25,40][kind],line:rng.next()<0.5?'phys':'magic'});
    return {kind,dt,ex,dur:rules.loot.durability};
  });
  const stats = groups.map(() => ({n:0,floors:0,runs:0,gross:0,cost:0}));
  const drops = {magic:0,rare:0,legend:0};
  const spent = {rich:0,common:0};
  let mixed = 0, parties = 0;
  for (let p = -4; p < PERIODS; p++) {
    const now = (p+5)*DEFAULT_CONFIG.oneDayTime;
    const g = new Game(world,DEFAULT_CONFIG,rng,now);
    const before = shops.map(s => s.dt.money);
    for (let r = 0; r < 4+Math.abs(p%2); r++) {
      for (const party of formParties(shops.map(s => s.ex),rng)) {
        const {floor,remaining} = dive(party,rng);
        if (p >= 0) {
          parties++;
          if (new Set(party.map(m => shops[m.id-1].kind)).size > 1) mixed++;
        }
        for (const [i,m] of party.entries()) {
          const s = shops[m.id-1], {dt,kind} = s;
          const stat = stats[kind];
          dt.money += floor*rules.loot.coins_per_floor;
          s.dur = Math.round((s.dur-floor*rules.gear.wear_per_floor*rules.loot.durability)*1000)/1000;
          if (s.dur <= 0) {
            if (p >= 0) stat.cost += m.replacement;
            s.dur = rules.loot.durability;
          }
          if (p >= 0) {
            stat.runs++;
            stat.floors += floor;
            for (const [k,stock] of Object.entries(m.supplies)) {
              for (const [no,n] of Object.entries(stock)) stat.cost += (n-remaining[i][k][no])*g.items[no].price;
            }
          }
          const found = collectLoot(store,g,dt,floor,rng,[],dt.shopname);
          for (const id of found.loot) {
            const {rarity} = store.item(id);
            if (p >= 0) drops[rarity]++;
            const [lo,hi] = rules.auction.value[rarity];
            listItem(store,g,dt,id,Math.floor(lo+(hi-lo)*rng.next()*0.5));
          }
        }
      }
    }
    const end = now+DEFAULT_CONFIG.oneDayTime;
    settleAuction(store,g,end);
    for (const row of db.prepare('SELECT loot_id,state,buyer,sold_price FROM auctions WHERE settled_at=?').all(end)) {
      if (row.state === 'returned') {
        const item = store.item(row.loot_id);
        item.state = 'gone';
        store.saveItem(item);
      } else if (p >= 0) spent[row.buyer === rules.names.buyers.rich ? 'rich':'common'] += row.sold_price;
    }
    if (p >= 0) for (const [i,s] of shops.entries()) {
      stats[s.kind].n++;
      stats[s.kind].gross += s.dt.money-before[i];
    }
  }
  db.close();
  console.log('| 層 | 平均の深さ | 収入 | 補充費 | 手取り |\n|---|---|---|---|---|');
  for (const [i,s] of stats.entries()) {
    const money = n => (n/s.n/1e4).toFixed(2)+'万円';
    console.log(`| ${groups[i]} | ${(s.floors/s.runs).toFixed(1)}階 | ${money(s.gross)} | ${money(s.cost)} | ${money(s.gross-s.cost)} |`);
  }
  const net = stats.reduce((x,s) => x+s.gross-s.cost,0)/(SHOPS*PERIODS);
  console.log(`\n1店あたり平均手取り ${Math.round(net)}円（商売の目標額の${(net*100/rules.auction.baseline_business).toFixed(2)}%）。3層のうち複数の層を含むPTは${(mixed/parties*100).toFixed(1)}%。`);
  const per = n => (n/PERIODS).toFixed(1);
  console.log(`\n1決算に持ち帰る数 (街全体): 良品 ${per(drops.magic)}・逸品 ${per(drops.rare)}・秘宝 ${per(drops.legend)}`);
  for (const key of ['rich','common']) {
    const budget = rules.auction[key].per_shop*SHOPS;
    console.log(`\n${rules.names.buyers[key]}の落札額 ${per(spent[key]/1e4)}万円 / 財布${budget/1e4}万円（${per(100*spent[key]/budget)}%）`);
  }
}
