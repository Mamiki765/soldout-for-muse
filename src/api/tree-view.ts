// SOLD OUT for Muse — ミューズの樹の絵と観戦ページ (2.2.0)。
// 絵は public/view/tree/ に置く。段ごとの木 lv<段のLv>.webp と、木に重ねる実 fruit-<実の数>.webp (どの段の木とも位置が合う絵)。
// 段ごとに実の位置を変えたいときは fruit-<段のLv>-<実の数>.webp を置けば、そちらを使う。
// 無い段は1つ前の段の絵を使う。どの段の絵も無いうちは、ページでは簡単な仮の絵を出す (そのときは実の絵も重ねない)。
// This program is free software under the GNU GPL v2 or later. See LICENSE.

import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { TREE_STAGES, type treeData, type taxRanking } from '../engine/tree.js';
import { APP_VERSION } from '../updates.js';

export const TREE_ART_DIR = fileURLToPath(new URL('../../../public/view/tree/', import.meta.url));
const ART_FILE = /^(lv\d+|fruit-[1-9]|fruit-\d+-[1-9])\.webp$/;

let files: Promise<string[]> | undefined;
/** 置いてある絵の名前 (絵はデプロイでしか変わらないので、一度読んだら覚えておく) */
export function treeArtFiles(): Promise<string[]> {
  files ??= readdir(TREE_ART_DIR).then((l) => l.filter((f) => ART_FILE.test(f))).catch(() => []);
  return files;
}

/**
 * 今のレベルと実の数に使う絵の名前。段の絵が無ければ1つ前の段 (それも無ければもっと前)。
 * 実の絵は、段ごとの絵 (今の段か前の段で一番近いもの) があればそれ、なければどの段にも合う絵。実が0か木の絵が無ければ無し
 */
export function pickTreeArt(have: readonly string[], lv: number, fruit: number): { tree: string | null; fruit: string | null } {
  const set = new Set(have);
  const stages = TREE_STAGES.filter((s) => lv >= s.lv).map((s) => s.lv).reverse();
  const tree = stages.map((l) => `lv${l}.webp`).find((f) => set.has(f)) ?? null;
  if (!tree || fruit <= 0) return { tree, fruit: null };
  const fr = [...stages.map((l) => `fruit-${l}-${fruit}.webp`), `fruit-${fruit}.webp`].find((f) => set.has(f)) ?? null;
  return { tree, fruit: fr };
}

/** 絵の URL (版で変える。古い絵を使い続けないように) */
export function treeArtUrls(publicUrl: string, art: { tree: string | null; fruit: string | null }) {
  const url = (f: string | null) => (f ? `${publicUrl}/view/tree/static/${f}?v=${APP_VERSION}` : null);
  return { tree: url(art.tree), fruit: url(art.fruit) };
}

/** /view/tree/static/… (合言葉なしで読める。誰の情報も含まない) */
export async function treeStatic(name: string): Promise<{ data: Buffer; type: string } | undefined> {
  if (!ART_FILE.test(name) || !(await treeArtFiles()).includes(name)) return undefined;
  return { data: await readFile(join(TREE_ART_DIR, name)), type: 'image/webp' };
}

const esc = (s: unknown) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const yen = (n: number) => '￥' + n.toLocaleString('ja-JP');

/** 絵が届くまでの仮の絵 (段が上がるほど大きく、実は赤い丸) */
function placeholder(lv: number, fruit: number): string {
  const step = TREE_STAGES.filter((s) => lv >= s.lv).length - 1; // 0 = 種
  if (step <= 0) return '<svg viewBox="0 0 96 96" width="192" height="192" role="img" aria-label="種"><ellipse cx="48" cy="84" rx="30" ry="6" fill="#c9b48a"/><ellipse cx="48" cy="78" rx="7" ry="5" fill="#8a5a3b"/></svg>';
  const n = TREE_STAGES.length - 1;
  const r = 10 + (step / n) * 26, trunk = 6 + (step / n) * 26, top = 84 - trunk;
  const dots = [[-0.5, -0.2], [0.45, 0.1], [0, 0.45]].slice(0, step >= 2 ? fruit : 0)
    .map(([x, y]) => `<circle cx="${48 + x * r}" cy="${top - r * 0.6 + y * r}" r="${2 + r / 10}" fill="#c0392b"/>`).join('');
  return `<svg viewBox="0 0 96 96" width="192" height="192" role="img" aria-label="木"><ellipse cx="48" cy="86" rx="32" ry="5" fill="#c9b48a"/><rect x="${48 - 2 - step}" y="${top}" width="${4 + step * 2}" height="${trunk + 2}" fill="#8a5a3b"/><circle cx="48" cy="${top - r * 0.6}" r="${r}" fill="#7f9a5a"/>${dots}</svg>`;
}

type TreeData = NonNullable<ReturnType<typeof treeData>>;
type Ranking = ReturnType<typeof taxRanking>;

export const TREE_STYLE = `
.tree-hero{position:relative;width:min(384px,100%);aspect-ratio:1;margin:6px auto;display:flex;align-items:flex-end;justify-content:center;background:#f4ecda;border:1px solid #c9b48a;border-radius:8px}
.tree-hero img{position:absolute;inset:0;width:100%;height:100%;image-rendering:pixelated}
.tree-hero svg{width:100%;height:100%}
.tree-sum{text-align:center;margin:4px 0}
.tree-sum b{font-size:18px}
.tree-gauge{width:min(384px,100%);margin:4px auto;height:10px;border-radius:5px;background:#e6dcc6;overflow:hidden}
.tree-gauge i{display:block;height:100%;background:#7f9a5a}
.tree-buffs{max-width:520px;margin:6px auto}
.tree-buffs li.soon{color:#666699}
.tree-ranks{display:flex;flex-wrap:wrap;gap:12px;justify-content:center}
.tree-ranks>div{flex:1 1 280px;max-width:420px}
.tree-ranks table{width:100%}
`;

/** 観戦ページの中身。inShop (見学用リンクで入ったとき) なら、その店の順位を表の下に出す */
export function treePageBody(d: TreeData | null, art: { tree: string | null; fruit: string | null }, rank: { period: Ranking; total: Ranking }, shopName: (s: string) => string, inShop: boolean): string {
  if (!d) return '●ミューズの樹<hr>ミューズの樹はまだありません';
  const pct = d.next.need ? Math.min(100, Math.trunc((d.next.into / d.next.need) * 100)) : 0;
  const hero = art.tree
    ? `<img src="${esc(art.tree)}" alt="${esc(d.stage)}">${art.fruit ? `<img src="${esc(art.fruit)}" alt="">` : ''}`
    : placeholder(d.lv, d.fruit);
  const buffs = d.buffs.map((b) => `<li class="${b.active ? '' : 'soon'}">${esc(b.label)}${b.active ? ` <small>(育ちきりの${b.ratio}%)</small>` : ''}</li>`).join('');
  const table = (title: string, r: Ranking) => {
    const rows = r.top.map((x) => `<tr><td>${x.rank}</td><td>${shopName(x.shop)}</td><td style="text-align:right">${yen(x.tax)}</td></tr>`).join('');
    const me = inShop ? `<div>${r.me ? `この店は${r.me.rank}位 (${yen(r.me.tax)})` : 'この店はまだ納めていません'}</div>` : '';
    return `<div><b>${esc(title)}</b> <small>納めた店 ${r.count}</small><table><tr><td>順位</td><td>店名</td><td>貢献額</td></tr>${rows || '<tr><td colspan="3">まだありません</td></tr>'}</table>${me}</div>`;
  };
  return `●${esc(d.name)}<hr>
<div class="tree-hero">${hero}</div>
<div class="tree-sum"><b>Lv${d.lv}</b> ${esc(d.stage)}${d.fruit ? ` <small>実 ${d.fruit}つ</small>` : ''}</div>
<div class="tree-gauge" title="次のLvまで ${pct}%"><i style="width:${pct}%"></i></div>
<div class="tree-sum"><small>次のLvまで ${pct}% (あと${yen(Math.max(0, d.next.need - d.next.into))}の経験値)</small></div>
<p class="tree-sum"><small>街のみんなが納めた税と通常宝くじの黒字で育ち、全店に同じ恵みを配ります。ランキングには通常くじの期待黒字も加算します (追加の支払いはありません)。下がったり枯れたりはしません。実は最近の税の多さで変わる見た目だけです。</small></p>
<div class="tree-buffs">●今の恵み<ul>${buffs}</ul></div>
<hr><div class="tree-ranks">${table('樹をよく育てた店 (前期)', rank.period)}${table('樹をよく育てた店 (累計)', rank.total)}</div>`;
}
