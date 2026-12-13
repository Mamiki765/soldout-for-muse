// npm run build 後に node tools/adventure-balance/upgrade.mjs
import { explorer, POP } from './explorers.mjs';
import { seededRng } from '../../dist/src/engine/rng.js';
import { dive } from '../../dist/src/adventure/dive.js';
import { drawIndex, formParties } from '../../dist/src/adventure/party.js';

const N = 2000;
const id = 65;
const hero = (tier,weaponTier=tier) => explorer('sword',id,{lv:25,tier,weaponTier});
const team = tier => ['mine','drug','leather'].map((job,i) => explorer(job,i+1,{lv:25,tier}));
const rng = seededRng(11);
const town = Array.from({length:130}, (_,i) => {
  const k = i<39 ? 0 : i<104 ? 1 : 2;
  const job = Object.keys(POP)[drawIndex(Object.values(POP),rng)];
  return explorer(job,i+1,{tier:[1,3,5][k],lv:[10,25,40][k],line:rng.next()<0.5?'phys':'magic'});
}).filter(m => m.id !== id);
const pct = n => (100*n/N).toFixed(1)+'%';
console.log('# 鋼鉄から買い替えた最初の冒険（各条件'+N+'回）');
console.log('\n剣屋Lv25、店の装飾品・魂なし、ポーション3本、エーテル6本。装備の消耗やLvの変化は除外。直前4回は鋼鉄一式。強化なしを含む全条件で同じ出発時刻を使う。\n');
for (const mode of ['自動編成（130店、段とLvの構成は収支試算と同じ）','同じ仲間（探鉱夫・薬屋・革細工屋、全員Lv25）','ソロ']) {
  const auto = mode.startsWith('自動');
  const solo = mode==='ソロ';
  function series(me,tier=3) {
    const members = [me,...(auto ? town : solo ? [] : team(tier))];
    return Array.from({length:N+4},(_,i) => {
      const slot = 80000+i;
      const pt = auto ? formParties(members,seededRng(slot)).find(p => p.includes(me)) : members;
      return dive(pt,seededRng(slot*100003+pt[0].id),{slot,scout:false}).floor;
    });
  }
  console.log('## '+mode+'\n\n| 変更 | 平均 | 前回より5階以上深い | 前回以下 | 直前4回の最深を超える | 31階以上 |\n|---|---|---|---|---|---|');
  const before = series(hero(3));
  function report(label,arr) {
    const floors = arr.slice(4);
    const freq = fn => pct(floors.filter(fn).length);
    console.log('| '+[label,(floors.reduce((a,b)=>a+b,0)/N).toFixed(1)+'階',
      freq((f,i)=>f>=before[i+3]+5),freq((f,i)=>f<=before[i+3]),
      freq((f,i)=>f>Math.max(...before.slice(i,i+4))),freq(f=>f>=31)].join(' | ')+' |');
  }
  report('変更なし',before);
  report('剣だけミスリル',series(hero(3,4)));
  report('剣だけオリハルコン',series(hero(3,5)));
  report('自店の3点をミスリル',series(hero(4)));
  report('自店の3点をオリハルコン',series(hero(5)));
  if (!auto && !solo) report('4人の3点をオリハルコン',series(hero(5),5));
  console.log();
}
