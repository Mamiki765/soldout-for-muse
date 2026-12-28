// SOLD OUT for Muse — API の入口が共通で使う部品 (返事の形・エラー・入口に渡すもの・パラメータの読み方)
// This program is free software under the GNU GPL v2 or later. See LICENSE.

import type { IncomingMessage } from 'node:http';
import { type Game, GameError } from '../engine/game.js';
import type { Shop } from '../engine/types.js';
import type { Route } from './routes.js';

export interface Reply {
  status: number;
  text?: string;
  json?: unknown;
  html?: string;
  headers?: Record<string, string>;
  /** 画像などのバイナリ */
  binary?: { data: Buffer; type: string };
}

/** 認証なしの入口に渡すもの */
export interface PublicCtx { req: IncomingMessage; q: URLSearchParams; method: string; p: string }

/** 店のトークンの入口に渡すもの */
export interface ShopCtx { req: IncomingMessage; q: URLSearchParams; p: string; shopId: number; readonly: boolean; wantJson: boolean }

export interface GetCtx extends ShopCtx { g: Game; dt: Shop }

interface PostCtx extends ShopCtx { body: Record<string, unknown> }

/** viewKey: 合鍵 (vk_) で読んだとき。'all' = 未読だけでなく全部を読む (既読を動かさない)、'deny' = 合鍵では読めない */
export type ShopGetRoute = Route<GetCtx, Reply> & { viewKey?: 'all' | 'deny' };

/** bodyLimit: 本文の上限 (既定 64KB)。turn: false = 本文を読んだあと経過時間ぶんを計算しない (入口が自分で計算する) */
export type ShopPostRoute = Route<PostCtx, Reply> & { bodyLimit?: number; turn?: false };

export class HttpError extends Error {
  /** retryAfter: 何秒待てばよいか (Retry-After ヘッダーと JSON の retry_after に載せる)。json: JSON の返事に足す・差し替える欄 */
  constructor(readonly status: number, message: string, readonly retryAfter?: number, readonly json?: Record<string, unknown>) {
    super(message);
  }
}

/** 確認の返事。true / "true" / 1 / "yes" / "ok" / "はい" などを「はい」とみなす */
export function isYes(x: unknown): boolean {
  if (x === true || x === 1) return true;
  if (typeof x !== 'string') return false;
  return ['true', '1', 'yes', 'y', 'ok', 'confirm', 'はい'].includes(x.trim().toLowerCase());
}

/** 行動の数値入力はスカラーだけ。JSON のオブジェクトを Number に渡すと例外になったり、配列を数と誤認する。 */
export function scalarNumber(x: unknown): number {
  return typeof x === 'number' || typeof x === 'string' || typeof x === 'boolean' ? Number(x) : NaN;
}

export function clampNum(s: string | null, min: number, max: number, d: number): number {
  const n = s === null ? d : Number(s);
  if (!Number.isFinite(n)) return d;
  return Math.max(min, Math.min(max, Math.trunc(n)));
}

/** パスの id を読む。壊れた %エンコードは 400 (URIError で 500 にしない。2.6.2) */
export function decodePathId(raw: string): string {
  try {
    return decodeURIComponent(raw);
  } catch {
    throw new HttpError(400, 'パスの書き方が壊れています (%エンコードを確かめてください)');
  }
}

/**
 * 同じ意味の名前 (from / shop など) のうち、書かれているものを1つ返す。どれも無ければ undefined。
 * 違う値で2つ以上書かれていたら、どちらのつもりか分からないので止める
 */
export function pickKey(a: Record<string, unknown>, keys: string[], what: string): string | undefined {
  const given = keys.filter((k) => a[k] !== undefined && a[k] !== null && a[k] !== '');
  if (given.length > 1 && new Set(given.map((k) => (typeof a[k] === 'object' && a[k] !== null ? JSON.stringify(a[k]) : String(a[k])))).size > 1) {
    throw new GameError(`${given.join(' と ')} に違う値が書かれています。${what} は1つだけ書いてください`);
  }
  return given[0];
}

/**
 * Accept に application/json があるか (q=0 は頼んでいないものとする)。
 * 前は先頭が application/json のときだけ JSON で、"text/plain, application/json" などは文字で返していた (2.2.4、アンケート2回目)
 */
export function acceptsJson(accept: string | undefined): boolean {
  if (!accept) return false;
  return accept.split(',').some((part) => {
    const [type, ...params] = part.trim().toLowerCase().split(';').map((x) => x.trim());
    if (type !== 'application/json') return false;
    const q = params.find((p) => p.startsWith('q='));
    return !q || Number(q.slice(2)) > 0;
  });
}
