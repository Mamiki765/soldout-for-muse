// SOLD OUT for Muse — 直す前と直した後のビルドに同じ操作を流して、返事と保存の中身を見比べる。
// This program is free software under the GNU GPL v2 or later. See LICENSE.
//
//   npm run replay-diff               # origin/main と今の作業フォルダ
//   npm run replay-diff -- <ref>      # その版 (コミット・ブランチ・タグ) と今の作業フォルダ
//   npm run replay-diff -- --self     # 今の作業フォルダどうし (道具そのものに揺れが無いかの確かめ)
import { execFile, execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';

const run = promisify(execFile);
const here = resolve(import.meta.dirname, '../..');
process.chdir(here);
const self = process.argv.includes('--self');
const ref = process.argv.slice(2).find((x) => !x.startsWith('-')) ?? 'origin/main';
const SHOW = 15;

const work = mkdtempSync(join(tmpdir(), 'soldout-replay-diff-'));
let failed = false;
try {
  // ---- 直す前のソースを別の場所に取り出して、両方をビルドする ----
  const before = self ? here : join(work, 'before');
  const sha = self ? '今の作業フォルダ' : execFileSync('git', ['rev-parse', '--short', '--verify', ref + '^{commit}'], { encoding: 'utf8' }).trim();
  if (!self) {
    mkdirSync(before);
    execFileSync('tar', ['-x', '-C', before], { input: execFileSync('git', ['archive', sha], { maxBuffer: 2 ** 30 }) });
    if (existsSync('node_modules')) symlinkSync(join(here, 'node_modules'), join(before, 'node_modules'));
  }
  const tsc = join(here, 'node_modules/typescript/bin/tsc');
  await Promise.all([...new Set([before, here])].map((dir) => run(process.execPath, [tsc, '-p', 'tsconfig.json'], { cwd: dir }).catch((e) => {
    throw new Error(`${dir} をビルドできません\n${e.stdout}`);
  })));

  // ---- 2つの街 × 前後 = 4本を並べて流す ----
  const record = async (dir, side, kind) => {
    const out = join(work, `${side}-${kind}.json`);
    await run(process.execPath, ['--no-warnings', join(here, 'tools/replay-diff/record.mjs'), join(dir, 'dist'), out, kind], { maxBuffer: 2 ** 28 });
    return JSON.parse(readFileSync(out, 'utf8'));
  };
  const kinds = ['solo', 'party'];
  const got = await Promise.all(kinds.flatMap((k) => [record(before, 'before', k), record(here, 'after', k)]));

  let replies = 0;
  let diffs = 0;
  for (let i = 0; i < kinds.length; i++) {
    const [x, y] = [got[i * 2], got[i * 2 + 1]];
    replies += x.steps.filter((s) => s.method).length;
    for (let n = 0; n < Math.max(x.steps.length, y.steps.length); n++) {
      const [p, q] = [x.steps[n], y.steps[n]];
      if (!p || !q || p.what !== q.what) {
        console.log(`\n✗ ${n + 1}番目の操作そのものが変わりました (ここから先は見比べません)\n  前: ${p?.what ?? 'なし'}\n  後: ${q?.what ?? 'なし'}`);
        diffs++;
        break;
      }
      const why = differs(p, q, x.bodies, y.bodies);
      if (!why.length) continue;
      if (++diffs <= SHOW) console.log(`\n✗ ${p.town} ${n + 1}番目: ${p.what}\n  ${why.join('\n  ')}`);
    }
  }
  if (diffs > SHOW) console.log(`\n(ほか ${diffs - SHOW} か所。1つの違いがあとの操作にも響くので、上から順に見る)`);
  console.log(`\n${diffs ? `✗ 違い ${diffs} か所` : '✓ 全部同じ'}: 前 ${sha} / 後 今の作業フォルダ、返事 ${replies} 件と、そのたびの保存の中身を見比べました`);
  console.log(`  全部盛りの店の digest (文字版) の長さ: 前 ${Math.max(got[0].digest, got[2].digest)} 字 → 後 ${Math.max(got[1].digest, got[3].digest)} 字`);
  failed = diffs > 0;
} catch (e) {
  console.error(e.stderr || e.message);
  failed = true;
} finally {
  rmSync(work, { recursive: true, force: true });
}
process.exit(failed ? 1 : 0);

/** 2つの記録の違う所を、人が読める行にする */
function differs(p, q, a, b) {
  const why = [];
  if (p.status !== q.status) why.push(`状態番号: ${p.status} → ${q.status}`);
  for (const [k, name] of [['headers', 'ヘッダー'], ['body', '本文'], ['party', 'Party への送信']]) {
    if (p[k] !== q[k]) why.push(`${name}: ${firstDiff(a[p[k]] ?? '', b[q[k]] ?? '')}`);
  }
  const tables = [...new Set([...Object.keys(p.db), ...Object.keys(q.db)])].filter((t) => p.db[t] !== q.db[t]);
  if (tables.length) why.push(`保存の中身 (表): ${tables.join(' ')}`);
  if (p.world !== q.world) why.push('メモリの街');
  return why;
}

/** 最初に違う所の前後だけを見せる */
function firstDiff(s, t) {
  let i = 0;
  while (i < s.length && i < t.length && s[i] === t[i]) i++;
  const cut = (x) => JSON.stringify(x.slice(Math.max(0, i - 40), i + 80));
  return `${i + 1}文字目から\n    前 ${cut(s)}\n    後 ${cut(t)}`;
}
