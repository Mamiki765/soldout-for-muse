// SOLD OUT for Muse — テストの共通の下ごしらえ (サーバーを立てる・開店する)。
// ファイル名が *.test.ts でないので、これ自体はテストとして走らない。
// This program is free software under the GNU GPL v2 or later. See LICENSE.

import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { resolve } from 'node:path';
import { App, type AppOptions } from '../src/api/app.js';
import { seededRng } from '../src/engine/rng.js';
import type { PartyVerifier } from '../src/api/party.js';
import { Store } from '../src/store.js';

/**
 * 偽の Muse Party。mct_ で始まるトークンなら通す (持ち主の番号は o- + トークン、名前はトークンの後ろ半分)。
 * 2.0.1 から開店は Party のトークンだけなので、テストの店もこれで開く
 */
export const fakePartyVerifier: PartyVerifier = async (token) =>
  token.startsWith('mct_') ? { ownerId: 'o-' + token.slice(4), name: token.slice(4).split('.').pop() || token } : undefined;

let tokenNo = 0;
/** テスト用の Party のトークン。毎回ちがう人。名前を渡すとそれが Party の名前になる */
export function partyToken(name = 'm'): string {
  return `mct_t${++tokenNo}.${name}`;
}

export interface StartOptions extends Partial<Omit<AppOptions, 'store' | 'rng'>> {
  /** 乱数の種 (既定 7) */
  seed?: number;
  store?: Store;
  /** App を作る前に store に手を入れる (管理トークン・見学用の鍵など) */
  prepare?: (store: Store) => void;
}

export interface Started {
  base: string;
  server: Server;
  app: App;
  store: Store;
}

/**
 * メモリの上の街でサーバーを立てる。既定は公開URL https://so.example・画像とソースはこのリポジトリ・help は 'HELP'。
 * 終わったら server.close() を呼ぶ
 */
export async function startServer(o: StartOptions = {}): Promise<Started> {
  const { seed = 7, store = new Store(':memory:'), prepare, ...rest } = o;
  prepare?.(store);
  const app = new App({
    publicUrl: 'https://so.example',
    imagesDir: resolve('public/images'),
    sourceDir: resolve('.'),
    helpText: 'HELP',
    partyVerifier: fakePartyVerifier,
    partyChecksPerMinute: 10000,
    ...rest,
    store,
    rng: seededRng(seed),
  });
  const server = createServer((req, res) => void app.handle(req, res));
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const { port } = server.address() as AddressInfo;
  return { base: `http://127.0.0.1:${port}`, server, app, store };
}

/** (偽の) Muse Party のトークンで開店して、トークンと Authorization ヘッダーを返す。name はログイン名と Party の名前 */
export async function registerShop(base: string, shopname: string, name = 'mute'): Promise<{ token: string; shopId: number; auth: Record<string, string> }> {
  const token = partyToken(name);
  const auth = { authorization: 'Bearer ' + token };
  const r = await fetch(base + '/api/v1/register?format=json', { method: 'POST', headers: auth, body: JSON.stringify({ name, shopname }) });
  if (r.status !== 201) throw new Error(`開店できません ${r.status} ${await r.text()}`);
  const j = (await r.json()) as { shop_id: number };
  return { token, shopId: j.shop_id, auth };
}

/**
 * 前の「招待コードで開店」の書き方のテストを、(偽の) Party のトークンでの開店に読み替える。
 * body の invite は捨てる。返事には、使った Party のトークンを token として入れて返す (JSON なら token 欄、文字なら token 行)
 */
export async function registerVia(url: string, body: Record<string, unknown>): Promise<Response> {
  const { invite: _invite, ...rest } = body;
  const token = partyToken(String(body.name ?? 'm'));
  const r = await fetch(url, { method: 'POST', headers: { authorization: 'Bearer ' + token }, body: JSON.stringify(rest) });
  let out = await r.text();
  if (r.status === 201 || r.status === 200) {
    try {
      const j = JSON.parse(out) as Record<string, unknown>;
      out = JSON.stringify({ ...j, token });
    } catch {
      out += `token ${token}\n`;
    }
  }
  return new Response(out, { status: r.status, headers: { 'content-type': r.headers.get('content-type') ?? 'text/plain' } });
}
