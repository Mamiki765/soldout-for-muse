// 部屋 (2.0.0-alpha) の負荷の目安: 200店が同時に部屋を読む・書くときの待ち時間と、ふだんの操作への影響。
//   npm run build したあと  node tools/housing/load-test.mjs [店の数=200] [回数=5]
// 一時フォルダの本物の SQLite (WAL) を使う。本番のデータには触らない。
import { createServer } from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { App } from '../../dist/src/api/app.js';
import { Store, sha256 } from '../../dist/src/store.js';
import { seededRng } from '../../dist/src/engine/rng.js';

const N = Number(process.argv[2] ?? 200);
const ROUNDS = Number(process.argv[3] ?? 5);
const dir = mkdtempSync(join(tmpdir(), 'soldout-load-'));
const store = new Store(join(dir, 'soldout.sqlite'));
store.setSetting('invite_hash', sha256('inv'));
const app = new App({ store, rng: seededRng(1), publicUrl: '', imagesDir: resolve('public/images'), assetsDir: join(dir, 'assets'), ratePerMinute: 1e6, registerPerMinute: 1e6 });
const server = createServer((q, r) => void app.handle(q, r));
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${server.address().port}`;

const tokens = [];
for (let i = 0; i < N; i++) {
  const r = await fetch(base + '/api/v1/register?format=json', { method: 'POST', body: JSON.stringify({ invite: 'inv', name: 'load' + i, shopname: '負荷' + i }) });
  tokens.push((await r.json()).token);
}

async function timed(fn) {
  const t = performance.now();
  const r = await fn();
  if (r.status >= 400) throw new Error(`${r.status} ${await r.text()}`);
  await r.arrayBuffer();
  return performance.now() - t;
}
const stats = (xs) => {
  const s = [...xs].sort((a, b) => a - b);
  const q = (p) => s[Math.min(s.length - 1, Math.floor(p * s.length))].toFixed(1);
  return `中央 ${q(0.5)}ms / 95% ${q(0.95)}ms / 最大 ${q(1)}ms (${s.length}回)`;
};
const h = (t) => ({ authorization: 'Bearer ' + t, accept: 'application/json' });
async function burst(label, mk) {
  const all = [];
  const t0 = performance.now();
  for (let k = 0; k < ROUNDS; k++) all.push(...(await Promise.all(tokens.map((t, i) => timed(() => mk(t, i, k))))));
  console.log(`${label}: ${stats(all)} 全体 ${((performance.now() - t0) / 1000).toFixed(2)}秒`);
}

console.log(`${N}店 × ${ROUNDS}回 を同時に`);
await burst('ふだんの GET /api/v1/me (部屋なし)', (t) => fetch(base + '/api/v1/me', { headers: h(t) }));
await burst('GET /api/v1/home', (t) => fetch(base + '/api/v1/home', { headers: h(t) }));
await burst('POST /api/v1/home (立ち位置)', (t, i, k) => fetch(base + '/api/v1/home', { method: 'POST', headers: h(t), body: JSON.stringify({ chara_spot: 1 + ((i + k) % 6) }) }));
await burst('GET /view/home/{som} (観戦ページ)', (t, i) => fetch(base + `/view/home/som${String(i + 1).padStart(4, '0')}`));
await burst('混ぜる (me と home の読み書きを同時に)', (t, i, k) => (i % 3 === 0
  ? fetch(base + '/api/v1/home', { method: 'POST', headers: h(t), body: JSON.stringify({ chara_spot: 1 + (k % 6) }) })
  : i % 3 === 1 ? fetch(base + '/api/v1/home', { headers: h(t) }) : fetch(base + '/api/v1/me', { headers: h(t) })));
// 取りこぼしの確認: 立ち位置を (5回) ＋ 混ぜるで3店に1店がもう5回書いたので、rev は 10 か 5 のはず
const revs = store.db.prepare('SELECT rev, COUNT(*) AS c FROM home_rooms GROUP BY rev ORDER BY rev').all();
const want = { [ROUNDS * 2]: Math.ceil(N / 3), [ROUNDS]: N - Math.ceil(N / 3) };
const ok = revs.length === 2 && revs.every((r) => want[r.rev] === r.c);
console.log(`部屋の rev: ${revs.map((r) => `rev${r.rev}×${r.c}店`).join(' ')} → ${ok ? '書き込みの取りこぼし・混線なし' : '想定と違う！'}`);
server.close();
store.close();
rmSync(dir, { recursive: true, force: true });
