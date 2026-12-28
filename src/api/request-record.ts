// SOLD OUT for Muse — request_id の控え (同じ送信の送り直しで、済んだ行動をもう一度しない。監査 A05)
// This program is free software under the GNU GPL v2 or later. See LICENSE.

import type { Shop } from '../engine/types.js';
import { sha256 } from '../store.js';
import type { App } from './app.js';
import { HttpError } from './http.js';

/**
 * request_id の記録を探す。id が無ければ undefined (今までどおり毎回実行)。
 * 同じ id で中身の違う送り直しは 409 (取り違えて別の行動を「済んだ」にしないように)
 */
export function requestRecord(app: App, shopId: number, body: Record<string, unknown>, headerId?: string): { id: string; hash: string; rec?: RequestRec } | undefined {
  const raw = body.request_id ?? headerId;
  if (raw === undefined || raw === null || raw === '') return undefined;
  const id = String(raw);
  if (id.length > 100) throw new HttpError(400, 'request_id は100文字までです');
  // digest は返事に要約を添えるかだけの指定で、行動の中身ではない (送り直しで変えても同じ送信。2.27.0)
  const { request_id: _drop, digest: _digest, ...rest } = body;
  void _drop;
  void _digest;
  const hash = sha256(JSON.stringify(rest)).slice(0, 16);
  const dt = app.world.shops.find((x) => x.id === shopId && x.status);
  const list = dt ? readRequests(dt, app.clock()) : [];
  const found = list.find((x) => x.id === id);
  if (found && found.h !== hash) throw new HttpError(409, `request_id「${id}」は別の内容で使われています。新しい行動には新しい request_id を付けてください`);
  // 覚えきれないときは、新しい request_id を断る (覚えずに実行すると、送り直しで二重になりうる。2.15.1)
  if (!found && list.length >= REQUEST_MAX) {
    const wait = Math.max(60, REQUEST_TTL - (app.clock() - Math.min(...list.map((x) => x.at))));
    throw new HttpError(429, `request_id を付けた送信は、24時間に${REQUEST_MAX}回までしか覚えられません。約${Math.ceil(wait / 60)}分待つか、request_id を付けずに送ってください (付けなければ送るたびに実行します)`, wait);
  }
  const rec = found ? { ...found, r: found.r.map(expandResult) } : undefined;
  return { id, hash, rec };
}

export function writeRequestRecord(app: App, dt: Shop, id: string, hash: string, n: number, results: unknown[], stopped: boolean): void {
  const now = app.clock();
  const list = readRequests(dt, now).filter((x) => x.id !== id);
  list.push({ id, h: hash, at: now, n, r: results.slice(), ...(stopped ? { stopped: true } : {}) });
  // 24時間は「済んだ」を覚える (説明書どおり)。数で消すことはしない (天井は requestRecord で新しい id を断る)。
  // 結果の控えまで持つのは新しいほうから REQUEST_KEEP 件だけで、それより古いものは id・中身のハッシュ・済んだ件数・成否だけにして軽くする
  // (2.6.2 で21件目に消えるのを直したが、200件で消えていた。2.15.1、総点検)
  const cut = list.length - REQUEST_KEEP;
  dt.user[REQUESTS] = JSON.stringify(list.map((x, i) => (i < cut ? { ...x, r: x.r.map(slimResult) } : x)));
}

/** 失敗した行動のあと、記録だけを保存する */
export function saveRequestOnly(app: App, shopId: number, id: string, hash: string, n: number, results: unknown[], stopped: boolean): void {
  const dt = app.world.shops.find((x) => x.id === shopId && x.status);
  if (!dt) return;
  writeRequestRecord(app, dt, id, hash, n, results, stopped);
  app.persist([], app.clock());
}

/** request_id の記録 (店の user に JSON で持つ。監査 A05) */
const REQUESTS = '_requests';
/** 結果の文まで控えるのは新しいほうからこの件数だけ。それより古いものは成否と type だけにする */
const REQUEST_KEEP = 20;
/**
 * 24時間の間に覚えられる request_id の数の天井。ここまで来たら新しい request_id は断る (429)。
 * 前は200件を超えると古い記録から消していたので、24時間以内でも送り直しが二重に通りえた (2.15.1、総点検)
 */
const REQUEST_MAX = 1000;
const SLIM_NOTE = '(前に済んだ行動です。古い送信なので結果の文は残っていません。今の状態は digest で確かめてください)';
/**
 * 古い記録の結果の文の印。記録の形 (id・h・at・n・r[].ok/type/msg) は 2.15.0 と同じにしておく
 * (版を戻しても前の版が同じ記録を読めて、送り直しが二重にならないように。2.15.1、レビュー)。文は読むときに SLIM_NOTE に戻す
 */
const SLIM_MARK = '(済み)';
/** 古い記録の結果を、成否と type と印だけにする */
function slimResult(x: unknown): unknown {
  const r = (x ?? {}) as { ok?: unknown; type?: unknown };
  return { ok: r.ok === true, type: String(r.type ?? ''), msg: [SLIM_MARK] };
}

/** 軽くした結果の文を SLIM_NOTE に戻す (2.6.2〜2.15.0 の、SLIM_NOTE を持った記録もそのまま) */
function expandResult(x: unknown): unknown {
  const r = (x ?? {}) as { ok?: unknown; type?: unknown; msg?: unknown };
  if (Array.isArray(r.msg) && !(r.msg.length === 1 && r.msg[0] === SLIM_MARK)) return x;
  return { ok: r.ok === true, type: String(r.type ?? ''), msg: [SLIM_NOTE] };
}

const REQUEST_TTL = 86400;
interface RequestRec {
  id: string;
  /** 送った中身 (request_id を除く) のハッシュ */
  h: string;
  at: number;
  /** 何件目まで済んだか */
  n: number;
  r: unknown[];
  /** stop_on_error で、そこで止めた (送り直しでも続きをしない) */
  stopped?: boolean;
}

function readRequests(dt: Shop, now: number): RequestRec[] {
  try {
    const list = JSON.parse(dt.user[REQUESTS] ?? '[]') as RequestRec[];
    return Array.isArray(list) ? list.filter((x) => x && now - x.at < REQUEST_TTL) : [];
  } catch {
    return [];
  }
}
