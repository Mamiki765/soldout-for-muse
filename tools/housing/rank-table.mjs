// ハウジングガイドの固定家具の表を RANK_ITEMS から書き直す。npm run build のあとに node tools/housing/rank-table.mjs
// This program is free software under the GNU GPL v2 or later. See LICENSE.
import { readFileSync, writeFileSync } from 'node:fs';
import { rankTableMarkdown } from '../../dist/src/home/furniture.js';

const path = new URL('../../public/home/HOUSING-BETA.md', import.meta.url);
const tables = rankTableMarkdown();
let md = readFileSync(path, 'utf8');
for (const [i, first] of ['| 家具 | ランク1 | ランク2 |', '| 家具 | ランク3 | ランク4 | ランク5 |'].entries()) {
  const start = md.indexOf(first);
  if (start < 0) throw new Error('表が見つかりません: ' + first);
  let end = md.indexOf('\n\n', start);
  if (end < 0) end = md.length;
  md = md.slice(0, start) + tables[i] + md.slice(end);
}
writeFileSync(path, md);
console.log('HOUSING-BETA.md の固定家具の表を書き直しました');
