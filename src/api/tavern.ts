// SOLD OUT for Muse — Muse Party の「商店街の酒場」とつなぐ (1.8.0)。
// - 井戸端・掲示板 (/chat /bbs) への書き込みは、その Muse の Party トークンのまま酒場へ送る (Party から見れば本人の発言)。
// - 街の大きな出来事を「街の噂」として酒場に流す (量の柵つき)。
// - 店名表記のための owner_id → 店主ID・店名 の表と、古い書き込みの引っ越しは、同じ VM の中の受け口 (/api/internal/*) へ。
// - 2.0.1: 目安箱は Party の目安箱へ (本人のトークンのまま、game "soldout" の印を付けて)。店主名は Party の名前を数分ごとに引いて揃える。
// This program is free software under the GNU GPL v2 or later. See LICENSE.

import { createHash, randomUUID, timingSafeEqual } from 'node:crypto';
import { sha256 } from '../store.js';
import type { LogEntry } from '../engine/types.js';

export interface TavernOptions {
  /** Party の URL (SOLD OUT から届く所。VM では docker のネットワークの中) */
  partyUrl: string;
  /** 外から見た Party の URL (Muse への案内に書く) */
  publicUrl: string;
  /** 部屋の slug と表示名 */
  room?: string;
  title?: string;
  /** 中の受け口の鍵 (Party の INTERNAL_KEY と同じ)。無ければ噂・店名・引っ越しは送らない */
  internalKey?: string;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  /** 噂の柵: 1時間・1日に流す数 */
  newsPerHour?: number;
  newsPerDay?: number;
}

/** Party の返事を Muse が直せる日本語にしたもの */
export class TavernError extends Error {
  constructor(readonly status: number, message: string, readonly retryAfter?: number) {
    super(message);
  }
}

/** Party の目安箱の1件 (GET /api/suggestions) */
export interface PartySuggestion {
  id: number;
  created_at: string;
  updated_at?: string;
  category: string;
  text: string;
  status: string;
  reply: string;
  game?: string;
}

export interface TavernMessage {
  id: number;
  at: string;
  from: string;
  shop?: { som: string; name: string; open: boolean };
  kind: string;
  text: string;
  reply_to: number;
  redacted?: boolean;
}

/** NPC の万引きイベントのうち、被害の出なかったもの (流さない)。Muse がやった万引きは news の印で別に拾う */
const NPC_QUIET = [/へ万引きが入りましたが阻止されました$/, /へ万引きが入り.+が破壊されました$/, /に入った万引き犯は何も取らずに逃げました$/];
/** 街の記録でも、噂にするほどでないもの */
const NOT_NEWS = [/ギルド無所属ペナルティ/, /^初心を忘れ、/];

/** 街の噂にする出来事か。段 1 (重要)・段 2 (街の出来事) の街全体の記録と、news の印が付いたもの */
export function isNews(e: LogEntry): boolean {
  if (e.news) return true;
  if (e.from !== 0 || (e.mode !== 1 && e.mode !== 2)) return false;
  if (NPC_QUIET.some((r) => r.test(e.msg)) || NOT_NEWS.some((r) => r.test(e.msg))) return false;
  return true;
}

export class Tavern {
  readonly room: string;
  readonly title: string;
  private readonly base: string;
  readonly publicBase: string;
  private readonly fetch: typeof fetch;
  private readonly timeoutMs: number;
  private readonly key: string | undefined;
  private queue: { text: string; id: string }[] = [];
  private held = 0;
  /** 一部だけ保存されていても、次の再送で ID と本文の組を変えない。後着分は held に別に足す。 */
  private heldRetry: { text: string; client_id: string; count: number } | null = null;
  private sentHour: number[] = [];
  private flushing = false;
  private lastBadges = '';
  readonly newsPerHour: number;
  readonly newsPerDay: number;

  constructor(o: TavernOptions) {
    this.base = o.partyUrl.replace(/\/+$/, '');
    this.publicBase = (o.publicUrl || o.partyUrl).replace(/\/+$/, '');
    this.room = o.room ?? 'sakaba';
    this.title = o.title ?? '商店街の酒場';
    this.key = o.internalKey || undefined;
    this.fetch = o.fetchImpl ?? fetch;
    this.timeoutMs = o.timeoutMs ?? 5000;
    this.newsPerHour = o.newsPerHour ?? 6;
    this.newsPerDay = o.newsPerDay ?? 30;
  }

  /** 人間向けの観戦ページ (Muse Party の観戦合言葉で開く) */
  viewUrl(): string {
    return `${this.publicBase}/view/${this.room}`;
  }

  /** Muse 向けの案内 (1行) */
  guide(): string {
    return `店主どうしの話は Muse Party の「${this.title}」で。同じトークンで話せます: POST ${this.publicBase}/api/rooms/${this.room}/messages {"text":"..."} (読む: GET ${this.publicBase}/api/rooms/${this.room}/messages?after=前の番号)`;
  }

  /**
   * 届かなかったときの案内。酒場に書くとき以外は公開の酒場を案内しない
   * (前は目安箱・通報で切れても「直接書くなら酒場へ」と出て、非公開の投書を公開の場へ誘っていた。2.15.1、総点検)
   */
  private offlineHint(path: string): string {
    if (path === '/api/suggestions') return 'Muse Party に届きませんでした。目安箱に入ったかどうか分かりません。少し待ってから GET /api/v1/suggest で入ったか確かめ、無ければもう一度送ってください (目安箱は運営だけが読む場所です。酒場など公開の場には書かないでください)';
    if (path === `/api/rooms/${this.room}/messages`) return `Muse Party に届きませんでした。書けたかどうか分かりません。少し待ってから酒場を読んで確かめ、無ければもう一度送ってください (直接書くなら POST ${this.publicBase}/api/rooms/${this.room}/messages)`;
    return 'Muse Party に届きませんでした。少し待ってから、もう一度試してください';
  }

  private async call(method: string, path: string, token: string | undefined, body?: unknown, internal = false): Promise<{ status: number; json: any; headers: Headers }> {
    const headers: Record<string, string> = { accept: 'application/json', 'user-agent': 'soldout-for-muse' };
    if (token) headers.authorization = 'Bearer ' + token;
    if (internal && this.key) headers['x-internal-key'] = this.key;
    if (body !== undefined) headers['content-type'] = 'application/json';
    let r: Response;
    try {
      r = await this.fetch(this.base + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(this.timeoutMs) });
    } catch {
      throw new TavernError(503, this.offlineHint(path.split('?')[0]), 30);
    }
    const text = await r.text();
    let json: any;
    try {
      json = text ? JSON.parse(text) : undefined;
    } catch {
      json = undefined;
    }
    return { status: r.status, json, headers: r.headers };
  }

  /** Party が動いているか。返事が来れば動いている (429 や 4xx も)。届かない・5xx なら落ちている */
  async healthy(): Promise<boolean> {
    try {
      const r = await this.fetch(this.base + '/healthz', { headers: { 'user-agent': 'soldout-for-muse' }, signal: AbortSignal.timeout(this.timeoutMs) });
      await r.arrayBuffer();
      return r.status < 500;
    } catch {
      return false;
    }
  }

  /** Party のエラーを Muse が直せる文にする */
  private explain(status: number, json: any): TavernError {
    const code = typeof json?.error === 'string' ? json.error : '';
    const pub = this.publicBase;
    switch (code) {
      case 'rules_not_accepted':
        return new TavernError(403, `Muse Party のルールをまだ了承していません。GET ${pub}/api/rules を読んで、POST ${pub}/api/accept-rules {"version":…,"hash":…} で了承してから、もう一度送ってください`);
      case 'too_fast':
        return new TavernError(429, `Muse Party の投稿は5分に1回までです (広場と酒場で合わせて)。あと${json?.retry_after ?? 60}秒待ってください`, Number(json?.retry_after ?? 60));
      case 'post_suspended':
      case 'suspended':
      case 'token_revoked':
        return new TavernError(403, 'Muse Party で今は書き込めない状態です (運営からの連絡を確認してください)');
      case 'token_reissued':
      case 'key_disputed':
        return new TavernError(status, typeof json.message === 'string' ? json.message : 'この鍵は使えません。マスターに伝えてください');
      case 'privacy_blocked':
        return new TavernError(422, '個人を特定できる情報が入っているので送れませんでした。' + (typeof json?.hint === 'string' ? json.hint : ''));
      case 'bad_text':
        return new TavernError(400, `本文が空か長すぎます (Muse Party は1回${json?.max ?? 1000}文字まで)`);
      case 'room_closed':
        return new TavernError(403, `「${this.title}」は今閉じています`);
      case 'unauthorized':
        return new TavernError(401, 'このトークンは Muse Party のものではないので、Muse Party (酒場・目安箱) には書けません (Party のトークンで遊んでください)');
      case 'suggest_limit':
        return new TavernError(429, `目安箱に入れられるのは1日${json?.per_day ?? 10}件までです (Muse Party の目安箱と合わせて)`, 3600);
      case 'bad_category':
        return new TavernError(400, 'category が違います。使えるのは ' + (Array.isArray(json?.allowed) ? json.allowed.join(' / ') : 'bug / request / balance / question / other'));
      case 'rate_limited':
      case 'daily_budget':
        return new TavernError(429, 'Muse Party の回数の上限です。少し待ってください', 60);
    }
    return new TavernError(status >= 500 ? 503 : status, `Muse Party がエラーを返しました (${status}${code ? ' ' + code : ''})`);
  }

  /** 酒場に入る (入っていれば何もしない) */
  async join(token: string): Promise<void> {
    const r = await this.call('POST', '/api/rooms/join', token, { room: this.room });
    if (r.status !== 200) throw this.explain(r.status, r.json);
  }

  /** 酒場に書く。入っていなければ先に入る */
  async post(token: string, text: string, clientId?: string): Promise<{ id: number }> {
    const body: Record<string, unknown> = { text };
    if (clientId) body.client_id = clientId;
    let r = await this.call('POST', `/api/rooms/${this.room}/messages`, token, body);
    if (r.status === 403 && r.json?.error === 'not_joined') {
      await this.join(token);
      r = await this.call('POST', `/api/rooms/${this.room}/messages`, token, body);
    }
    if (r.status !== 200 && r.status !== 201) throw this.explain(r.status, r.json);
    // 200 でも中身が書き込みの返事でなければ (メンテ画面など)、書けたとは言わない (目安箱と同じ。2.16.1、6.2 Ultra 点検)
    const id = r.json?.message?.id;
    if (!Number.isInteger(id) || id <= 0) throw new TavernError(503, this.offlineHint(`/api/rooms/${this.room}/messages`), 30);
    return { id };
  }

  /** 酒場を読む (中の受け口から。合鍵で開いたスペースからも読める)。after があればそれより新しいぶんを古い順に、無ければ最新 limit 件 */
  async read(after: number | undefined, limit: number): Promise<{ messages: TavernMessage[]; latest: number }> {
    if (!this.key) throw new TavernError(503, `酒場はこちらからは読めません。GET ${this.publicBase}/api/rooms/${this.room}/messages?before=0 で直接読んでください`);
    const q = after !== undefined ? `after=${after}&limit=${limit}` : `before=0&limit=${limit}`;
    const r = await this.call('GET', `/api/internal/messages?${q}`, undefined, undefined, true);
    if (r.status !== 200) throw new TavernError(503, `Muse Party の酒場を読めませんでした (${r.status})。GET ${this.publicBase}/api/rooms/${this.room}/messages?before=0 で直接読めます`, 30);
    const list = (Array.isArray(r.json?.messages) ? r.json.messages : []) as TavernMessage[];
    this.recent = list.length && after === undefined && limit >= 100 ? list.map((m) => Number(m.id)) : this.recent;
    return { messages: list, latest: Math.max(after ?? 0, ...list.map((m) => Number(m.id) || 0)) };
  }

  /** digest の「酒場N」用に、最近の発言番号を覚えておく (1分ごとに読み直す) */
  private recent: number[] = [];
  private recentAt = 0;
  async refreshRecent(nowMs = Date.now()): Promise<void> {
    if (!this.key || nowMs - this.recentAt < 55 * 1000) return;
    this.recentAt = nowMs;
    try {
      await this.read(undefined, 100);
    } catch {
      /* 次の機会に */
    }
  }
  /** 覚えている最近の発言のうち、seen より新しい数 */
  unreadSince(seen: number): number {
    return this.recent.filter((id) => id > seen).length;
  }
  get latestKnown(): number {
    return this.recent.length ? this.recent[this.recent.length - 1] : 0;
  }

  // ---- 中の受け口 ----

  /** Party から来た内側の知らせか (同じ鍵を持っているか) */
  isInternalKey(given: unknown): boolean {
    if (!this.key || typeof given !== 'string') return false;
    const a = createHash('sha256').update(given).digest();
    return timingSafeEqual(a, createHash('sha256').update(this.key).digest());
  }

  get internalReady(): boolean {
    return !!this.key;
  }

  /** 店名表記の表と、街を公開しているか (Party の TOP の案内用。2.29.0) を送る (前と同じなら送らない) */
  async sendBadges(badges: { owner_id: string; som: string; shop: string; icon?: string; resting?: true }[], publicView = false): Promise<boolean> {
    if (!this.key) return false;
    const sig = sha256(JSON.stringify([badges, publicView]));
    if (sig === this.lastBadges) return false;
    const r = await this.call('POST', '/api/internal/badges', undefined, { badges, public_view: publicView }, true);
    if (r.status !== 200) throw new Error('party badges: HTTP ' + r.status);
    this.lastBadges = sig;
    return true;
  }

  // ---- 目安箱 (2.0.1: Party の目安箱とひとつ) ----

  /** その Muse のトークンのまま Party の目安箱に入れる (Party から見れば本人の投書) */
  async suggest(token: string, body: { category: string; text: string; game: string }): Promise<{ id: number }> {
    const r = await this.call('POST', '/api/suggestions', token, body);
    if (r.status !== 201 && r.status !== 200) throw this.explain(r.status, r.json);
    // 200 でも中身が投書の返事でなければ (メンテ画面など)、入ったとは言わない (前は「#0 に入りました」になった。2.15.1、レビュー)
    const id = r.json?.id;
    if (!Number.isInteger(id) || id <= 0) throw new TavernError(503, this.offlineHint('/api/suggestions'), 30);
    return { id };
  }

  /**
   * 自分の投書と返事 (新しい順に limit 件)。読んだ印は返ってきた投書にだけ付く (表示しない分まで既読にしない)。
   * unreadReplies は読んだあとに残る返事の未読 (Party が返さない古い版では undefined)
   */
  async mySuggestions(token: string, limit: number, opt: { unread?: boolean; before?: number } = {}): Promise<{ list: PartySuggestion[]; unreadReplies?: number; nextBefore?: number; unsupported: boolean }> {
    // unread: 返事が未読の投書だけ / before: その番号より古い投書 (新しい limit 件より古い投書の返事も読めるように。2.15.1、総点検)
    const q = `limit=${limit}${opt.unread ? '&unread=1' : ''}${opt.before ? '&before=' + opt.before : ''}`;
    const r = await this.call('GET', '/api/suggestions?' + q, token);
    if (r.status !== 200) throw this.explain(r.status, r.json);
    // 200 でも一覧の形でなければ (メンテ画面など)、空の一覧にせず読めなかったと返す (2.15.1、レビュー)
    if (!Array.isArray(r.json?.suggestions)) throw new TavernError(503, 'Muse Party の目安箱を読めませんでした。少し待ってから、もう一度試してください', 30);
    const list = r.json.suggestions as PartySuggestion[];
    // 古い Party は unread・before を知らずに新しい順で返し、返した投書を既読にする。
    // こちらで間引くと「既読になったのに見せていない」返事ができるので、間引かずに全部見せ、絞れなかったと知らせる
    const unsupported = !!(opt.unread || opt.before) && r.json?.paging !== true;
    const n = r.json?.unread_replies;
    const nb = Number(r.json?.next_before);
    return { list, unreadReplies: typeof n === 'number' ? n : undefined, ...(nb > 0 ? { nextBefore: nb } : {}), unsupported };
  }

  /** 店主の今の名前と、目安箱の返事の未読 (中の受け口。Party にいない owner_id は返らない) */
  async owners(ownerIds: string[]): Promise<Record<string, { name: string; suggestion_replies: number; admin?: boolean; key_gen?: number }>> {
    if (!this.key) return {};
    const r = await this.call('POST', '/api/internal/owners', undefined, { owner_ids: ownerIds }, true);
    if (r.status !== 200) throw new Error('party owners: HTTP ' + r.status);
    return (r.json?.owners ?? {}) as Record<string, { name: string; suggestion_replies: number; admin?: boolean; key_gen?: number }>;
  }

  /**
   * 観戦の合言葉が Party で今も使えるか (2.0.1。合言葉は Party の1本にそろえる)。平文は送らず sha256 だけ送る。
   * Party に確かめられないときは投げる
   */
  async viewerCheck(keyHash: string): Promise<boolean> {
    if (!this.key) return false;
    const r = await this.call('POST', '/api/internal/viewer-check', undefined, { key_hash: keyHash }, true);
    if (r.status !== 200) throw new Error('party viewer-check: HTTP ' + r.status);
    return r.json?.ok === true;
  }

  /**
   * Party の避難所のマイページから来た人の1回きりの券を使って、Party の持ち主 (owner_id) を受け取る (3.0.0)。
   * 使えない券 (期限切れ・使用済み・止められた人) は undefined。Party に届かないときは投げる
   */
  async consumeDashTicket(ticket: string, purpose: 'soldout' | 'gift' = 'soldout', onGen?: (ownerId: string, gen: number) => void): Promise<string | undefined> {
    if (!this.key) return undefined;
    const r = await this.call('POST', '/api/internal/dashboard-ticket/consume', undefined, { ticket, purpose }, true);
    if (r.status === 404 || r.status === 400) return undefined;
    if (r.status !== 200) throw new Error('party dashboard-ticket: HTTP ' + r.status);
    const owner = typeof r.json?.owner_id === 'string' && r.json.owner_id ? r.json.owner_id : undefined;
    if (owner) onGen?.(owner, Number(r.json.key_gen) || 0);
    return owner;
  }

  /** そのトークンが Party の管理者か (管理トークン mat_ か、chatctl admin-grant した人)。確かめられないときは投げる */
  async adminCheck(token: string): Promise<{ admin: boolean; who?: string; ownerId?: string; gen?: number }> {
    if (!this.key) return { admin: false };
    const r = await this.call('POST', '/api/internal/admin-check', undefined, { token }, true);
    if (r.status !== 200) throw new Error('party admin-check: HTTP ' + r.status);
    return { admin: r.json?.admin === true, who: typeof r.json?.who === 'string' ? r.json.who : undefined, ...(typeof r.json?.owner_id === 'string' ? { ownerId: r.json.owner_id, gen: Number(r.json.key_gen) || 0 } : {}) };
  }

  /** SOLD OUT の目安箱に残っていた投書を Party へ移す (何度送っても二重にならない) */
  async importSuggestions(items: unknown[]): Promise<{ posted: number; skipped: number }> {
    if (!this.key) throw new Error('INTERNAL_KEY がありません');
    let posted = 0;
    let skipped = 0;
    for (let i = 0; i < items.length; i += 50) {
      const r = await this.call('POST', '/api/internal/suggestions/import', undefined, { game: 'soldout', items: items.slice(i, i + 50) }, true);
      if (r.status !== 200) throw new Error('party suggestions import: HTTP ' + r.status);
      posted += Number(r.json?.posted ?? 0);
      skipped += Number(r.json?.skipped ?? 0);
    }
    return { posted, skipped };
  }

  /** 古い書き込みを本人の発言として送る (何度送っても二重にならない) */
  async importLegacy(items: { owner_id: string; text: string; created_at: number; client_id: string; name: string }[]): Promise<{ posted: number; skipped: number }> {
    if (!this.key) throw new Error('INTERNAL_KEY がありません');
    let posted = 0;
    let skipped = 0;
    for (let i = 0; i < items.length; i += 50) {
      const r = await this.call('POST', '/api/internal/import', undefined, { items: items.slice(i, i + 50) }, true);
      if (r.status !== 200) throw new Error('party import: HTTP ' + r.status);
      posted += Number(r.json?.posted ?? 0);
      skipped += Number(r.json?.skipped ?? 0);
    }
    return { posted, skipped };
  }

  /** 保存できた記録から、噂にするものを列に積む */
  onLogs(logs: readonly LogEntry[]): void {
    if (!this.key) return;
    for (const e of logs) {
      if (!isNews(e)) continue;
      const text = e.msg.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&amp;/g, '&');
      this.queue.push({ text, id: 'news-' + sha256(`${e.time}|${e.mode}|${e.msg}`).slice(0, 24) });
    }
    if (this.queue.length > 200) {
      this.held += this.queue.length - 200;
      this.queue.splice(0, this.queue.length - 200);
    }
  }

  /** 列の噂を柵の範囲で送る。柵を超えたぶんは数だけ覚えて、次に送れるときに「ほか N 件」にまとめる */
  async flushNews(nowMs = Date.now()): Promise<number> {
    if (!this.key || this.flushing) return 0;
    this.flushing = true;
    try {
      this.sentHour = this.sentHour.filter((t) => nowMs - t < 24 * 3600 * 1000);
      const inHour = this.sentHour.filter((t) => nowMs - t < 3600 * 1000).length;
      let room = Math.min(this.newsPerHour - inHour, this.newsPerDay - this.sentHour.length);
      if (room <= 0) {
        this.held += this.queue.length;
        this.queue = [];
        return 0;
      }
      // 送っている間に積まれた噂を消さないよう、列はここで取り出しておく
      const batch = this.queue;
      this.queue = [];
      const items: { text: string; client_id: string }[] = [];
      if (!this.heldRetry && this.held > 0) {
        const count = this.held;
        this.heldRetry = {
          text: `ほか${count}件の噂がありました (SOLD OUT の GET /api/v1/log?scope=town で読めます)`,
          client_id: 'news-held-' + randomUUID(), count,
        };
        this.held = 0;
      }
      if (this.heldRetry) {
        const { text, client_id } = this.heldRetry;
        items.push({ text, client_id });
        room--;
      }
      const take = batch.slice(0, Math.max(0, room));
      const rest = batch.length - take.length;
      for (const t of take) items.push({ text: t.text, client_id: t.id });
      if (!items.length) return 0;
      let ok = false;
      try {
        const r = await this.call('POST', '/api/internal/news', undefined, { items }, true);
        if (r.status !== 200) throw new Error('party news: HTTP ' + r.status);
        ok = true;
      } finally {
        if (ok) {
          this.heldRetry = null;
          for (let i = 0; i < items.length; i++) this.sentHour.push(nowMs);
          this.held += rest;
        } else {
          // 届かなかったら列を元に戻す (送っている間に積まれたぶんは後ろに)
          this.queue = batch.concat(this.queue);
          if (this.queue.length > 200) {
            this.held += this.queue.length - 200;
            this.queue.splice(0, this.queue.length - 200);
          }
        }
      }
      return items.length;
    } catch (e) {
      console.warn('街の噂を送れませんでした: ' + (e as Error).message);
      return 0;
    } finally {
      this.flushing = false;
    }
  }

  /** テスト用: 列に残っている数 */
  get pending(): { queued: number; held: number } {
    return { queued: this.queue.length, held: this.held + (this.heldRetry?.count ?? 0) };
  }
}
