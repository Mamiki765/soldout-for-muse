// SOLD OUT for Muse — Muse Party のトークンでそのまま遊べるようにする。
// Party の GET /api/me にトークンを見せて「誰か」(owner_id) を確かめ、しばらく覚えておく。
// データベースは Party と別々のまま。こちらは「owner_id = どのお店」の対応だけを持つ。
// This program is free software under the GNU GPL v2 or later. See LICENSE.

import { sha256 } from '../store.js';

export interface PartyWho {
  ownerId: string;
  name: string;
  /** 鍵の世代 (Party で鍵が変わるたびに増える)。古い Party には無い */
  gen?: number;
}

/** 普段の操作の期限は最後の成功照会から1時間。照会待ちや本文受信中も延びない。 */
export const PARTY_STALE_MS = 60 * 60 * 1000;
export function keyAgeValid(checkedAt: number, now: number, limit = PARTY_STALE_MS): boolean {
  const age = now - checkedAt;
  return age >= 0 && age < limit;
}

/** 認証時刻と区切りも通信側へ渡し、本文・ファイルの受信後に確かめる。Party の返事の形とは別。 */
export interface CheckedPartyWho extends PartyWho {
  checkedAt: number;
  epoch: number;
}
function checked(who: PartyWho | undefined, checkedAt: number, epoch: number): CheckedPartyWho | undefined {
  return who && { ...who, checkedAt, epoch };
}

/** 古い鍵への知らせ (作り直された・止めてある)。Muse が読めるよう、Party の返事をそのまま渡す */
export class PartyKeyNotice extends Error {
  constructor(readonly status: number, readonly body: Record<string, unknown>) {
    super('party: ' + String(body.error));
  }
}

/** Party の答えが、知らされた鍵の世代より古い。その鍵だけの話なので、Party の不調とは数えない */
class PartyStale extends Error {
  constructor() {
    super('party: 鍵の世代が古い');
  }
}

/** Party の返事が、古い鍵への知らせか */
export function isKeyNotice(j: unknown): j is Record<string, unknown> {
  const code = (j as { error?: unknown } | undefined | null)?.error;
  return code === 'token_reissued' || code === 'key_disputed';
}

/** Party がこのトークンの人を止めている (一時停止・失効)。トークン自体は本物 */
export class PartyBlocked extends Error {
  constructor(readonly reason: string) {
    super('party: ' + reason);
  }
}

/** トークンを確かめる関数。正しくなければ undefined、止められていれば PartyBlocked、Party に届かなければ例外 */
export type PartyVerifier = (token: string) => Promise<PartyWho | undefined>;

export function httpPartyVerifier(baseUrl: string, timeoutMs = 5000): PartyVerifier {
  const base = baseUrl.replace(/\/$/, '');
  return async (token) => {
    const r = await fetch(base + '/api/me', {
      headers: { authorization: 'Bearer ' + token, accept: 'application/json', 'user-agent': 'soldout-for-muse' },
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (r.status === 401) {
      const j: unknown = await r.json().catch(() => undefined);
      if (isKeyNotice(j)) throw new PartyKeyNotice(401, j);
      return undefined;
    }
    if (r.status === 403) {
      // Party の 403 は JSON の {"error": "suspended" | "token_revoked"}。JSON でない 403 (Cloudflare の遮断など) は
      // 「トークンが違う」と取り違えないよう、届かなかった扱いにする
      const j: unknown = await r.json().catch(() => undefined);
      if (isKeyNotice(j)) throw new PartyKeyNotice(403, j);
      const code = (j as { error?: unknown } | undefined | null)?.error;
      if (typeof code === 'string') throw new PartyBlocked(code);
      throw new Error('party: HTTP 403 (JSON でない返事)');
    }
    if (!r.ok) throw new Error('party: HTTP ' + r.status);
    const j = (await r.json()) as { owner_id?: unknown; name?: unknown; key_gen?: unknown };
    if (typeof j.owner_id !== 'string' || !j.owner_id) throw new Error('party: owner_id がありません (Party が古い可能性)');
    return { ownerId: j.owner_id, name: typeof j.name === 'string' ? j.name : '', gen: typeof j.key_gen === 'number' ? j.key_gen : 0 };
  };
}

/** 正しいと確かめられた鍵の記録 (鍵はハッシュだけ)。再起動しても、Party に届かない間に営業を続けられるように残す */
export interface SeenKeys {
  load(hash: string): { who: PartyWho; checkedAt: number } | undefined;
  save(hash: string, who: PartyWho, checkedAt: number): void;
  drop(hash: string): void;
}

/** Party が長く落ちたときの非常モード (party-outage.ts) */
export interface PartyEmergency {
  /** いま非常モードか */
  active(now: number): boolean;
  /** 非常モードで、checkedAt に最後に確かめられた鍵を通してよいか */
  covers(checkedAt: number, now: number): boolean;
  /** 最後に非常モードから戻った時刻。これより前の確認結果は使わない */
  readonly recoveredAt: number;
}

/** 覚えている結果。checkedAt は、その答えをもらった照会を始めた時刻。seq は照会の番号 (前の起動の記録は 0) */
interface Known {
  who: PartyWho | undefined;
  until: number;
  checkedAt: number;
  seq: number;
}

/** Party への照会1回。いつ・どの区切り (最後に非常モードから戻った時刻) で始めたかを持つ */
interface Inquiry {
  answer: Promise<PartyWho | undefined>;
  startedAt: number;
  epoch: number;
  seq: number;
}

/** 確かめ方。usual = ふだん、strict = 管理 API、fresh = やり直せない操作 */
export type WhoMode = 'usual' | 'strict' | 'fresh';

/**
 * 確かめた結果を覚えておく。正しいトークンは長め、正しくないものは短め。
 * どんなときも、Party で最後に確かめられた時刻から staleMs (1時間) を超えて通さない (盗まれた鍵で長く商売を続けられないように)。
 * その前 (okTtl の6〜10割のどこか。店ごとに散らす) に聞き直し、Party に確かめられない (落ちている・混んでいる) 間だけ、残りの時間を前の結果で通す。
 * 管理 API (strict) は聞き直す時刻を過ぎた結果では通さない (停止・失効が反映されないまま管理できないように。監査 B01)。
 * やり直せない操作 (fresh) は、覚えている結果を使わず、毎回 Party に聞く。
 * 例外は、Party が長く落ちたときの非常モード (party-outage.ts)。落ちる前に確かめた鍵を、ふだんの操作 (usual) だけ通す。
 * strict と fresh は、鍵の確認だけ応答していても断る。戻ったあとは、戻る前の結果も、戻る前に始めた照会の答えも使わず、次に来たときに聞き直す
 */
export class PartyAuth {
  private cache = new Map<string, Known>();
  /** いま聞いている途中のもの。同じトークンの通信が重なっても、聞くのは1回にする */
  private asking = new Map<string, Inquiry>();
  private seq = 0;
  /** Party に届かなかったら、この時刻まで聞きに行かない (不調のあいだ毎回待たせない・追い打ちしない) */
  private downUntil = 0;

  constructor(
    private readonly verify: PartyVerifier,
    private readonly okTtl = 50 * 60 * 1000,
    private readonly ngTtl = 60 * 1000,
    /**
     * 聞きに行く直前に呼ぶ (全体の回数を数える。上限なら例外を投げる)。known は、前に正しいと確かめたことのあるトークンか。
     * でたらめなトークンがたくさん来ても、続けている店の聞き直しが巻き込まれないよう、別々に数えるため
     */
    private readonly beforeFetch?: (known: boolean) => void,
    private readonly downMs = 20 * 1000,
    private readonly staleMs = PARTY_STALE_MS,
    /** Party から知らされた鍵の世代 (持ち主ごと)。これより古い確認結果は、覚えていても・遅れて届いても使わない */
    private readonly minGen: (ownerId: string) => number = () => 0,
    /**
     * Party と鍵の世代を揃えられているか (数分ごとの読み直しが続いているか)。揃えられていないあいだは、
     * 鍵が止まったことを知らないかもしれないので、覚えている結果は unsyncedTtl までしか使わない
     */
    private readonly inSync: () => boolean = () => true,
    private readonly unsyncedTtl = 10 * 60 * 1000,
    private readonly seen?: SeenKeys,
    private readonly emergency?: PartyEmergency,
  ) {}

  /** Party が戻ったと分かった。控えずに、次に来た鍵から聞きに行く */
  resume(): void {
    this.downUntil = 0;
  }

  /** 区切り。これより前に始めた照会の答えは使わない */
  private get epoch(): number {
    return this.emergency?.recoveredAt ?? 0;
  }

  private outdated(who: PartyWho | undefined): boolean {
    return !!who && (who.gen ?? 0) < this.minGen(who.ownerId);
  }

  /**
   * 覚えている結果が minAgeMs より古ければ捨てる (捨てたら true)。
   * トークンの持ち主が Party 側で付け替えられたとき (chatctl move-token)、覚えが切れるのを待たずに聞き直すため。
   * 若い結果は捨てないので、同じトークンで何度呼ばれても Party への問い合わせは minAgeMs に1回まで
   */
  forgetIfOlder(token: string, minAgeMs: number, clock: () => number = Date.now): boolean {
    const key = sha256(token);
    const hit = this.cache.get(key);
    if (!hit || clock() - hit.checkedAt < minAgeMs) return false;
    this.drop(key);
    return true;
  }

  async who(token: string, mode: WhoMode = 'usual', clock: () => number = Date.now): Promise<CheckedPartyWho | undefined> {
    const key = sha256(token);
    const now = clock();
    let hit = this.cache.get(key) ?? this.recall(key);
    if (hit && this.outdated(hit.who)) {
      this.drop(key);
      hit = undefined;
    }
    this.refuseInEmergency(mode, now);
    // 前に確かめたことのある鍵か (聞く回数の数え分けだけに使う)
    const known = !!hit?.who;
    if (hit && this.epoch && hit.checkedAt <= this.epoch) hit = undefined;
    const fresh = mode === 'fresh';
    if (!fresh && hit && hit.until > now && keyAgeValid(hit.checkedAt, now, this.staleMs) && (this.inSync() || now - hit.checkedAt < this.unsyncedTtl)) return checked(hit.who, hit.checkedAt, this.epoch);
    // Party が長く落ちている。戻ったかは別に見ているので、ここでは聞きに行かない
    if (mode === 'usual' && hit?.who && this.emergency?.covers(hit.checkedAt, now)) return checked(hit.who, hit.checkedAt, this.epoch);
    // 確かめられないときに使ってよい、前の結果
    const fallback = mode === 'usual' && hit?.who && keyAgeValid(hit.checkedAt, now, this.staleMs) ? checked(hit.who, hit.checkedAt, this.epoch) : undefined;
    if (now < this.downUntil) {
      if (fallback) return fallback;
      throw new Error('party: しばらく問い合わせを控えています');
    }
    const epoch = this.epoch;
    try {
      if (fresh || !this.shared(key)) this.beforeFetch?.(known);
    } catch (e) {
      // 確認が混んでいるときも、前に確かめた結果があればそれで通す
      if (fallback) return fallback;
      throw e;
    }
    let q: Inquiry;
    let who: PartyWho | undefined;
    for (let first = true; ; first = false) {
      q = fresh ? this.start(token, clock()) : this.shared(key) ?? this.ask(key, token, clock());
      try {
        who = await q.answer;
      } catch (e) {
        if (e instanceof PartyBlocked || e instanceof PartyKeyNotice) {
          this.reject(key, q);
          throw e;
        }
        // 戻る前に始めた照会が届かなかっただけなら、いまの Party に聞き直す
        if (first && q.epoch !== this.epoch) continue;
        const failedAt = clock();
        this.downUntil = failedAt + this.downMs;
        // Party に届かないときは、前に確かめた結果があればそれを使う (待つあいだに、ほかの照会で使えないと分かっていなければ)
        const latest = this.cache.get(key);
        const same = !latest || latest.who?.ownerId === fallback?.ownerId;
        // 照会が始まったときは1時間以内でも、待っている間に上限を超えたら古い鍵を通さない。
        if (fallback && keyAgeValid(fallback.checkedAt, failedAt, this.staleMs) && same && epoch === this.epoch && !this.outdated(fallback)) return fallback;
        throw e;
      }
      if (!this.superseded(key, q, who)) break;
      if (first) continue; // 聞いているあいだに事情が変わったので、聞き直す
      // 聞き直しても古い (Party の DB を前の控えに戻したときなど)。失効した鍵かもしれないので通さない
      this.reject(key, q);
      throw new PartyStale();
    }
    this.refuseInEmergency(mode, clock());
    if ((this.cache.get(key)?.seq ?? 0) < q.seq) {
      this.trim();
      // 聞き直す時刻を散らす (再起動や決算のあとにまとめて確かめた店が、次も同時に来ないように)
      if (who) this.seen?.save(key, who, q.startedAt);
      else this.seen?.drop(key);
      this.cache.set(key, { who, until: q.startedAt + (who ? this.okTtl * (0.6 + 0.4 * Math.random()) : this.ngTtl), checkedAt: q.startedAt, seq: q.seq });
    }
    return checked(who, q.startedAt, q.epoch);
  }

  /** やり直せない操作と管理は、非常モードのあいだ受けない。聞く前と、答えが返ったあとの両方で見る */
  private refuseInEmergency(mode: WhoMode, now: number): void {
    if (mode !== 'usual' && this.emergency?.active(now)) throw new Error('party: 非常モードのあいだは、やり直せない操作と管理は受けません');
  }

  /** その照会の答えは、もう古いか (鍵の世代が変わった・非常モードから戻る前に始めた・あとから始めた照会と食い違う) */
  private superseded(key: string, q: Inquiry, who: PartyWho | undefined): boolean {
    const later = this.cache.get(key);
    return this.outdated(who) || q.epoch !== this.epoch || (!!later && later.seq > q.seq && later.who?.ownerId !== who?.ownerId);
  }

  /** 使えない鍵だと分かった。先に始めた照会の返事が遅れて届いても通し直さないよう、消さずに「正しくない」と覚える (次は必ず聞き直す) */
  private reject(key: string, q: Inquiry): void {
    if ((this.cache.get(key)?.seq ?? 0) > q.seq) return;
    this.cache.set(key, { who: undefined, until: 0, checkedAt: q.startedAt, seq: q.seq });
    this.seen?.drop(key);
  }

  /** 再起動の前に確かめた記録。いまも正しいとは限らないので、Party に聞ける間は必ず聞き直す (until を過ぎた扱い) */
  private recall(key: string): Known | undefined {
    const s = this.seen?.load(key);
    if (!s) return undefined;
    const hit = { ...s, until: 0, seq: 0 };
    this.cache.set(key, hit);
    return hit;
  }

  private drop(key: string): void {
    this.cache.delete(key);
    this.seen?.drop(key);
  }

  private start(token: string, now: number): Inquiry {
    return { answer: this.verify(token), startedAt: now, epoch: this.epoch, seq: ++this.seq };
  }

  /** 相乗りできる照会。非常モードから戻る前に始めたものには乗らない */
  private shared(key: string): Inquiry | undefined {
    const q = this.asking.get(key);
    return q && q.epoch === this.epoch ? q : undefined;
  }

  private ask(key: string, token: string, now: number): Inquiry {
    const q = this.start(token, now);
    q.answer = q.answer.finally(() => {
      if (this.asking.get(key) === q) this.asking.delete(key);
    });
    this.asking.set(key, q);
    return q;
  }

  /** 覚えが増えすぎたら、正しくなかったトークンから忘れる (でたらめなトークンで、続けている店の覚えを流されないように) */
  private trim(): void {
    if (this.cache.size <= 5000) return;
    for (const [k, h] of this.cache) if (!h.who) this.cache.delete(k);
    if (this.cache.size > 5000) this.cache.clear();
  }
}
