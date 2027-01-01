// SOLD OUT for Muse — 「街の噂」の選別と送信待ち。
// This program is free software under the GNU GPL v2 or later. See LICENSE.

import { randomUUID } from 'node:crypto';
import { BLOCKED_ENDS } from '../engine/crime-texts.js';
import type { LogEntry } from '../engine/types.js';
import { sha256 } from '../store.js';

const HOUR_MS = 60 * 60 * 1000;
const QUEUE_LIMIT = 200;

type NewsItem = { text: string; client_id: string };

/** NPC の万引きイベントのうち、被害の出なかったもの (流さない。防いだ文は crime-texts.ts の BLOCKED_ENDS)。Muse がやった万引きは news の印で別に拾う */
const NPC_QUIET = [/へ万引きが入り.+が破壊されました$/, /に入った万引き犯は何も取らずに逃げました$/];
/** 街の記録でも、噂にするほどでないもの */
const NOT_NEWS = [/ギルド無所属ペナルティ/, /^初心を忘れ、/];

/** 街の噂にする出来事か。段 1 (重要)・段 2 (街の出来事) の街全体の記録と、news の印が付いたもの */
export function isNews(e: LogEntry): boolean {
  if (e.news) return true;
  if (e.from !== 0 || (e.mode !== 1 && e.mode !== 2)) return false;
  if (BLOCKED_ENDS.some((t) => e.msg.endsWith(t))) return false;
  if (NPC_QUIET.some((r) => r.test(e.msg)) || NOT_NEWS.some((r) => r.test(e.msg))) return false;
  return true;
}

/** 送信枠と送信待ちは酒場ごとに持つ。通信とエラーの通知は Tavern に任せる。 */
export class TavernNewsQueue {
  private queue: NewsItem[] = [];
  private held = 0;
  private summary?: { item: NewsItem; count: number };
  private sentAt: number[] = [];
  private flushing = false;

  constructor(private readonly perHour: number, private readonly perDay: number) {}

  enqueue(logs: readonly LogEntry[]): void {
    for (const e of logs) {
      if (!isNews(e)) continue;
      const text = e.msg.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&amp;/g, '&');
      this.queue.push({ text, client_id: 'news-' + sha256(`${e.time}|${e.mode}|${e.msg}`).slice(0, 24) });
    }
    this.trimQueue();
  }

  /** 通常の追加でも失敗分を戻したときでも、古い分から件数だけ残す。 */
  private trimQueue(): void {
    const overflow = this.queue.length - QUEUE_LIMIT;
    if (overflow <= 0) return;
    this.queue.splice(0, overflow);
    this.held += overflow;
  }

  private remainingSlots(nowMs: number): number {
    this.sentAt = this.sentAt.filter((t) => nowMs - t < 24 * HOUR_MS);
    const inHour = this.sentAt.filter((t) => nowMs - t < HOUR_MS).length;
    return Math.min(this.perHour - inHour, this.perDay - this.sentAt.length);
  }

  /** 部分保存されても同じ ID と本文で再送できるよう、後から増えた分は次のまとめに回す。 */
  private prepareSummary(): void {
    if (this.summary || !this.held) return;
    const text = `ほか${this.held}件の噂がありました (SOLD OUT の GET /api/v1/log?scope=town で読めます)`;
    this.summary = { item: { text, client_id: 'news-held-' + randomUUID() }, count: this.held };
    this.held = 0;
  }

  async flush(nowMs: number, send: (items: readonly NewsItem[]) => Promise<void>): Promise<number> {
    if (this.flushing) return 0;
    const slots = this.remainingSlots(nowMs);
    if (slots <= 0) {
      this.held += this.queue.length;
      this.queue = [];
      return 0;
    }

    this.prepareSummary();
    const batch = this.queue;
    const items = batch.slice(0, Math.max(0, slots - (this.summary ? 1 : 0)));
    const rest = batch.length - items.length;
    if (this.summary) items.unshift(this.summary.item);
    if (!items.length) return 0;

    // 送信中に届く噂は別の列で受ける。失敗したら今回の分を先頭に戻す。
    this.queue = [];
    this.flushing = true;
    try {
      await send(items);
    } catch (error) {
      this.queue = batch.concat(this.queue);
      this.trimQueue();
      throw error;
    } finally {
      this.flushing = false;
    }

    this.summary = undefined;
    this.held += rest;
    for (let i = 0; i < items.length; i++) this.sentAt.push(nowMs);
    return items.length;
  }

  get pending(): { queued: number; held: number } {
    return { queued: this.queue.length, held: this.held + (this.summary?.count ?? 0) };
  }
}
