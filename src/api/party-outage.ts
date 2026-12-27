// SOLD OUT for Muse — Muse Party が長く落ちたときの「非常電源モード」(2.23.1)
// This program is free software under the GNU GPL v2 or later. See LICENSE.
//
// Party に鍵を確かめられないと、お店は最後の確認から1時間で止まる。Party そのものが落ちているなら、
// そのあいだに鍵が止められることも無いので、落ちる前に確かめてあった鍵で営業を続けられるようにする。
// 入るかどうかは Party の中の受け口 (/healthz) だけで見る。1つずつの鍵の失敗や混雑 (429) では入らない。

const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;

/** Party が続けて落ちてから、非常モードに入るまで (分)。環境変数 PARTY_EMERGENCY_AFTER_MIN で変えられる */
export const EMERGENCY_AFTER_MIN = 60;
/** Party が動いているかを見る間隔 */
export const PARTY_WATCH_MS = MINUTE;
/** 見られていない時間がこれより長く空いたら、続けて落ちていたとは言えないので数え直す (再起動・デプロイの間は続きとみなす) */
const WATCH_GAP_MS = 10 * MINUTE;
/** 非常モードで通すのは、落ちる前のこの時間のうちに Party で確かめられていた鍵だけ */
const KNOWN_BEFORE_MS = 24 * HOUR;
/** 非常モードを続ける長さの上限 */
const EMERGENCY_MAX_MS = 24 * HOUR;

/** 確かめられた鍵の記録を残しておく長さ。これより前の記録を使うことは無い */
export const SEEN_KEY_KEEP_MS = KNOWN_BEFORE_MS + EMERGENCY_MAX_MS + 24 * HOUR;

/** 落ちている間の記録の置き場 (再起動しても数え方が続くように、DB の設定に置く) */
export interface OutageStore {
  getSetting(key: string): string | undefined;
  setSetting(key: string, value: string | undefined): void;
}

const SETTING = 'party_outage';

export class PartyOutage {
  /** since: 続けて落ちているのを最初に見た時刻、last: 最後に見た時刻。動いていれば undefined */
  private down: { since: number; last: number } | undefined;

  constructor(
    private readonly store: OutageStore,
    private readonly afterMs = EMERGENCY_AFTER_MIN * MINUTE,
  ) {
    const m = /^(\d+) (\d+)$/.exec(store.getSetting(SETTING) ?? '');
    if (m) this.down = { since: Number(m[1]), last: Number(m[2]) };
  }

  /** Party が動いているかを見た結果を記録する。落ちていたのが戻ったところなら true */
  note(up: boolean, now = Date.now()): boolean {
    const was = this.active(now);
    if (up) {
      if (!this.down) return false;
      this.down = undefined;
    } else {
      const d = this.down;
      const following = d && now >= d.last && now - d.last <= WATCH_GAP_MS;
      this.down = { since: following ? d.since : now, last: now };
    }
    this.store.setSetting(SETTING, this.down && `${this.down.since} ${this.down.last}`);
    if (was !== this.active(now)) console.warn(was ? 'Party の非常モードを終えました' : 'Party が続けて落ちているので、非常モードに入りました (落ちる前に確かめた鍵で営業を続けます)');
    return up;
  }

  /** いま非常モードか */
  active(now = Date.now()): boolean {
    const d = this.down;
    if (!d || now < d.last || now - d.last > WATCH_GAP_MS) return false;
    return d.last - d.since >= this.afterMs && now < d.since + this.afterMs + EMERGENCY_MAX_MS;
  }

  /** 非常モードで、checkedAt に最後に確かめられた鍵を通してよいか */
  covers(checkedAt: number, now = Date.now()): boolean {
    return this.active(now) && checkedAt >= this.down!.since - KNOWN_BEFORE_MS;
  }
}
