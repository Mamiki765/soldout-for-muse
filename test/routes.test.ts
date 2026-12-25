// API の入口の表 (src/api/public-routes.ts・shop-routes.ts) が、説明書 docs/API.md と食い違っていないこと。
// 入口を足して表か説明書の片方を直し忘れたら、ここが赤になる。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { App } from '../src/api/app.js';
import { findRoute, routeExample } from '../src/api/routes.js';
import { Store } from '../src/store.js';

const API_MD = readFileSync('docs/API.md', 'utf8');
const routes = new App({ store: new Store(':memory:') }).apiRoutes();
const esc = (s: string) => s.replace(/[.+?^${}()|[\]\\]/g, '\\$&');

/** 表の path を、説明書の中で探す正規表現にする (`:n` は 12 や「番号」、`*` は何か1語) */
function docPattern(path: string): RegExp {
  const re = path
    .split(/(:n\b|:som\b|\*)/)
    .map((x) => (x === ':n' ? '[^\\s/`?]+' : x === ':som' ? 'som[^\\s/`?]+' : x === '*' ? '[^\\s`?]+' : esc(x)))
    .join('');
  return new RegExp('/api/v1' + re + '(?![\\w/-])');
}

test('表のどの入口も、ほかの行に先を越されずに届く (上の行が下の行を隠していない)', () => {
  for (const r of routes) {
    const method = r.method === 'ANY' ? 'GET' : r.method;
    assert.equal(findRoute(routes, method, routeExample(r.path))?.route, r, `${r.method} ${r.path}`);
  }
});

test('表に載っている入口は、管理用などの理由が書いてあるものを除いて docs/API.md に書いてある', () => {
  const missing = routes.filter((r) => !r.undocumented && !docPattern(r.path).test(API_MD)).map((r) => `${r.method} /api/v1${r.path}`);
  assert.deepEqual(missing, [], '説明書に書いていない入口があります (書くか、表の行に undocumented で理由を書く)');
});

test('docs/API.md に「GET /api/v1/…」の形で書いた入口は、どれも表にある', () => {
  const unknown: string[] = [];
  for (const m of API_MD.matchAll(/\b(GET|POST|DELETE)\s+\/api\/v1(\/[^\s`?{(、。)]*)/g)) {
    const [, method, raw] = m;
    // 説明の中の見本 (/mail/番号 など) は数字に直してから照合する
    const p = raw.replace(/\/番号$/, '/12').replace(/\/品番$/, '/12').replace(/\/+$/, '');
    if (!findRoute(routes, method, p)) unknown.push(`${method} /api/v1${raw}`);
  }
  assert.deepEqual(unknown, [], '説明書にあるのに表に無い入口があります (表に足すか、説明書を直す)');
});

test('管理用の印 undocumented が付いた入口は、説明書には出していない', () => {
  for (const r of routes.filter((x) => x.undocumented)) {
    assert.equal(docPattern(r.path).test(API_MD), false, `${r.path} は説明書に書いてあるので undocumented を外す`);
  }
});
