// 定義書 (GET /api/v1/openapi.json、2.7.3) が、実際の入口・返事と食い違っていないこと。
// - 説明書に載せている入口は全部、定義書にもある (管理用は載せない)
// - /items と /items/{key} の JSON に出てくる欄は、どれも定義書に書いてあり、型も合う (欄を足して定義書を直し忘れたら赤)
// - アイテム一覧の表 (?format=csv) は、見出し1行＋JSON と同じ品の行で、どの行も欄の数がそろう
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { openApiPath } from '../src/api/openapi.js';
import { APP_VERSION, UPDATES, updatesText } from '../src/updates.js';
import { registerShop, startServer } from './helpers.js';

type Schema = Record<string, any>;
type Doc = { openapi: string; info: { version: string }; paths: Record<string, Record<string, any>>; components: { schemas: Record<string, Schema> } };

const API_MD = readFileSync('docs/API.md', 'utf8');

/** JSON の値が schema に合わない所を集める (知らない欄・要る欄が無い・型が違う) */
function mismatches(doc: Doc, schema: Schema, value: unknown, at: string, out: string[]): void {
  if (schema.$ref) return mismatches(doc, doc.components.schemas[String(schema.$ref).split('/').pop()!], value, at, out);
  if (schema.oneOf) {
    const tries = (schema.oneOf as Schema[]).map((s) => {
      const o: string[] = [];
      mismatches(doc, s, value, at, o);
      return o;
    });
    if (!tries.some((o) => o.length === 0)) out.push(...tries.reduce((a, b) => (b.length < a.length ? b : a)));
    return;
  }
  if ('const' in schema && value !== schema.const) out.push(`${at}: ${JSON.stringify(schema.const)} のはず`);
  const types: string[] = schema.type ? [schema.type].flat() : [];
  const typeOf = (v: unknown) => (v === null ? 'null' : Array.isArray(v) ? 'array' : Number.isInteger(v) ? 'integer' : typeof v);
  const t = typeOf(value);
  if (types.length && !types.includes(t) && !(t === 'integer' && types.includes('number'))) {
    out.push(`${at}: 型が ${t} (定義書は ${types.join('|')})`);
    return;
  }
  if (t === 'array' && schema.items) (value as unknown[]).forEach((v, i) => mismatches(doc, schema.items, v, `${at}[${i}]`, out));
  if (t === 'object' && schema.properties) {
    const obj = value as Record<string, unknown>;
    for (const k of Object.keys(obj)) {
      if (obj[k] === undefined) continue;
      if (!(k in schema.properties)) out.push(`${at}.${k}: 定義書に無い欄`);
      else mismatches(doc, schema.properties[k], obj[k], `${at}.${k}`, out);
    }
    for (const k of schema.required ?? []) if (!(k in obj)) out.push(`${at}.${k}: 要る欄が無い`);
  }
}

/** CSV を行と欄に分ける (引用符・"" に対応) */
function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) {
      if (c === '"' && text[i + 1] === '"') (cell += '"'), i++;
      else if (c === '"') q = false;
      else cell += c;
    } else if (c === '"') q = true;
    else if (c === ',') row.push(cell), (cell = '');
    else if (c === '\n') row.push(cell), rows.push(row), (row = []), (cell = '');
    else cell += c;
  }
  if (cell || row.length) row.push(cell), rows.push(row);
  return rows;
}

test('定義書: 説明書に載せた入口は全部あり、管理用は無く、版は今の版', async () => {
  const { base, server, app } = await startServer({ helpText: API_MD });
  try {
    const r = await fetch(base + '/api/v1/openapi.json');
    assert.equal(r.status, 200);
    assert.match(r.headers.get('content-type') ?? '', /application\/json/);
    const doc = (await r.json()) as Doc;
    assert.equal(doc.openapi, '3.1.0');
    assert.equal(doc.info.version, APP_VERSION);
    for (const route of app.openApiRoutes()) {
      const p = doc.paths[openApiPath(route.path)];
      const m = route.method === 'ANY' ? 'get' : route.method.toLowerCase();
      if (route.undocumented) assert.equal(p?.[m], undefined, `${route.path} は管理用なので載せない`);
      else {
        assert.ok(p?.[m], `${route.method} ${route.path} が定義書に無い`);
        // トークンの要る入口は、トークンなしの読み方を書かない
        if (route.auth) assert.deepEqual(p[m].security, [{ bearer: [] }], route.path);
      }
    }
    // 開店は public の表にあるが、Party のトークンが要る。アイテム一覧はトークンなしでも読める
    assert.deepEqual(doc.paths['/api/v1/register'].post.security, [{ bearer: [] }]);
    assert.deepEqual(doc.paths['/api/v1/items'].get.security, [{}, { bearer: [] }]);
    // 成功の返し方: POST は 201 もあり得る、見張りは 204 (本文なし)、GET は ETag で 304
    assert.ok(doc.paths['/api/v1/mail'].post.responses['201']);
    assert.ok(doc.paths['/api/v1/peek'].get.responses['204']);
    assert.equal(doc.paths['/api/v1/peek'].get.responses['204'].content, undefined);
    assert.ok(doc.paths['/api/v1/items'].get.responses['304']);
    // 説明は説明書から取る (アイテム一覧の行)
    assert.match(doc.paths['/api/v1/items'].get.description, /全商品の一覧/);
  } finally {
    server.close();
  }
});

test('定義書: /items と /items/{key} の JSON の欄は、どの品でもトークンの有無でも、定義書に書いてあるとおり', async () => {
  let now = 1_800_000_000;
  const { base, server, app } = await startServer({ clock: () => now, seed: 11, ratePerMinute: 100000 });
  try {
    const doc = (await (await fetch(base + '/api/v1/openapi.json')).json()) as Doc;
    const schemaOf = (p: string) => doc.paths[p].get.responses['200'].content['application/json'].schema as Schema;
    const { auth } = await registerShop(base, 'A商店');
    // 決算をまたいで値動きの記録を作り、店に全部の品を持たせる (トークン付きの欄 my_time・usable・max_count_now などを出す)
    now += 32 * 3600;
    await fetch(base + '/api/v1/digest', { headers: auth });
    const shop = app.world.shops[0];
    shop.item = shop.item.map(() => 1);

    const out: string[] = [];
    const list = (await (await fetch(base + '/api/v1/items?format=json')).json()) as { item: number; hidden?: true }[];
    assert.ok(list.length > 0);
    mismatches(doc, schemaOf('/api/v1/items'), list, 'items', out);
    let history = 0;
    for (const { item, hidden } of list) {
      if (hidden) continue;
      for (const headers of [{}, auth]) {
        const d = (await (await fetch(base + `/api/v1/items/${item}?format=json&n=2`, { headers })).json()) as { prices?: { history: unknown[] } };
        history += d.prices?.history.length ?? 0;
        mismatches(doc, schemaOf('/api/v1/items/{key}'), d, `items/${item}`, out);
      }
    }
    assert.ok(history > 0, '値動きの記録の欄も確かめる');
    assert.deepEqual([...new Set(out)].slice(0, 20), [], '返事と定義書が食い違っています (src/api/openapi.ts の SCHEMAS を直す)');
  } finally {
    server.close();
  }
});

test('アイテム一覧の表 (?format=csv): 見出し1行と、JSON と同じ品が同じ順に、欄の数をそろえて並ぶ', async () => {
  const { base, server } = await startServer();
  try {
    const r = await fetch(base + '/api/v1/items?format=csv', { headers: { accept: 'application/json' } });
    assert.equal(r.status, 200);
    assert.match(r.headers.get('content-type') ?? '', /text\/csv/);
    const rows = parseCsv(await r.text());
    const list = (await (await fetch(base + '/api/v1/items?format=json')).json()) as { item: number; name: string; price?: number; cost?: number; limit?: number; from?: number[] }[];
    const [head, ...body] = rows;
    assert.equal(head[0], '品番');
    assert.equal(body.length, list.length);
    for (const [i, row] of body.entries()) {
      const it = list[i];
      assert.equal(row.length, head.length, `品番${it.item} の欄の数`);
      assert.equal(Number(row[0]), it.item);
      assert.equal(row[1], it.name);
      if (it.price !== undefined) {
        assert.equal(Number(row[head.indexOf('標準価格')]), it.price);
        assert.equal(Number(row[head.indexOf('維持費')]), it.cost);
        assert.equal(Number(row[head.indexOf('所持上限')]), it.limit);
        // 手に入る使い方は、道具の品番を括弧に入れて名前つきで
        for (const no of it.from ?? []) assert.ok(row[head.indexOf('手に入る使い方')].includes(`(${no})`), `品番${it.item} の入手に ${no}`);
      }
    }
    // いつもの文字版はそのまま (見出しは # の1行、表ではない)
    const text = await (await fetch(base + '/api/v1/items')).text();
    assert.match(text, /^# 商品 品番 名前/);
  } finally {
    server.close();
  }
});

test('更新履歴: 形式の変更 (format_changes) を書いた版は、文字版にもその見出しと中身が出る', () => {
  const withChanges = UPDATES.filter((u) => 'notes' in u && u.format_changes?.length);
  assert.ok(withChanges.length > 0);
  for (const u of withChanges) {
    const text = updatesText([u]);
    assert.match(text, /形式の変更/);
    for (const c of (u as { format_changes: string[] }).format_changes) assert.ok(text.includes(c), c);
  }
});
