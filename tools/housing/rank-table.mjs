// ハウジングガイドの家具の表 (layout.json) と固定家具の表 (RANK_ITEMS) を書き直す。npm run build のあとに node tools/housing/rank-table.mjs
// This program is free software under the GNU GPL v2 or later. See LICENSE.
import { readFileSync, writeFileSync } from 'node:fs';
import { catalogTableMarkdown, rankTableMarkdown } from '../../dist/src/home/furniture.js';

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
// 2.13.0: カタログごとの家具の表 (最初のカタログの見出しから、記念品の段落の前まで)
{
  const start = md.indexOf('### 家具カタログ');
  const end = md.indexOf('\n\n記念品の');
  if (start < 0 || end < start) throw new Error('家具の表が見つかりません');
  md = md.slice(0, start) + catalogTableMarkdown() + md.slice(end);
}
writeFileSync(path, md);
console.log('HOUSING-BETA.md の家具の表と固定家具の表を書き直しました');
