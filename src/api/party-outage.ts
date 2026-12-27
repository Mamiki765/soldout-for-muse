// SOLD OUT for Muse — Muse Party が長く落ちたときの「非常電源モード」(2.24.0)
// This program is free software under the GNU GPL v2 or later. See LICENSE.
//
// Party に鍵を確かめられないと、お店は最後の確認から1時間で止まる。Party そのものが落ちているなら、
// そのあいだに鍵が止められることも無いので、前に確かめてあった鍵で、最後の確認から24時間まで営業を続けられるようにする。
// 入るかどうかは Party の中の受け口 (/healthz) だけで見る。1つずつの鍵の失敗や混雑 (429) では入らない。
// 非常モードのあいだ、やり直せない操作と管理は、鍵の確認だけ応答していても断る。戻ったら、戻る前の確認結果はどれも使わず、次に来たときに確かめ直す。

const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;

/** Party が続けて落ちてから、非常モードに入るまで (分)。環境変数 PARTY_EMERGENCY_AFTER_MIN で変えられる */
export const EMERGENCY_AFTER_MIN = 10;
/** Party が動いているかを見る間隔 */
export const PARTY_WATCH_MS = MINUTE;
/** 見られていない時間がこれより長く空いたら、続けて落ちていたとは言えないので数え直す (再起動・デプロイの間は続きとみなす) */
const WATCH_GAP_MS = 5 * MINUTE;
/** 非常モードでも、最後に Party で確かめられてからこの時間を超えた鍵は通さない (来るたびに、その時点で数える) */
const EMERGENCY_KEY_MS = 24 * HOUR;

/** 確かめられた鍵の記録を残しておく長さ。これより前の記録を使うことは無い */
export const SEEN_KEY_KEEP_MS = 2 * EMERGENCY_KEY_MS;

/** 落ちている間の記録の置き場 (再起動しても数え方が続くように、DB の設定に置く) */
export interface OutageStore {
  getSetting(key: string): string | undefined;
  setSetting(key: string, value: string | undefined): void;
}

const SETTING = 'party_outage';
/** 最後に非常モードから戻った時刻。再起動しても、戻る前の確認結果を使わないように残す */
const RECOVERED_SETTING = 'party_recovered_at';

export class PartyOutage {
  /**
   * since: 続けて落ちているのを最初に見た時刻、last: 最後に見た時刻。動いていれば undefined。
   * entered: 落ちてから一度でも非常モードに入ったか (お店が止まって数え直しても、Party が戻るまで消さない)
   */
  private down: { since: number; last: number; entered: boolean } | undefined;
  /** これより前の確認結果は、もう使わない (最後に非常モードから戻った時刻。無ければ 0) */
  recoveredAt: number;

  constructor(
    private readonly store: OutageStore,
    private readonly afterMs = EMERGENCY_AFTER_MIN * MINUTE,
  ) {
    const m = /^(\d+) (\d+) ([01])$/.exec(store.getSetting(SETTING) ?? '');
    if (m) this.down = { since: Number(m[1]), last: Number(m[2]), entered: m[3] === '1' };
    this.recoveredAt = Number(store.getSetting(RECOVERED_SETTING) ?? 0);
  }

  /** Party が動いているかを見た結果を記録する。落ちていたのが戻ったところなら true */
  note(up: boolean, now = Date.now()): boolean {
    const was = this.active(now);
    if (up) {
      if (!this.down) return false;
      if (this.down.entered) {
        this.recoveredAt = now;
        this.store.setSetting(RECOVERED_SETTING, String(now));
      }
      this.down = undefined;
    } else {
      const d = this.down;
      const following = d && now >= d.last && now - d.last <= WATCH_GAP_MS;
      this.down = { since: following ? d.since : now, last: now, entered: d?.entered ?? false };
      if (this.active(now)) this.down.entered = true;
    }
    this.store.setSetting(SETTING, this.down && `${this.down.since} ${this.down.last} ${this.down.entered ? 1 : 0}`);
    if (was !== this.active(now)) console.warn(was ? 'Party の非常モードを終えました' : 'Party が続けて落ちているので、非常モードに入りました (最後の確認から24時間までの鍵で営業を続けます)');
    return up;
  }

  /** いま非常モードか */
  active(now = Date.now()): boolean {
    const d = this.down;
    if (!d || now < d.last || now - d.last > WATCH_GAP_MS) return false;
    return d.last - d.since >= this.afterMs;
  }

  /** 非常モードで、checkedAt に最後に確かめられた鍵を通してよいか */
  covers(checkedAt: number, now = Date.now()): boolean {
    const age = now - checkedAt;
    return this.active(now) && age >= 0 && age <= EMERGENCY_KEY_MS;
  }
}
