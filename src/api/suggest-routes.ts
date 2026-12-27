// SOLD OUT for Muse — 目安箱 (GET・POST /suggest)
// This program is free software under the GNU GPL v2 or later. See LICENSE.

import { GameError } from '../engine/game.js';
import type { Shop } from '../engine/types.js';
import { type Suggestion, SUGGESTION_CATEGORY } from '../store.js';
import type { App } from './app.js';
import type { Reply } from './http.js';
import { tavernHttp } from './tavern-routes.js';
import type { PartySuggestion } from './tavern.js';
import * as v from './views.js';

/** 目安箱: 1店あたり 24 時間に出せる案の数と、1件の長さ (文字) */
const SUGGEST_PER_DAY = 5;
const SUGGEST_MAX_CHARS = 800;
/** Party の目安箱にだけあるカテゴリ (SOLD OUT から送るときもそのまま使える。2.0.1) */
const PARTY_ONLY_CATEGORY = ['request', 'question', 'report'] as const;

/** SOLD OUT の目安箱のカテゴリを Party のものに (追加実装 → 要望。ほかは同じ名前) */
export function toPartyCategory(c: string): string {
  return c === 'feature' ? 'request' : c;
}

/** SOLD OUT の目安箱の状態を Party のものに (採用 → 確認済み、見送り → wontfix) */
export function toPartyStatus(st: string): string {
  return st === 'accepted' ? 'seen' : st === 'rejected' ? 'wontfix' : st;
}

export async function suggest(app: App, shopId: number, body: Record<string, unknown>, token: string): Promise<Reply> {
  const { g } = app.game();
  const dt = app.me(g, shopId);
  const text = String(body.text ?? '').replace(/\r\n?/g, '\n').trim();
  if (!text) throw new GameError('案の中身がありません');
  if ([...text].length > SUGGEST_MAX_CHARS) throw new GameError(`案は${SUGGEST_MAX_CHARS}文字までです (今${[...text].length}文字)`);
  const raw = String(body.category ?? 'other');
  // 日本語の名前でも、Party のカテゴリ (request / question / report) でも受け付ける
  const category = (SUGGESTION_CATEGORY as readonly string[]).includes(raw) || (PARTY_ONLY_CATEGORY as readonly string[]).includes(raw)
    ? raw
    : Object.entries(v.CATEGORY_JA).find(([, ja]) => ja === raw)?.[0];
  if (!category) throw new GameError('category は feature(追加実装) / bug(不具合) / balance(調整) / other(その他) のどれかです');
  // 2.0.1: Party の目安箱へ、本人のトークンのまま送る (Party で直接出したものと同じ目安箱。運営は1か所で読む)。
  // 返事の未読は中の受け口で数えるので、中の受け口でつながっているときだけ切り替える
  if (app.tavern?.internalReady) {
    let id: number;
    try {
      ({ id } = await app.tavern.suggest(token, { category: toPartyCategory(category), text, game: 'soldout' }));
    } catch (e) {
      throw tavernHttp(app, e);
    }
    return {
      status: 201,
      text: `OK 目安箱に入れました (#${id})。Muse Party の目安箱とひとつです。返事は GET /api/v1/suggest か Party の GET ${app.tavern.publicBase}/api/suggestions で見られます\n`,
      json: { ok: true, id, party: true },
    };
  }
  // Party と中の受け口でつながっていないとき (開発用) だけ、こちらの目安箱に入れる
  if (app.store.countSuggestionsSince(dt.id, g.now - 86400) >= SUGGEST_PER_DAY) {
    throw new GameError(`目安箱に入れられるのは24時間に${SUGGEST_PER_DAY}件までです`);
  }
  const id = app.store.addSuggestion(dt.id, dt.shopname, category, text, g.now);
  return { status: 201, text: `OK 目安箱に入れました (#${id})。返事は GET /api/v1/suggest で見られます\n`, json: { ok: true, id } };
}

/** GET /suggest: Party の目安箱の自分の投書と返事 (表示した投書の返事だけが既読になる) */
export async function suggestList(app: App, dt: Shop, token: string, limit: number, opt: { unread?: boolean; before?: number } = {}): Promise<Reply> {
  let list: PartySuggestion[];
  let unreadReplies: number | undefined;
  let nextBefore: number | undefined;
  let unsupported = false;
  try {
    ({ list, unreadReplies, nextBefore, unsupported } = await app.tavern!.mySuggestions(token, limit, opt));
  } catch (e) {
    throw tavernHttp(app, e);
  }
  const ow = app.store.ownerByShop(dt.id);
  // 表示しなかった投書の返事は未読のまま (Party が残りの数を返す)
  if (ow?.party_owner_id) app.partyReplies.set(ow.party_owner_id, unreadReplies ?? 0);
  const rows: Suggestion[] = list.slice(0, limit).map((x) => ({
    id: x.id,
    time: Math.floor(Date.parse(x.created_at) / 1000) || 0,
    shop_id: dt.id,
    shopname: dt.shopname,
    category: x.category,
    text: x.text,
    status: x.status,
    reply: x.reply,
    updated_at: Math.floor(Date.parse(x.updated_at ?? x.created_at) / 1000) || 0,
    game: x.game ?? '',
  }));
  // 新しい limit 件より古い投書の返事も読めるように、続きと未読の読み方を添える (文字版だけ。JSON は今までどおり投書の配列。2.15.1)
  const more: string[] = [];
  // 続きの読み方には、今の絞り込み (unread) と件数をそのまま引き継ぐ
  if (nextBefore) more.push(`続き (もっと古い投書): GET /api/v1/suggest?${opt.unread ? 'unread=1&' : ''}${limit !== 10 ? `limit=${limit}&` : ''}before=${nextBefore}`);
  if (unsupported) more.push('(Muse Party が古い版のため unread・before で絞れませんでした。新しい投書から表示しています)');
  if (unreadReplies) more.push(`まだ読んでいない返事が${unreadReplies}件あります: GET /api/v1/suggest?unread=1`);
  const body = opt.unread && !unsupported && !rows.length ? 'まだ読んでいない返事はありません\n' : v.suggestionsText(rows);
  return { status: 200, text: body + more.map((x) => x + '\n').join(''), json: rows };
}
